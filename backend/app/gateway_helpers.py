"""Gateway request helpers: validation, routing metadata, logging, errors."""

from __future__ import annotations

import logging
import math
import time
import uuid
from datetime import datetime
from decimal import Decimal

from fastapi import Request
from fastapi.responses import JSONResponse
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from .litellm_client import GatewayError, UpstreamMeta
from .model_registry import ModelSpec
from .models import ApiKey, RequestLog, Team, utcnow
from .observability import record_request_metrics
from .schemas import iso_utc

logger = logging.getLogger(__name__)


def new_request_id() -> str:
    return f"req_{uuid.uuid4().hex}"


def elapsed_ms(request: Request) -> int:
    started = getattr(request.state, "started_at", None)
    if started is None:
        return 0
    return max(0, int((time.perf_counter() - started) * 1000))


def model_error(alias: str) -> GatewayError:
    return GatewayError(
        status_code=400,
        category="model_not_found",
        code="model_not_found",
        message=f"Unknown model alias '{alias}'. Call GET /v1/models for the configured aliases.",
    )


def team_model_error(alias: str) -> GatewayError:
    return GatewayError(
        status_code=403,
        category="model_forbidden",
        code="model_not_allowed",
        message=f"Team is not permitted to use model alias '{alias}'.",
    )


def error_type_for(category: str) -> str:
    if category in {"authentication_error"}:
        return "authentication_error"
    if category in {"rate_limit", "provider_rate_limited", "daily_request_limit"}:
        return "rate_limit_error"
    if category in {"daily_token_limit", "budget_exceeded"}:
        return "budget_error"
    if category in {"invalid_request", "model_not_found", "model_forbidden"}:
        return "invalid_request_error"
    return "gateway_error"


def error_response(
    error: GatewayError,
    request_id: str,
    *,
    headers: dict[str, str] | None = None,
) -> JSONResponse:
    payload = {
        "error": {
            "message": error.message,
            "type": error_type_for(error.category),
            "code": error.code,
            "param": None,
        },
        "request_id": request_id,
        "modelgate": {
            "category": error.category,
            "upstream_status": error.upstream_status,
        },
    }
    response_headers = {
        "X-Request-ID": request_id,
        "X-ModelGate-Request-Id": request_id,
        **(headers or {}),
    }
    if error.retry_after is not None:
        response_headers["Retry-After"] = str(error.retry_after)
    return JSONResponse(status_code=error.status_code, content=payload, headers=response_headers)


def meta_headers(
    *,
    request_id: str,
    trace_id: str | None,
    mode: str,
    team: Team,
    requested_model: str,
    served_model: str | None,
    provider: str | None,
    fallback_used: bool,
    fallback_to: str | None,
) -> dict[str, str]:
    headers = {
        "X-Request-ID": request_id,
        "X-ModelGate-Request-Id": request_id,
        "X-ModelGate-Mode": mode,
        "X-ModelGate-Team": team.id,
        "X-ModelGate-Model": requested_model,
        "X-ModelGate-Served-Model": served_model or "",
        "X-ModelGate-Provider": provider or "unknown",
        "X-ModelGate-Fallback": "true" if fallback_used else "false",
    }
    if trace_id:
        headers["X-Trace-Id"] = trace_id
        headers["X-ModelGate-Trace-Id"] = trace_id
    if fallback_to:
        headers["X-ModelGate-Fallback-To"] = fallback_to
    return headers


def upstream_payload(request_payload, team: Team) -> dict:
    """Build a safe LiteLLM payload. Never forwards credentials or api_base."""
    payload: dict = {
        "model": request_payload.model,
        "messages": [message.model_dump() for message in request_payload.messages],
        "stream": request_payload.stream,
    }
    if request_payload.temperature is not None:
        payload["temperature"] = request_payload.temperature
    if request_payload.top_p is not None:
        payload["top_p"] = request_payload.top_p
    if request_payload.max_tokens is not None:
        payload["max_tokens"] = request_payload.max_tokens
    if team.max_output_tokens is not None:
        payload["max_tokens"] = min(
            payload.get("max_tokens", team.max_output_tokens), team.max_output_tokens
        )
    if request_payload.stop is not None:
        payload["stop"] = request_payload.stop
    if request_payload.stream:
        payload["stream_options"] = {"include_usage": True}
    return payload


def resolve_cost(
    spec: ModelSpec, meta: UpstreamMeta | None, input_tokens: int, output_tokens: int
) -> tuple[float, str]:
    if meta and meta.response_cost_usd is not None:
        return max(0.0, round(meta.response_cost_usd, 6)), "litellm"
    estimate = spec.estimate_cost(input_tokens, output_tokens)
    if estimate is not None:
        return max(0.0, round(estimate, 6)), "local_table"
    return 0.0, "none"


def provider_label(provider: str | None) -> str | None:
    if provider == "gemini":
        return "google"
    return provider


