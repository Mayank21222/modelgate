from __future__ import annotations

import logging
from datetime import UTC, datetime

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import JSONResponse
from redis.exceptions import RedisError
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from ..analytics import (
    RANGE_SECONDS,
    breakdown,
    count_logs,
    load_logs,
    log_to_dict,
    overview,
    resolve_range,
    routing_status,
    summarize,
    team_usage_rows,
    timeseries,
)
from ..deps import get_session, require_dashboard
from ..litellm_client import LiteLLMClient
from ..model_registry import ModelSpec, registry_to_public
from ..models import Team
from ..schemas import iso_utc

router = APIRouter(tags=["public"])
logger = logging.getLogger(__name__)

BUCKET_FOR_RANGE = {"1h": 300, "24h": 3600, "7d": 86_400, "30d": 86_400}


@router.get("/api/overview")
async def get_overview(
    request: Request,
    session: AsyncSession = Depends(get_session),
    principal: dict = Depends(require_dashboard),
):
    registry: dict[str, ModelSpec] = request.app.state.registry
    data = await overview(session, registry)
    data["mode"] = request.app.state.settings.effective_mode
    data["retention_days"] = request.app.state.settings.log_retention_days
    return data


@router.get("/api/analytics/timeseries")
async def get_timeseries(
    request: Request,
    session: AsyncSession = Depends(get_session),
    principal: dict = Depends(require_dashboard),
    time_range: str = Query(default="24h", alias="range", pattern="^(1h|24h|7d|30d)$"),
):
    label, start, end = resolve_range(time_range)
    logs = await load_logs(session, start=start, end=end)
    return {
        "range": label,
        "summary": summarize(logs),
        "series": timeseries(logs, start, end, BUCKET_FOR_RANGE[label]),
    }


@router.get("/api/analytics/breakdown")
async def get_breakdown(
    session: AsyncSession = Depends(get_session),
    principal: dict = Depends(require_dashboard),
    time_range: str = Query(default="7d", alias="range", pattern="^(1h|24h|7d|30d)$"),
):
    label, start, end = resolve_range(time_range)
    logs = await load_logs(session, start=start, end=end)
    return {"range": label, "summary": summarize(logs), **breakdown(logs)}


@router.get("/api/logs")
async def get_logs(
    request: Request,
    session: AsyncSession = Depends(get_session),
    principal: dict = Depends(require_dashboard),
    time_range: str = Query(default="24h", alias="range", pattern="^(1h|24h|7d|30d)$"),
    team_id: str | None = None,
    model: str | None = None,
    status: str | None = Query(default=None, pattern="^(success|error)$"),
    fallback: bool | None = None,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
):
    label, start, end = resolve_range(time_range)
    logs = await load_logs(
        session,
        start=start,
        end=end,
        team_id=team_id,
        model=model,
        status=status,
        fallback=fallback,
        limit=limit,
        offset=offset,
    )
    total = await count_logs(
        session,
        start=start,
        team_id=team_id,
        model=model,
        status=status,
        fallback=fallback,
    )
    return {
        "range": label,
        "data": [log_to_dict(log) for log in logs],
        "pagination": {"limit": limit, "offset": offset, "total": total},
        "retention_days": request.app.state.settings.log_retention_days,
        "note": "Message text is not stored. Only request details are kept.",
    }


@router.get("/api/teams")
async def get_teams(
    session: AsyncSession = Depends(get_session),
    principal: dict = Depends(require_dashboard),
):
    teams = list(
        (await session.execute(select(Team).order_by(Team.created_at.asc()))).scalars().all()
    )
    return {
        "data": await team_usage_rows(session, teams),
        "note": "Only key prefixes are stored and returned. Full keys are shown once at creation.",
    }


@router.get("/api/models")
async def get_models(
    request: Request,
    session: AsyncSession = Depends(get_session),
    principal: dict = Depends(require_dashboard),
):
    settings = request.app.state.settings
    registry: dict[str, ModelSpec] = request.app.state.registry
    _, start, end = resolve_range("24h")
    logs = await load_logs(session, start=start, end=end)

    litellm: LiteLLMClient = request.app.state.litellm
    health = await litellm.health()
    return {
        "mode": settings.effective_mode,
        "gemini_configured": settings.gemini_configured,
        "litellm": {
            "reachable": health["reachable"],
            "status_code": health["status_code"],
        },
        "models": registry_to_public(registry, settings),
        "routing_status": routing_status(logs, registry),
        "routing_note": (
            "The primary and backup models both use Google Gemini through the model service. "
            "This demonstrates model-level fallback, not independent-provider redundancy."
        ),
        "simulation": {
            "model_alias": "modelgate-sim-fail",
            "description": (
                "Pick this model to send a request to a model that does not exist. The model "
                "service then switches to modelgate-fast. In demo mode the switch is simulated "
                "and labelled."
            ),
        },
        "retry_policy": {
            "num_retries": 1,
            "timeout_seconds": 30,
            "cooldown_seconds": 30,
            "allowed_fails": 2,
            "source": "LiteLLM router_settings",
        },
    }


