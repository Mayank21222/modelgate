"""Durable budget and quota accounting backed by PostgreSQL/SQLite counters.

Spend and admission quotas are stored in ``usage_counters`` rows that are never
deleted by log retention. Before a provider call the gateway reserves one daily
request slot and an estimated maximum cost under a row lock; the actual cost
and tokens are settled after the call. Rejected requests never reserve a slot.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta
from decimal import Decimal

from sqlalchemy import case, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from .models import RequestLog, Team, UsageCounter, utcnow

REJECTED_REQUEST_STATUSES = (400, 401, 402, 403, 429)


@dataclass
class BudgetSnapshot:
    monthly_budget_usd: float
    month_spend_usd: float
    remaining_usd: float
    utilization: float
    status: str  # ok | warning | exceeded

    def to_dict(self) -> dict:
        return {
            "monthly_budget_usd": round(self.monthly_budget_usd, 4),
            "month_spend_usd": round(self.month_spend_usd, 6),
            "remaining_usd": round(self.remaining_usd, 6),
            "utilization": round(self.utilization, 4),
            "status": self.status,
        }


def month_start(now: datetime | None = None) -> datetime:
    now = now or utcnow()
    return now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)


def day_start(now: datetime | None = None) -> datetime:
    now = now or utcnow()
    return now.replace(hour=0, minute=0, second=0, microsecond=0)


def budget_snapshot(team: Team, spend: Decimal | float) -> BudgetSnapshot:
    budget = float(team.monthly_budget_usd or 0)
    spent = float(spend or 0)
    remaining = max(0.0, budget - spent)
    utilization = (spent / budget) if budget > 0 else (1.0 if spent > 0 else 0.0)
    if spent >= budget and budget >= 0:
        status = "exceeded"
    elif utilization >= 0.8:
        status = "warning"
    else:
        status = "ok"
    return BudgetSnapshot(
        monthly_budget_usd=budget,
        month_spend_usd=spent,
        remaining_usd=remaining,
        utilization=min(utilization, 1.0),
        status=status,
    )


async def _get_or_create_counter(
    session: AsyncSession,
    team_id: str,
    window_type: str,
    start: datetime,
) -> UsageCounter:
    counter = await session.scalar(
        select(UsageCounter)
        .where(
            UsageCounter.team_id == team_id,
            UsageCounter.window_type == window_type,
            UsageCounter.window_start == start,
        )
        .with_for_update()
    )
    if counter is not None:
        return counter
    try:
        async with session.begin_nested():
            session.add(
                UsageCounter(
                    team_id=team_id,
                    window_type=window_type,
                    window_start=start,
                    spend_usd=Decimal("0"),
                    requests=0,
                    tokens=0,
                )
            )
            await session.flush()
    except IntegrityError:
        # Another concurrent request created the row first; lock and read it.
        pass
    counter = await session.scalar(
        select(UsageCounter)
        .where(
            UsageCounter.team_id == team_id,
            UsageCounter.window_type == window_type,
            UsageCounter.window_start == start,
        )
        .with_for_update()
    )
    if counter is None:  # pragma: no cover - defensive, should never happen
        raise RuntimeError(f"Could not create {window_type} usage counter for team {team_id}.")
    return counter


async def month_spend_usd(
    session: AsyncSession, team_id: str, now: datetime | None = None
) -> float:
    value = await session.scalar(
        select(UsageCounter.spend_usd).where(
            UsageCounter.team_id == team_id,
            UsageCounter.window_type == "month",
            UsageCounter.window_start == month_start(now),
        )
    )
    return float(value or 0)


async def today_usage(
    session: AsyncSession, team_id: str, now: datetime | None = None
) -> tuple[int, int]:
    """Return (admitted_request_count, token_count) for the current UTC day."""
    row = await session.execute(
        select(UsageCounter.requests, UsageCounter.tokens).where(
            UsageCounter.team_id == team_id,
            UsageCounter.window_type == "day",
            UsageCounter.window_start == day_start(now),
        )
    )
    result = row.one_or_none()
    if result is None:
        return 0, 0
    return int(result[0] or 0), int(result[1] or 0)


async def load_usage_counters(
    session: AsyncSession, team_ids: list[str], now: datetime | None = None
) -> dict[str, dict[str, float | int]]:
    """Return durable month/day counters for the requested teams."""
    if not team_ids:
        return {}
    now = now or utcnow()
    m_start = month_start(now)
    d_start = day_start(now)
    rows = (
        await session.execute(
            select(UsageCounter).where(
                UsageCounter.team_id.in_(team_ids),
                UsageCounter.window_start.in_([m_start, d_start]),
            )
        )
    ).scalars()
    output: dict[str, dict[str, float | int]] = {
        team_id: {
            "month_spend_usd": 0.0,
            "month_requests": 0,
            "month_tokens": 0,
            "today_requests": 0,
            "today_tokens": 0,
        }
        for team_id in team_ids
    }
    for row in rows:
        entry = output.setdefault(
            row.team_id,
            {
                "month_spend_usd": 0.0,
                "month_requests": 0,
                "month_tokens": 0,
                "today_requests": 0,
                "today_tokens": 0,
            },
        )
        if row.window_type == "month" and row.window_start == m_start:
            entry["month_spend_usd"] = float(row.spend_usd or 0)
            entry["month_requests"] = int(row.requests or 0)
            entry["month_tokens"] = int(row.tokens or 0)
        elif row.window_type == "day" and row.window_start == d_start:
            entry["today_requests"] = int(row.requests or 0)
            entry["today_tokens"] = int(row.tokens or 0)
    return output


@dataclass
class Reservation:
    month_start: datetime
    day_start: datetime
    reserved_usd: float


@dataclass
class QuotaDecision:
    allowed: bool
    reason: str | None = None
    detail: str | None = None
    today_requests: int = 0
    today_tokens: int = 0
    snapshot: BudgetSnapshot | None = None
    reservation: Reservation | None = None


async def reserve_quota(
    session: AsyncSession,
    team: Team,
    now: datetime | None = None,
    *,
    reserve_cost_usd: float = 0.0,
) -> QuotaDecision:
    """Atomically check limits and reserve one request plus estimated spend.

    The counter rows are locked until commit, so concurrent requests cannot all
    pass the same stale budget snapshot. Rejections leave the counters unchanged.
    """
    now = now or utcnow()
    m_start = month_start(now)
    d_start = day_start(now)
    month_counter = await _get_or_create_counter(session, team.id, "month", m_start)
    day_counter = await _get_or_create_counter(session, team.id, "day", d_start)

    spend = float(month_counter.spend_usd or 0)
    snapshot = budget_snapshot(team, spend)
    today_requests = int(day_counter.requests or 0)
    today_tokens = int(day_counter.tokens or 0)
    budget = float(team.monthly_budget_usd or 0)
    reserve = max(0.0, round(float(reserve_cost_usd), 6))

    if budget <= 0:
        return QuotaDecision(
            allowed=False,
            reason="budget_exceeded",
            detail="This team has a zero monthly budget. Ask an administrator to raise it.",
            today_requests=today_requests,
            today_tokens=today_tokens,
            snapshot=snapshot,
        )
    if snapshot.status == "exceeded":
        return QuotaDecision(
            allowed=False,
            reason="budget_exceeded",
            detail=(
                f"Monthly budget of ${snapshot.monthly_budget_usd:.2f} is exhausted "
                f"(${snapshot.month_spend_usd:.4f} spent)."
            ),
            today_requests=today_requests,
            today_tokens=today_tokens,
            snapshot=snapshot,
        )
    if spend + reserve > budget + 1e-9:
        return QuotaDecision(
            allowed=False,
            reason="budget_exceeded",
            detail=(
                f"Monthly budget of ${budget:.2f} cannot cover the estimated cost "
                f"(${reserve:.4f}) of this request. "
                f"${snapshot.month_spend_usd:.4f} is already spent."
            ),
            today_requests=today_requests,
            today_tokens=today_tokens,
            snapshot=snapshot,
        )
    if team.daily_request_limit is not None and today_requests >= team.daily_request_limit:
        return QuotaDecision(
            allowed=False,
            reason="daily_request_limit",
            detail=f"Daily request limit of {team.daily_request_limit} reached.",
            today_requests=today_requests,
            today_tokens=today_tokens,
            snapshot=snapshot,
        )
    if team.daily_token_limit is not None and today_tokens >= team.daily_token_limit:
        return QuotaDecision(
            allowed=False,
            reason="daily_token_limit",
            detail=f"Daily token quota of {team.daily_token_limit:,} reached.",
            today_requests=today_requests,
            today_tokens=today_tokens,
            snapshot=snapshot,
        )

    month_counter.spend_usd = Decimal(str(round(spend + reserve, 6)))
    month_counter.requests = int(month_counter.requests or 0) + 1
    day_counter.requests = today_requests + 1
    await session.commit()
    return QuotaDecision(
        allowed=True,
        today_requests=today_requests + 1,
        today_tokens=today_tokens,
        snapshot=snapshot,
        reservation=Reservation(
            month_start=m_start,
            day_start=d_start,
            reserved_usd=reserve,
        ),
    )


async def settle_reservation(
    session: AsyncSession,
    team_id: str,
    reservation: Reservation,
    *,
    actual_cost_usd: float,
    input_tokens: int = 0,
    output_tokens: int = 0,
) -> None:
    """Settle actual cost/tokens against a reservation and release the rest."""
    month_counter = await _get_or_create_counter(session, team_id, "month", reservation.month_start)
    day_counter = await _get_or_create_counter(session, team_id, "day", reservation.day_start)
    actual_cost = max(0.0, round(float(actual_cost_usd), 6))
    delta = Decimal(str(round(actual_cost - reservation.reserved_usd, 6)))
    current_spend = Decimal(str(month_counter.spend_usd or 0))
    month_counter.spend_usd = max(Decimal("0"), current_spend + delta)
    tokens = max(0, int(input_tokens) + int(output_tokens))
    month_counter.tokens = int(month_counter.tokens or 0) + tokens
    day_counter.tokens = int(day_counter.tokens or 0) + tokens
    await session.commit()


async def backfill_usage_counters(
    sessionmaker: async_sessionmaker[AsyncSession], now: datetime | None = None
) -> None:
    """Seed counters from existing logs once, so upgrades keep current spend."""
    now = now or utcnow()
    m_start = month_start(now)
    d_start = day_start(now)
    async with sessionmaker() as session:
        team_ids = list((await session.execute(select(Team.id))).scalars().all())
        changed = False
        for team_id in team_ids:
            existing_month = await session.scalar(
                select(UsageCounter).where(
                    UsageCounter.team_id == team_id,
                    UsageCounter.window_type == "month",
                    UsageCounter.window_start == m_start,
                )
            )
            if existing_month is None:
                spend, requests_count, tokens = (
                    await session.execute(
                        select(
                            func.coalesce(func.sum(RequestLog.cost_usd), 0),
                            func.count(RequestLog.request_id),
                            func.coalesce(
                                func.sum(RequestLog.input_tokens + RequestLog.output_tokens), 0
                            ),
                        ).where(RequestLog.team_id == team_id, RequestLog.created_at >= m_start)
                    )
                ).one()
                session.add(
                    UsageCounter(
                        team_id=team_id,
                        window_type="month",
                        window_start=m_start,
                        spend_usd=Decimal(str(spend or 0)),
                        requests=int(requests_count or 0),
                        tokens=int(tokens or 0),
                    )
                )
                changed = True
            existing_day = await session.scalar(
                select(UsageCounter).where(
                    UsageCounter.team_id == team_id,
                    UsageCounter.window_type == "day",
                    UsageCounter.window_start == d_start,
                )
            )
            if existing_day is None:
                requests_count, tokens = (
                    await session.execute(
                        select(
                            func.coalesce(
                                func.sum(
                                    case(
                                        (
                                            RequestLog.http_status.in_(REJECTED_REQUEST_STATUSES),
                                            0,
                                        ),
                                        else_=1,
                                    )
                                ),
                                0,
                            ),
                            func.coalesce(
                                func.sum(RequestLog.input_tokens + RequestLog.output_tokens), 0
                            ),
                        ).where(RequestLog.team_id == team_id, RequestLog.created_at >= d_start)
                    )
                ).one()
                session.add(
                    UsageCounter(
                        team_id=team_id,
                        window_type="day",
                        window_start=d_start,
                        spend_usd=Decimal("0"),
                        requests=int(requests_count or 0),
                        tokens=int(tokens or 0),
                    )
                )
                changed = True
        if changed:
            await session.commit()


def retention_cutoff(days: int, now: datetime | None = None) -> datetime:
    return (now or utcnow()) - timedelta(days=max(1, days))
