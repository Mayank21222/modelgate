from __future__ import annotations

import asyncio
import json
import logging
import time
import uuid

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse, StreamingResponse
from redis.exceptions import RedisError
from sqlalchemy.ext.asyncio import AsyncSession

from ..budgets import Reservation, reserve_quota, settle_reservation
from ..config import Settings
from ..deps import (
    AuthContext,
    get_auth_context,
    get_limiter,
    get_litellm,
    get_session,
    team_allowed_models,
)
from ..gateway_helpers import (
    build_routing,
    demo_content,
    elapsed_ms,
    error_response,
    estimate_tokens,
    meta_headers,
    model_error,
    persist_log,
    provider_label,
    resolve_cost,
    team_model_error,
    upstream_payload,
)
from ..litellm_client import GatewayError, LiteLLMClient, parse_upstream_meta
from ..model_registry import ModelSpec
from ..models import Team, utcnow
from ..observability import gateway_rejections_total
from ..rate_limit import TokenBucketLimiter
from ..schemas import ChatCompletionRequest

router = APIRouter(tags=["gateway"])
logger = logging.getLogger(__name__)


def _estimated_input_tokens(payload: ChatCompletionRequest) -> int:
    return estimate_tokens(" ".join(message.content for message in payload.messages))


def _reserve_cost_usd(
    spec: ModelSpec,
    payload: ChatCompletionRequest,
    team: Team,
    mode: str,
) -> float:
    """Conservative pre-call reservation based on the configured local prices."""
    if mode == "demo":
        return 0.0
    input_tokens = _estimated_input_tokens(payload)
    max_output = payload.max_tokens or team.max_output_tokens or 1024
    max_output = min(max(1, int(max_output)), 8192)
    estimate = spec.estimate_cost(input_tokens, max_output)
    return round(float(estimate or 0.0), 6)


async def _settle(
    app,
    team_id: str,
    reservation: Reservation | None,
    *,
    actual_cost_usd: float = 0.0,
    input_tokens: int = 0,
    output_tokens: int = 0,
) -> None:
    if reservation is None:
        return
    try:
        async with app.state.sessionmaker() as settle_session:
            await settle_reservation(
                settle_session,
                team_id,
                reservation,
                actual_cost_usd=actual_cost_usd,
                input_tokens=input_tokens,
                output_tokens=output_tokens,
            )
    except Exception:
        logger.exception("Failed to settle budget reservation")


def _track_background_task(request: Request, coro):
    task = asyncio.create_task(coro)
    tasks = getattr(request.app.state, "background_tasks", None)
    if tasks is not None:
        tasks.add(task)
        task.add_done_callback(tasks.discard)
    return task


def _rate_headers(result) -> dict[str, str]:
    return {
        "X-RateLimit-Limit": str(result.capacity),
        "X-RateLimit-Remaining": str(max(0, int(result.remaining))),
        "X-RateLimit-Reset": str(max(1, result.retry_after)),
        "X-RateLimit-Policy": f"{result.rpm};w=60",
    }


async def _reject(
    *,
    session: AsyncSession,
    request: Request,
    auth: AuthContext,
    spec: ModelSpec,
    error: GatewayError,
    mode: str,
    headers: dict[str, str] | None = None,
    stream: bool = False,
) -> JSONResponse:
    request_id = request.state.request_id
    gateway_rejections_total.labels(reason=error.category).inc()
    await persist_log(
        session,
        request_id=request_id,
        trace_id=getattr(request.state, "trace_id", None),
        team_id=auth.team.id,
        api_key_id=auth.api_key.id,
        requested_model=spec.alias,
        served_model=None,
        provider="google" if spec.deployment.startswith("gemini/") else spec.provider,
        input_tokens=0,
        output_tokens=0,
        latency_ms=elapsed_ms(request),
        cost_usd=0.0,
        cost_source="none",
        status="error",
        http_status=error.status_code,
        error_category=error.category,
        error_message=error.message,
        fallback_used=False,
        fallback_from=None,
        fallback_to=None,
        stream=stream,
        mode=mode,
        client="api",
    )
    return error_response(error, request_id, headers=headers)


