from __future__ import annotations

import json
from decimal import Decimal

import pytest
from sqlalchemy import select, update

from app.models import RequestLog, Team
from tests.conftest import DEMO_KEY, create_request_log, demo_team


@pytest.mark.asyncio
async def test_missing_key_runs_demo_mode_and_labels_response(client, settings):
    assert settings.effective_mode == "demo"
    response = await client.post(
        "/v1/chat/completions",
        headers={"Authorization": f"Bearer {DEMO_KEY}"},
        json={"model": "modelgate-fast", "messages": [{"role": "user", "content": "hello"}]},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["modelgate"]["mode"] == "demo"
    assert body["modelgate"]["demo"] is True
    assert "demo mode" in body["choices"][0]["message"]["content"].lower()
    assert body["modelgate"]["provider"] == "demo"
    assert response.headers["x-modelgate-mode"] == "demo"
    assert body["usage"]["prompt_tokens"] > 0
    assert body["modelgate"]["usage"]["cost_source"] == "demo"


@pytest.mark.asyncio
async def test_demo_fallback_simulation_is_explicit(client, demo_headers):
    response = await client.post(
        "/v1/chat/completions",
        headers=demo_headers,
        json={
            "model": "modelgate-sim-fail",
            "messages": [{"role": "user", "content": "simulate an outage"}],
        },
    )
    assert response.status_code == 200
    fallback = response.json()["modelgate"]["fallback"]
    assert fallback["used"] is True
    assert fallback["to"] == "modelgate-fast"
    assert fallback["reason"] == "simulated_outage"
    assert response.headers["x-modelgate-fallback"] == "true"


@pytest.mark.asyncio
async def test_invalid_model_rejected_and_logged(client, demo_headers, admin_headers):
    response = await client.post(
        "/v1/chat/completions",
        headers=demo_headers,
        json={"model": "not-a-model", "messages": [{"role": "user", "content": "hi"}]},
    )
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "model_not_found"
    logs = (await client.get("/api/logs?range=24h", headers=admin_headers)).json()["data"]
    assert logs[0]["error_category"] == "model_not_found"


@pytest.mark.asyncio
async def test_invalid_request_body_uses_consistent_error(client, demo_headers):
    response = await client.post(
        "/v1/chat/completions",
        headers=demo_headers,
        json={"model": "modelgate-fast", "messages": []},
    )
    assert response.status_code == 400
    assert response.json()["error"]["type"] == "invalid_request_error"
    assert response.json()["request_id"].startswith("req_")


@pytest.mark.asyncio
async def test_missing_or_invalid_api_key(client):
    response = await client.post(
        "/v1/chat/completions",
        json={"model": "modelgate-fast", "messages": [{"role": "user", "content": "hi"}]},
    )
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "missing_api_key"

    response = await client.post(
        "/v1/chat/completions",
        headers={"Authorization": "Bearer sk-mg-not-a-real-key"},
        json={"model": "modelgate-fast", "messages": [{"role": "user", "content": "hi"}]},
    )
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "invalid_api_key"


@pytest.mark.asyncio
async def test_redis_token_bucket_rejects_after_burst(
    client, demo_headers, settings, admin_headers
):
    # Demo burst is 5 by default in tests (settings default).
    for index in range(settings.demo_burst_limit):
        response = await client.post(
            "/v1/chat/completions",
            headers=demo_headers,
            json={
                "model": "modelgate-fast",
                "messages": [{"role": "user", "content": f"hi {index}"}],
            },
        )
        assert response.status_code == 200, response.text
    rejected = await client.post(
        "/v1/chat/completions",
        headers=demo_headers,
        json={"model": "modelgate-fast", "messages": [{"role": "user", "content": "one too many"}]},
    )
    assert rejected.status_code == 429
    assert rejected.json()["error"]["code"] == "rate_limit_exceeded"
    assert int(rejected.headers["retry-after"]) >= 1
    assert rejected.headers["x-ratelimit-remaining"] == "0"

    logs = (await client.get("/api/logs?range=24h", headers=admin_headers)).json()["data"]
    assert logs[0]["error_category"] == "rate_limit"


@pytest.mark.asyncio
async def test_budget_exhaustion_hard_rejects(client, demo_headers, app, admin_headers):
    team = await demo_team(app)
    async with app.state.sessionmaker() as session:
        await session.execute(
            update(Team).where(Team.id == team.id).values(monthly_budget_usd=Decimal("0.5"))
        )
        await session.commit()
    await create_request_log(app, team_id=team.id, cost=0.75)

    response = await client.post(
        "/v1/chat/completions",
        headers=demo_headers,
        json={"model": "modelgate-fast", "messages": [{"role": "user", "content": "over budget"}]},
    )
    assert response.status_code == 402
    assert response.json()["error"]["code"] == "budget_exceeded"

    teams = (await client.get("/api/teams", headers=admin_headers)).json()["data"]
    demo = next(row for row in teams if row["slug"] == "demo-sandbox")
    assert demo["budget"]["status"] == "exceeded"
    assert demo["budget"]["remaining_usd"] == 0


@pytest.mark.asyncio
async def test_daily_request_limit(client, demo_headers, app):
    team = await demo_team(app)
    async with app.state.sessionmaker() as session:
        await session.execute(update(Team).where(Team.id == team.id).values(daily_request_limit=1))
        await session.commit()
    first = await client.post(
        "/v1/chat/completions",
        headers=demo_headers,
        json={"model": "modelgate-fast", "messages": [{"role": "user", "content": "one"}]},
    )
    assert first.status_code == 200
    second = await client.post(
        "/v1/chat/completions",
        headers=demo_headers,
        json={"model": "modelgate-fast", "messages": [{"role": "user", "content": "two"}]},
    )
    assert second.status_code == 429
    assert second.json()["error"]["code"] == "daily_request_limit"


@pytest.mark.asyncio
async def test_team_usage_attribution_and_log_redaction(client, demo_headers, app, admin_headers):
    prompt = "super-secret-prompt-marker"
    response = await client.post(
        "/v1/chat/completions",
        headers=demo_headers,
        json={"model": "modelgate-fast", "messages": [{"role": "user", "content": prompt}]},
    )
    assert response.status_code == 200
    request_id = response.json()["modelgate"]["request_id"]

    teams = (await client.get("/api/teams", headers=admin_headers)).json()["data"]
    demo = next(row for row in teams if row["slug"] == "demo-sandbox")
    assert demo["usage"]["month_requests"] == 1
    assert demo["usage"]["month_tokens"] > 0
    assert demo["keys"][0]["prefix"].startswith("sk-mg-")

    logs = (await client.get("/api/logs?range=24h", headers=admin_headers)).json()["data"]
    row = next(item for item in logs if item["request_id"] == request_id)
    assert row["team"]["slug"] == "demo-sandbox"
    assert row["requested_model"] == "modelgate-fast"
    assert row["provider"] == "demo"
    assert row["status"] == "success"
    assert row["latency_ms"] >= 0
    assert prompt not in json.dumps(row)

    async with app.state.sessionmaker() as session:
        stored = await session.scalar(select(RequestLog).where(RequestLog.request_id == request_id))
        assert stored is not None
        assert prompt not in json.dumps(
            {column.name: str(getattr(stored, column.name)) for column in stored.__table__.columns}
        )


@pytest.mark.asyncio
async def test_metrics_include_team_model_and_tokens(client, demo_headers, app):
    response = await client.post(
        "/v1/chat/completions",
        headers=demo_headers,
        json={"model": "modelgate-fast", "messages": [{"role": "user", "content": "metrics"}]},
    )
    assert response.status_code == 200
    body = (await client.get("/metrics")).text
    assert "modelgate_gateway_requests_total" in body
    assert 'mode="demo"' in body
    assert "modelgate_gateway_tokens_total" in body
    assert "modelgate_gateway_request_duration_seconds" in body
    team = await demo_team(app)
    assert f'team="{team.id}"' in body


@pytest.mark.asyncio
async def test_demo_streaming(client, demo_headers):
    async with client.stream(
        "POST",
        "/v1/chat/completions",
        headers=demo_headers,
        json={
            "model": "modelgate-fast",
            "messages": [{"role": "user", "content": "stream please"}],
            "stream": True,
        },
    ) as response:
        assert response.status_code == 200
        assert response.headers["content-type"].startswith("text/event-stream")
        text = "".join([chunk async for chunk in response.aiter_text()])
    assert "data: [DONE]" in text
    assert '"object":"chat.completion.chunk"' in text
    assert '"usage"' in text


@pytest.mark.asyncio
async def test_models_endpoint_is_team_scoped(client, demo_headers, app, admin_headers):
    response = await client.get("/v1/models", headers=demo_headers)
    assert response.status_code == 200
    aliases = {model["id"] for model in response.json()["data"]}
    assert aliases == {"modelgate-fast", "modelgate-fallback", "modelgate-sim-fail"}

    create = await client.post(
        "/api/teams",
        headers=admin_headers,
        json={
            "name": "Restricted",
            "slug": "restricted",
            "monthly_budget_usd": 5,
            "rpm_limit": 10,
            "burst_limit": 2,
            "allowed_models": ["modelgate-fallback"],
        },
    )
    assert create.status_code == 201, create.text
    team_id = create.json()["id"]
    key_response = await client.post(
        f"/api/teams/{team_id}/keys",
        headers=admin_headers,
        json={"name": "restricted key"},
    )
    assert key_response.status_code == 201
    raw_key = key_response.json()["key"]

    models = await client.get("/v1/models", headers={"Authorization": f"Bearer {raw_key}"})
    assert {model["id"] for model in models.json()["data"]} == {"modelgate-fallback"}

    forbidden = await client.post(
        "/v1/chat/completions",
        headers={"Authorization": f"Bearer {raw_key}"},
        json={"model": "modelgate-fast", "messages": [{"role": "user", "content": "nope"}]},
    )
    assert forbidden.status_code == 403
    assert forbidden.json()["error"]["code"] == "model_not_allowed"
