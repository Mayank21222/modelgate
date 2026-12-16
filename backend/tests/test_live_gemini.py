"""Real-provider integration tests.

These are intentionally separate from the mocked suite and are skipped unless
you explicitly opt in. They consume real Gemini quota and require the LiteLLM
proxy plus GEMINI_API_KEY:

    RUN_LIVE_GEMINI_TESTS=1 GEMINI_API_KEY=... LITELLM_BASE_URL=... \
      LITELLM_MASTER_KEY=... pytest -m live_gemini tests/test_live_gemini.py -s

No claim of a passing live test is made unless it actually runs.
"""

from __future__ import annotations

import os

import httpx
import pytest

pytestmark = pytest.mark.live_gemini

RUN = os.environ.get("RUN_LIVE_GEMINI_TESTS") == "1"
GEMINI_KEY = os.environ.get("GEMINI_API_KEY", "").strip()
BASE_URL = os.environ.get("LITELLM_BASE_URL", "http://localhost:4000").rstrip("/")
MASTER_KEY = os.environ.get("LITELLM_MASTER_KEY", "")


@pytest.mark.asyncio
async def test_gemini_through_litellm_returns_usage():
    if not RUN:
        pytest.skip("Set RUN_LIVE_GEMINI_TESTS=1 to spend real Gemini quota")
    if not GEMINI_KEY:
        pytest.skip("GEMINI_API_KEY is not configured")
    if not MASTER_KEY:
        pytest.skip("LITELLM_MASTER_KEY is not configured")
    async with httpx.AsyncClient(base_url=BASE_URL, timeout=90) as client:
        response = await client.post(
            "/v1/chat/completions",
            headers={"Authorization": f"Bearer {MASTER_KEY}"},
            json={
                "model": "modelgate-fast",
                "messages": [{"role": "user", "content": "Reply with exactly: gateway-live-ok"}],
                "max_tokens": 32,
                "temperature": 0,
            },
        )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["choices"][0]["message"]["content"]
    assert body["usage"]["prompt_tokens"] > 0
    assert response.headers.get("x-litellm-model-name", "").startswith("gemini/")


@pytest.mark.asyncio
async def test_gemini_fallback_simulation_through_litellm():
    if not RUN:
        pytest.skip("Set RUN_LIVE_GEMINI_TESTS=1 to spend real Gemini quota")
    if not GEMINI_KEY or not MASTER_KEY:
        pytest.skip("Live credentials are not configured")
    async with httpx.AsyncClient(base_url=BASE_URL, timeout=90) as client:
        response = await client.post(
            "/v1/chat/completions",
            headers={"Authorization": f"Bearer {MASTER_KEY}"},
            json={
                "model": "modelgate-sim-fail",
                "messages": [{"role": "user", "content": "Reply with: fallback-ok"}],
                "max_tokens": 32,
                "temperature": 0,
            },
        )
    assert response.status_code == 200, response.text
    # The demo deployment is deliberately invalid, so a successful response
    # proves LiteLLM fell back to a real model group.
    assert int(response.headers.get("x-litellm-attempted-fallbacks", "0")) >= 1
    assert response.headers.get("x-litellm-model-group") == "modelgate-fast"
