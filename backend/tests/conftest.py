from __future__ import annotations

from decimal import Decimal

import fakeredis.aioredis
import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select

from app.budgets import day_start, month_start
from app.config import Settings
from app.main import create_app
from app.models import RequestLog, UsageCounter, utcnow

DEMO_KEY = "sk-mg-demo-test-key-0123456789abcdef"


def make_settings(tmp_path, **overrides) -> Settings:
    values = {
        "database_url": f"sqlite+aiosqlite:///{tmp_path}/modelgate-test.db",
        "gateway_mode": "demo",
        # Keep the suite independent of a developer's local .env, which may hold a
        # real provider key. Tests that need a configured key override this.
        "gemini_api_key": None,
        "redis_url": "redis://localhost:6379/15",
        "demo_team_key": DEMO_KEY,
        "demo_latency_ms": 0,
        "seed_demo_team": True,
        "otel_enabled": False,
        "metrics_enabled": True,
        "admin_password": "correct-horse-battery-staple",
        "viewer_password": "",
        "admin_jwt_secret": "test-jwt-secret-with-at-least-32-bytes",
        "litellm_base_url": "http://litellm.test",
        "litellm_master_key": "sk-litellm-test-master",
        "log_retention_days": 30,
    }
    values.update(overrides)
    return Settings(**values)


@pytest_asyncio.fixture
async def settings(tmp_path) -> Settings:
    return make_settings(tmp_path)


@pytest_asyncio.fixture
async def app(settings):
    redis = fakeredis.aioredis.FakeRedis(decode_responses=True)
    application = create_app(settings, redis_client=redis)
    async with application.router.lifespan_context(application):
        yield application
    await redis.aclose()


@pytest_asyncio.fixture
async def client(app):
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://testserver") as http:
        yield http


@pytest.fixture
def demo_headers():
    return {"Authorization": f"Bearer {DEMO_KEY}"}


@pytest_asyncio.fixture
async def admin_token(client):
    response = await client.post(
        "/api/admin/login", json={"password": "correct-horse-battery-staple"}
    )
    assert response.status_code == 200, response.text
    return response.json()["access_token"]


@pytest.fixture
def admin_headers(admin_token):
    return {"Authorization": f"Bearer {admin_token}"}


async def create_request_log(
    app,
    *,
    team_id: str,
    cost: float = 0.0,
    input_tokens: int = 10,
    output_tokens: int = 10,
    status: str = "success",
    model: str = "modelgate-fast",
):
    async with app.state.sessionmaker() as session:
        log = RequestLog(
            request_id=f"req_seed_{cost}_{input_tokens}_{output_tokens}",
            team_id=team_id,
            requested_model=model,
            served_model="gemini/gemini-2.5-flash",
            provider="google",
            input_tokens=input_tokens,
            output_tokens=output_tokens,
            latency_ms=42,
            cost_usd=Decimal(str(cost)),
            cost_source="litellm",
            status=status,
            http_status=200 if status == "success" else 500,
            error_category=None if status == "success" else "provider_error",
            error_message=None if status == "success" else "seeded error",
            fallback_used=False,
            stream=False,
            mode="live",
            client="test",
        )
        session.add(log)
        now = utcnow()
        month_row = await session.scalar(
            select(UsageCounter).where(
                UsageCounter.team_id == team_id,
                UsageCounter.window_type == "month",
                UsageCounter.window_start == month_start(now),
            )
        )
        if month_row is None:
            month_row = UsageCounter(
                team_id=team_id,
                window_type="month",
                window_start=month_start(now),
                spend_usd=Decimal("0"),
            )
            session.add(month_row)
        month_row.spend_usd = Decimal(str(month_row.spend_usd or 0)) + Decimal(str(cost))
        month_row.requests = int(month_row.requests or 0) + 1
        month_row.tokens = int(month_row.tokens or 0) + input_tokens + output_tokens
        day_row = await session.scalar(
            select(UsageCounter).where(
                UsageCounter.team_id == team_id,
                UsageCounter.window_type == "day",
                UsageCounter.window_start == day_start(now),
            )
        )
        if day_row is None:
            day_row = UsageCounter(
                team_id=team_id,
                window_type="day",
                window_start=day_start(now),
                spend_usd=Decimal("0"),
            )
            session.add(day_row)
        day_row.requests = int(day_row.requests or 0) + 1
        day_row.tokens = int(day_row.tokens or 0) + input_tokens + output_tokens
        await session.commit()
    return log


async def demo_team(app):
    from sqlalchemy import select

    from app.models import Team

    async with app.state.sessionmaker() as session:
        return await session.scalar(select(Team).where(Team.slug == "demo-sandbox"))