def build_routing(
    *,
    mode: str,
    team: Team,
    spec: ModelSpec,
    auth_key_prefix: str,
    rate_remaining: float | None,
    budget: dict | None,
    served_model: str | None,
    fallback_used: bool,
    fallback_to: str | None,
    error: GatewayError | None = None,
) -> list[dict]:
    routing = [
        {
            "stage": "authenticate",
            "label": "Gateway key verified",
            "status": "ok",
            "detail": f"Team {team.name} · key {auth_key_prefix}…",
        },
        {
            "stage": "rate_limit",
            "label": "Shared request limit",
            "status": "ok",
            "detail": (
                f"{rate_remaining:.0f} requests available right now"
                if rate_remaining is not None
                else "passed"
            ),
        },
        {
            "stage": "budget",
            "label": "Budget and quota",
            "status": "ok" if budget else "skipped",
            "detail": (
                f"${budget['remaining_usd']:.4f} remaining this month"
                if budget
                else "No budget snapshot"
            ),
        },
    ]
    if error is not None:
        routing.append(
            {
                "stage": {
                    "rate_limit": "rate_limit",
                    "daily_request_limit": "quota",
                    "daily_token_limit": "quota",
                    "budget_exceeded": "budget",
                }.get(error.category, "gateway"),
                "label": "Request rejected",
                "status": "error",
                "detail": error.message,
            }
        )
        return routing
    if mode == "demo":
        routing.append(
            {
                "stage": "demo",
                "label": "Demo response generated",
                "status": "simulated",
                "detail": "No provider call was made. GEMINI_API_KEY is not configured.",
            }
        )
    else:
        routing.append(
            {
                "stage": "litellm",
                "label": "Model service",
                "status": "ok",
                "detail": "Provider call, retries and backup models are handled automatically",
            }
        )
        routing.append(
            {
                "stage": "provider",
                "label": "Google Gemini",
                "status": "fallback" if fallback_used else "ok",
                "detail": (
                    f"Fallback served by {fallback_to}"
                    if fallback_used
                    else f"Served by {served_model or spec.deployment}"
                ),
            }
        )
    return routing


async def persist_log(
    session: AsyncSession,
    *,
    request_id: str,
    trace_id: str | None,
    team_id: str,
    api_key_id: str | None,
    requested_model: str,
    served_model: str | None,
    provider: str | None,
    input_tokens: int,
    output_tokens: int,
    latency_ms: int,
    cost_usd: float,
    cost_source: str,
    status: str,
    http_status: int,
    error_category: str | None,
    error_message: str | None,
    fallback_used: bool,
    fallback_from: str | None,
    fallback_to: str | None,
    stream: bool,
    mode: str,
    client: str | None,
    created_at: datetime | None = None,
) -> None:
    log = RequestLog(
        request_id=request_id,
        trace_id=trace_id,
        team_id=team_id,
        api_key_id=api_key_id,
        requested_model=requested_model,
        served_model=served_model,
        provider=provider,
        input_tokens=input_tokens,
        output_tokens=output_tokens,
        latency_ms=max(0, latency_ms),
        cost_usd=Decimal(str(round(cost_usd, 6))),
        cost_source=cost_source,
        status=status,
        http_status=http_status,
        error_category=error_category,
        error_message=error_message,
        fallback_used=fallback_used,
        fallback_from=fallback_from,
        fallback_to=fallback_to,
        stream=stream,
        mode=mode,
        client=client,
        created_at=created_at or utcnow(),
    )
    try:
        session.add(log)
        if api_key_id:
            await session.execute(
                update(ApiKey).where(ApiKey.id == api_key_id).values(last_used_at=utcnow())
            )
        await session.commit()
    except Exception:  # logging must not break a successful model response
        await session.rollback()
        logger.exception("Failed to persist request log", extra={"request_id": request_id})
        return

    record_request_metrics(
        model=requested_model,
        provider=provider,
        team_id=team_id,
        status=status,
        mode=mode,
        fallback=fallback_used,
        latency_ms=latency_ms,
        input_tokens=input_tokens,
        output_tokens=output_tokens,
        cost_usd=cost_usd,
        stream=stream,
        error_category=error_category,
        fallback_from=fallback_from,
        fallback_to=fallback_to,
    )


def estimate_tokens(text: str) -> int:
    """Rough character-based estimate used only for clearly-labelled demo replies."""
    return max(1, math.ceil(len(text) / 4))


def demo_content(
    spec: ModelSpec, request_id: str, fallback_used: bool, fallback_to: str | None
) -> str:
    route = f"{spec.alias} → {fallback_to} (simulated fallback)" if fallback_used else spec.alias
    return (
        "ModelGate demo mode — no Gemini request was made.\n\n"
        "This response is generated locally so the product can be explored without a "
        "provider credential. Authentication, shared request limits, budget checks, "
        "routing metadata and request logging all ran for real.\n\n"
        f"Route: {route}\n"
        f"Request ID: {request_id}\n\n"
        "Add GEMINI_API_KEY on the backend and restart in live mode to receive a real "
        "Gemini completion through the model service."
    )


def log_timestamp() -> str:
    return iso_utc(utcnow()) or ""
