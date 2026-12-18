"""Cross-instance Redis proof.

This is the test that demonstrates the limiter is actually shared through
Redis, not a process-local dictionary. It requires a real Redis server:

    REDIS_URL=redis://localhost:6379/0 pytest -m integration tests/test_redis_integration.py

It is skipped automatically when Redis is unavailable.
"""

from __future__ import annotations

import os
import uuid

import pytest
from redis.asyncio import Redis
from redis.exceptions import RedisError

from app.rate_limit import TokenBucketLimiter

REDIS_URL = os.environ.get("REDIS_URL", "redis://localhost:6379/15")


async def _redis_available() -> bool:
    client = Redis.from_url(REDIS_URL, decode_responses=True, socket_connect_timeout=1)
    try:
        await client.ping()
        return True
    except (RedisError, OSError):
        return False
    finally:
        await client.aclose()


@pytest.mark.integration
@pytest.mark.asyncio
async def test_token_bucket_state_is_shared_across_limiter_instances():
    if not await _redis_available():
        pytest.skip("Redis is not available")

    scope = f"test:{uuid.uuid4().hex}"
    key = f"modelgate:rl:{scope}"
    client_a = Redis.from_url(REDIS_URL, decode_responses=True)
    client_b = Redis.from_url(REDIS_URL, decode_responses=True)
    limiter_a = TokenBucketLimiter(client_a)
    limiter_b = TokenBucketLimiter(client_b)
    try:
        # Capacity 3, refill tiny so the bucket cannot meaningfully refill.
        decisions = []
        for limiter in (limiter_a, limiter_b, limiter_a, limiter_b):
            decisions.append(await limiter.consume(scope=scope, capacity=3, rpm=1, ttl_seconds=60))
        assert [d.allowed for d in decisions] == [True, True, True, False]
        assert decisions[-1].retry_after >= 1
        # rpm=1 still refills slowly, so allow a small fraction of a token for
        # the time Redis TIME can advance between calls under load.
        assert decisions[0].remaining == pytest.approx(2.0, abs=0.05)
        assert decisions[1].remaining == pytest.approx(1.0, abs=0.05)
        assert decisions[2].remaining == pytest.approx(0.0, abs=0.05)

        assert await client_a.exists(key) == 1
        ttl = await client_a.ttl(key)
        assert 0 < ttl <= 60
        stored = await client_a.hgetall(key)
        assert "tokens" in stored and "ts" in stored
    finally:
        await client_a.delete(key)
        await client_a.aclose()
        await client_b.aclose()


@pytest.mark.integration
@pytest.mark.asyncio
async def test_refill_over_time():
    if not await _redis_available():
        pytest.skip("Redis is not available")

    scope = f"test-refill:{uuid.uuid4().hex}"
    client = Redis.from_url(REDIS_URL, decode_responses=True)
    limiter = TokenBucketLimiter(client)
    try:
        # 60 rpm -> 1 token/second, capacity 1.
        first = await limiter.consume(scope=scope, capacity=1, rpm=60)
        assert first.allowed is True
        second = await limiter.consume(scope=scope, capacity=1, rpm=60)
        assert second.allowed is False
        import asyncio

        await asyncio.sleep(1.1)
        third = await limiter.consume(scope=scope, capacity=1, rpm=60)
        assert third.allowed is True
    finally:
        await client.delete(f"modelgate:rl:{scope}")
        await client.aclose()
