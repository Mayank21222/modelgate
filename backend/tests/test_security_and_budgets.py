from __future__ import annotations

from datetime import timedelta
from decimal import Decimal

import pytest
from sqlalchemy import select, update

from app.budgets import (
    day_start,
    month_start,
    reserve_quota,
    retention_cutoff,
    settle_reservation,
)
from app.models import RequestLog, Team, UsageCounter, utcnow
from tests.conftest import DEMO_KEY, demo_team, make_settings


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "path",
    [
        "/api/overview",
        "/api/analytics/timeseries?range=24h",
        "/api/analytics/breakdown?range=7d",
        "/api/logs?range=24h",
        "/api/teams",
        "/api/models",
    ],
)
async def test_dashboard_read_endpoints_require_admin(client, path):
    response = await client.get(path)
    assert response.status_code == 401
    assert response.json()["detail"] == "Administrator sign-in required."


@pytest.mark.asyncio
async def test_login_throttle_survives_rotating_client_headers(client):
    for attempt in range(10):
        response = await client.post(
            "/api/admin/login",
            json={"password": f"wrong-{attempt}"},
            headers={
                "x-forwarded-for": f"203.0.113.{attempt}",
                "cf-connecting-ip": f"198.51.100.{attempt}",
            },
        )
        assert response.status_code == 401
    blocked = await client.post(
        "/api/admin/login",
        json={"password": "wrong-final"},
        headers={"x-forwarded-for": "203.0.113.250", "cf-connecting-ip": "198.51.100.250"},
    )
    assert blocked.status_code == 429
    assert int(blocked.headers["retry-after"]) >= 1


def test_startup_rejects_missing_public_and_placeholder_secrets(tmp_path):
    insecure = make_settings(
        tmp_path,
        admin_password="modelgate-admin",
        demo_team_key="sk-mg-demo-local-only-7f5c1c",
        admin_jwt_secret="local-jwt-secret-change-before-deploying-32b",
        litellm_master_key="sk-litellm-master-local",
    )
    with pytest.raises(RuntimeError) as excinfo:
        insecure.validate_for_startup()
    message = str(excinfo.value)
    assert "ADMIN_PASSWORD" in message
    assert "DEMO_TEAM_KEY" in message
    assert "ADMIN_JWT_SECRET" in message
    assert "LITELLM_MASTER_KEY" in message
    assert "modelgate-admin" not in message
    assert "sk-mg-demo-local-only" not in message

    missing = make_settings(
        tmp_path,
        admin_password="",
        admin_jwt_secret="",
        demo_team_key="",
        litellm_master_key="",
    )
    with pytest.raises(RuntimeError, match="ADMIN_PASSWORD is not set"):
        missing.validate_for_startup()


@pytest.mark.asyncio
async def test_retention_pruning_does_not_reset_month_spend(client, app, admin_headers):
    team = await demo_team(app)
    now = utcnow()
    async with app.state.sessionmaker() as session:
        session.add(
            RequestLog(
                request_id="req_old_prunable",
                team_id=team.id,
                requested_model="modelgate-fast",
                served_model="gemini/gemini-2.5-flash",
                provider="google",
                input_tokens=10,
                output_tokens=5,
                latency_ms=10,
                cost_usd=Decimal("0.400000"),
                cost_source="litellm",
                status="success",
                http_status=200,
                stream=False,
                mode="live",
                client="test",
                created_at=retention_cutoff(30, now) - timedelta(days=1),
            )
        )
        counter = await session.scalar(
            select(UsageCounter).where(
                UsageCounter.team_id == team.id,
                UsageCounter.window_type == "month",
                UsageCounter.window_start == month_start(now),
            )
        )
        if counter is None:
            counter = UsageCounter(
                team_id=team.id,
                window_type="month",
                window_start=month_start(now),
            )
            session.add(counter)
        counter.spend_usd = Decimal("0.400000")
        counter.requests = 1
        counter.tokens = 15
        await session.commit()

    pruned = await client.post("/api/admin/prune-logs", headers=admin_headers)
    assert pruned.status_code == 200
    assert pruned.json()["deleted"] >= 1

    teams = (await client.get("/api/teams", headers=admin_headers)).json()["data"]
    demo = next(row for row in teams if row["slug"] == "demo-sandbox")
    assert demo["budget"]["month_spend_usd"] == 0.4
    assert demo["usage"]["month_requests"] == 1


@pytest.mark.asyncio
async def test_rejected_requests_do_not_consume_daily_quota(client, app, demo_headers):
    team = await demo_team(app)
    async with app.state.sessionmaker() as session:
        await session.execute(
            update(Team)
            .where(Team.id == team.id)
            .values(daily_request_limit=1, burst_limit=5, rpm_limit=60)
        )
        await session.commit()

    first = await client.post(
        "/v1/chat/completions",
        headers=demo_headers,
        json={"model": "modelgate-fast", "messages": [{"role": "user", "content": "one"}]},
    )
    second = await client.post(
        "/v1/chat/completions",
        headers=demo_headers,
        json={"model": "modelgate-fast", "messages": [{"role": "user", "content": "two"}]},
    )
    assert first.status_code == 200
    assert second.status_code == 429
    assert second.json()["error"]["code"] == "daily_request_limit"

    async with app.state.sessionmaker() as session:
        day = await session.scalar(
            select(UsageCounter).where(
                UsageCounter.team_id == team.id,
                UsageCounter.window_type == "day",
                UsageCounter.window_start == day_start(),
            )
        )
    assert day is not None
    assert day.requests == 1