def _demo_meta(
    *,
    request_id: str,
    trace_id: str | None,
    team: Team,
    spec: ModelSpec,
    registry: dict[str, ModelSpec],
    fallback_used: bool,
    rate_remaining: float | None,
    budget: dict | None,
) -> dict:
    fallback_to = spec.fallbacks[0] if fallback_used and spec.fallbacks else None
    served_alias = fallback_to or spec.alias
    served_spec = registry.get(served_alias, spec)
    return {
        "request_id": request_id,
        "trace_id": trace_id,
        "mode": "demo",
        "demo": True,
        "notice": "Simulated reply. No Gemini request was made.",
        "team": {"id": team.id, "name": team.name, "slug": team.slug},
        "requested_model": spec.alias,
        "served_model": served_spec.deployment,
        "served_alias": served_alias,
        "provider": "demo",
        "fallback": {
            "used": fallback_used,
            "from": spec.alias if fallback_used else None,
            "to": fallback_to,
            "reason": "simulated_outage" if fallback_used else None,
        },
        "routing": build_routing(
            mode="demo",
            team=team,
            spec=spec,
            auth_key_prefix="demo",
            rate_remaining=rate_remaining,
            budget=budget,
            served_model=served_spec.deployment,
            fallback_used=fallback_used,
            fallback_to=fallback_to,
        ),
        "budget": budget,
    }


