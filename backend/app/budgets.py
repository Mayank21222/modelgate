"""Budget and quota checks backed by PostgreSQL application data.

Cost is estimated: LiteLLM's cost map is used when it returns a response-cost
header, otherwise a documented local table is used, otherwise the cost is
recorded as 0 with cost_source=none. This is not a provider invoice.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta
from decimal import Decimal

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from .models import RequestLog, Team, utcnow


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


async def month_spend_usd(
    session: AsyncSession, team_id: str, now: datetime | None = None
) -> float:
    value = await session.scalar(
        select(func.coalesce(func.sum(RequestLog.cost_usd), 0)).where(
            RequestLog.team_id == team_id,
            RequestLog.status == "success",
            RequestLog.created_at >= month_start(now),
        )
    )
    return float(value or 0)


async def today_usage(
    session: AsyncSession, team_id: str, now: datetime | None = None
) -> tuple[int, int]:
    """Return (request_count, token_count) for the current UTC day."""
    start = day_start(now)
    row = await session.execute(
        select(
            func.count(RequestLog.request_id),
            func.coalesce(func.sum(RequestLog.input_tokens + RequestLog.output_tokens), 0),
        ).where(RequestLog.team_id == team_id, RequestLog.created_at >= start)
    )
    requests, tokens = row.one()
    return int(requests or 0), int(tokens or 0)


@dataclass
class QuotaDecision:
    allowed: bool
    reason: str | None = None
    detail: str | None = None
    today_requests: int = 0
    today_tokens: int = 0
    snapshot: BudgetSnapshot | None = None


async def evaluate_quotas(
    session: AsyncSession, team: Team, now: datetime | None = None
) -> QuotaDecision:
    now = now or utcnow()
    spend = await month_spend_usd(session, team.id, now)
    snapshot = budget_snapshot(team, spend)
    today_requests, today_tokens = await today_usage(session, team.id, now)

    if float(team.monthly_budget_usd or 0) <= 0:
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
    return QuotaDecision(
        allowed=True,
        today_requests=today_requests,
        today_tokens=today_tokens,
        snapshot=snapshot,
    )


def retention_cutoff(days: int, now: datetime | None = None) -> datetime:
    return (now or utcnow()) - timedelta(days=max(1, days))
