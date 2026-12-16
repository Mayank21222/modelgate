from __future__ import annotations

import asyncio
import logging
import time
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from opentelemetry.trace import Status, StatusCode
from sqlalchemy import delete

from .budgets import backfill_usage_counters, retention_cutoff
from .config import Settings, get_cached_settings
from .db import create_engine_and_sessionmaker, init_db
from .gateway_helpers import error_response, new_request_id
from .litellm_client import GatewayError, LiteLLMClient
from .logging_config import configure_logging, request_id_ctx, trace_id_ctx
from .model_registry import build_model_registry
from .models import RequestLog
from .observability import (
    current_trace_id,
    gateway_active_requests,
    get_tracer,
    metrics_payload,
    setup_tracing,
)
from .rate_limit import TokenBucketLimiter, create_redis
from .routers import admin, gateway, public
from .seed import seed_data

logger = logging.getLogger(__name__)


class GatewayActiveRequestsMiddleware:
    """Track in-flight gateway requests on every exit path, including streams."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or scope.get("path") != "/v1/chat/completions":
            await self.app(scope, receive, send)
            return
        gateway_active_requests.inc()
        released = False

        def release() -> None:
            nonlocal released
            if not released:
                released = True
                gateway_active_requests.dec()

        async def wrapped_send(message):
            if message["type"] == "http.response.body" and not message.get("more_body", False):
                try:
                    await send(message)
                finally:
                    release()
            else:
                await send(message)

        try:
            await self.app(scope, receive, wrapped_send)
        finally:
            release()


async def _retention_loop(app: FastAPI) -> None:
    settings: Settings = app.state.settings
    while True:
        try:
            await asyncio.sleep(6 * 3600)
            async with app.state.sessionmaker() as session:
                result = await session.execute(
                    delete(RequestLog).where(
                        RequestLog.created_at < retention_cutoff(settings.log_retention_days)
                    )
                )
                await session.commit()
                if result.rowcount:
                    logger.info("Pruned expired request logs", extra={"deleted": result.rowcount})
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.exception("Retention job failed")


def create_app(
    settings: Settings | None = None,
    *,
    redis_client=None,
    litellm_client: LiteLLMClient | None = None,
) -> FastAPI:
    settings = settings or get_cached_settings()
    configure_logging(settings.log_level)
    setup_tracing(settings)
    registry = build_model_registry(settings)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        warnings = settings.validate_for_startup()
        for warning in warnings:
            logger.warning("Configuration warning", extra={"warning": warning})

        engine, sessionmaker = create_engine_and_sessionmaker(settings.database_url)
        await init_db(engine)
        await seed_data(sessionmaker, settings, registry)
        await backfill_usage_counters(sessionmaker)

        redis = redis_client
        if redis is None:
            redis = await create_redis(settings.redis_url)
        try:
            await redis.ping()
            logger.info("Redis connection established")
        except Exception:
            logger.error("Redis is unreachable; gateway requests will fail closed")

        limiter = TokenBucketLimiter(redis)
        litellm = litellm_client or LiteLLMClient(
            settings.litellm_base_url,
            settings.litellm_master_key.get_secret_value(),
            settings.litellm_timeout_seconds,
        )

        app.state.settings = settings
        app.state.registry = registry
        app.state.engine = engine
        app.state.sessionmaker = sessionmaker
        app.state.redis = redis
        app.state.limiter = limiter
        app.state.litellm = litellm
        app.state.background_tasks = set()
        app.state._owns_redis = redis_client is None
        app.state._owns_litellm = litellm_client is None

        task = asyncio.create_task(_retention_loop(app))
        logger.info(
            "ModelGate API started",
            extra={
                "mode": settings.effective_mode,
                "gemini_configured": settings.gemini_configured,
                "environment": settings.environment,
            },
        )
        try:
            yield
        finally:
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass
            if app.state.background_tasks:
                await asyncio.gather(*list(app.state.background_tasks), return_exceptions=True)
            if app.state._owns_litellm:
                await app.state.litellm.close()
            if app.state._owns_redis:
                await app.state.redis.aclose()
            await engine.dispose()

    app = FastAPI(
        title="ModelGate API",
        version="0.1.0",
        description=(
            "Multi-tenant LLM gateway. Authentication, Redis rate limiting, budgets, "
            "request metadata and analytics are implemented here. LiteLLM provides the "
            "OpenAI-compatible provider call, retries, fallbacks and provider error "
            "normalization. Gemini is called only by the backend."
        ),
        lifespan=lifespan,
        contact={"name": "ModelGate"},
        license_info={"name": "No license file included"},
    )
    app.state.settings = settings
    app.state.registry = registry
    app.state.redis = redis_client
    app.state.litellm = litellm_client

    app.add_middleware(GatewayActiveRequestsMiddleware)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origin_list,
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
        expose_headers=[
            "X-Request-ID",
            "X-ModelGate-Request-Id",
            "X-ModelGate-Mode",
            "X-ModelGate-Model",
            "X-ModelGate-Served-Model",
            "X-ModelGate-Provider",
            "X-ModelGate-Fallback",
            "X-ModelGate-Fallback-To",
            "X-ModelGate-Team",
            "X-ModelGate-Cost-Usd",
            "X-ModelGate-Cost-Source",
            "X-ModelGate-Input-Tokens",
            "X-ModelGate-Output-Tokens",
            "X-ModelGate-Trace-Id",
            "X-Trace-Id",
            "X-RateLimit-Limit",
            "X-RateLimit-Remaining",
            "X-RateLimit-Reset",
            "X-RateLimit-Policy",
            "Retry-After",
        ],
    )

    @app.middleware("http")
    async def request_context(request: Request, call_next):
        request_id = new_request_id()
        request.state.request_id = request_id
        request.state.started_at = time.perf_counter()
        id_token = request_id_ctx.set(request_id)
        tracer = get_tracer()
        try:
            with tracer.start_as_current_span("http.request") as span:
                trace_id = current_trace_id()
                request.state.trace_id = trace_id
                trace_token = trace_id_ctx.set(trace_id)
                span.set_attribute("http.method", request.method)
                span.set_attribute("http.route", request.url.path)
                span.set_attribute("modelgate.request_id", request_id)
                if trace_id:
                    span.set_attribute("trace.id", trace_id)
                try:
                    response = await call_next(request)
                except Exception as exc:  # noqa: BLE001
                    span.record_exception(exc)
                    span.set_status(Status(StatusCode.ERROR, type(exc).__name__))
                    raise
                finally:
                    trace_id_ctx.reset(trace_token)
                span.set_attribute("http.status_code", response.status_code)
                if response.status_code >= 500:
                    span.set_status(Status(StatusCode.ERROR, "http_5xx"))
                response.headers["X-Request-ID"] = request_id
                response.headers["X-ModelGate-Request-Id"] = request_id
                if trace_id:
                    response.headers["X-Trace-Id"] = trace_id
                    response.headers["X-ModelGate-Trace-Id"] = trace_id
                return response
        finally:
            request_id_ctx.reset(id_token)

    @app.exception_handler(GatewayError)
    async def handle_gateway_error(request: Request, exc: GatewayError):
        request_id = getattr(request.state, "request_id", new_request_id())
        logger.warning(
            "Gateway error",
            extra={
                "request_id": request_id,
                "category": exc.category,
                "status_code": exc.status_code,
            },
        )
        return error_response(exc, request_id)

    @app.exception_handler(RequestValidationError)
    async def handle_validation_error(request: Request, exc: RequestValidationError):
        request_id = getattr(request.state, "request_id", new_request_id())
        first = exc.errors()[0] if exc.errors() else {}
        location = ".".join(str(part) for part in first.get("loc", []) if part != "body")
        message = first.get("msg", "Invalid request.")
        return JSONResponse(
            status_code=400,
            content={
                "error": {
                    "message": f"Invalid request{f' at {location}' if location else ''}: {message}",
                    "type": "invalid_request_error",
                    "code": "validation_error",
                    "param": location or None,
                },
                "request_id": request_id,
                "modelgate": {"category": "invalid_request"},
            },
            headers={"X-Request-ID": request_id, "X-ModelGate-Request-Id": request_id},
        )

    @app.exception_handler(Exception)
    async def handle_unhandled(request: Request, exc: Exception):
        request_id = getattr(request.state, "request_id", new_request_id())
        logger.exception("Unhandled server error", extra={"request_id": request_id})
        if request.url.path.startswith("/v1/"):
            return error_response(
                GatewayError(
                    status_code=500,
                    category="internal_error",
                    code="internal_error",
                    message="An unexpected gateway error occurred.",
                ),
                request_id,
            )
        return JSONResponse(
            status_code=500,
            content={"detail": "Internal server error.", "request_id": request_id},
        )

    app.include_router(gateway.router)
    app.include_router(admin.router)
    app.include_router(public.router)

    @app.get("/metrics", include_in_schema=False)
    async def metrics():
        if not settings.metrics_enabled:
            return JSONResponse(status_code=404, content={"detail": "Metrics disabled."})
        payload, content_type = metrics_payload()
        return Response(content=payload, headers={"Content-Type": content_type})

    @app.get("/", include_in_schema=False)
    async def root():
        return {
            "name": "ModelGate API",
            "mode": settings.effective_mode,
            "docs": "/docs",
            "health": "/api/health",
            "gateway": "/v1/chat/completions",
        }

    return app


app = create_app()