@router.post("/v1/chat/completions")
async def chat_completions(
    payload: ChatCompletionRequest,
    request: Request,
    auth: AuthContext = Depends(get_auth_context),
    session: AsyncSession = Depends(get_session),
    limiter: TokenBucketLimiter = Depends(get_limiter),
    litellm: LiteLLMClient = Depends(get_litellm),
):
    settings: Settings = request.app.state.settings
    registry: dict[str, ModelSpec] = request.app.state.registry
    request_id: str = request.state.request_id
    trace_id: str | None = getattr(request.state, "trace_id", None)
    mode = settings.effective_mode
    team = auth.team
    start = time.perf_counter()
    client_label = (request.headers.get("x-modelgate-client") or "api")[:40]

    spec = registry.get(payload.model)
    if spec is None:
        return await _reject(
            session=session,
            request=request,
            auth=auth,
            spec=ModelSpec(
                alias=payload.model, deployment="unknown/unknown", display_name="", description=""
            ),
            error=model_error(payload.model),
            mode=mode,
            stream=payload.stream,
        )
    if spec.alias not in team_allowed_models(team, registry):
        return await _reject(
            session=session,
            request=request,
            auth=auth,
            spec=spec,
            error=team_model_error(spec.alias),
            mode=mode,
            stream=payload.stream,
        )

    # --- Distributed rate limit (Redis token bucket) ----------------------
    try:
        rate = await limiter.consume(
            scope=f"team:{team.id}:requests",
            capacity=team.burst_limit,
            rpm=team.rpm_limit,
        )
    except RedisError:
        return await _reject(
            session=session,
            request=request,
            auth=auth,
            spec=spec,
            error=GatewayError(
                status_code=503,
                category="rate_limiter_unavailable",
                code="rate_limiter_unavailable",
                message=(
                    "Request limits are temporarily unavailable, so requests are paused "
                    "for safety. Ask an operator to check the shared limit store."
                ),
            ),
            mode=mode,
            stream=payload.stream,
        )
    rate_headers = _rate_headers(rate)
    if not rate.allowed:
        return await _reject(
            session=session,
            request=request,
            auth=auth,
            spec=spec,
            error=GatewayError(
                status_code=429,
                category="rate_limit",
                code="rate_limit_exceeded",
                message=(
                    f"Rate limit exceeded for team '{team.name}'. "
                    f"Bucket refills at {team.rpm_limit} requests/minute."
                ),
                retry_after=max(1, rate.retry_after),
            ),
            mode=mode,
            headers=rate_headers,
            stream=payload.stream,
        )

    # --- Budget and daily quotas ------------------------------------------
    reserve_cost = _reserve_cost_usd(spec, payload, team, mode)
    decision = await reserve_quota(session, team, utcnow(), reserve_cost_usd=reserve_cost)
    if not decision.allowed:
        status = 402 if decision.reason == "budget_exceeded" else 429
        return await _reject(
            session=session,
            request=request,
            auth=auth,
            spec=spec,
            error=GatewayError(
                status_code=status,
                category=decision.reason or "quota_exceeded",
                code=decision.reason or "quota_exceeded",
                message=decision.detail or "Quota exceeded.",
            ),
            mode=mode,
            headers=rate_headers,
            stream=payload.stream,
        )
    budget = decision.snapshot.to_dict() if decision.snapshot else None
    reservation = decision.reservation

    if mode == "demo":
        try:
            return await _demo_completion(
                payload=payload,
                request=request,
                session=session,
                settings=settings,
                auth=auth,
                registry=registry,
                spec=spec,
                request_id=request_id,
                trace_id=trace_id,
                start=start,
                rate_remaining=rate.remaining,
                rate_headers=rate_headers,
                budget=budget,
                client=client_label,
                reservation=reservation,
            )
        except BaseException:
            await _settle(request.app, team.id, reservation)
            raise

    upstream = upstream_payload(payload, team)
    try:
        if payload.stream:
            response = await litellm.open_stream(upstream, request_id)
        else:
            data, upstream_headers = await litellm.chat_completion(upstream, request_id)
    except GatewayError as error:
        await _settle(request.app, team.id, reservation)
        return await _reject(
            session=session,
            request=request,
            auth=auth,
            spec=spec,
            error=error,
            mode=mode,
            headers=rate_headers,
            stream=payload.stream,
        )
    except BaseException:
        await _settle(request.app, team.id, reservation)
        raise

    if payload.stream:
        try:
            return await _live_stream(
                response=response,
                payload=payload,
                request=request,
                settings=settings,
                auth=auth,
                spec=spec,
                request_id=request_id,
                trace_id=trace_id,
                start=start,
                rate_remaining=rate.remaining,
                rate_headers=rate_headers,
                budget=budget,
                client=client_label,
                reservation=reservation,
                input_tokens_estimate=_estimated_input_tokens(payload),
            )
        except BaseException:
            await _settle(request.app, team.id, reservation)
            raise

    meta = parse_upstream_meta(upstream_headers, payload.model, spec.deployment)
    usage = data.get("usage") or {}
    input_tokens = int(usage.get("prompt_tokens") or 0)
    output_tokens = int(usage.get("completion_tokens") or 0)
    cost, cost_source = resolve_cost(spec, meta, input_tokens, output_tokens)
    latency = max(1, int((time.perf_counter() - start) * 1000))
    provider = provider_label(meta.provider) or (
        "google" if spec.deployment.startswith("gemini/") else spec.provider
    )
    fallback_to = meta.model_group if meta.fallback_used else None
    served_model = meta.served_model or spec.deployment

    data["modelgate"] = {
        "request_id": request_id,
        "trace_id": trace_id,
        "mode": "live",
        "demo": False,
        "team": {"id": team.id, "name": team.name, "slug": team.slug},
        "requested_model": spec.alias,
        "served_model": served_model,
        "served_alias": fallback_to or spec.alias,
        "provider": provider,
        "fallback": {
            "used": meta.fallback_used,
            "from": spec.alias if meta.fallback_used else None,
            "to": fallback_to,
            "reason": meta.fallback_reason,
            "attempts": meta.fallback_count,
        },
        "usage": {
            "input_tokens": input_tokens,
            "output_tokens": output_tokens,
            "total_tokens": input_tokens + output_tokens,
            "cost_usd": cost,
            "cost_source": cost_source,
        },
        "latency_ms": latency,
        "litellm_call_id": meta.litellm_call_id,
        "routing": build_routing(
            mode="live",
            team=team,
            spec=spec,
            auth_key_prefix=auth.key_prefix,
            rate_remaining=rate.remaining,
            budget=budget,
            served_model=served_model,
            fallback_used=meta.fallback_used,
            fallback_to=fallback_to,
        ),
        "budget": budget,
    }
    await _settle(
        request.app,
        team.id,
        reservation,
        actual_cost_usd=cost,
        input_tokens=input_tokens,
        output_tokens=output_tokens,
    )
    await persist_log(
        session,
        request_id=request_id,
        trace_id=trace_id,
        team_id=team.id,
        api_key_id=auth.api_key.id,
        requested_model=spec.alias,
        served_model=served_model,
        provider=provider,
        input_tokens=input_tokens,
        output_tokens=output_tokens,
        latency_ms=latency,
        cost_usd=cost,
        cost_source=cost_source,
        status="success",
        http_status=200,
        error_category=None,
        error_message=None,
        fallback_used=meta.fallback_used,
        fallback_from=spec.alias if meta.fallback_used else None,
        fallback_to=fallback_to,
        stream=False,
        mode=mode,
        client=client_label,
    )

    headers = {
        **meta_headers(
            request_id=request_id,
            trace_id=trace_id,
            mode=mode,
            team=team,
            requested_model=spec.alias,
            served_model=served_model,
            provider=provider,
            fallback_used=meta.fallback_used,
            fallback_to=fallback_to,
        ),
        **rate_headers,
        "X-ModelGate-Cost-Usd": f"{cost:.6f}",
        "X-ModelGate-Cost-Source": cost_source,
        "X-ModelGate-Input-Tokens": str(input_tokens),
        "X-ModelGate-Output-Tokens": str(output_tokens),
    }
    return JSONResponse(content=data, headers=headers)


