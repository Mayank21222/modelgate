# ModelGate

[![CI](https://github.com/Mayank21222/modelgate/actions/workflows/ci.yml/badge.svg)](https://github.com/Mayank21222/modelgate/actions/workflows/ci.yml)

A multi-tenant LLM gateway you can actually inspect: an OpenAI-compatible API, per-team virtual keys, Redis token buckets, monthly budgets, request analytics, traces and a Next.js operator dashboard — with **LiteLLM as the provider engine** and **Google Gemini** as the only configured provider.

The project is a reference implementation, not a hosted product. It runs end to end in Docker with **no Gemini key** by answering in a clearly labelled demo mode, and switches to real Gemini traffic when `GEMINI_API_KEY` is present.

**Status:** the full stack is verified locally. The dashboard is redeployed on Vercel (2026-12-18). **Demo build note:** dashboard authentication is disabled, so the dashboard opens without a password and all dashboard mutations are open. Older sections below that mention dashboard sign-in or admin/viewer roles describe the earlier build. The API still needs a permanent host, so the public dashboard is bridged to the local Docker stack through a tunnel; `scripts/tunnel-sync.sh` detects and repairs the bridge (Cloudflare quick tunnel over HTTP/2 with a Tunnelmole fallback when Cloudflare is not reachable) and can update Vercel automatically. Pushes to `main` deploy the dashboard through the GitHub Actions `deploy` job using Vercel OIDC, so no Vercel token is stored in GitHub. Details and exact Railway + Vercel steps are in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md). Source and CI: <https://github.com/Mayank21222/modelgate>.

### Live dashboard

- **Dashboard:** <https://modelgate-zeta.vercel.app> — Next.js on Vercel, project `modelgate`. The demo build opens without sign-in; there is no dashboard password gate.
- **API:** no permanent host yet. The deployed dashboard calls the FastAPI service running in this repository's Docker stack through a quick tunnel (`cloudflared tunnel --url http://localhost:8000 --protocol http2`, or the Tunnelmole fallback when Cloudflare is not reachable). If the tunnel stops, `./scripts/tunnel-sync.sh` starts a replacement and can sync Vercel; the dashboard also shows its explicit *"Dashboard cannot reach the gateway API"* state with a retry button. The current tunnel URL is the one Vercel's `NEXT_PUBLIC_API_URL` points to; `./scripts/tunnel-sync.sh --check` prints it.
- **API docs:** the FastAPI OpenAPI page is <http://localhost:8000/docs> locally and `/docs` on the current public tunnel URL (shown on the Settings page).
- **Proof it is wired end to end:** `API_URL=<tunnel> ./scripts/demo.py` passes against the public API, the Vercel `/api/playground` route returns `200` without a token and reports `mode=live` with `served_model=gemini/gemini-2.5-flash` and `provider=google`, and `BASE_URL=https://modelgate-zeta.vercel.app node scripts/ui-smoke.mjs` checks the open dashboard. Screenshots in `docs/screenshots/` are captured from the local Docker stack in live mode, plus a light-theme Overview.

To make the deployment permanent, host the API + LiteLLM + PostgreSQL + Redis on a container host (Railway, Render, Fly.io, a VM), then set `NEXT_PUBLIC_API_URL` and `MODELGATE_API_URL` to that HTTPS URL, add the dashboard origin to `CORS_ORIGINS`, and redeploy both halves. Vercel alone cannot run LiteLLM, Redis or PostgreSQL.

## Problem statement

Calling Gemini directly from every app means each team holds its own provider key, there is no shared rate limit or budget, no record of who spent what, and no common error format. ModelGate puts one OpenAI-compatible gateway in front of Gemini so several teams can share the provider with virtual keys, Redis limits, monthly budgets, metadata-only request logs and analytics.

## Why an LLM gateway is useful

- One place to hold the provider key; apps only see their own `sk-mg-…` team key.
- Shared limits and budgets enforced before the provider call, so one team cannot drain the account.
- One OpenAI-compatible API and error envelope, whatever provider sits behind it.
- Request metadata, traces, metrics and fallback records make spend and failures inspectable.

![Overview](docs/screenshots/overview.png)

## What is actually built here

| Layer | Responsibility | Where |
| --- | --- | --- |
| Dashboard | Playground, models, teams, usage, logs, settings | Next.js 16 / React 19 / Tailwind 4 / Recharts |
| Management API | Tenancy, auth, budgets, quotas, analytics, admin | FastAPI + SQLAlchemy 2 (async) |
| Gateway engine | Provider translation, retries, cooldowns, fallback | LiteLLM Proxy (pinned image) |
| State | Teams, hashed keys, request metadata, audit, durable budget counters | PostgreSQL (SQLite in tests) |
| Limits | Atomic token bucket shared across replicas | Redis + Lua script |
| Observability | Metrics, traces, dashboards | Prometheus, OpenTelemetry, Jaeger, Grafana |

**What LiteLLM owns:** `/v1/chat/completions`, Gemini request/response translation, retries, timeouts, deployment cooldowns, model-group fallbacks and normalized provider errors.

**What ModelGate owns:** public `sk-mg-…` keys, teams, Redis rate limiting, USD budgets, daily quotas, request logging, analytics, admin audit and the demo tenant. ModelGate does **not** reimplement routing; it records what LiteLLM reports.

## Gemini integration

Gemini is reached only through LiteLLM's Gemini provider. `GEMINI_API_KEY` stays in the backend and LiteLLM containers and is never put in a `NEXT_PUBLIC_*` variable. Model deployment names are configurable with `GEMINI_PRIMARY_DEPLOYMENT`, `GEMINI_FALLBACK_DEPLOYMENT` and `GEMINI_PRO_DEPLOYMENT` (defaults: `gemini/gemini-2.5-flash`, `gemini/gemini-3.5-flash`, `gemini/gemini-3.1-pro-preview`). Each response records the served model, provider, tokens and cost source. Quota errors, timeouts, invalid requests and provider failures are normalized into the gateway error envelope. With no key, the same control plane runs in clearly labelled demo mode.

### Why LiteLLM is reused

LiteLLM already provides the provider protocol translation, retries, timeouts, deployment cooldowns, model-group fallbacks and normalized provider errors. Reusing it avoids rebuilding a mature gateway engine; ModelGate adds the tenancy, limits, budgets, logging and dashboard layer around it.

### What I implemented myself

The FastAPI management layer (teams, keys, budgets, quotas, analytics, legacy admin login and audit), the Redis Lua token-bucket limiter and durable `usage_counters` accounting, metadata-only request logging, the Next.js dashboard and playground route, the demo/live mode switch, the tunnel bridge helper, the tests and the observability configuration.

## Screens

| Playground (real gateway round trip) | Fallback proof |
| --- | --- |
| ![Playground response](docs/screenshots/playground-response.png) | ![Fallback](docs/screenshots/playground-fallback.png) |

| Models & routing | Teams & keys |
| --- | --- |
| ![Models](docs/screenshots/models.png) | ![Teams](docs/screenshots/teams-admin.png) |

| Usage & analytics | Gateway logs |
| --- | --- |
| ![Usage](docs/screenshots/usage.png) | ![Logs](docs/screenshots/logs.png) |

| Request metadata (no prompt text) | Grafana provisioned dashboard |
| --- | --- |
| ![Log detail](docs/screenshots/logs-detail.png) | ![Grafana](docs/screenshots/grafana.png) |

All screenshots are from the local Docker stack in live mode: the Playground and logs show real Gemini replies, provider cost and backup routing. The Usage page also shows labelled demo traffic from earlier exploration; demo replies are generated by this repository and are always marked `mode=demo` in the UI and API.

### UI states and interactions

| Logs dropdown (icons, hints, selected mark) | Playground model menu |
| --- | --- |
| ![Logs dropdown](docs/screenshots/ui-dropdown-logs.png) | ![Playground dropdown](docs/screenshots/ui-dropdown-playground.png) |

| Mobile navigation | Mobile dropdown and filter layout |
| --- | --- |
| ![Mobile navigation](docs/screenshots/ui-mobile-nav.png) | ![Mobile dropdown](docs/screenshots/ui-dropdown-mobile.png) |

![Mobile overview](docs/screenshots/ui-mobile-overview.png)

## Dashboard UX

- **Custom selects** replace native browser dropdowns on the Logs filters and Playground model picker. They show a menu heading, option count, icons, hints, status badges, a check mark and an accent bar for the saved option. Menus render in a portal, flip above the trigger when space is short, stay inside the viewport on phones and support keyboard use (Enter/Space/Arrows/Home/End/Escape/Tab).
- **Buttons** have distinct primary, ghost and danger styles with hover lift, icon motion, focus rings and disabled clarity. **Segmented controls** use an accent pill and arrow-key navigation.
- **Copy buttons** show a copied state and fall back to `execCommand` when the async clipboard API is blocked.
- **Playground** Reset restores the sample instructions and prompt, so the single-click flow stays usable. The empty response state offers a Restore sample prompt action.
- **Request logs** add a Clear filters action when any filter is active; rows open details with keyboard focus.
- **Modals** move focus into the dialog, trap Tab, label the dialog with its title and description, close on Escape and restore focus on close.
- **Navigation** has a skip-to-content link, `aria-current` on the active page, a skip link target on `main`, and a mobile drawer that closes with Escape and no longer overlaps the version badge.
- **Failure states**: API-unreachable banner, distinct error pages (`app/error.tsx`, `app/global-error.tsx`), custom 404 page, retry cards on Overview, Models, Logs, Usage and Settings when their API fails, loading skeletons and empty states. All motion respects `prefers-reduced-motion`.
- **Demo access**: the dashboard has no sign-in. All pages and mutations are open for this demo build; gateway API keys still protect `/v1/*`.
- **Theme**: a Light/Dark toggle in the sidebar remembers the choice in local storage for that browser. Dark remains the default.

## Architecture

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the high-level and low-level design: component responsibilities, request lifecycle, data model, rate-limit algorithm, error taxonomy, failure modes and deployment topology.

```mermaid
flowchart LR
    B[Browser] -->|same-origin /api/playground| N[Next.js server route]
    B -->|open dashboard APIs| A[FastAPI management layer]
    N -->|demo key stays server-side| A
    A -->|1. hash key, resolve team| P[(PostgreSQL)]
    A -->|2. Lua token bucket| R[(Redis)]
    A -->|3. budget + daily quota| P
    A -->|4. OpenAI-compatible call| L[LiteLLM Proxy]
    L -->|retry / cooldown / fallback| G[Google Gemini]
    A -->|5. metadata log, no prompts| P
    A -->|/metrics| M[Prometheus]
    A -->|OTLP spans| O[OTel collector] --> J[Jaeger]
    M --> F[Grafana]
```

### One request

1. `Authorization: Bearer sk-mg-…` is SHA-256 hashed and looked up. Unknown keys fail with `401 invalid_api_key`; revoked keys fail with `401 revoked_api_key`.
2. The team's model allow-list is checked (`403 model_not_allowed`).
3. A Redis Lua script consumes one token from the team bucket (`429 rate_limit_exceeded`, with `Retry-After`).
4. Monthly budget and daily request/token quotas are checked against durable `usage_counters` rows under a row lock (`402`/`429`). An admitted request reserves one daily request slot and an estimated maximum cost; rejected requests reserve nothing.
5. LiteLLM is called with the alias. It owns retries/fallbacks and returns `x-litellm-*` metadata.
6. The reservation is settled to actual cost and tokens. A stream that fails or is cancelled is charged from its partial usage estimate and logged by a tracked background task, so cancellation cannot drop the log or cost. **Prompt and completion text are never stored.**
7. Usage, latency, estimated cost, fallback path and a normalized error category are persisted. Rejections are logged too, but they do not consume daily quota. The API returns request/trace IDs, routing metadata and `X-RateLimit-*` headers.

## Demo mode vs live mode

| Mode | Trigger | Behaviour |
| --- | --- | --- |
| `demo` | No `GEMINI_API_KEY`, or `GATEWAY_MODE=demo` | Authenticates, rate-limits, checks budgets, logs real metadata, returns a labelled local completion with cost `$0` and `cost_source=demo`. No provider call. |
| `live` | `GEMINI_API_KEY` set, or `GATEWAY_MODE=live` | Same control plane, real LiteLLM → Gemini call, provider usage and fallback headers. |
| `auto` (default) | — | Live if a Gemini key is configured, otherwise demo. |

The UI never presents demo output as Gemini output. Every response carries `mode`, and the dashboard banner switches to live/configured state.

## Quickstart (Docker)

Requirements: Docker Compose. Nothing else is needed for demo mode.

```bash
git clone <your-fork-url> modelgate && cd modelgate
cp .env.example .env

# Generate unique secrets and replace the placeholders in .env:
#   POSTGRES_PASSWORD, ADMIN_PASSWORD, ADMIN_JWT_SECRET,
#   LITELLM_MASTER_KEY, DEMO_TEAM_KEY, MODELGATE_DEMO_KEY (same as DEMO_TEAM_KEY)
# ADMIN_PASSWORD, ADMIN_JWT_SECRET and VIEWER_PASSWORD remain in env for compatibility but are not required for the open demo dashboard.
# Example: openssl rand -hex 32
# Keep DATABASE_URL's password equal to POSTGRES_PASSWORD.
# Demo mode needs no provider key. For real Gemini traffic, set GEMINI_API_KEY.
# Startup fails on empty, placeholder or previously public secrets.

docker compose up -d --build
docker compose ps
```

| URL | Service |
| --- | --- |
| <http://localhost:3000> | Dashboard |
| <http://localhost:8000/docs> | FastAPI OpenAPI docs |
| <http://localhost:3001> | Grafana (`admin` / `admin` by default) |
| <http://localhost:9090> | Prometheus |
| <http://localhost:16686> | Jaeger |

The stack seeds a `Demo Sandbox` team and a demo key. The raw demo key is available to the Next.js **server route only** (`MODELGATE_DEMO_KEY`); it is never shipped to browser JavaScript. On startup, any older `Public demo key` that does not match the configured key is revoked. Dashboard authentication is disabled in this build; `ADMIN_PASSWORD` and `VIEWER_PASSWORD` are not required to open the dashboard. If you change `DEMO_TEAM_KEY` later, update `MODELGATE_DEMO_KEY` (and the Vercel value in deployment) to the same value.

Wait for `GET /health/ready` to return `{"status":"ready"}` before using the playground.

## Reproducible checks

Two checked-in scripts replace the earlier ad-hoc verification:

```bash
# 1. Normal request, simulated fallback, Redis 429, budget 402 and metrics.
./scripts/demo.py
# Against a deployed API:
API_URL=https://your-api.example.com ./scripts/demo.py

# 2. Run the headless-Chrome UI smoke test (open dashboard; writes UI screenshots).
./scripts/ui-smoke.mjs
# Against the deployed dashboard:
BASE_URL=https://modelgate-zeta.vercel.app ./scripts/ui-smoke.mjs

# 3. Regenerate every dashboard screenshot with headless Chrome.
./scripts/capture-screenshots.mjs
```

`demo.py` uses only the Python standard library, reads `DEMO_TEAM_KEY` from `.env`, and never prints a secret. `capture-screenshots.mjs` and `ui-smoke.mjs` need Node 22+ and a local Chrome/Chromium; set `BASE_URL`, `API_URL`, `CHROME_PATH` or `OUT_DIR` to override the defaults. The smoke test checks the open dashboard, theme toggle, every page, desktop and mobile overflow, custom 404, Overview failure/retry, dropdown mouse/keyboard behaviour, Clear filters, modal focus, Reset flow, console errors and writes focused UI screenshots.

## Demo walkthrough

0. Open the dashboard. This demo build shows the dashboard directly; no sign-in is required.
1. Open **Overview**. In demo mode the banner says no Gemini request is made. The lifecycle card shows the auth → Redis → budget → LiteLLM → demo hop.
2. Open **Playground** and send the sample prompt. You get a labelled demo completion, token counts, latency, a request ID, a trace ID and a routing timeline. Open `raw JSON` to see the exact gateway envelope.
3. Click **Fallback demo**. The alias `modelgate-sim-fail` targets a deliberately invalid Gemini deployment; the response reports `modelgate-sim-fail → modelgate-fast`. In demo mode that hop is simulated and labelled; in live mode LiteLLM performs it for real.
4. Open **Gateway logs**. Rows contain metadata only. Click one to see request ID, trace ID, requested vs served model, fallback path, tokens, latency and cost source. Prompt text is absent by design.
5. On **Teams & keys**, create a team, issue a key and copy it once. Use it with curl:

```bash
curl -s http://localhost:8000/v1/chat/completions \
  -H "Authorization: Bearer sk-mg-…" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "modelgate-fast",
    "messages": [{"role": "user", "content": "Explain why budgets belong in a gateway."}]
  }'
```

6. Push the demo team past its RPM/burst bucket to see a real `429`; the rejection appears in logs and metrics with `error_category=rate_limit`.
7. Open **Usage** for traffic, tokens, latency, estimated cost and normalized errors. Dashboard APIs and Playground are open in this demo build.
8. Open Jaeger and search the `X-Trace-Id` returned by any request; open Grafana for the provisioned request/latency/token/fallback panels.

## API surface

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| POST | `/v1/chat/completions` | Gateway key | OpenAI-compatible chat, streaming and non-streaming |
| GET | `/v1/models` | Gateway key | Aliases visible to the caller's team |
| GET | `/api/overview` | Open | 24h summary, per-alias routing health, recent requests |
| GET | `/api/analytics/timeseries?range=1h\|24h\|7d\|30d` | Open | Request, token, latency, cost series |
| GET | `/api/analytics/breakdown?range=…` | Open | By team, model, provider, error category |
| GET | `/api/logs?range=…&team_id=…&model=…&status=…&fallback=…` | Open | Paginated metadata logs |
| GET | `/api/teams` | Open | Teams, budgets, key prefixes (never raw keys) |
| GET | `/api/models` | Open | Alias registry, fallbacks, retry policy, routing status |
| GET | `/api/settings`, `/api/health`, `/health`, `/health/ready`, `/api/meta` | Public | Configuration, health, readiness |
| POST | `/api/admin/login` | Legacy | Kept for compatibility; the demo dashboard does not require it |
| POST | `/api/teams`, PATCH `/api/teams/{id}` | Open | Create/update teams, budgets, limits |
| POST | `/api/teams/{id}/keys`, POST `/api/keys/{id}/revoke` | Open | Issue (shown once) or revoke a virtual key |
| GET | `/api/audit`, POST `/api/admin/prune-logs` | Open | Audit trail and retention pruning |
| GET | `/metrics` | Local scrape | Prometheus exposition |
| POST | Next.js `/api/playground` | Open | Enforces 10 requests/min per visitor, forwards the server-held demo key |

### Response metadata

Non-streaming responses include a `modelgate` object:

```json
{
  "request_id": "req_…",
  "trace_id": "…",
  "mode": "live",
  "requested_model": "modelgate-sim-fail",
  "served_model": "gemini/gemini-2.5-flash",
  "served_alias": "modelgate-fast",
  "provider": "google",
  "fallback": {"used": true, "from": "modelgate-sim-fail", "to": "modelgate-fast", "reason": "…"},
  "usage": {"input_tokens": 39, "output_tokens": 121, "total_tokens": 160, "cost_usd": 0.000123, "cost_source": "litellm"},
  "routing": [{"stage": "authenticate", "label": "…", "status": "ok", "detail": "…"}]
}
```

Streaming responses are standard SSE chunks with the same metadata mirrored in `X-ModelGate-*` headers. Costs prefer LiteLLM's `x-litellm-response-cost` header, then a documented local table for the main Flash model, otherwise `0` with `cost_source=none`.

### Error envelope

```json
{"error": {"message": "Rate limit exceeded for team 'Demo Sandbox'. Bucket refills at 10 requests/minute.",
           "type": "rate_limit_error", "code": "rate_limit_exceeded"},
 "request_id": "req_…"}
```

Rejections are first-class log rows, not silent failures.

## Routing and fallbacks

| Alias | Deployment (default) | Fallback chain | Purpose |
| --- | --- | --- | --- |
| `modelgate-fast` | `gemini/gemini-2.5-flash` | `modelgate-fallback` | Default low-latency route |
| `modelgate-fallback` | `gemini/gemini-3.5-flash` | terminal | Stable secondary deployment |
| `modelgate-pro` | `gemini/gemini-3.1-pro-preview` | `modelgate-fast → modelgate-fallback` | Two-hop reasoning route |
| `modelgate-sim-fail` | `gemini/modelgate-simulated-outage` | `modelgate-fast` | Deliberate invalid deployment for fallback demos |

Deployments are environment-driven (`GEMINI_PRIMARY_DEPLOYMENT`, `GEMINI_FALLBACK_DEPLOYMENT`, `GEMINI_PRO_DEPLOYMENT`). Retry policy in LiteLLM: 1 retry, 30 s timeout, 2 allowed fails, 30 s cooldown.

**Honest limitation:** primary and fallback both use Google Gemini. This demonstrates model-level fallback, cooldown and unified error handling, not independent multi-vendor redundancy. A second vendor is a LiteLLM config change, not an architectural rewrite.

## Redis token-bucket design and budget isolation

Each team has one Redis hash and one Lua script refills and consumes it atomically using Redis' clock: `tokens = min(capacity, tokens + elapsed * rpm / 60)`. `X-RateLimit-*` headers are returned on gateway responses, a rejection returns `429` with `Retry-After`, and a missing Redis fails closed with `503`. Monthly spend and daily caps live in `usage_counters`, separate from pruneable `request_logs`. Before a provider call the gateway locks the team's counter rows, checks budget and quotas and reserves one request plus an estimated maximum cost; actual cost settles afterwards. Rejections never consume daily quota.

## Tenancy, keys, budgets

- Raw keys look like `sk-mg-<random>` and are returned **once**. Only a prefix and SHA-256 hash are stored.
- Each team has: monthly USD budget, RPM limit, burst capacity, optional daily request/token caps, optional max output tokens and an optional model allow-list.
- The Redis bucket is atomic across API replicas and returns `X-RateLimit-Limit/Remaining` plus `Retry-After` on rejection.
- Budget and quota counters live in `usage_counters`, separate from pruneable `request_logs`. Deleting old logs never resets monthly spend.
- Before a provider call the gateway locks the counter rows, checks limits and reserves one admitted request plus an estimated maximum cost. Concurrent requests cannot all pass one stale budget snapshot. Actual cost and tokens are settled afterwards; provider rejections refund the unused reservation.
- Rejected requests (rate limit, budget or daily cap) do not consume the daily request quota. A failed or cancelled stream still records its partial token estimate and cost.
- Dashboard read APIs, mutations and Playground are open in this demo build. Mutations are still recorded in the audit table. Gateway API keys remain required for `/v1/*`.
- Sessions live in `sessionStorage`, expire server-side and should only be used over TLS. The playground route checks the admin scope at the Next.js layer and adds a 10-requests/minute per-visitor limit.
- Startup fails on empty, placeholder or previously public secrets (including the old demo key, admin password, JWT secret and LiteLLM key). Optional `VIEWER_PASSWORD` must be at least 12 characters, not a placeholder and different from `ADMIN_PASSWORD`.
- Versioned startup migrations record applied schema versions in `schema_migrations`. New databases get the baseline; older databases get additive steps such as the login-role scope column. `usage_counters` and other durable data are preserved.

## Data and privacy

Stored per request: request/trace ID, team/key IDs, requested and served model, provider, token counts, latency, estimated cost and source, status, normalized error category, fallback path, stream flag, mode and client label.

Never stored: prompt text, completion text, raw headers, gateway keys, provider credentials, admin password or JWT secret. Logs are pruned on a retention loop (`LOG_RETENTION_DAYS`, default 30). Budget and quota counters are kept separately so pruning never resets spend or daily caps.

## Observability

- **Prometheus** (`/metrics`): `modelgate_gateway_requests_total`, `_request_duration_seconds`, `_tokens_total`, `_errors_total`, `_fallbacks_total`, `_cost_usd_total`, `_rejections_total`, `_active_requests`.
- **OpenTelemetry**: request spans exported over OTLP/HTTP to the collector, then Jaeger. The API returns the trace ID on every response.
- **Grafana** is provisioned with Prometheus and Jaeger datasources and a `ModelGate Gateway` dashboard (request rate, p95 latency, tokens/s, errors, spend, fallbacks, request table).
- Labels use team UUIDs and model aliases — never team names, prompts or keys.

## Cost and latency methodology

- **Latency** is the server-side duration of the gateway request in milliseconds, stored as `latency_ms` and shown as average and p95 in analytics.
- **Cost** prefers LiteLLM's `x-litellm-response-cost` header (`cost_source=litellm`). If it is absent, a small local price table for the configured Flash model is used (`cost_source=local_table`). Otherwise cost is `0` with `cost_source=none`. Demo replies cost `$0` (`cost_source=demo`). Costs are estimates, not invoices.
- **Tokens** come from provider usage when available. Demo mode uses a local estimator, so demo token counts are approximate.

## Configuration

Copy `.env.example` to `.env`. Key variables:

| Variable | Default | Notes |
| --- | --- | --- |
| `GATEWAY_MODE` | `auto` | `auto`, `demo`, `live`. `live` requires a Gemini key. |
| `GEMINI_API_KEY` | empty | Backend + LiteLLM only. Never browser-visible. |
| `GEMINI_*_DEPLOYMENT` | Gemini Flash/Flash/Pro | `gemini/…` prefix required for API keys. |
| `DATABASE_URL` | Postgres | SQLite supported for tests/local. `postgres://` and `postgresql://` are normalized to asyncpg automatically. |
| `REDIS_URL` | `redis://localhost:6379/0` | Use `rediss://` for managed Redis with TLS. |
| `PORT` | `8000` | Injected by Railway and other hosts; Docker Compose leaves it unset. |
| `LITELLM_BASE_URL`, `LITELLM_MASTER_KEY` | required secret | ModelGate never calls Gemini directly. |
| `ADMIN_PASSWORD`, `ADMIN_JWT_SECRET` | required secrets | Legacy auth secrets. Startup still validates them; the open demo dashboard does not use them. |
| `VIEWER_PASSWORD` | optional | Legacy read-only role secret. Not used by the open demo dashboard. |
| `POSTGRES_PASSWORD` | required secret | Used by Compose for PostgreSQL and the API URL. |
| `DEMO_TEAM_KEY`, `DEMO_*` | required secret | Demo key is server-side only; `MODELGATE_DEMO_KEY` must match it. |
| `LOG_RETENTION_DAYS` | `30` | Metadata pruning window. |
| `NEXT_PUBLIC_API_URL` | `http://localhost:8000` | Browser-facing backend URL. |
| `MODELGATE_API_URL`, `MODELGATE_DEMO_KEY` | compose-internal | Used only by the Next.js server route. |

Secrets belong in `.env` locally and in your platform's secret manager in deployment. `.env` is git-ignored. There are no working secret defaults in source or Compose: placeholders, empty values and published defaults are rejected at API startup. Rotate a leaked key by changing `DEMO_TEAM_KEY` (and `MODELGATE_DEMO_KEY`), then restart the API; seeding revokes the old public demo key. `GEMINI_API_KEY` is read from the root `.env` by Docker Compose and passed only to the `api` and `litellm` services; after adding or rotating it, run `docker compose up -d api litellm` — a plain restart does not reload environment variables. Never put it in a `NEXT_PUBLIC_*` variable, which is compiled into browser JavaScript.

## Tests and verification

This repository ships a GitHub Actions workflow (`.github/workflows/ci.yml`) that runs the backend tests with a real Redis service, ruff, frontend Node tests, typecheck/build, a Docker stack browser smoke run and an API container build. It has also been verified locally. See [docs/TESTING.md](docs/TESTING.md) for the test matrix, manual checklist and screenshot evidence.

```bash
cd backend
.venv/bin/pytest -q
# 48 passed, 2 skipped

.venv/bin/ruff check app tests
.venv/bin/ruff format --check app tests
# All checks passed! / 32 files already formatted

cd ../frontend
npm test
# 5 passing tests
npm run typecheck
npm run build
# compiled successfully; type check passed

cd ..
./scripts/ui-smoke.mjs
# UI checks passed against the open dashboard
```

The two skips are the opt-in live Gemini tests (`RUN_LIVE_GEMINI_TESTS=1` with a real key). Real Redis integration tests run locally and in CI; the default suite also uses SQLite and `fakeredis`. Gateway, durable budgets, concurrent reservations, rejected-request quotas, partial-stream charging, startup secret validation, versioned migrations, fallback normalization, cost sources, 429 `Retry-After`, streaming usage, public payload contracts and analytics are covered by the 48 passing tests. Frontend Node tests cover the API client token helpers and error handling.

The Docker stack was also exercised manually: `/health/ready` returned `ready`, migrations `1` and `2` were recorded, dashboard read APIs returned `200` without a session, the old public demo key returned `401`, invalid keys returned `401`, disallowed aliases returned `403`, burst traffic returned `429`, traces appeared in Jaeger, Prometheus scraped both `modelgate-api` and `litellm`, and the Grafana dashboard rendered live panels. Live Gemini calls were verified on 2026-12-16 with a real key: `modelgate-fast` returned `mode=live`, `provider=google`, served `gemini/gemini-2.5-flash` with provider cost, and a simulated outage fell back to `modelgate-fast`. `modelgate-fallback` streamed real SSE output from `gemini-3.5-flash`. The redeployed Vercel dashboard returned `200` for all seven pages, a custom `404` page, and live `/api/playground` responses without sign-in. Backend hardening is covered too: audit rows keep team/key target IDs, null updates to required team fields return `422`, duplicate slugs map to `409`, and the active-request gauge is owned by middleware that releases it on every exit path.

## Deployment

The frontend is Vercel-ready and the backend has a Dockerfile plus Railway
configuration. A complete public deployment still needs a host for the API and
LiteLLM, plus managed PostgreSQL and Redis. The documented target is:

- **Vercel** for the Next.js dashboard,
- **Railway** (or any Docker host) for the FastAPI API and LiteLLM proxy,
- **Railway PostgreSQL and Redis** (or managed equivalents).

See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for the exact commands, environment
matrix, CORS wiring, health checks and rollback notes. It also lists what needs
an account, payment method or manual approval — deploy only after those are
available. No public URL is claimed until both halves are actually reachable.

## Limitations and non-goals

- One provider family (Gemini). Fallback is model-level, not multi-vendor. A second vendor is a LiteLLM config change, but it is not configured or claimed.
- Demo completions are local template text, not a model; they are always labelled.
- Cost is an estimate from the provider response or a documented local table, not an invoice; demo costs `$0`.
- No billing, signup, OAuth or self-service tenant portal — this is an operator console.
- Schema changes use a small versioned startup migration runner (`schema_migrations` + ordered steps), not Alembic. There is no CLI or downgrade path; complex schema changes should move to Alembic.
- No prompt/response storage or evaluation pipeline by design.
- Dashboard authentication is disabled in this demo build. There are no per-user accounts, SSO, OAuth or RBAC. Gateway API keys for `/v1/*` remain active.
- Exact token accounting depends on provider usage; demo mode uses a local estimator so token counts are approximate there.
- Analytics aggregate in Python over bounded log windows; high-volume deployments should push aggregation into SQL or a warehouse.
- The public deployment path requires a paid/persistent backend host. Vercel alone cannot run LiteLLM, Redis or PostgreSQL; a frontend-only deployment will show connection errors by design. Until a host is added, `scripts/tunnel-sync.sh` mitigates the quick tunnel by repairing it and optionally syncing Vercel.
- Browser behaviour is covered by a checked-in headless-Chrome smoke script (open dashboard, theme toggle, rendering, overflow, dropdown mouse/keyboard use, modal focus, mobile navigation, console errors) and five Node tests for the API client. `scripts/load-test.py` adds a small local concurrency/rate-limit check. There is no full Playwright suite, visual regression baseline or chaos test in CI.
- CI runs backend tests with a real Redis service, frontend Node tests, typecheck/build, and a Docker-stack browser smoke run; it does not call a real Gemini key. Live provider tests remain opt-in.
- Screenshots are captured from the local live-mode Docker stack because the public dashboard's API is a tunnel; production is verified with the UI smoke test and live playground request instead.
- The dashboard has dark and light themes, remembered per browser; there is no translation layer yet.

## Project layout

```
backend/
  app/            FastAPI app, gateway, admin, analytics, limits, observability
  tests/          pytest suite (SQLite + fakeredis + real Redis integration, env-gated live tests)
  Dockerfile      honors $PORT for managed hosts
  railway.json    Railway build + healthcheck configuration
frontend/
  app/            Next.js routes: overview, playground, models, teams, usage, logs, settings
  app/api/playground/route.ts   server-side demo-key proxy with visitor limit
  app/error.tsx, app/not-found.tsx  friendly error and 404 states
  components/     shell, select, charts, tables, theme, banners, UI primitives
  lib/            typed API client, formatters, polling hook
  tests/          Node test runner checks for API client session helpers and 401 handling
infra/
  litellm/        proxy config, aliases, fallbacks, retry policy, Railway Dockerfile
  prometheus/     scrape config
  grafana/        datasources + provisioned dashboard
  otel/           collector pipeline
scripts/
  demo.py                  normal request, fallback, 429, 402 and metrics
  load-test.py             local concurrency, rate-limit and latency check
  capture-screenshots.mjs  headless-Chrome screenshot regeneration
  ui-smoke.mjs             headless-Chrome UI checks (open dashboard, theme, pages) and focused UI screenshots
  tunnel-sync.sh           repair the local Cloudflare HTTP/2 tunnel and optionally sync Vercel
.github/workflows/ci.yml   backend, frontend and container CI
docker-compose.yml
.env.example
docs/             architecture, testing, deployment notes and screenshots
```

## License

No license file is included. Treat this as a portfolio/reference project; add a license before redistributing.
