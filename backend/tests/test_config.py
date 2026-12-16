from __future__ import annotations

from app.config import Settings
from tests.conftest import make_settings


def build_settings(database_url: str) -> Settings:
    return Settings(
        database_url=database_url,
        gateway_mode="demo",
        gemini_api_key=None,
        otel_enabled=False,
    )


def test_database_url_normalizes_platform_urls():
    settings = build_settings("postgres://user:pass@db.internal:5432/app")
    assert settings.database_url == "postgresql+asyncpg://user:pass@db.internal:5432/app"

    settings = build_settings("postgresql://user:pass@db.internal:5432/app")
    assert settings.database_url == "postgresql+asyncpg://user:pass@db.internal:5432/app"

    # An explicitly async URL is left untouched.
    settings = build_settings("postgresql+asyncpg://user:pass@db.internal:5432/app")
    assert settings.database_url == "postgresql+asyncpg://user:pass@db.internal:5432/app"


def test_sqlite_urls_are_not_rewritten(tmp_path):
    settings = make_settings(tmp_path)
    assert settings.database_url.startswith("sqlite+aiosqlite:///")
