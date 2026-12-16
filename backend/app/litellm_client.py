"""Thin async client for the LiteLLM proxy.

FastAPI owns tenant authentication, Redis limits, budgets and logging. LiteLLM
owns the OpenAI-compatible provider call, retries, fallbacks, cooldowns and
provider error normalization. Keeping this client thin avoids reimplementing
the gateway engine.
"""

from __future__ import annotations

import json
import logging
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import Any

import httpx
from opentelemetry import trace
from opentelemetry.trace import Status, StatusCode

from .security import redact_secrets

logger = logging.getLogger(__name__)


@dataclass
class GatewayError(Exception):
    status_code: int
    category: str
    code: str
    message: str
    retry_after: int | None = None
    upstream_status: int | None = None

    def __str__(self) -> str:  # pragma: no cover - trivial
        return self.message


@dataclass
class UpstreamMeta:
    requested_model: str
    served_model: str | None
    model_group: str | None
    provider: str | None
    fallback_used: bool
    fallback_count: int
    fallback_reason: str | None
    response_cost_usd: float | None
    litellm_model_id: str | None
    litellm_call_id: str | None


def _as_float(value: str | None) -> float | None:
    if value is None or value == "":
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _as_int(value: str | None) -> int:
    if value is None or value == "":
        return 0
    try:
        return int(float(value))
    except (TypeError, ValueError):
        return 0


def parse_retry_after(value: str | None) -> int | None:
    """Parse an HTTP ``Retry-After`` value expressed in seconds.

    LiteLLM and Gemini return a numeric value in practice. HTTP-date values are
    ignored rather than guessed; the caller still gets a normal 429 envelope.
    """
    if value is None or value == "":
        return None
    try:
        seconds = int(float(value))
    except (TypeError, ValueError):
        return None
    return max(0, seconds)


def provider_from_deployment(deployment: str | None) -> str | None:
    if not deployment:
        return None
    return deployment.split("/", 1)[0] if "/" in deployment else "unknown"


def parse_upstream_meta(
    headers: httpx.Headers, requested_model: str, deployment_hint: str | None = None
) -> UpstreamMeta:
    fallback_count = _as_int(headers.get("x-litellm-attempted-fallbacks"))
    served_deployment = headers.get("x-litellm-model-name") or deployment_hint
    return UpstreamMeta(
        requested_model=requested_model,
        served_model=served_deployment,
        model_group=headers.get("x-litellm-model-group"),
        provider=provider_from_deployment(served_deployment),
        fallback_used=fallback_count > 0,
        fallback_count=fallback_count,
        fallback_reason=headers.get("x-litellm-fallback-reason"),
        response_cost_usd=_as_float(headers.get("x-litellm-response-cost")),
        litellm_model_id=headers.get("x-litellm-model-id"),
        litellm_call_id=headers.get("x-litellm-call-id"),
    )


_ERROR_MAP: dict[int, tuple[str, str]] = {
    400: ("invalid_request", "invalid_request_error"),
    401: ("provider_auth", "upstream_auth_error"),
    402: ("budget_exceeded", "budget_exceeded"),
    403: ("forbidden", "upstream_forbidden"),
    404: ("model_not_found", "model_not_found"),
    408: ("timeout", "upstream_timeout"),
    429: ("provider_rate_limited", "provider_rate_limited"),
    500: ("provider_error", "provider_error"),
    502: ("provider_error", "provider_error"),
    503: ("provider_unavailable", "provider_unavailable"),
    504: ("timeout", "upstream_timeout"),
}


def normalize_upstream_error(
    status_code: int,
    body: bytes | dict | None,
    request_id: str | None = None,
    retry_after: int | None = None,
) -> GatewayError:
    payload: dict[str, Any] = {}
    if isinstance(body, bytes):
        try:
            payload = json.loads(body.decode("utf-8", errors="replace"))
        except (ValueError, UnicodeDecodeError):
            payload = {}
    elif isinstance(body, dict):
        payload = body

    error_obj = payload.get("error") if isinstance(payload, dict) else None
    if isinstance(error_obj, str):
        upstream_message = error_obj
    elif isinstance(error_obj, dict):
        upstream_message = str(error_obj.get("message") or error_obj.get("code") or "")
    else:
        upstream_message = str(payload.get("detail") or payload.get("message") or "")

    category, code = _ERROR_MAP.get(
        status_code,
        ("provider_error" if status_code >= 500 else "invalid_request", "gateway_error"),
    )
    lowered = upstream_message.lower()
    if any(token in lowered for token in ("model not found", "does not exist", "invalid model")):
        if 400 <= status_code < 500:
            category, code = "model_not_found", "model_not_found"

    public_status = status_code
    if status_code == 401 or status_code == 403:
        public_status = 502
        upstream_message = "The model service rejected its configured credentials."
    elif status_code == 404:
        public_status = 400
    elif status_code >= 500:
        public_status = 502 if status_code != 504 else 504
    elif status_code == 400:
        public_status = 400

    message = redact_secrets(upstream_message) or "The model provider returned an error."
    if request_id:
        message = f"{message} (gateway request {request_id})"
    return GatewayError(
        status_code=public_status,
        category=category,
        code=code,
        message=message,
        retry_after=retry_after if status_code == 429 else None,
        upstream_status=status_code,
    )


