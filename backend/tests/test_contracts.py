"""Contract tests for public dashboard payloads.

These guard the promises the README and the UI make about provider labels,
estimated cost, privacy and the honest single-provider limitation.
"""

from __future__ import annotations

import pytest

from app.model_registry import build_model_registry, registry_to_public
from tests.conftest import make_settings


def test_registry_uses_public_google_label(tmp_path):
    settings = make_settings(tmp_path)
    entries = registry_to_public(build_model_registry(settings), settings)

    assert {entry["alias"] for entry in entries} == {
        "modelgate-fast",
        "modelgate-fallback",
        "modelgate-pro",
        "modelgate-sim-fail",
    }
    for entry in entries:
        assert entry["provider"] == "google"
        assert entry["provider_label"] == "Google Gemini"


@pytest.mark.asyncio
async def test_public_settings_keep_privacy_promises(client):
    response = await client.get("/api/settings")
    assert response.status_code == 200
    body = response.json()

    assert body["mode"] == "demo"
    assert body["gemini_configured"] is False
    assert body["privacy"]["stores_prompts"] is False
    assert body["privacy"]["stores_completions"] is False
    assert "message" not in " ".join(body["privacy"]["stored_fields"]).lower()
    assert "estimate" in body["cost_methodology"].lower()
    assert body["admin"]["protected"] is True


@pytest.mark.asyncio
async def test_models_payload_is_honest_about_one_provider(client, admin_headers):
    response = await client.get("/api/models", headers=admin_headers)
    assert response.status_code == 200
    body = response.json()

    assert body["mode"] == "demo"
    assert body["retry_policy"]["num_retries"] == 1
    assert body["retry_policy"]["source"] == "LiteLLM router_settings"
    assert "not independent-provider redundancy" in body["routing_note"]
    assert all(model["provider_label"] == "Google Gemini" for model in body["models"])
