"""Redis-backed token bucket rate limiting.

The bucket is a single Redis hash per team and the refill/consume operation is
one Lua script, so N backend instances share exactly the same state. Redis'
clock is used inside the script to avoid host clock skew. If Redis is
unavailable the gateway fails closed with 503 rather than silently falling back
to a process-local dictionary.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING

if TYPE_CHECKING:  # pragma: no cover
    from redis.asyncio import Redis

TOKEN_BUCKET_LUA = """
local key = KEYS[1]
local capacity = tonumber(ARGV[1])
local refill_per_second = tonumber(ARGV[2])
local cost = tonumber(ARGV[3])
local ttl = tonumber(ARGV[4])

local time = redis.call('TIME')
local now = tonumber(time[1]) + tonumber(time[2]) / 1000000

local data = redis.call('HMGET', key, 'tokens', 'ts')
local tokens = tonumber(data[1])
local ts = tonumber(data[2])
if tokens == nil then
  tokens = capacity
  ts = now
end

local elapsed = math.max(0, now - ts)
tokens = math.min(capacity, tokens + elapsed * refill_per_second)

local allowed = 0
if tokens >= cost then
  tokens = tokens - cost
  allowed = 1
end

redis.call('HSET', key, 'tokens', tokens, 'ts', now)
redis.call('EXPIRE', key, ttl)

local retry_after = 0
if tokens < cost and refill_per_second > 0 then
  retry_after = math.ceil((cost - tokens) / refill_per_second)
end

return {allowed, math.floor(tokens * 1000), retry_after}
"""


@dataclass(frozen=True)
class RateLimitResult:
    allowed: bool
    limit: int
    remaining: float
    retry_after: int
    capacity: int
    rpm: int


class TokenBucketLimiter:
    def __init__(self, redis: Redis):
        self.redis = redis
        self._script = redis.register_script(TOKEN_BUCKET_LUA)

    async def consume(
        self,
        *,
        scope: str,
        capacity: int,
        rpm: int,
        cost: int = 1,
        ttl_seconds: int = 120,
    ) -> RateLimitResult:
        capacity = max(1, int(capacity))
        rpm = max(1, int(rpm))
        refill = rpm / 60.0
        allowed, remaining_milli, retry_after = await self._script(
            keys=[f"modelgate:rl:{scope}"],
            args=[capacity, refill, cost, ttl_seconds],
        )
        return RateLimitResult(
            allowed=bool(int(allowed)),
            limit=capacity,
            remaining=max(0.0, int(remaining_milli) / 1000.0),
            retry_after=int(retry_after),
            capacity=capacity,
            rpm=rpm,
        )


async def create_redis(url: str) -> Redis:
    from redis.asyncio import Redis

    return Redis.from_url(url, decode_responses=True, socket_connect_timeout=3, socket_timeout=3)