class LiteLLMClient:
    def __init__(self, base_url: str, master_key: str, timeout_seconds: float = 45.0):
        self.base_url = base_url.rstrip("/")
        self._client = httpx.AsyncClient(
            base_url=self.base_url,
            timeout=httpx.Timeout(timeout_seconds, connect=5.0),
            headers={"Authorization": f"Bearer {master_key}"},
        )
        self._short = httpx.AsyncClient(base_url=self.base_url, timeout=4.0)

    async def close(self) -> None:
        await self._client.aclose()
        await self._short.aclose()

    def _headers(self, request_id: str) -> dict[str, str]:
        return {
            "X-Request-ID": request_id,
            "X-ModelGate-Request-ID": request_id,
            "Content-Type": "application/json",
        }

    async def chat_completion(self, payload: dict, request_id: str) -> tuple[dict, httpx.Headers]:
        tracer = trace.get_tracer("modelgate.litellm")
        with tracer.start_as_current_span("litellm.chat_completion") as span:
            span.set_attribute("llm.request.model", str(payload.get("model", "")))
            span.set_attribute("modelgate.request_id", request_id)
            try:
                response = await self._client.post(
                    "/v1/chat/completions",
                    json=payload,
                    headers=self._headers(request_id),
                )
            except httpx.TimeoutException as exc:
                span.set_status(Status(StatusCode.ERROR, "timeout"))
                raise GatewayError(
                    status_code=504,
                    category="timeout",
                    code="upstream_timeout",
                    message="The model gateway timed out. Try again or use a smaller request.",
                ) from exc
            except httpx.HTTPError as exc:
                span.set_status(Status(StatusCode.ERROR, "unavailable"))
                raise GatewayError(
                    status_code=502,
                    category="upstream_unavailable",
                    code="gateway_unavailable",
                    message=("The model service is unreachable. Check the backend service health."),
                ) from exc

            span.set_attribute("http.response.status_code", response.status_code)
            if response.status_code >= 400:
                error = normalize_upstream_error(
                    response.status_code,
                    response.content,
                    request_id,
                    retry_after=parse_retry_after(response.headers.get("retry-after")),
                )
                span.set_attribute("modelgate.error.category", error.category)
                span.set_status(Status(StatusCode.ERROR, error.category))
                raise error

            try:
                data = response.json()
            except ValueError as exc:
                span.set_status(Status(StatusCode.ERROR, "invalid_json"))
                raise GatewayError(
                    status_code=502,
                    category="invalid_upstream_response",
                    code="invalid_upstream_response",
                    message="The model service returned an unexpected reply.",
                ) from exc
            span.set_attribute(
                "llm.usage.input_tokens", int(data.get("usage", {}).get("prompt_tokens") or 0)
            )
            span.set_attribute(
                "llm.usage.output_tokens", int(data.get("usage", {}).get("completion_tokens") or 0)
            )
            return data, response.headers

    @asynccontextmanager
    async def stream_chat_completion(self, payload: dict, request_id: str):
        """Deprecated helper retained for tests; use open_stream in the API."""
        response = await self.open_stream(payload, request_id)
        try:
            yield response
        finally:
            await response.aclose()

    async def open_stream(self, payload: dict, request_id: str) -> httpx.Response:
        """Open a streaming upstream response. Caller must close the response."""
        tracer = trace.get_tracer("modelgate.litellm")
        span = tracer.start_span("litellm.chat_completion.stream")
        span.set_attribute("llm.request.model", str(payload.get("model", "")))
        span.set_attribute("modelgate.request_id", request_id)
        request = self._client.build_request(
            "POST",
            "/v1/chat/completions",
            json=payload,
            headers=self._headers(request_id),
        )
        try:
            response = await self._client.send(request, stream=True)
        except httpx.TimeoutException as exc:
            span.set_status(Status(StatusCode.ERROR, "timeout"))
            span.end()
            raise GatewayError(
                status_code=504,
                category="timeout",
                code="upstream_timeout",
                message="The model gateway timed out before the stream started.",
            ) from exc
        except httpx.HTTPError as exc:
            span.set_status(Status(StatusCode.ERROR, "unavailable"))
            span.end()
            raise GatewayError(
                status_code=502,
                category="upstream_unavailable",
                code="gateway_unavailable",
                message="The model service is unreachable.",
            ) from exc

        span.set_attribute("http.response.status_code", response.status_code)
        if response.status_code >= 400:
            body = await response.aread()
            retry_after = parse_retry_after(response.headers.get("retry-after"))
            await response.aclose()
            error = normalize_upstream_error(
                response.status_code, body, request_id, retry_after=retry_after
            )
            span.set_status(Status(StatusCode.ERROR, error.category))
            span.end()
            raise error
        span.end()
        return response

    async def health(self) -> dict:
        try:
            response = await self._short.get("/health/liveliness")
            body = response.text[:200]
            return {
                "reachable": response.status_code < 500,
                "status_code": response.status_code,
                "detail": body,
            }
        except httpx.HTTPError:
            return {"reachable": False, "status_code": None, "detail": "unreachable"}