@pytest.mark.asyncio
async def test_rate_limit_rejections_do_not_consume_daily_quota(client, app, demo_headers):
    team = await demo_team(app)
    async with app.state.sessionmaker() as session:
        await session.execute(
            update(Team)
            .where(Team.id == team.id)
            .values(daily_request_limit=5, burst_limit=1, rpm_limit=1)
        )
        await session.commit()

    first = await client.post(
        "/v1/chat/completions",
        headers=demo_headers,
        json={"model": "modelgate-fast", "messages": [{"role": "user", "content": "one"}]},
    )
    second = await client.post(
        "/v1/chat/completions",
        headers=demo_headers,
        json={"model": "modelgate-fast", "messages": [{"role": "user", "content": "two"}]},
    )
    assert first.status_code == 200
    assert second.status_code == 429
    assert second.json()["error"]["code"] == "rate_limit_exceeded"

    async with app.state.sessionmaker() as session:
        day = await session.scalar(
            select(UsageCounter).where(
                UsageCounter.team_id == team.id,
                UsageCounter.window_type == "day",
                UsageCounter.window_start == day_start(),
            )
        )
    assert day is not None
    assert day.requests == 1


@pytest.mark.asyncio
async def test_budget_reservation_blocks_concurrent_overspend(app):
    team = await demo_team(app)
    async with app.state.sessionmaker() as session:
        await session.execute(
            update(Team).where(Team.id == team.id).values(monthly_budget_usd=Decimal("0.5"))
        )
        await session.commit()

    async with app.state.sessionmaker() as session:
        locked = await session.get(Team, team.id)
        first = await reserve_quota(session, locked, reserve_cost_usd=0.30)
    assert first.allowed is True
    assert first.reservation is not None

    async with app.state.sessionmaker() as session:
        locked = await session.get(Team, team.id)
        second = await reserve_quota(session, locked, reserve_cost_usd=0.30)
    assert second.allowed is False
    assert second.reason == "budget_exceeded"

    # Settling the first request to its much lower actual cost frees the rest.
    async with app.state.sessionmaker() as session:
        await settle_reservation(
            session,
            team.id,
            first.reservation,
            actual_cost_usd=0.10,
            input_tokens=10,
            output_tokens=5,
        )
    async with app.state.sessionmaker() as session:
        locked = await session.get(Team, team.id)
        third = await reserve_quota(session, locked, reserve_cost_usd=0.30)
    assert third.allowed is True


@pytest.mark.asyncio
async def test_gateway_gauge_returns_to_zero_after_success_and_rejection(client, demo_headers):
    success = await client.post(
        "/v1/chat/completions",
        headers=demo_headers,
        json={"model": "modelgate-fast", "messages": [{"role": "user", "content": "ok"}]},
    )
    assert success.status_code == 200
    rejected = await client.post(
        "/v1/chat/completions",
        headers={"Authorization": f"Bearer {DEMO_KEY}"},
        json={"model": "does-not-exist", "messages": [{"role": "user", "content": "no"}]},
    )
    assert rejected.status_code == 400
    metrics = (await client.get("/metrics")).text
    gauge_lines = [
        line
        for line in metrics.splitlines()
        if line.startswith("modelgate_gateway_active_requests ")
    ]
    assert gauge_lines
    assert float(gauge_lines[-1].split()[-1]) == 0.0


@pytest.mark.asyncio
async def test_analytics_and_log_filter_endpoints_return_data(client, demo_headers, admin_headers):
    created = await client.post(
        "/v1/chat/completions",
        headers=demo_headers,
        json={"model": "modelgate-fast", "messages": [{"role": "user", "content": "analytics"}]},
    )
    assert created.status_code == 200
    rejected = await client.post(
        "/v1/chat/completions",
        headers=demo_headers,
        json={"model": "missing", "messages": [{"role": "user", "content": "bad"}]},
    )
    assert rejected.status_code == 400

    overview = await client.get("/api/overview", headers=admin_headers)
    assert overview.status_code == 200
    assert overview.json()["totals"]["requests"] >= 2
    assert overview.json()["routing"]

    timeseries = await client.get("/api/analytics/timeseries?range=1h", headers=admin_headers)
    assert timeseries.status_code == 200
    assert timeseries.json()["summary"]["requests"] >= 2
    assert len(timeseries.json()["series"]) >= 1

    breakdown = await client.get("/api/analytics/breakdown?range=7d", headers=admin_headers)
    assert breakdown.status_code == 200
    payload = breakdown.json()
    assert payload["by_team"]
    assert payload["by_model"]
    assert payload["by_provider"]
    assert any(item["category"] == "model_not_found" for item in payload["by_error"])

    teams = (await client.get("/api/teams", headers=admin_headers)).json()["data"]
    demo = next(row for row in teams if row["slug"] == "demo-sandbox")
    logs = await client.get(
        f"/api/logs?range=24h&team_id={demo['id']}&model=modelgate-fast&status=success&fallback=false",
        headers=admin_headers,
    )
    assert logs.status_code == 200
    assert logs.json()["pagination"]["total"] >= 1
    assert all(item["team"]["slug"] == "demo-sandbox" for item in logs.json()["data"])

    session = await client.get("/api/admin/session", headers=admin_headers)
    assert session.status_code == 200
    assert session.json()["authenticated"] is True
    assert session.json()["scope"] == "admin"
