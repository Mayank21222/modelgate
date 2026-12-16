from __future__ import annotations

import json

import httpx
import pytest
import respx

from app.config import Settings
from tests.conftest import DEMO_KEY, make_settings

LITELLM_REPLY = {
    "id": "chatcmpl-test-1",
    "object": "chat.completion",
    "created": 1_797_000_000,
    "model": "gemini/gemini-2.5-flash",
    "choices": [
        {
            "index": 0,
            "message": {"role": "assistant", "content": "Hello from the mocked Gemini route."},
            "finish_reason": "stop",
        }
    ],
    "usage": {"prompt_tokens": 12, "completion_tokens": 8, "total_tokens": 20},
}


def litellm_headers(**overrides):
    headers = {
        "content-type": "application/json",
        "x-litellm-model-name": "gemini/gemini-2.5-flash",
        "x-litellm-model-group": "modelgate-fast",
        "x-litellm-model-id": "deployment-fast-1",
        "x-litellm-call-id": "call-test-1",
        "x-litellm-attempted-fallbacks": "0",
        "x-litellm-response-cost": "0.000123",
    }
    headers.update(overrides)
    return headers


@pytest.fixture
def live_settings(tmp_path):
    return make_settings(
        tmp_path,
        gateway_mode="live",
        gemini_api_key="test-gemini-key-not-real",
    )


@pytest.fixture
async def live_app(live_settings):
    import fakeredis.aioredis

    from app.main import create_app

    redis = fakeredis.aioredis.FakeRedis(decode_responses=True)
    application = create_app(live_settings, redis_client=redis)
    async with application.router.lifespan_context(application):
        yield application
    await redis.aclose()


@pytest.fixture
async def live_client(live_app):
    from httpx import ASGITransport, AsyncClient

    transport = ASGITransport(app=live_app)
    async with AsyncClient(transport=transport, base_url="http://testserver") as http:
        yield http


@pytest.fixture
async def live_admin_headers(live_client, live_settings):
    response = await live_client.post(
        "/api/admin/login",
        json={"password": live_settings.admin_password.get_secret_value()},
    )
    assert response.status_code == 200, response.text
    return {"Authorization": f"Bearer {response.json()['access_token']}"}


