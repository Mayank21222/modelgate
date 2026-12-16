"""Read-only analytics over request metadata.

Aggregation happens in Python so the same code runs against PostgreSQL and the
SQLite test database. Volumes are intentionally bounded by retention days; a
production deployment with high traffic should move these queries to
materialized views / a warehouse.
"""

from __future__ import annotations

from collections import defaultdict
from datetime import UTC, datetime, timedelta
from statistics import mean

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from .budgets import budget_snapshot, day_start, month_start
from .models import RequestLog, Team, utcnow
from .schemas import iso_utc

RANGE_SECONDS = {
    "1h": 3600,
    "24h": 86_400,
    "7d": 604_800,
    "30d": 2_592_000,
}


def resolve_range(value: str) -> tuple[str, datetime, datetime]:
    label = value if value in RANGE_SECONDS else "24h"
    now = utcnow()
    return label, now - timedelta(seconds=RANGE_SECONDS[label]), now


def percentile(values: list[float], p: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    index = max(0, min(len(ordered) - 1, int(round((p / 100) * (len(ordered) - 1)))))
    return ordered[index]


def _epoch(naive_utc: datetime) -> int:
    return int(naive_utc.replace(tzinfo=UTC).timestamp())


def summarize(logs: list[RequestLog]) -> dict:
    total = len(logs)
    errors = sum(1 for log in logs if log.status != "success")
    latencies = [log.latency_ms for log in logs]
    return {
        "requests": total,
        "successful": total - errors,
        "errors": errors,
        "error_rate": round(errors / total, 4) if total else 0.0,
        "input_tokens": sum(log.input_tokens for log in logs),
        "output_tokens": sum(log.output_tokens for log in logs),
        "tokens": sum(log.input_tokens + log.output_tokens for log in logs),
        "cost_usd": round(sum(float(log.cost_usd) for log in logs if log.status == "success"), 6),
        "avg_latency_ms": round(mean(latencies), 1) if latencies else 0.0,
        "p95_latency_ms": round(percentile([float(x) for x in latencies], 95), 1),
        "fallbacks": sum(1 for log in logs if log.fallback_used),
    }


async def load_logs(
    session: AsyncSession,
    *,
    start: datetime,
    end: datetime | None = None,
    team_id: str | None = None,
    model: str | None = None,
    status: str | None = None,
    fallback: bool | None = None,
    limit: int | None = None,
    offset: int = 0,
) -> list[RequestLog]:
    query = (
        select(RequestLog)
        .options(selectinload(RequestLog.team))
        .where(RequestLog.created_at >= start)
        .order_by(RequestLog.created_at.desc())
    )
    if end is not None:
        query = query.where(RequestLog.created_at < end)
    if team_id:
        query = query.where(RequestLog.team_id == team_id)
    if model:
        query = query.where(RequestLog.requested_model == model)
    if status:
        query = query.where(RequestLog.status == status)
    if fallback is not None:
        query = query.where(RequestLog.fallback_used == fallback)
    if limit is not None:
        query = query.limit(limit).offset(offset)
    result = await session.execute(query)
    return list(result.scalars().all())


async def count_logs(
    session: AsyncSession,
    *,
    start: datetime,
    team_id: str | None = None,
    model: str | None = None,
    status: str | None = None,
    fallback: bool | None = None,
) -> int:
    query = select(func.count(RequestLog.request_id)).where(RequestLog.created_at >= start)
    if team_id:
        query = query.where(RequestLog.team_id == team_id)
    if model:
        query = query.where(RequestLog.requested_model == model)
    if status:
        query = query.where(RequestLog.status == status)
    if fallback is not None:
        query = query.where(RequestLog.fallback_used == fallback)
    return int(await session.scalar(query) or 0)


def log_to_dict(log: RequestLog) -> dict:
    return {
        "request_id": log.request_id,
        "trace_id": log.trace_id,
        "team": {
            "id": log.team_id,
            "name": log.team.name if log.team else "Unknown",
            "slug": log.team.slug if log.team else "",
        },
        "requested_model": log.requested_model,
        "served_model": log.served_model,
        "provider": log.provider,
        "input_tokens": log.input_tokens,
        "output_tokens": log.output_tokens,
        "latency_ms": log.latency_ms,
        "cost_usd": float(log.cost_usd),
        "cost_source": log.cost_source,
        "status": log.status,
        "http_status": log.http_status,
        "error_category": log.error_category,
        "error_message": log.error_message,
        "fallback_used": log.fallback_used,
        "fallback_from": log.fallback_from,
        "fallback_to": log.fallback_to,
        "stream": log.stream,
        "mode": log.mode,
        "client": log.client,
        "created_at": iso_utc(log.created_at),
    }


def timeseries(
    logs: list[RequestLog], start: datetime, end: datetime, bucket_seconds: int
) -> list[dict]:
    buckets: dict[int, list[RequestLog]] = defaultdict(list)
    for log in logs:
        epoch = _epoch(log.created_at)
        buckets[(epoch // bucket_seconds) * bucket_seconds].append(log)

    points: list[dict] = []
    cursor = (_epoch(start) // bucket_seconds) * bucket_seconds
    final = _epoch(end)
    while cursor <= final:
        group = buckets.get(cursor, [])
        latencies = [float(log.latency_ms) for log in group]
        points.append(
            {
                "timestamp": iso_utc(datetime.fromtimestamp(cursor, tz=UTC)),
                "requests": len(group),
                "errors": sum(1 for log in group if log.status != "success"),
                "input_tokens": sum(log.input_tokens for log in group),
                "output_tokens": sum(log.output_tokens for log in group),
                "cost_usd": round(
                    sum(float(log.cost_usd) for log in group if log.status == "success"), 6
                ),
                "avg_latency_ms": round(mean(latencies), 1) if latencies else 0.0,
                "p95_latency_ms": round(percentile(latencies, 95), 1),
                "fallbacks": sum(1 for log in group if log.fallback_used),
            }
        )
        cursor += bucket_seconds
    return points


def breakdown(logs: list[RequestLog]) -> dict:
    by_team: dict[str, dict] = {}
    by_model: dict[str, dict] = {}
    by_provider: dict[str, dict] = {}
    by_error: dict[str, int] = defaultdict(int)

    for log in logs:
        team = by_team.setdefault(
            log.team_id,
            {
                "team_id": log.team_id,
                "team_name": log.team.name if log.team else "Unknown",
                "team_slug": log.team.slug if log.team else "",
                "requests": 0,
                "tokens": 0,
                "cost_usd": 0.0,
                "errors": 0,
            },
        )
        team["requests"] += 1
        team["tokens"] += log.input_tokens + log.output_tokens
        if log.status == "success":
            team["cost_usd"] += float(log.cost_usd)
        else:
            team["errors"] += 1

        model = by_model.setdefault(
            log.requested_model,
            {
                "model": log.requested_model,
                "requests": 0,
                "tokens": 0,
                "cost_usd": 0.0,
                "errors": 0,
                "fallbacks": 0,
            },
        )
        model["requests"] += 1
        model["tokens"] += log.input_tokens + log.output_tokens
        model["cost_usd"] += float(log.cost_usd) if log.status == "success" else 0.0
        model["errors"] += 1 if log.status != "success" else 0
        model["fallbacks"] += 1 if log.fallback_used else 0

        provider = by_provider.setdefault(
            log.provider or "unknown",
            {"provider": log.provider or "unknown", "requests": 0, "tokens": 0, "cost_usd": 0.0},
        )
        provider["requests"] += 1
        provider["tokens"] += log.input_tokens + log.output_tokens
        provider["cost_usd"] += float(log.cost_usd) if log.status == "success" else 0.0

        if log.error_category:
            by_error[log.error_category] += 1

    for entry in [*by_team.values(), *by_model.values(), *by_provider.values()]:
        entry["cost_usd"] = round(entry["cost_usd"], 6)
    return {
        "by_team": sorted(by_team.values(), key=lambda item: item["requests"], reverse=True),
        "by_model": sorted(by_model.values(), key=lambda item: item["requests"], reverse=True),
        "by_provider": sorted(
            by_provider.values(), key=lambda item: item["requests"], reverse=True
        ),
        "by_error": [
            {"category": category, "count": count}
            for category, count in sorted(by_error.items(), key=lambda item: item[1], reverse=True)
        ],
    }


def routing_status(logs: list[RequestLog], registry: dict) -> list[dict]:
    grouped: dict[str, list[RequestLog]] = defaultdict(list)
    for log in logs:
        grouped[log.requested_model].append(log)

    output = []
    for alias, spec in registry.items():
        rows = grouped.get(alias, [])
        errors = sum(1 for log in rows if log.status != "success")
        fallbacks = sum(1 for log in rows if log.fallback_used)
        if not rows:
            status = "unknown"
        elif spec.is_simulation:
            status = "simulation"
        elif errors / len(rows) >= 0.5:
            status = "degraded"
        elif errors:
            status = "watch"
        else:
            status = "healthy"
        output.append(
            {
                "alias": alias,
                "status": status,
                "requests_24h": len(rows),
                "errors_24h": errors,
                "fallbacks_24h": fallbacks,
                "last_error": next(
                    (
                        {
                            "category": log.error_category,
                            "message": log.error_message,
                            "at": iso_utc(log.created_at),
                        }
                        for log in rows
                        if log.status != "success"
                    ),
                    None,
                ),
            }
        )
    return output


async def overview(session: AsyncSession, registry: dict) -> dict:
    now = utcnow()
    window_start = now - timedelta(hours=24)
    previous_start = now - timedelta(hours=48)

    current_logs = await load_logs(session, start=window_start, end=now)
    previous_logs = await load_logs(session, start=previous_start, end=window_start)
    recent = await load_logs(session, start=now - timedelta(days=30), limit=8)

    team_count = int(
        await session.scalar(select(func.count(Team.id)).where(Team.active.is_(True))) or 0
    )
    return {
        "generated_at": iso_utc(now),
        "window": "24h",
        "totals": summarize(current_logs),
        "previous": summarize(previous_logs),
        "active_teams": team_count,
        "configured_models": len(registry),
        "routing": routing_status(current_logs, registry),
        "recent": [log_to_dict(log) for log in recent],
    }


async def team_usage_rows(session: AsyncSession, teams: list[Team]) -> list[dict]:
    now = utcnow()
    month_logs = await load_logs(session, start=month_start(now), end=now)
    today = day_start(now)
    by_team: dict[str, list[RequestLog]] = defaultdict(list)
    for log in month_logs:
        by_team[log.team_id].append(log)

    team_ids = [team.id for team in teams]
    hydrated = {}
    if team_ids:
        rows = await session.execute(
            select(Team).options(selectinload(Team.keys)).where(Team.id.in_(team_ids))
        )
        hydrated = {team.id: team for team in rows.scalars().all()}

    output = []
    for team in teams:
        team = hydrated.get(team.id, team)
        logs = by_team.get(team.id, [])
        spend = sum(float(log.cost_usd) for log in logs if log.status == "success")
        today_logs = [log for log in logs if log.created_at >= today]
        output.append(
            {
                "id": team.id,
                "name": team.name,
                "slug": team.slug,
                "description": team.description,
                "is_demo": team.is_demo,
                "active": team.active,
                "created_at": iso_utc(team.created_at),
                "limits": {
                    "rpm": team.rpm_limit,
                    "burst": team.burst_limit,
                    "daily_request_limit": team.daily_request_limit,
                    "daily_token_limit": team.daily_token_limit,
                    "max_output_tokens": team.max_output_tokens,
                    "allowed_models": team.allowed_models or [],
                },
                "budget": budget_snapshot(team, spend).to_dict(),
                "usage": {
                    "month_requests": len(logs),
                    "month_tokens": sum(log.input_tokens + log.output_tokens for log in logs),
                    "today_requests": len(today_logs),
                    "today_tokens": sum(log.input_tokens + log.output_tokens for log in today_logs),
                },
                "keys": [
                    {
                        "id": key.id,
                        "name": key.name,
                        "prefix": key.key_prefix,
                        "created_at": iso_utc(key.created_at),
                        "last_used_at": iso_utc(key.last_used_at),
                        "revoked_at": iso_utc(key.revoked_at),
                    }
                    for key in sorted(team.keys, key=lambda item: item.created_at, reverse=True)
                ],
            }
        )
    return output
