from __future__ import annotations

import pytest
from pydantic import SecretStr

from tests.conftest import make_settings


@pytest.mark.asyncio
async def test_viewer_session_is_read_only(client, app, admin_headers):
    app.state.settings.viewer_password = SecretStr("read-only-viewer-password")
    login = await client.post("/api/admin/login", json={"password": "read-only-viewer-password"})
    assert login.status_code == 200, login.text
    assert login.json()["scope"] == "viewer"
    viewer_headers = {"Authorization": f"Bearer {login.json()['access_token']}"}

    session = await client.get("/api/admin/session", headers=viewer_headers)
    assert session.status_code == 200
    assert session.json()["scope"] == "viewer"

    for path in (
        "/api/overview",
        "/api/analytics/timeseries?range=24h",
        "/api/analytics/breakdown?range=7d",
        "/api/logs?range=24h",
        "/api/teams",
        "/api/models",
    ):
        response = await client.get(path, headers=viewer_headers)
        assert response.status_code == 200, (path, response.text)

    forbidden = await client.post(
        "/api/teams", headers=viewer_headers, json={"name": "Nope", "slug": "nope"}
    )
    assert forbidden.status_code == 403
    assert "Administrator role required" in forbidden.json()["detail"]
    assert (await client.get("/api/audit", headers=viewer_headers)).status_code == 403
    assert (await client.post("/api/admin/prune-logs", headers=viewer_headers)).status_code == 403

    # The configured admin permission is unchanged.
    assert (await client.get("/api/audit", headers=admin_headers)).status_code == 200


@pytest.mark.asyncio
async def test_viewer_password_is_optional(client, app):
    response = await client.post("/api/admin/login", json={"password": "read-only-viewer-password"})
    assert response.status_code == 401


def test_viewer_password_validation(tmp_path):
    same = make_settings(
        tmp_path,
        admin_password="same-password-for-both-roles",
        viewer_password="same-password-for-both-roles",
    )
    with pytest.raises(RuntimeError, match="VIEWER_PASSWORD must differ"):
        same.validate_for_startup()

    placeholder = make_settings(tmp_path, viewer_password="replace-with-a-viewer-password")
    with pytest.raises(RuntimeError, match="VIEWER_PASSWORD uses a public default"):
        placeholder.validate_for_startup()

    short = make_settings(tmp_path, viewer_password="too-short")
    with pytest.raises(RuntimeError, match="VIEWER_PASSWORD is too short"):
        short.validate_for_startup()

    valid = make_settings(tmp_path, viewer_password="valid-viewer-password-123")
    assert valid.validate_for_startup() == []
