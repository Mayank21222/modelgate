from __future__ import annotations

import logging
from datetime import UTC, datetime, timedelta
from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from redis.exceptions import RedisError
from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from ..analytics import team_usage_rows
from ..budgets import retention_cutoff
from ..config import Settings
from ..deps import client_ip, get_session, require_admin, require_dashboard
from ..model_registry import ModelSpec
from ..models import ApiKey, AuditLog, LoginAttempt, RequestLog, Team, utcnow
from ..schemas import (
    AdminLoginRequest,
    ApiKeyCreateRequest,
    TeamCreateRequest,
    TeamUpdateRequest,
    iso_utc,
)
from ..security import (
    constant_time_equals,
    create_admin_token,
    generate_api_key,
)

router = APIRouter(tags=["admin"])
logger = logging.getLogger(__name__)

MAX_LOGIN_ATTEMPTS = 10
LOGIN_WINDOW_SECONDS = 900
LOGIN_ATTEMPT_LUA = """
local count = redis.call('INCR', KEYS[1])
if count == 1 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
end
local ttl = redis.call('TTL', KEYS[1])
if ttl < 0 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {count, ttl}
"""
NON_NULL_TEAM_FIELDS = {"name", "monthly_budget_usd", "rpm_limit", "burst_limit", "active"}


async def _audit(
    session: AsyncSession,
    *,
    actor: str,
    action: str,
    target_type: str,
    target_id: str | None,
    detail: dict | None = None,
) -> None:
    session.add(
        AuditLog(
            actor=actor,
            action=action,
            target_type=target_type,
            target_id=target_id,
            detail=detail or {},
        )
    )


def _validate_models(request: Request, aliases: list[str] | None) -> list[str]:
    registry: dict[str, ModelSpec] = request.app.state.registry
    if aliases is None:
        return []
    invalid = [alias for alias in aliases if alias not in registry]
    if invalid:
        raise HTTPException(
            status_code=422,
            detail=f"Unknown model aliases: {', '.join(invalid)}",
        )
    return list(dict.fromkeys(aliases))


@router.post("/api/admin/login")
async def admin_login(
    payload: AdminLoginRequest,
    request: Request,
    session: AsyncSession = Depends(get_session),
):
    settings: Settings = request.app.state.settings
    redis = request.app.state.redis
    ip = client_ip(request)
    ip_throttle_key = f"modelgate:admin-login:ip:{ip}"
    global_throttle_key = "modelgate:admin-login:global"
    try:
        # The global bucket cannot be bypassed by rotating a forwarded header
        # or connecting from another IP. The per-IP bucket adds local backoff.
        attempts, ttl = await redis.eval(
            LOGIN_ATTEMPT_LUA, 1, global_throttle_key, LOGIN_WINDOW_SECONDS
        )
        ip_attempts, ip_ttl = await redis.eval(
            LOGIN_ATTEMPT_LUA, 1, ip_throttle_key, LOGIN_WINDOW_SECONDS
        )
        if int(attempts) > MAX_LOGIN_ATTEMPTS or int(ip_attempts) > MAX_LOGIN_ATTEMPTS:
            retry_after = max(1, int(max(ttl, ip_ttl)))
            raise HTTPException(
                status_code=429,
                detail="Too many sign-in attempts. Try again later.",
                headers={"Retry-After": str(retry_after)},
            )
    except RedisError as exc:
        raise HTTPException(
            status_code=503, detail="Sign-in temporarily unavailable (Redis down)."
        ) from exc

    scope: str | None = None
    if constant_time_equals(payload.password, settings.admin_password.get_secret_value()):
        scope = "admin"
    elif settings.viewer_configured and constant_time_equals(
        payload.password, settings.viewer_password.get_secret_value()
    ):
        scope = "viewer"
    success = scope is not None
    session.add(LoginAttempt(ip=ip, success=success, scope=scope))
    await session.commit()

    if not success:
        logger.warning("Dashboard sign-in failed", extra={"ip": ip})
        raise HTTPException(status_code=401, detail="Incorrect sign-in password.")

    try:
        await redis.delete(global_throttle_key, ip_throttle_key)
    except RedisError:
        pass
    token, expires = create_admin_token(settings, subject=scope, scope=scope)
    async with request.app.state.sessionmaker() as audit_session:
        await _audit(
            audit_session,
            actor=scope,
            action="admin.login" if scope == "admin" else "viewer.login",
            target_type="session",
            target_id=None,
            detail={"ip": ip, "scope": scope},
        )
        await audit_session.commit()
    logger.info("Dashboard signed in", extra={"ip": ip, "scope": scope})
    return {
        "access_token": token,
        "token_type": "bearer",
        "expires_at": iso_utc(expires),
        "scope": scope,
    }


