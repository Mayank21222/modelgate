from __future__ import annotations

import pytest
from sqlalchemy import select

from app.models import AuditLog, Team
from tests.conftest import DEMO_KEY


@pytest.mark.asyncio
async def test_management_requires_admin_session(client):
    response = await client.post("/api/teams", json={"name": "Nope", "slug": "nope"})
    assert response.status_code == 401

    response = await client.post(
        "/api/teams",
        headers={"Authorization": "Bearer not-a-token"},
        json={"name": "Nope", "slug": "nope"},
    )
    assert response.status_code == 401

    response = await client.post(
        "/api/teams/{team}/keys".format(team="missing"),
        headers={"Authorization": "Bearer not-a-token"},
    )
    assert response.status_code == 401


@pytest.mark.asyncio
async def test_admin_login_rejects_wrong_password(client):
    response = await client.post("/api/admin/login", json={"password": "wrong"})
    assert response.status_code == 401
    assert "Incorrect" in response.json()["detail"]


@pytest.mark.asyncio
async def test_admin_can_create_team_key_and_audit(client, admin_headers, app):
    team_response = await client.post(
        "/api/teams",
        headers=admin_headers,
        json={
            "name": "Platform",
            "slug": "platform",
            "monthly_budget_usd": 12.5,
            "rpm_limit": 40,
            "burst_limit": 8,
            "daily_request_limit": 500,
            "daily_token_limit": 100000,
            "max_output_tokens": 256,
        },
    )
    assert team_response.status_code == 201, team_response.text
    team = team_response.json()
    assert team["budget"]["monthly_budget_usd"] == 12.5
    assert team["limits"]["rpm"] == 40

    key_response = await client.post(
        f"/api/teams/{team['id']}/keys",
        headers=admin_headers,
        json={"name": "CI key"},
    )
    assert key_response.status_code == 201
    payload = key_response.json()
    assert payload["key"].startswith("sk-mg-")
    assert payload["prefix"] == payload["key"][:14]
    assert "warning" in payload

    teams = (await client.get("/api/teams")).json()["data"]
    stored = next(row for row in teams if row["slug"] == "platform")
    assert stored["keys"][0]["prefix"] == payload["prefix"]
    assert "key" not in stored["keys"][0]
    assert len(stored["keys"][0]["prefix"]) <= 20

    async with app.state.sessionmaker() as session:
        actions = (await session.execute(select(AuditLog.action))).scalars().all()
    assert "team.create" in actions
    assert "key.create" in actions

    revoke = await client.post(f"/api/keys/{payload['id']}/revoke", headers=admin_headers)
    assert revoke.status_code == 200
    assert revoke.json()["revoked"] is True

    # A revoked key cannot authenticate.
    response = await client.post(
        "/v1/chat/completions",
        headers={"Authorization": f"Bearer {payload['key']}"},
        json={"model": "modelgate-fast", "messages": [{"role": "user", "content": "hi"}]},
    )
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "revoked_api_key"


@pytest.mark.asyncio
async def test_duplicate_slug_and_invalid_models(client, admin_headers):
    response = await client.post(
        "/api/teams",
        headers=admin_headers,
        json={"name": "Demo clone", "slug": "demo-sandbox"},
    )
    assert response.status_code == 409

    response = await client.post(
        "/api/teams",
        headers=admin_headers,
        json={"name": "Bad", "slug": "bad-team", "allowed_models": ["does-not-exist"]},
    )
    assert response.status_code == 422


@pytest.mark.asyncio
async def test_admin_can_update_team_budget(client, admin_headers, app):
    async with app.state.sessionmaker() as session:
        team = await session.scalar(select(Team).where(Team.slug == "engineering"))
    response = await client.patch(
        f"/api/teams/{team.id}",
        headers=admin_headers,
        json={"monthly_budget_usd": 99.5, "rpm_limit": 120},
    )
    assert response.status_code == 200
    assert response.json()["budget"]["monthly_budget_usd"] == 99.5
    assert response.json()["limits"]["rpm"] == 120


@pytest.mark.asyncio
async def test_demo_key_cannot_be_last_revoked(client, admin_headers):
    teams = (await client.get("/api/teams")).json()["data"]
    demo = next(row for row in teams if row["slug"] == "demo-sandbox")
    key_id = demo["keys"][0]["id"]
    response = await client.post(f"/api/keys/{key_id}/revoke", headers=admin_headers)
    assert response.status_code == 400
    assert "demo team" in response.json()["detail"].lower()


@pytest.mark.asyncio
async def test_public_endpoints_do_not_expose_secrets(client):
    settings = (await client.get("/api/settings")).json()
    assert "GEMINI_API_KEY" not in str(settings)
    assert "gemini" in str(settings).lower()
    teams = (await client.get("/api/teams")).json()["data"]
    for team in teams:
        for key in team["keys"]:
            assert "key" not in key
            assert "hash" not in str(key).lower()
    assert DEMO_KEY not in str(teams)


@pytest.mark.asyncio
async def test_health_reports_mode_and_checks(client):
    response = await client.get("/api/health")
    assert response.status_code == 200
    body = response.json()
    assert body["mode"] == "demo"
    assert body["checks"]["database"]["status"] == "ok"
    assert body["checks"]["redis"]["status"] == "connected"
    assert body["checks"]["gemini"]["status"] == "not_configured"
    assert (await client.get("/health")).json() == {"status": "ok"}
    ready = await client.get("/health/ready")
    assert ready.status_code == 200
