#!/usr/bin/env python3
"""End-to-end demonstration of the ModelGate gateway.

Runs, in order:
  1. a normal chat completion
  2. a simulated primary-model failure that is answered by the backup model
  3. a burst of requests that trips the Redis-backed token bucket
  4. a budget rejection for a temporary zero-budget team
  5. the Prometheus metrics that recorded all of the above

The script only uses the Python standard library. It reads DEMO_TEAM_KEY and
ADMIN_PASSWORD from the environment, falling back to the repository .env file.
Secrets are never printed.

Usage:
    API_URL=http://localhost:8000 ./scripts/demo.py
    API_URL=https://api.example.com ./scripts/demo.py
"""

from __future__ import annotations

import argparse
import concurrent.futures
import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BUDGET_TEAM_SLUG = "budget-check-demo"


def env_value(name: str) -> str | None:
    value = os.environ.get(name)
    if value:
        return value
    env_file = ROOT / ".env"
    if env_file.exists():
        for line in env_file.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if line.startswith(f"{name}="):
                value = line.split("=", 1)[1].strip().strip("\"'")
                if value:
                    return value
    return None


def call(
    base: str,
    method: str,
    path: str,
    *,
    token: str | None = None,
    payload: dict | None = None,
    timeout: int = 120,
) -> tuple[int, dict | str, dict[str, str]]:
    body = json.dumps(payload).encode() if payload is not None else None
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    request = urllib.request.Request(
        f"{base}{path}", data=body, headers=headers, method=method
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            raw = response.read().decode("utf-8", errors="replace")
            status = response.status
            response_headers = dict(response.headers)
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="replace")
        status = exc.code
        response_headers = dict(exc.headers)
    try:
        parsed: dict | str = json.loads(raw)
    except json.JSONDecodeError:
        parsed = raw
    return status, parsed, response_headers


def section(title: str) -> None:
    print(f"\n=== {title} ===")


