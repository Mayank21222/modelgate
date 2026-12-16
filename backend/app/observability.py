"""OpenTelemetry traces and Prometheus metrics.

Traces are exported over OTLP/HTTP (collector -> Jaeger). Metrics are exposed
at /metrics for Prometheus. Labels use team IDs and model aliases, never prompt
content, keys, or email addresses.
"""

from __future__ import annotations

import logging

from opentelemetry import trace
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor
from opentelemetry.sdk.trace.sampling import ParentBased, TraceIdRatioBased
from prometheus_client import (
    CONTENT_TYPE_LATEST,
    Counter,
    Gauge,
    Histogram,
    generate_latest,
)

from .config import Settings

logger = logging.getLogger(__name__)

_tracing_initialized = False


def setup_tracing(settings: Settings) -> None:
    global _tracing_initialized
    if not settings.otel_enabled or _tracing_initialized:
        return
    resource = Resource.create(
        {
            "service.name": settings.otel_service_name,
            "deployment.environment": settings.environment,
            "service.version": "0.1.0",
        }
    )
    provider = TracerProvider(
        resource=resource,
        sampler=ParentBased(TraceIdRatioBased(settings.otel_traces_sampler_ratio)),
    )
    endpoint = (settings.otel_exporter_otlp_endpoint or "").strip()
    if endpoint:
        from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter

        traces_endpoint = endpoint.rstrip("/")
        if not traces_endpoint.endswith("/v1/traces"):
            traces_endpoint = f"{traces_endpoint}/v1/traces"
        provider.add_span_processor(BatchSpanProcessor(OTLPSpanExporter(endpoint=traces_endpoint)))
        logger.info(
            "OpenTelemetry OTLP exporter configured", extra={"otlp_endpoint": traces_endpoint}
        )
    trace.set_tracer_provider(provider)
    _tracing_initialized = True


def get_tracer():
    return trace.get_tracer("modelgate.gateway")


def current_trace_id() -> str | None:
    span = trace.get_current_span()
    context = span.get_span_context() if span else None
    if context is None or not context.is_valid:
        return None
    return format(context.trace_id, "032x")


# ---------------------------------------------------------------------------
# Prometheus
# ---------------------------------------------------------------------------
gateway_requests_total = Counter(
    "modelgate_gateway_requests_total",
    "Chat completion requests handled by the gateway.",
    ["model", "provider", "team", "status", "mode", "fallback"],
)
gateway_request_duration = Histogram(
    "modelgate_gateway_request_duration_seconds",
    "End-to-end gateway request latency.",
    ["model", "provider", "team", "stream"],
    buckets=(0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 20, 30, 60),
)
gateway_tokens_total = Counter(
    "modelgate_gateway_tokens_total",
    "Token usage by direction, model and team.",
    ["direction", "model", "provider", "team"],
)
gateway_errors_total = Counter(
    "modelgate_gateway_errors_total",
    "Gateway errors by normalized category.",
    ["category", "model", "provider"],
)
gateway_fallbacks_total = Counter(
    "modelgate_gateway_fallbacks_total",
    "Observed LiteLLM model fallbacks.",
    ["requested_model", "served_model"],
)
gateway_cost_usd_total = Counter(
    "modelgate_gateway_cost_usd_total",
    "Estimated provider cost in USD (LiteLLM cost map or local table).",
    ["team", "model", "provider"],
)
gateway_active_requests = Gauge(
    "modelgate_gateway_active_requests",
    "Requests currently in flight.",
)
gateway_rejections_total = Counter(
    "modelgate_gateway_rejections_total",
    "Requests rejected before reaching the provider.",
    ["reason"],
)


def record_request_metrics(
    *,
    model: str,
    provider: str | None,
    team_id: str,
    status: str,
    mode: str,
    fallback: bool,
    latency_ms: int,
    input_tokens: int,
    output_tokens: int,
    cost_usd: float,
    stream: bool,
    error_category: str | None = None,
    fallback_from: str | None = None,
    fallback_to: str | None = None,
) -> None:
    provider = provider or "unknown"
    gateway_requests_total.labels(
        model=model,
        provider=provider,
        team=team_id,
        status=status,
        mode=mode,
        fallback="true" if fallback else "false",
    ).inc()
    gateway_request_duration.labels(
        model=model, provider=provider, team=team_id, stream=str(stream).lower()
    ).observe(max(latency_ms, 0) / 1000.0)
    if input_tokens:
        gateway_tokens_total.labels(
            direction="input", model=model, provider=provider, team=team_id
        ).inc(input_tokens)
    if output_tokens:
        gateway_tokens_total.labels(
            direction="output", model=model, provider=provider, team=team_id
        ).inc(output_tokens)
    # Always touch the cost series so operators see an explicit zero for demo
    # traffic instead of a missing panel. The label set is never prompt data.
    gateway_cost_usd_total.labels(team=team_id, model=model, provider=provider).inc(cost_usd)
    if error_category:
        gateway_errors_total.labels(category=error_category, model=model, provider=provider).inc()
    if fallback and fallback_to:
        gateway_fallbacks_total.labels(
            requested_model=fallback_from or model, served_model=fallback_to
        ).inc()


def metrics_payload() -> tuple[bytes, str]:
    return generate_latest(), CONTENT_TYPE_LATEST