@router.get("/api/admin/session")
async def admin_session(principal: dict = Depends(require_dashboard)):
    return {
        "authenticated": True,
        "scope": principal["scope"],
        "expires_at": iso_utc(datetime.now(UTC) + timedelta(hours=12)),
    }


@router.post("/api/teams", status_code=201)
async def create_team(
    payload: TeamCreateRequest,
    request: Request,
    session: AsyncSession = Depends(get_session),
    principal: dict = Depends(require_admin),
):
    existing = await session.scalar(select(Team).where(Team.slug == payload.slug))
    if existing:
        raise HTTPException(status_code=409, detail="A team with that slug already exists.")
    allowed = _validate_models(request, payload.allowed_models)
    team = Team(
        name=payload.name,
        slug=payload.slug,
        description=payload.description,
        monthly_budget_usd=Decimal(str(payload.monthly_budget_usd)),
        rpm_limit=payload.rpm_limit,
        burst_limit=payload.burst_limit,
        daily_request_limit=payload.daily_request_limit,
        daily_token_limit=payload.daily_token_limit,
        max_output_tokens=payload.max_output_tokens,
        allowed_models=allowed,
        is_demo=payload.is_demo,
    )
    session.add(team)
    await session.flush()
    await _audit(
        session,
        actor="admin",
        action="team.create",
        target_type="team",
        target_id=team.id,
        detail={"slug": payload.slug, "budget": payload.monthly_budget_usd},
    )
    try:
        await session.commit()
    except IntegrityError as exc:
        await session.rollback()
        raise HTTPException(
            status_code=409, detail="A team with that slug already exists."
        ) from exc
    await session.refresh(team)
    return (await team_usage_rows(session, [team]))[0]


@router.patch("/api/teams/{team_id}")
async def update_team(
    team_id: str,
    payload: TeamUpdateRequest,
    request: Request,
    session: AsyncSession = Depends(get_session),
    principal: dict = Depends(require_admin),
):
    team = await session.get(Team, team_id)
    if team is None:
        raise HTTPException(status_code=404, detail="Team not found.")
    updates = payload.model_dump(exclude_unset=True)
    for field in NON_NULL_TEAM_FIELDS & updates.keys():
        if updates[field] is None:
            raise HTTPException(status_code=422, detail=f"Field '{field}' cannot be null.")
    if "allowed_models" in updates:
        updates["allowed_models"] = _validate_models(request, updates["allowed_models"])
    if "monthly_budget_usd" in updates and updates["monthly_budget_usd"] is not None:
        updates["monthly_budget_usd"] = Decimal(str(updates["monthly_budget_usd"]))
    for key, value in updates.items():
        setattr(team, key, value)
    await _audit(
        session,
        actor="admin",
        action="team.update",
        target_type="team",
        target_id=team.id,
        detail={"fields": sorted(updates.keys())},
    )
    await session.commit()
    await session.refresh(team)
    return (await team_usage_rows(session, [team]))[0]