@pytest.mark.asyncio
@respx.mock
async def test_successful_gemini_request_through_litellm(live_client):
    route = respx.post("http://litellm.test/v1/chat/completions").mock(
        return_value=httpx.Response(200, json=LITELLM_REPLY, headers=litellm_headers())
    )
    response = await live_client.post(
        "/v1/chat/completions",
        headers={"Authorization": f"Bearer {DEMO_KEY}"},
        json={
            "model": "modelgate-fast",
            "messages": [{"role": "user", "content": "Say hello"}],
            "temperature": 0.2,
            "max_tokens": 64,
        },
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["choices"][0]["message"]["content"].startswith("Hello from")
    meta = body["modelgate"]
    assert meta["mode"] == "live"
    assert meta["provider"] == "google"
    assert meta["served_model"] == "gemini/gemini-2.5-flash"
    assert meta["usage"]["input_tokens"] == 12
    assert meta["usage"]["output_tokens"] == 8
    assert meta["usage"]["cost_usd"] == 0.000123
    assert meta["usage"]["cost_source"] == "litellm"
    assert meta["fallback"]["used"] is False
    assert response.headers["x-modelgate-mode"] == "live"
    assert response.headers["x-request-id"].startswith("req_")

    sent = json.loads(route.calls[0].request.content)
    assert sent["model"] == "modelgate-fast"
    assert sent["messages"] == [{"role": "user", "content": "Say hello"}]
    assert sent["temperature"] == 0.2
    assert sent["max_tokens"] == 64
    assert "api_key" not in sent
    assert "api_base" not in sent


@pytest.mark.asyncio
@respx.mock
async def test_fallback_headers_and_logging(live_client, live_app, live_admin_headers):
    respx.post("http://litellm.test/v1/chat/completions").mock(
        return_value=httpx.Response(
            200,
            json={**LITELLM_REPLY, "model": "gemini/gemini-2.5-flash"},
            headers=litellm_headers(
                **{
                    "x-litellm-model-name": "gemini/gemini-2.5-flash",
                    "x-litellm-model-group": "modelgate-fallback",
                    "x-litellm-attempted-fallbacks": "1",
                    "x-litellm-fallback-reason": "provider_error",
                    "x-litellm-response-cost": "0.0002",
                }
            ),
        )
    )
    response = await live_client.post(
        "/v1/chat/completions",
        headers={"Authorization": f"Bearer {DEMO_KEY}"},
        json={"model": "modelgate-fast", "messages": [{"role": "user", "content": "fallback"}]},
    )
    assert response.status_code == 200, response.text
    fallback = response.json()["modelgate"]["fallback"]
    assert fallback["used"] is True
    assert fallback["from"] == "modelgate-fast"
    assert fallback["to"] == "modelgate-fallback"
    assert response.headers["x-modelgate-fallback"] == "true"

    logs = (await live_client.get("/api/logs?range=24h", headers=live_admin_headers)).json()["data"]
    row = next(
        item for item in logs if item["request_id"] == response.json()["modelgate"]["request_id"]
    )
    assert row["fallback_used"] is True
    assert row["fallback_to"] == "modelgate-fallback"
    assert row["team"]["slug"] == "demo-sandbox"


@pytest.mark.asyncio
@respx.mock
async def test_provider_rate_limit_forwards_retry_after(live_client):
    respx.post("http://litellm.test/v1/chat/completions").mock(
        return_value=httpx.Response(
            429,
            json={"error": {"message": "Gemini quota temporarily exhausted"}},
            headers={"retry-after": "17"},
        )
    )
    response = await live_client.post(
        "/v1/chat/completions",
        headers={"Authorization": f"Bearer {DEMO_KEY}"},
        json={"model": "modelgate-fast", "messages": [{"role": "user", "content": "busy"}]},
    )
    assert response.status_code == 429
    assert response.headers["retry-after"] == "17"
    body = response.json()
    assert body["error"]["code"] == "provider_rate_limited"
    assert body["modelgate"]["category"] == "provider_rate_limited"


@pytest.mark.asyncio
@respx.mock
async def test_missing_provider_cost_uses_local_price_table(live_client):
    headers = litellm_headers()
    headers.pop("x-litellm-response-cost")
    respx.post("http://litellm.test/v1/chat/completions").mock(
        return_value=httpx.Response(200, json=LITELLM_REPLY, headers=headers)
    )
    response = await live_client.post(
        "/v1/chat/completions",
        headers={"Authorization": f"Bearer {DEMO_KEY}"},
        json={"model": "modelgate-fast", "messages": [{"role": "user", "content": "price"}]},
    )
    assert response.status_code == 200, response.text
    usage = response.json()["modelgate"]["usage"]
    assert usage["cost_source"] == "local_table"
    assert usage["cost_usd"] > 0


@pytest.mark.asyncio
@respx.mock
async def test_provider_timeout_is_normalized(live_client, live_admin_headers):
    respx.post("http://litellm.test/v1/chat/completions").mock(
        side_effect=httpx.ReadTimeout("upstream timed out")
    )
    response = await live_client.post(
        "/v1/chat/completions",
        headers={"Authorization": f"Bearer {DEMO_KEY}"},
        json={"model": "modelgate-fast", "messages": [{"role": "user", "content": "timeout"}]},
    )
    assert response.status_code == 504
    body = response.json()
    assert body["error"]["code"] == "upstream_timeout"
    assert body["modelgate"]["category"] == "timeout"

    logs = (await live_client.get("/api/logs?range=24h", headers=live_admin_headers)).json()["data"]
    assert any(log["error_category"] == "timeout" for log in logs)


@pytest.mark.asyncio
@respx.mock
async def test_provider_error_is_normalized_without_leaking_secrets(live_client):
    respx.post("http://litellm.test/v1/chat/completions").mock(
        return_value=httpx.Response(
            500,
            json={
                "error": {"message": "provider blew up with key AIzaABCDEFGHIJKLMNOPQRSTUV12345"}
            },
        )
    )
    response = await live_client.post(
        "/v1/chat/completions",
        headers={"Authorization": f"Bearer {DEMO_KEY}"},
        json={"model": "modelgate-fast", "messages": [{"role": "user", "content": "fail"}]},
    )
    assert response.status_code == 502
    assert "AIza" not in response.text
    assert response.json()["error"]["code"] == "provider_error"


@pytest.mark.asyncio
@respx.mock
async def test_streaming_relay_and_usage(live_client, live_app, live_admin_headers):
    sse = (
        'data: {"id":"1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"Hi"},"finish_reason":null}]}\n\n'  # noqa: E501
        'data: {"id":"1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":2,"total_tokens":7}}\n\n'  # noqa: E501
        "data: [DONE]\n\n"
    )
    respx.post("http://litellm.test/v1/chat/completions").mock(
        return_value=httpx.Response(
            200, text=sse, headers={**litellm_headers(), "content-type": "text/event-stream"}
        )
    )
    async with live_client.stream(
        "POST",
        "/v1/chat/completions",
        headers={"Authorization": f"Bearer {DEMO_KEY}"},
        json={
            "model": "modelgate-fast",
            "messages": [{"role": "user", "content": "stream"}],
            "stream": True,
        },
    ) as response:
        assert response.status_code == 200
        chunks = [chunk async for chunk in response.aiter_text()]
        text = "".join(chunks)
        assert "data: [DONE]" in text
        assert response.headers["x-modelgate-mode"] == "live"
        request_id = response.headers["x-modelgate-request-id"]
    # allow the generator finalizer to finish writing the log
    import asyncio

    await asyncio.sleep(0.05)
    logs = (await live_client.get("/api/logs?range=24h", headers=live_admin_headers)).json()["data"]
    row = next(item for item in logs if item["request_id"] == request_id)
    assert row["stream"] is True
    assert row["input_tokens"] == 5
    assert row["output_tokens"] == 2


@pytest.mark.asyncio
@respx.mock
async def test_failed_stream_is_logged_and_charged(live_client, live_admin_headers):
    class BrokenStream(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield (
                b'data: {"choices":[{"index":0,"delta":{"content":'
                b'"Partial answer that was streamed"}}]}\n\n'
            )
            raise httpx.ReadError("stream broke")

    headers = litellm_headers()
    headers.pop("x-litellm-response-cost")
    headers["content-type"] = "text/event-stream"
    respx.post("http://litellm.test/v1/chat/completions").mock(
        return_value=httpx.Response(200, stream=BrokenStream(), headers=headers)
    )
    async with live_client.stream(
        "POST",
        "/v1/chat/completions",
        headers={"Authorization": f"Bearer {DEMO_KEY}"},
        json={
            "model": "modelgate-fast",
            "messages": [{"role": "user", "content": "partial stream failure test"}],
            "stream": True,
        },
    ) as response:
        assert response.status_code == 200
        text = "".join([chunk async for chunk in response.aiter_text()])
        request_id = response.headers["x-modelgate-request-id"]
    assert "stream_error" in text or "unexpectedly" in text

    logs = (await live_client.get("/api/logs?range=24h", headers=live_admin_headers)).json()["data"]
    row = next(item for item in logs if item["request_id"] == request_id)
    assert row["status"] == "error"
    assert row["error_category"] == "stream_error"
    assert row["stream"] is True
    assert row["cost_usd"] > 0
    assert row["input_tokens"] > 0
    assert row["output_tokens"] > 0

    teams = (await live_client.get("/api/teams", headers=live_admin_headers)).json()["data"]
    demo = next(item for item in teams if item["slug"] == "demo-sandbox")
    assert demo["budget"]["month_spend_usd"] >= row["cost_usd"]

    metrics = (await live_client.get("/metrics")).text
    gauge = [
        line
        for line in metrics.splitlines()
        if line.startswith("modelgate_gateway_active_requests ")
    ]
    assert gauge and float(gauge[-1].split()[-1]) == 0.0


@pytest.mark.asyncio
@respx.mock
async def test_disconnected_stream_still_writes_log(live_client, live_admin_headers):
    class SlowStream(httpx.AsyncByteStream):
        async def __aiter__(self):
            import asyncio

            for index in range(20):
                yield (
                    b'data: {"choices":[{"index":0,"delta":{"content":'
                    + f'"chunk-{index}"'.encode()
                    + b"}}]}\n\n"
                )
                await asyncio.sleep(0.01)

    headers = litellm_headers()
    headers["content-type"] = "text/event-stream"
    respx.post("http://litellm.test/v1/chat/completions").mock(
        return_value=httpx.Response(200, stream=SlowStream(), headers=headers)
    )
    async with live_client.stream(
        "POST",
        "/v1/chat/completions",
        headers={"Authorization": f"Bearer {DEMO_KEY}"},
        json={
            "model": "modelgate-fast",
            "messages": [{"role": "user", "content": "cancel stream"}],
            "stream": True,
        },
    ) as response:
        assert response.status_code == 200
        request_id = response.headers["x-modelgate-request-id"]
        async for _chunk in response.aiter_text():
            break

    import asyncio

    found = None
    for _ in range(30):
        await asyncio.sleep(0.05)
        logs = (await live_client.get("/api/logs?range=24h", headers=live_admin_headers)).json()[
            "data"
        ]
        found = next((item for item in logs if item["request_id"] == request_id), None)
        if found is not None:
            break
    assert found is not None
    assert found["stream"] is True


def test_live_mode_requires_gemini_key(tmp_path):
    settings = Settings(
        database_url=f"sqlite+aiosqlite:///{tmp_path}/x.db",
        gateway_mode="live",
        gemini_api_key=None,
        otel_enabled=False,
    )
    with pytest.raises(RuntimeError, match="GEMINI_API_KEY"):
        settings.validate_for_startup()


def test_parse_retry_after_accepts_seconds_and_ignores_noise():
    from app.litellm_client import parse_retry_after

    assert parse_retry_after("17") == 17
    assert parse_retry_after("1.9") == 1
    assert parse_retry_after("0") == 0
    assert parse_retry_after("-3") == 0
    assert parse_retry_after(None) is None
    assert parse_retry_after("") is None
    assert parse_retry_after("Wed, 21 Oct 2026 07:28:00 GMT") is None