async def _demo_completion(
    *,
    payload,
    request: Request,
    session: AsyncSession,
    settings: Settings,
    auth: AuthContext,
    registry: dict[str, ModelSpec],
    spec: ModelSpec,
    request_id: str,
    trace_id: str | None,
    start: float,
    rate_remaining: float,
    rate_headers: dict[str, str],
    budget: dict | None,
    client: str,
    reservation: Reservation | None = None,
):
    team = auth.team
    fallback_used = spec.is_simulation
    fallback_to = spec.fallbacks[0] if fallback_used and spec.fallbacks else None
    content = demo_content(spec, request_id, fallback_used, fallback_to)
    meta = _demo_meta(
        request_id=request_id,
        trace_id=trace_id,
        team=team,
        spec=spec,
        registry=registry,
        fallback_used=fallback_used,
        rate_remaining=rate_remaining,
        budget=budget,
    )
    input_tokens = estimate_tokens(" ".join(message.content for message in payload.messages))
    output_tokens = estimate_tokens(content)
    if settings.demo_latency_ms > 0:
        await asyncio.sleep(settings.demo_latency_ms / 1000)
    latency = max(1, int((time.perf_counter() - start) * 1000))
    meta["latency_ms"] = latency
    meta["usage"] = {
        "input_tokens": input_tokens,
        "output_tokens": output_tokens,
        "total_tokens": input_tokens + output_tokens,
        "cost_usd": 0.0,
        "cost_source": "demo",
    }
    served_alias = fallback_to or spec.alias
    served_spec = registry.get(served_alias, spec)
    headings = {
        **meta_headers(
            request_id=request_id,
            trace_id=trace_id,
            mode="demo",
            team=team,
            requested_model=spec.alias,
            served_model=served_spec.deployment,
            provider="demo",
            fallback_used=fallback_used,
            fallback_to=fallback_to,
        ),
        **rate_headers,
        "X-ModelGate-Cost-Usd": "0.000000",
        "X-ModelGate-Cost-Source": "demo",
        "X-ModelGate-Input-Tokens": str(input_tokens),
        "X-ModelGate-Output-Tokens": str(output_tokens),
    }

    if payload.stream:
        created = int(time.time())

        async def stream():
            completed = False
            try:
                yield _sse(
                    {
                        "id": f"chatcmpl-demo-{uuid.uuid4().hex[:12]}",
                        "object": "chat.completion.chunk",
                        "created": created,
                        "model": served_alias,
                        "choices": [
                            {"index": 0, "delta": {"role": "assistant"}, "finish_reason": None}
                        ],
                    }
                )
                words = content.split(" ")
                for index in range(0, len(words), 8):
                    piece = " ".join(words[index : index + 8])
                    if index + 8 < len(words):
                        piece += " "
                    yield _sse(
                        {
                            "id": f"chatcmpl-demo-{uuid.uuid4().hex[:12]}",
                            "object": "chat.completion.chunk",
                            "created": created,
                            "model": served_alias,
                            "choices": [
                                {"index": 0, "delta": {"content": piece}, "finish_reason": None}
                            ],
                        }
                    )
                yield _sse(
                    {
                        "id": f"chatcmpl-demo-{uuid.uuid4().hex[:12]}",
                        "object": "chat.completion.chunk",
                        "created": created,
                        "model": served_alias,
                        "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}],
                        "usage": {
                            "prompt_tokens": input_tokens,
                            "completion_tokens": output_tokens,
                            "total_tokens": input_tokens + output_tokens,
                        },
                    }
                )
                yield b"data: [DONE]\n\n"
                completed = True
            finally:

                async def finalize():
                    try:
                        await _settle(
                            request.app,
                            team.id,
                            reservation,
                            actual_cost_usd=0.0,
                            input_tokens=input_tokens,
                            output_tokens=output_tokens,
                        )
                        async with request.app.state.sessionmaker() as log_session:
                            await persist_log(
                                log_session,
                                request_id=request_id,
                                trace_id=trace_id,
                                team_id=team.id,
                                api_key_id=auth.api_key.id,
                                requested_model=spec.alias,
                                served_model=served_spec.deployment,
                                provider="demo",
                                input_tokens=input_tokens,
                                output_tokens=output_tokens,
                                latency_ms=max(1, int((time.perf_counter() - start) * 1000)),
                                cost_usd=0.0,
                                cost_source="demo",
                                status="success" if completed else "error",
                                http_status=200 if completed else 499,
                                error_category=None if completed else "client_disconnected",
                                error_message=None
                                if completed
                                else "Client disconnected before the demo stream completed.",
                                fallback_used=fallback_used,
                                fallback_from=spec.alias if fallback_used else None,
                                fallback_to=fallback_to,
                                stream=True,
                                mode="demo",
                                client=client,
                            )
                    except Exception:
                        logger.exception(
                            "Failed to persist demo stream result",
                            extra={"request_id": request_id},
                        )

                task = _track_background_task(request, finalize())
                try:
                    await asyncio.shield(task)
                except asyncio.CancelledError:
                    raise

        return StreamingResponse(
            stream(),
            media_type="text/event-stream",
            headers={
                **headings,
                "Cache-Control": "no-cache",
                "X-Accel-Buffering": "no",
            },
        )

    data = {
        "id": f"chatcmpl-demo-{uuid.uuid4().hex[:12]}",
        "object": "chat.completion",
        "created": int(time.time()),
        "model": served_alias,
        "choices": [
            {
                "index": 0,
                "message": {"role": "assistant", "content": content},
                "finish_reason": "stop",
            }
        ],
        "usage": {
            "prompt_tokens": input_tokens,
            "completion_tokens": output_tokens,
            "total_tokens": input_tokens + output_tokens,
        },
        "system_fingerprint": "modelgate-demo",
        "modelgate": meta,
    }
    await _settle(
        request.app,
        team.id,
        reservation,
        actual_cost_usd=0.0,
        input_tokens=input_tokens,
        output_tokens=output_tokens,
    )
    await persist_log(
        session=session,
        request_id=request_id,
        trace_id=trace_id,
        team_id=team.id,
        api_key_id=auth.api_key.id,
        requested_model=spec.alias,
        served_model=served_spec.deployment,
        provider="demo",
        input_tokens=input_tokens,
        output_tokens=output_tokens,
        latency_ms=latency,
        cost_usd=0.0,
        cost_source="demo",
        status="success",
        http_status=200,
        error_category=None,
        error_message=None,
        fallback_used=fallback_used,
        fallback_from=spec.alias if fallback_used else None,
        fallback_to=fallback_to,
        stream=False,
        mode="demo",
        client=client,
    )
    return JSONResponse(content=data, headers=headings)


