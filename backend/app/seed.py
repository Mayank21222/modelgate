"""Idempotent seeding.

Only teams and a demo key are seeded. No synthetic request logs, spend or
latency data are created: the dashboard must not present fabricated usage.
"""

from __future__ import annotations

import logging
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from .config import Settings
from .model_registry import ModelSpec
from .models import ApiKey, Team, utcnow
from .security import hash_api_key

logger = logging.getLogger(__name__)


async def _ensure_team(
    session: AsyncSession,
    *,
    name: str,
    slug: str,
    description: str,
    budget: float,
    rpm: int,
    burst: int,
    allowed_models: list[str],
    is_demo: bool,
    daily_requests: int | None = None,
    daily_tokens: int | None = None,
    max_output_tokens: int | None = None,
) -> Team:
    team = await session.scalar(select(Team).where(Team.slug == slug))
    if team:
        return team
    team = Team(
        name=name,
        slug=slug,
        description=description,
        monthly_budget_usd=Decimal(str(budget)),
        rpm_limit=rpm,
        burst_limit=burst,
        allowed_models=allowed_models,
        is_demo=is_demo,
        daily_request_limit=daily_requests,
        daily_token_limit=daily_tokens,
        max_output_tokens=max_output_tokens,
    )
    session.add(team)
    await session.flush()
    logger.info("Seeded team", extra={"team_slug": slug})
    return team


async def seed_data(
    sessionmaker: async_sessionmaker[AsyncSession],
    settings: Settings,
    registry: dict[str, ModelSpec],
) -> None:
    if not settings.seed_demo_team:
        return
    async with sessionmaker() as session:
        demo_models = [
            alias
            for alias in ("modelgate-fast", "modelgate-fallback", "modelgate-sim-fail")
            if alias in registry
        ]
        all_models = [alias for alias, spec in registry.items() if not spec.is_simulation]
        demo = await _ensure_team(
            session,
            name="Demo Sandbox",
            slug="demo-sandbox",
            description="Restricted public tenant for the recruiter demo. Simulated when no key.",
            budget=settings.demo_budget_usd,
            rpm=settings.demo_rpm_limit,
            burst=settings.demo_burst_limit,
            allowed_models=demo_models,
            is_demo=True,
            daily_requests=settings.demo_daily_requests,
            daily_tokens=settings.demo_daily_tokens,
            max_output_tokens=settings.demo_max_output_tokens,
        )
        await _ensure_team(
            session,
            name="Engineering",
            slug="engineering",
            description="Application engineering tenant (create keys from the dashboard).",
            budget=25.0,
            rpm=60,
            burst=10,
            allowed_models=all_models,
            is_demo=False,
        )
        await _ensure_team(
            session,
            name="Research",
            slug="research",
            description="Evaluation tenant for model comparisons.",
            budget=50.0,
            rpm=30,
            burst=6,
            allowed_models=all_models,
            is_demo=False,
        )

        raw_demo_key = settings.demo_team_key.get_secret_value()
        key_hash = hash_api_key(raw_demo_key)
        existing = await session.scalar(select(ApiKey).where(ApiKey.key_hash == key_hash))
        if existing is None:
            # Use the configured demo key verbatim so the frontend server can
            # authenticate; it is server-side only and heavily limited.
            session.add(
                ApiKey(
                    team_id=demo.id,
                    name="Public demo key",
                    key_prefix=raw_demo_key[:14],
                    key_hash=key_hash,
                    created_by="system",
                )
            )
            logger.info(
                "Seeded demo key",
                extra={"team_slug": demo.slug, "key_prefix": raw_demo_key[:7] + "…"},
            )
        # A rotated DEMO_TEAM_KEY must invalidate the previous public demo key.
        stale_keys = (
            await session.execute(
                select(ApiKey).where(
                    ApiKey.team_id == demo.id,
                    ApiKey.name == "Public demo key",
                    ApiKey.key_hash != key_hash,
                    ApiKey.revoked_at.is_(None),
                )
            )
        ).scalars()
        for stale in stale_keys:
            stale.revoked_at = utcnow()
            logger.info(
                "Revoked stale public demo key",
                extra={"team_slug": demo.slug, "key_prefix": stale.key_prefix},
            )
        await session.commit()