def check(condition: bool, message: str) -> None:
    if condition:
        print(f"  PASS  {message}")
    else:
        print(f"  FAIL  {message}")
        raise SystemExit(1)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--api-url",
        default=os.environ.get("API_URL", "http://localhost:8000"),
        help="Gateway base URL (default: %(default)s)",
    )
    parser.add_argument(
        "--skip-budget",
        action="store_true",
        help="Skip the admin-only budget rejection check",
    )
    args = parser.parse_args()
    base = args.api_url.rstrip("/")

    demo_key = env_value("DEMO_TEAM_KEY") or env_value("MODELGATE_DEMO_KEY")
    if not demo_key:
        print("DEMO_TEAM_KEY is not set. Add it to .env or export it.", file=sys.stderr)
        return 2

    section("Health")
    status, health, _ = call(base, "GET", "/api/health")
    check(status == 200, f"health endpoint returned HTTP {status}")
    mode = health.get("mode") if isinstance(health, dict) else None
    print(f"  mode={mode}")

    section("1. Normal request")
    status, body, headers = call(
        base,
        "POST",
        "/v1/chat/completions",
        token=demo_key,
        payload={
            "model": "modelgate-fast",
            "messages": [{"role": "user", "content": "Reply with the single word: ready"}],
            "max_tokens": 16,
        },
    )
    check(status == 200, f"completion returned HTTP {status}")
    meta = body["modelgate"]
    print(f"  served={meta['served_model']} provider={meta['provider']} cost_source={meta['usage']['cost_source']}")
    print(f"  tokens={meta['usage']['total_tokens']} latency={meta['latency_ms']} ms")

    section("2. Simulated primary failure and backup model")
    status, body, _ = call(
        base,
        "POST",
        "/v1/chat/completions",
        token=demo_key,
        payload={
            "model": "modelgate-sim-fail",
            "messages": [{"role": "user", "content": "Show the backup path"}],
            "max_tokens": 16,
        },
    )
    check(status == 200, f"fallback request returned HTTP {status}")
    fallback = body["modelgate"]["fallback"]
    check(bool(fallback.get("used")), "the backup model answered")
    print(f"  from={fallback.get('from')} to={fallback.get('to')}")

    section("3. Redis token-bucket rejection")
    statuses: list[int] = []
    retry_after = None

    def burst_request(_: int) -> tuple[int, str | None]:
        status, _, response_headers = call(
            base,
            "POST",
            "/v1/chat/completions",
            token=demo_key,
            payload={
                "model": "modelgate-fast",
                "messages": [{"role": "user", "content": "ping"}],
                "max_tokens": 1,
            },
            timeout=60,
        )
        return status, response_headers.get("Retry-After") or response_headers.get(
            "retry-after"
        )

    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        for status, header in pool.map(burst_request, range(8)):
            statuses.append(status)
            if status == 429 and header:
                retry_after = header
    check(429 in statuses, f"burst produced a 429 (statuses: {sorted(statuses)})")
    print(f"  Retry-After={retry_after or 'not provided'}")

    if not args.skip_budget:
        section("4. Budget rejection (admin only)")
        admin_password = env_value("ADMIN_PASSWORD")
        if not admin_password:
            print("  SKIP  ADMIN_PASSWORD is not set")
        else:
            status, login, _ = call(
                base,
                "POST",
                "/api/admin/login",
                payload={"password": admin_password},
            )
            check(status == 200, f"admin login returned HTTP {status}")
            admin_token = login["access_token"]

            created = call(
                base,
                "POST",
                "/api/teams",
                token=admin_token,
                payload={
                    "name": "Budget check demo",
                    "slug": BUDGET_TEAM_SLUG,
                    "description": "Temporary team used by scripts/demo.py",
                    "monthly_budget_usd": 0,
                    "rpm_limit": 5,
                    "burst_limit": 2,
                },
            )
            if created[0] == 409:
                status, teams, _ = call(base, "GET", "/api/teams", token=admin_token)
                check(status == 200, "listed existing teams")
                team = next(t for t in teams["data"] if t["slug"] == BUDGET_TEAM_SLUG)
                team_id = team["id"]
                call(
                    base,
                    "PATCH",
                    f"/api/teams/{team_id}",
                    token=admin_token,
                    payload={"monthly_budget_usd": 0, "active": True},
                )
            else:
                check(created[0] == 201, f"temporary team created (HTTP {created[0]})")
                team_id = created[1]["id"]

            status, key_body, _ = call(
                base,
                "POST",
                f"/api/teams/{team_id}/keys",
                token=admin_token,
                payload={"name": "budget-check"},
            )
            check(status == 201, f"temporary key created (HTTP {status})")
            temp_key = key_body["key"]
            temp_key_id = key_body["id"]

            status, rejection, _ = call(
                base,
                "POST",
                "/v1/chat/completions",
                token=temp_key,
                payload={
                    "model": "modelgate-fast",
                    "messages": [{"role": "user", "content": "should be blocked"}],
                    "max_tokens": 1,
                },
            )
            check(status == 402, f"budget rejection returned HTTP {status}")
            print(f"  category={rejection['modelgate']['category']}")

            call(base, "POST", f"/api/keys/{temp_key_id}/revoke", token=admin_token)
            call(
                base,
                "PATCH",
                f"/api/teams/{team_id}",
                token=admin_token,
                payload={"active": False},
            )
            print("  temporary key revoked and team deactivated")

    section("5. Prometheus metrics")
    status, metrics, _ = call(base, "GET", "/metrics", timeout=30)
    check(status == 200, f"metrics endpoint returned HTTP {status}")
    text = metrics if isinstance(metrics, str) else ""
    for metric in (
        "modelgate_gateway_requests_total",
        "modelgate_gateway_tokens_total",
        "modelgate_gateway_fallbacks_total",
        "modelgate_gateway_rejections_total",
    ):
        check(metric in text, f"{metric} is exposed")

    print("\nDemo complete. All checks passed.")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except urllib.error.URLError as exc:
        print(f"Could not reach the gateway: {exc}", file=sys.stderr)
        raise SystemExit(1) from exc