async def _live_stream(
    *,
    response,
    payload,
    request: Request,
    settings: Settings,
    auth: AuthContext,
    spec: ModelSpec,
    request_id: str,
    trace_id: str | None,
    start: float,
    rate_remaining: float,
    rate_headers: dict[str, str],
    budget: dict | None,
    client: str,
    reservation: Reservation | None = None,
    input_tokens_estimate: int = 0,
):
    meta = parse_upstream_meta(response.headers, payload.model, spec.deployment)
    provider = provider_label(meta.provider) or "google"
    served_model = meta.served_model or spec.deployment
    fallback_to = meta.model_group if meta.fallback_used else None
    headers = {
        **meta_headers(
            request_id=request_id,
            trace_id=trace_id,
            mode="live",
            team=auth.team,
            requested_model=spec.alias,
            served_model=served_model,
            provider=provider,
            fallback_used=meta.fallback_used,
            fallback_to=fallback_to,
        ),
        **rate_headers,
        "Cache-Control": "no-cache",
        "X-Accel-Buffering": "no",
    }

    async def relay():
        usage = {"prompt_tokens": 0, "completion_tokens": 0}
        buffer = b""
        streamed_parts: list[str] = []
        completed = False
        error_category: str | None = None
        error_message: str | None = None
        try:
            async for chunk in response.aiter_bytes():
                buffer += chunk
                while b"\n" in buffer:
                    line, buffer = buffer.split(b"\n", 1)
                    stripped = line.strip()
                    if stripped.startswith(b"data: ") and stripped != b"data: [DONE]":
                        try:
                            parsed = json.loads(stripped[6:])
                        except (ValueError, UnicodeDecodeError):
                            continue
                        if isinstance(parsed, dict):
                            if parsed.get("usage"):
                                usage = parsed["usage"]
                            choices = parsed.get("choices") or []
                            if choices and isinstance(choices[0], dict):
                                delta = choices[0].get("delta") or {}
                                if isinstance(delta, dict) and delta.get("content"):
                                    streamed_parts.append(str(delta["content"]))
                yield chunk
            completed = True
        except asyncio.CancelledError:
            error_category = "client_disconnected"
            error_message = "Client disconnected before the stream completed."
            raise
        except Exception as exc:  # noqa: BLE001 - stream errors cannot change status
            error_category = "stream_error"
            error_message = f"The stream ended unexpectedly: {type(exc).__name__}."
            payload_error = {
                "error": {
                    "message": "The upstream stream ended unexpectedly.",
                    "type": "gateway_error",
                    "code": "stream_error",
                }
            }
            yield f"data: {json.dumps(payload_error)}\n\n".encode()
            yield b"data: [DONE]\n\n"
        finally:
            try:
                await response.aclose()
            except BaseException:  # closing must not skip settlement or logging
                pass
            input_tokens = int(usage.get("prompt_tokens") or 0)
            output_tokens = int(usage.get("completion_tokens") or 0)
            if input_tokens == 0:
                input_tokens = max(1, int(input_tokens_estimate or 0))
            if output_tokens == 0 and streamed_parts:
                output_tokens = estimate_tokens("".join(streamed_parts))
            cost, cost_source = resolve_cost(spec, meta, input_tokens, output_tokens)
            latency = max(1, int((time.perf_counter() - start) * 1000))
            status = "success" if completed else "error"
            http_status = (
                200 if completed else 499 if error_category == "client_disconnected" else 502
            )

            async def finalize():
                try:
                    await _settle(
                        request.app,
                        auth.team.id,
                        reservation,
                        actual_cost_usd=cost,
                        input_tokens=input_tokens,
                        output_tokens=output_tokens,
                    )
                    async with request.app.state.sessionmaker() as log_session:
                        await persist_log(
                            log_session,
                            request_id=request_id,
                            trace_id=trace_id,
                            team_id=auth.team.id,
                            api_key_id=auth.api_key.id,
                            requested_model=spec.alias,
                            served_model=served_model,
                            provider=provider,
                            input_tokens=input_tokens,
                            output_tokens=output_tokens,
                            latency_ms=latency,
                            cost_usd=cost,
                            cost_source=cost_source,
                            status=status,
                            http_status=http_status,
                            error_category=error_category,
                            error_message=error_message,
                            fallback_used=meta.fallback_used,
                            fallback_from=spec.alias if meta.fallback_used else None,
                            fallback_to=fallback_to,
                            stream=True,
                            mode="live",
                            client=client,
                        )
                except Exception:
                    logger.exception(
                        "Failed to persist stream result",
                        extra={"request_id": request_id},
                    )

            task = _track_background_task(request, finalize())
            try:
                await asyncio.shield(task)
            except asyncio.CancelledError:
                raise

    return StreamingResponse(relay(), media_type="text/event-stream", headers=headers)


def _sse(payload: dict) -> bytes:
    return f"data: {json.dumps(payload, separators=(',', ':'))}\n\n".encode()


@router.get("/v1/models")
async def list_models(
    request: Request,
    auth: AuthContext = Depends(get_auth_context),
):
    registry: dict[str, ModelSpec] = request.app.state.registry
    allowed = team_allowed_models(auth.team, registry)
    return {
        "object": "list",
        "data": [
            {
                "id": alias,
                "object": "model",
                "owned_by": "modelgate",
                "provider": "google",
                "permission": [],
            }
            for alias in allowed
        ],
    }
