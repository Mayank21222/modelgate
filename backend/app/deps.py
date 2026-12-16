from __future__ import annotations

from collections.abc import AsyncGenerator
from dataclasses import dataclass

from fastapi import Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .config import Settings
from .litellm_client import GatewayError, LiteLLMClient
from .models import ApiKey, Team
from .rate_limit import TokenBucketLimiter
from .security import decode_admin_token, hash_api_key

bearer = HTTPBearer(auto_error=False)


def get_settings(request: Request) -> Settings:
    return request.app.state.settings


async def get_session(request: Request) -> AsyncGenerator[AsyncSession, None]:
    async with request.app.state.sessionmaker() as session:
        yield session


def get_limiter(request: Request) -> TokenBucketLimiter:
    return request.app.state.limiter


def get_litellm(request: Request) -> LiteLLMClient:
    return request.app.state.litellm


@dataclass
class AuthContext:
    team: Team
    api_key: ApiKey
    key_prefix: str


async def get_auth_context(
    request: Request,
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer),
    session: AsyncSession = Depends(get_session),
) -> AuthContext:
    if credentials is None or not credentials.credentials.strip():
        raise GatewayError(
            status_code=401,
            category="authentication_error",
            code="missing_api_key",
            message="Missing gateway API key. Send Authorization: Bearer sk-mg-...",
        )
    raw = credentials.credentials.strip()
    key_hash = hash_api_key(raw)
    api_key = await session.scalar(select(ApiKey).where(ApiKey.key_hash == key_hash))
    if api_key is None:
        raise GatewayError(
            status_code=401,
            category="authentication_error",
            code="invalid_api_key",
            message="Invalid gateway API key.",
        )
    if api_key.revoked_at is not None:
        raise GatewayError(
            status_code=401,
            category="authentication_error",
            code="revoked_api_key",
            message="This gateway API key has been revoked.",
        )
    team = await session.get(Team, api_key.team_id)
    if team is None or not team.active:
        raise GatewayError(
            status_code=403,
            category="forbidden",
            code="team_inactive",
            message="This team is inactive. Contact the gateway administrator.",
        )
    return AuthContext(team=team, api_key=api_key, key_prefix=api_key.key_prefix)


DASHBOARD_SCOPES = {"admin", "viewer"}


def _decode_dashboard_token(
    request: Request,
    credentials: HTTPAuthorizationCredentials | None,
) -> dict:
    if credentials is None:
        raise HTTPException(
            status_code=401,
            detail="Administrator sign-in required.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    try:
        payload = decode_admin_token(credentials.credentials, get_settings(request))
    except Exception as exc:  # jwt exceptions are intentionally collapsed
        raise HTTPException(
            status_code=401,
            detail="Administrator session is invalid or expired.",
            headers={"WWW-Authenticate": "Bearer"},
        ) from exc
    scope = payload.get("scope")
    if payload.get("sub") != scope or scope not in DASHBOARD_SCOPES:
        raise HTTPException(status_code=403, detail="Not a valid dashboard session.")
    return payload


async def require_dashboard(
    request: Request,
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer),
) -> dict:
    """Allow read-only viewer sessions and administrator sessions."""
    return _decode_dashboard_token(request, credentials)


async def require_admin(
    request: Request,
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer),
) -> dict:
    payload = _decode_dashboard_token(request, credentials)
    if payload.get("scope") != "admin":
        raise HTTPException(
            status_code=403,
            detail="Administrator role required for this action.",
        )
    return payload


def client_ip(request: Request) -> str:
    """Return a client address without trusting arbitrary request headers.

    Cloudflare overwrites ``CF-Connecting-IP`` at its edge, so it is preferred
    when present. Direct clients use the socket peer address. The left-most
    ``X-Forwarded-For`` value is never trusted because any caller can forge it.
    """
    cf_ip = (request.headers.get("cf-connecting-ip") or "").strip()
    if cf_ip:
        return cf_ip[:64]
    peer = request.client.host if request.client else "unknown"
    return peer[:64]


def team_allowed_models(team: Team, registry: dict) -> list[str]:
    allowed = list(team.allowed_models or [])
    if allowed:
        return [alias for alias in allowed if alias in registry]
    return [alias for alias, spec in registry.items() if not spec.is_simulation]
