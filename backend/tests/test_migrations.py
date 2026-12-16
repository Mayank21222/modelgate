from __future__ import annotations

import sqlite3

import pytest
from sqlalchemy import inspect, text

from app.db import MIGRATIONS, create_engine_and_sessionmaker, init_db


@pytest.mark.asyncio
async def test_init_db_applies_migrations_once(tmp_path):
    engine, _ = create_engine_and_sessionmaker(f"sqlite+aiosqlite:///{tmp_path}/fresh.db")
    await init_db(engine)
    await init_db(engine)
    try:
        async with engine.connect() as conn:
            versions = (
                (await conn.execute(text("SELECT version FROM schema_migrations"))).scalars().all()
            )
            columns = await conn.run_sync(
                lambda sync_conn: {
                    c["name"] for c in inspect(sync_conn).get_columns("login_attempts")
                }
            )
        assert sorted(versions) == [version for version, _, _ in MIGRATIONS]
        assert "scope" in columns
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_init_db_upgrades_legacy_login_attempts_table(tmp_path):
    path = tmp_path / "legacy.db"
    connection = sqlite3.connect(path)
    connection.execute(
        "CREATE TABLE login_attempts ("
        "id VARCHAR(36) PRIMARY KEY, "
        "ip VARCHAR(64), "
        "success BOOLEAN NOT NULL, "
        "created_at DATETIME NOT NULL)"
    )
    connection.commit()
    connection.close()

    engine, _ = create_engine_and_sessionmaker(f"sqlite+aiosqlite:///{path}")
    await init_db(engine)
    try:
        async with engine.connect() as conn:
            columns = await conn.run_sync(
                lambda sync_conn: {
                    c["name"] for c in inspect(sync_conn).get_columns("login_attempts")
                }
            )
            versions = (
                (await conn.execute(text("SELECT version FROM schema_migrations"))).scalars().all()
            )
        assert "scope" in columns
        assert set(versions) == {version for version, _, _ in MIGRATIONS}
    finally:
        await engine.dispose()