@router.get("/api/settings")
async def get_public_settings(request: Request):
    settings = request.app.state.settings
    return {
        "app_name": settings.app_name,
        "mode": settings.effective_mode,
        "gemini_configured": settings.gemini_configured,
        "demo": {
            "active": settings.effective_mode == "demo",
            "notice": (
                "Demo mode generates clearly labelled local responses. No Gemini call is made."
                if settings.effective_mode == "demo"
                else "Live mode. Requests are sent to Google Gemini through the model service."
            ),
            "rpm_limit": settings.demo_rpm_limit,
            "burst_limit": settings.demo_burst_limit,
            "daily_requests": settings.demo_daily_requests,
            "daily_tokens": settings.demo_daily_tokens,
            "max_output_tokens": settings.demo_max_output_tokens,
        },
        "admin": {
            "protected": True,
            "login_endpoint": "/api/admin/login",
            "note": "Team, key and configuration mutations require an administrator session.",
        },
        "retention_days": settings.log_retention_days,
        "privacy": {
            "stores_prompts": False,
            "stores_completions": False,
            "stored_fields": [
                "request id",
                "trace id",
                "team",
                "model",
                "provider",
                "token counts",
                "wait time",
                "estimated cost",
                "status and backup-model details",
            ],
        },
        "cost_methodology": (
            "Cost is taken from the provider report when available, otherwise from a documented "
            "local price table, otherwise recorded as 0 with an unknown source. It is an estimate, "
            "not a provider invoice."
        ),
        "links": {
            "api_docs": settings.public_api_docs_url,
            "grafana": settings.public_grafana_url,
        },
        "time": iso_utc(datetime.now(UTC)),
    }


@router.get("/api/health")
async def get_health(
    request: Request,
    session: AsyncSession = Depends(get_session),
):
    settings = request.app.state.settings
    litellm: LiteLLMClient = request.app.state.litellm

    database_ok = True
    try:
        await session.execute(text("SELECT 1"))
    except Exception:
        database_ok = False

    redis_ok = True
    redis_detail = "connected"
    try:
        await request.app.state.redis.ping()
    except (RedisError, OSError):
        redis_ok = False
        redis_detail = "unavailable"

    litellm_health = await litellm.health()
    critical_ok = database_ok and redis_ok
    live_mode = settings.effective_mode == "live"
    overall_ok = critical_ok and (not live_mode or litellm_health["reachable"])
    return {
        "status": "ok" if overall_ok else "degraded",
        "service": settings.app_name,
        "environment": settings.environment,
        "mode": settings.effective_mode,
        "timestamp": iso_utc(datetime.now(UTC)),
        "checks": {
            "database": {"status": "ok" if database_ok else "down"},
            "redis": {"status": redis_detail},
            "litellm": {
                "status": "reachable" if litellm_health["reachable"] else "unreachable",
                "status_code": litellm_health["status_code"],
                "reachable": litellm_health["reachable"],
            },
            "gemini": {"status": "configured" if settings.gemini_configured else "not_configured"},
        },
        "observability": {
            "metrics": "/metrics" if settings.metrics_enabled else None,
            "traces": "OpenTelemetry OTLP" if settings.otel_enabled else None,
        },
    }


@router.get("/health")
async def liveness():
    return {"status": "ok"}


@router.get("/health/ready")
async def readiness(
    request: Request,
    session: AsyncSession = Depends(get_session),
):
    database_ok = True
    try:
        await session.execute(text("SELECT 1"))
    except Exception:
        database_ok = False
    redis_ok = True
    try:
        await request.app.state.redis.ping()
    except (RedisError, OSError):
        redis_ok = False
    ready = database_ok and redis_ok
    return JSONResponse(
        status_code=200 if ready else 503,
        content={
            "status": "ready" if ready else "not_ready",
            "database": "ok" if database_ok else "down",
            "redis": "ok" if redis_ok else "down",
            "mode": request.app.state.settings.effective_mode,
        },
    )


@router.get("/api/meta")
async def get_meta(request: Request):
    settings = request.app.state.settings
    return {
        "name": "ModelGate",
        "description": "Multi-tenant LLM gateway management layer over LiteLLM.",
        "mode": settings.effective_mode,
        "version": "0.1.0",
        "ranges": list(RANGE_SECONDS.keys()),
        "gateway_api": "/v1/chat/completions",
        "auth": "Authorization: Bearer sk-mg-...",
    }