@router.post("/api/teams/{team_id}/keys", status_code=201)
async def create_key(
    team_id: str,
    payload: ApiKeyCreateRequest,
    request: Request,
    session: AsyncSession = Depends(get_session),
    principal: dict = Depends(require_admin),
):
    team = await session.get(Team, team_id)
    if team is None:
        raise HTTPException(status_code=404, detail="Team not found.")
    if not team.active:
        raise HTTPException(status_code=400, detail="Cannot create a key for an inactive team.")
    raw, prefix, digest = generate_api_key()
    key = ApiKey(
        team_id=team.id,
        name=payload.name,
        key_prefix=prefix,
        key_hash=digest,
        created_by="admin",
    )
    session.add(key)
    await session.flush()
    await _audit(
        session,
        actor="admin",
        action="key.create",
        target_type="api_key",
        target_id=key.id,
        detail={"team_id": team.id, "prefix": prefix},
    )
    await session.commit()
    await session.refresh(key)
    logger.info("Created API key", extra={"team_slug": team.slug, "key_prefix": prefix})
    return {
        "id": key.id,
        "team_id": team.id,
        "name": key.name,
        "key": raw,
        "prefix": prefix,
        "created_at": iso_utc(key.created_at),
        "warning": "This is the only time the full key is shown. Store it securely.",
    }


@router.post("/api/keys/{key_id}/revoke")
async def revoke_key(
    key_id: str,
    session: AsyncSession = Depends(get_session),
    principal: dict = Depends(require_admin),
):
    key = await session.get(ApiKey, key_id)
    if key is None:
        raise HTTPException(status_code=404, detail="API key not found.")
    if key.revoked_at is not None:
        return {"revoked": True, "id": key.id, "already_revoked": True}
    team = await session.get(Team, key.team_id)
    if team and team.is_demo:
        active_count = int(
            await session.scalar(
                select(func.count(ApiKey.id)).where(
                    ApiKey.team_id == team.id, ApiKey.revoked_at.is_(None)
                )
            )
            or 0
        )
        if active_count <= 1:
            raise HTTPException(
                status_code=400,
                detail="The demo team needs at least one active key for the public playground.",
            )
    key.revoked_at = utcnow()
    await _audit(
        session,
        actor="admin",
        action="key.revoke",
        target_type="api_key",
        target_id=key.id,
        detail={"team_id": key.team_id, "prefix": key.key_prefix},
    )
    await session.commit()
    return {"revoked": True, "id": key.id, "prefix": key.key_prefix}


@router.get("/api/audit")
async def list_audit(
    session: AsyncSession = Depends(get_session),
    principal: dict = Depends(require_admin),
    limit: int = Query(default=50, ge=1, le=200),
):
    rows = (
        await session.execute(select(AuditLog).order_by(AuditLog.created_at.desc()).limit(limit))
    ).scalars()
    return {
        "data": [
            {
                "id": row.id,
                "actor": row.actor,
                "action": row.action,
                "target_type": row.target_type,
                "target_id": row.target_id,
                "detail": row.detail,
                "created_at": iso_utc(row.created_at),
            }
            for row in rows
        ]
    }


@router.post("/api/admin/prune-logs")
async def prune_logs(
    request: Request,
    session: AsyncSession = Depends(get_session),
    principal: dict = Depends(require_admin),
):
    settings: Settings = request.app.state.settings
    cutoff = retention_cutoff(settings.log_retention_days)
    result = await session.execute(delete(RequestLog).where(RequestLog.created_at < cutoff))
    await _audit(
        session,
        actor="admin",
        action="logs.prune",
        target_type="request_logs",
        target_id=None,
        detail={"cutoff": iso_utc(cutoff), "deleted": result.rowcount or 0},
    )
    await session.commit()
    return {
        "deleted": result.rowcount or 0,
        "cutoff": iso_utc(cutoff),
        "retention_days": settings.log_retention_days,
    }
