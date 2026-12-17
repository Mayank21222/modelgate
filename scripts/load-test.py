#!/usr/bin/env python3
"""Small local load test for the ModelGate gateway.

Uses only the Python standard library and the existing demo team key from .env.
It never prints secrets. It is intended to exercise concurrency, rate limits
and latency before a demo or deployment; it is not a production benchmark.

Usage:
    python scripts/load-test.py --requests 50 --concurrency 10
    python scripts/load-test.py --url http://localhost:8000 --model modelgate-fast
"""

from __future__ import annotations

import argparse
import json
import os
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from statistics import mean


def read_env(name: str) -> str:
    if os.environ.get(name):
        return os.environ[name]
    env_file = Path(__file__).resolve().parent.parent / ".env"
    if not env_file.exists():
        return ""
    for line in env_file.read_text(encoding="utf-8").splitlines():
        if line.startswith(name + "="):
            return line.split("=", 1)[1].strip().strip('"').strip("'")
    return ""


def percentile(values: list[float], p: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    index = max(0, min(len(ordered) - 1, int(round((p / 100) * (len(ordered) - 1)))))
    return ordered[index]


def send_one(url: str, key: str, model: str, prompt: str) -> tuple[int, float, str]:
    payload = json.dumps(
        {
            "model": model,
            "messages": [{"role": "user", "content": prompt}],
            "max_tokens": 32,
        }
    ).encode()
    request = urllib.request.Request(
        f"{url}/v1/chat/completions",
        data=payload,
        method="POST",
        headers={
            "Authorization": f"Bearer {key}",
            "Content-Type": "application/json",
        },
    )
    started = time.perf_counter()
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            response.read()
            status = response.status
    except urllib.error.HTTPError as error:
        error.read()
        status = error.code
    except Exception:
        status = 0
    return status, (time.perf_counter() - started) * 1000, prompt


def main() -> int:
    parser = argparse.ArgumentParser(description="Local ModelGate load test")
    parser.add_argument("--url", default="http://localhost:8000")
    parser.add_argument("--key", default=read_env("DEMO_TEAM_KEY"))
    parser.add_argument("--model", default="modelgate-fast")
    parser.add_argument("--requests", type=int, default=20)
    parser.add_argument("--concurrency", type=int, default=4)
    parser.add_argument("--prompt", default="Load test prompt.")
    args = parser.parse_args()

    if not args.key:
        print("DEMO_TEAM_KEY is not set. Export it or add it to .env.")
        return 2
    if args.requests < 1 or args.concurrency < 1:
        print("--requests and --concurrency must be at least 1.")
        return 2

    started = time.perf_counter()
    with ThreadPoolExecutor(max_workers=args.concurrency) as pool:
        results = list(
            pool.map(
                lambda _: send_one(args.url.rstrip("/"), args.key, args.model, args.prompt),
                range(args.requests),
            )
        )
    elapsed = time.perf_counter() - started

    statuses: dict[int, int] = {}
    latencies = []
    for status, latency, _ in results:
        statuses[status] = statuses.get(status, 0) + 1
        if status:
            latencies.append(latency)

    print(f"Requests: {args.requests}  Concurrency: {args.concurrency}  Elapsed: {elapsed:.2f}s")
    print(f"Throughput: {args.requests / elapsed:.1f} req/s")
    print("Status counts: " + ", ".join(f"{code or 'network'}={count}" for code, count in sorted(statuses.items())))
    if latencies:
        print(
            "Latency ms: "
            f"avg={mean(latencies):.1f} p50={percentile(latencies, 50):.1f} "
            f"p95={percentile(latencies, 95):.1f} max={max(latencies):.1f}"
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
