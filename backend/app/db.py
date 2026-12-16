from __future__ import annotations

from collections.abc import Callable
from datetime import UTC, datetime

from sqlalchemy import inspect, text
from sqlalchemy.engine import Connection
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from .models import Base


def create_engine_and_sessionmaker(
    database_url: str,
) -> tuple[AsyncEngine, async_sessionmaker[AsyncSession]]:
    kwargs: dict = {"pool_pre_ping": True}
    if database_url.startswith("sqlite"):
        kwargs = {"connect_args": {"check_same_thread": False}}
    engine = create_async_engine(database_url, **kwargs)
    sessionmaker = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)
    return engine, sessionmaker


def _baseline_schema(conn: Connection) -> None:
    """Create all current tables when they do not exist yet."""
    Base.metadata.create_all(conn)


def _add_login_scope(conn: Connection) -> None:
    """Upgrade older databases whose login_attempts table predates roles."""
    columns = {column["name"] for column in inspect(conn).get_columns("login_attempts")}
    if "scope" not in columns:
        conn.execute(text("ALTER TABLE login_attempts ADD COLUMN scope VARCHAR(16)"))


Migration = tuple[int, str, Callable[[Connection], None]]

# Append new migrations with the next integer version. Each runs once and is
# recorded in schema_migrations; fresh and existing databases both start here.
MIGRATIONS: list[Migration] = [
    (1, "baseline schema", _baseline_schema),
    (2, "login attempt role scope", _add_login_scope),
]


def run_migrations(conn: Connection) -> None:
    conn.execute(
        text(
            "CREATE TABLE IF NOT EXISTS schema_migrations ("
            "version INTEGER PRIMARY KEY, "
            "name VARCHAR(120) NOT NULL, "
            "applied_at TIMESTAMP NOT NULL)"
        )
    )
    applied = {int(row[0]) for row in conn.execute(text("SELECT version FROM schema_migrations"))}
    for version, name, migrate in MIGRATIONS:
        if version in applied:
            continue
        migrate(conn)
        conn.execute(
            text(
                "INSERT INTO schema_migrations (version, name, applied_at) "
                "VALUES (:version, :name, :applied_at)"
            ),
            {
                "version": version,
                "name": name,
                "applied_at": datetime.now(UTC).replace(tzinfo=None),
            },
        )


async def init_db(engine: AsyncEngine) -> None:
    """Apply pending versioned schema migrations at startup."""
    async with engine.begin() as conn:
        await conn.run_sync(run_migrations)
