# Testing and verification

This project is verified locally, in GitHub Actions and against the deployed
Vercel dashboard. Every claim below was produced by running the commands and the
Docker stack on this machine.

## 1. Run the automated suites

```bash
# Backend
cd backend
.venv/bin/pytest -q
# 58 passed, 2 skipped

.venv/bin/ruff check app tests
.venv/bin/ruff format --check app tests
# All checks passed! / 33 files already formatted

# Frontend
cd ../frontend
npm test
# 5 passing Node tests
npm run typecheck
npm run build
# compiled successfully; type check passed

cd ..
./scripts/ui-smoke.mjs
# 54/54 UI checks passed with VIEWER_PASSWORD set
```

The two skips are the opt-in live Gemini tests. Real Redis integration tests run by default when Redis is reachable; CI supplies a Redis service:

```bash
# Real Gemini call using the configured key
RUN_LIVE_GEMINI_TESTS=1 .venv/bin/pytest -q tests/test_live_gemini.py

# Real Redis token bucket (not fakeredis)
REDIS_URL=redis://localhost:6379/15 .venv/bin/pytest -q tests/test_redis_integration.py
```

## 2. What the tests cover

| File | Tests | Focus |
| --- | --- | --- |
| `tests/test_gateway_demo.py` | 12 | Demo replies, auth, allow-lists, rate limits, daily caps, input validation, `/v1/models` |
| `tests/test_gateway_live.py` | 11 | Live path with a mocked LiteLLM (`respx`): served model, fallback headers, provider cost, local price table, 429 `Retry-After`, streaming usage, failed-stream charging, disconnected-stream logging, timeouts, unavailability |
| `tests/test_admin.py` | 9 | Admin login, throttling, JWT scope, team/key mutations, audit target IDs, null update rejection, duplicate slug, pruning |
| `tests/test_contracts.py` | 3 | Public payload contracts: provider labels, privacy flags, honest single-provider routing note, cost methodology |
| `tests/test_config.py` | 2 | Platform database URL normalization (`postgres://` → `postgresql+asyncpg://`) |
| `tests/test_security_and_budgets.py` | 14 | Read-endpoint auth, rotating-header login throttle, startup secret rejection, retention-safe spend, rejected-request quotas, atomic budget reservation, gauge cleanup, analytics/log filters |
| `tests/test_roles.py` | 3 | Read-only viewer login and reads, viewer mutation/audit denials, optional viewer password, placeholder/short/same-as-admin validation |
| `tests/test_migrations.py` | 2 | Versioned migrations apply once; legacy `login_attempts` table gains the role column |
| `tests/test_live_gemini.py` | 2 (both skip by default) | Opt-in real Gemini round trip |
| `tests/test_redis_integration.py` | 2 | Real Redis Lua token bucket and refill; run locally and in CI |
| `frontend/tests/api.test.mjs` | 5 | Node tests for admin/viewer session storage, expiry, role retention, token attachment and `401` sign-out |
| `scripts/ui-smoke.mjs` | 54 browser checks with `VIEWER_PASSWORD` (48 without) | Sign-in gate, unauthenticated playground rejection, sign-in, theme toggle and restore, all pages, skip links, desktop/mobile overflow, custom 404, Overview API-failure retry and recovery, dropdown mouse+keyboard behaviour, Clear filters, modal focus, Reset flow, mobile nav, viewer sign-in/read-only role/playground denial, console errors |

Backend unit tests use SQLite and `fakeredis`, so they are deterministic and need no
provider key or running stack. The Redis integration tests use a real Redis when
`REDIS_URL` is reachable and skip only when it is not (CI always provides one).

The suite deliberately locks in promises that are easy to drift:

- `cost_source` is one of `litellm`, `local_table`, `demo`, `none`.
- A provider `429` keeps `Retry-After` on the public response.
- Public model payloads label every model `Google Gemini` and describe the
  fallback as model-level, not multi-vendor.
- Public settings state that prompts and completions are not stored.
- Dashboard read endpoints reject calls without a session (`401`). A viewer token can read but gets `403` on mutations, audit and playground.
- Login throttling cannot be bypassed by rotating `X-Forwarded-For` or `CF-Connecting-IP`.
- Placeholder, missing and previously public secrets stop startup.
- Pruning old request logs never resets monthly spend; rejected requests never consume daily quota.
- Concurrent requests reserve budget under a row lock; failed streams still charge estimated partial cost and write a log row even after client disconnect.
- Startup migrations run once and are recorded in `schema_migrations`; older login tables are upgraded without losing rows.

## 3. Scripted end-to-end proof

`scripts/demo.py` exercises the real running API with the standard library only:

```bash
./scripts/demo.py
# or: API_URL=https://<api-host> ./scripts/demo.py
```

It checks:

1. a normal completion,
2. a simulated primary failure answered by the backup model,
3. a concurrent burst that trips the Redis token bucket (`429` + `Retry-After`),
4. a zero-budget team that is rejected with `402`,
5. the Prometheus series that recorded the traffic.

Without `ADMIN_PASSWORD` it skips the budget check. It never prints a secret.

### Verified against the deployed dashboard

Run on 2026-12-16 against the latest Production deployment (<https://modelgate-zeta.vercel.app>, deployment `modelgate-e1t91k9v8`, also recorded in `docs/DEPLOYMENT.md`):

| Check | Command | Result |
| --- | --- | --- |
| Page routes | `curl` on `/`, `/playground`, `/models`, `/teams`, `/usage`, `/logs`, `/settings`, `/does-not-exist` | `200` for every dashboard page, `404` for the custom not-found page |
| Full browser UI smoke | `BASE_URL=https://modelgate-zeta.vercel.app SKIP_SCREENSHOTS=1 ./scripts/ui-smoke.mjs` | `54/54` checks passed, 0 exceptions, 0 console errors; includes sign-in gate, unauthenticated playground rejection, theme toggle, viewer role checks, custom 404 and Overview retry recovery |
| Unauthenticated read APIs | `curl` on `/api/overview`, `/api/logs`, `/api/teams`, `/api/models`, `/api/analytics/*` | `401` Administrator sign-in required |
| Server-side playground route | `POST /api/playground` without session / with viewer session / with admin session | `401` without session / `403 admin_role_required` for viewer / `200` for admin, `mode=live`, `served_model=gemini/gemini-2.5-flash`, `provider=google` |
| Rotated demo key | request with the old public default key | `401 revoked_api_key`; key marked revoked |
| Local live dashboard | `./scripts/ui-smoke.mjs` | `54/54` checks passed; sidebar shows *All systems nominal / LIVE*; viewer sees read-only controls |
| Tunnel recovery | `./scripts/tunnel-sync.sh --check` | `200` ready; script reports the healthy tunnel URL |
| Full scripted demo against the public API | `API_URL=<public API> ./scripts/demo.py` | normal, fallback, `429 Retry-After`, `402 budget_exceeded`, metrics present |
| Degraded state | stop the tunnel and reload | *"Dashboard cannot reach the gateway API"* banner with the API URL and a retry button |

The public dashboard's API is bridged from the local Docker stack; see
`docs/DEPLOYMENT.md` §8 for what is permanent and what is not. Screenshots are
captured from the local live-mode stack so they do not depend on the tunnel
staying up.

## 4. CI

`.github/workflows/ci.yml` runs on every push and pull request:

- backend: Redis service container, `REDIS_URL` set so real Redis integration tests run, `ruff check`, `ruff format --check`, `pytest`
- frontend: `npm ci`, `npm test` (Node tests), `npm run typecheck`, `npm run build`
- browser-smoke: starts postgres, redis, litellm, api and frontend with test-only admin and viewer secrets and runs `node scripts/ui-smoke.mjs` with Chrome (`54` checks, screenshots skipped)
- container: build `backend/Dockerfile`

CI does not call Gemini; live provider tests remain opt-in local checks.

## 5. Manual stack verification

Start the stack and wait for health:

```bash
docker compose up -d
curl -s localhost:8000/health/ready
# {"status":"ready", ...}
```

Checklist and observed results (live mode, 2026-12-16):

| Check | Command / action | Observed |
| --- | --- | --- |
| Health | `curl localhost:8000/api/health` | `200`, database `ok`, limits `connected`, model service `reachable`, Gemini key `configured` |
| Read APIs require sign-in | `GET /api/teams` and other dashboard read routes without token | `401` for each route |
| Viewer role is read-only | viewer login; `GET /api/teams`; `POST /api/teams`; `GET /api/audit` | login `200 scope=viewer`; read `200`; mutation and audit `403` |
| Playground role check | `POST /api/playground` without token / viewer token / admin token | `401 admin_session_required` / `403 admin_role_required` / `200` |
| Schema migrations | `select version, name from schema_migrations` after restart | `1 baseline schema`, `2 login attempt role scope`; `login_attempts.scope` exists |
| Theme toggle | click Light/Dark button on Overview | `data-theme=light` with light background, then returns to dark; preference stored per browser |
| Tunnel recovery | `./scripts/tunnel-sync.sh --check` | reports healthy tunnel; repair path starts `cloudflared` and updates `.env` when needed |
| Auth rejects unknown keys | `POST /v1/chat/completions` with `Bearer sk-mg-invalid` | `401 invalid_api_key` |
| Rotated demo key | old public default key vs configured key | `401` for old key; configured key works; old key marked revoked |
| Secret startup check | start API with placeholder or old public secrets | Startup fails with variable names only, no secret values |
| Login throttle | 10 wrong passwords with rotating client headers | `429` with `Retry-After`; global bucket cannot be bypassed |
| Durable budgets | prune old logs, check team spend and budget | Spend remains; counter rows live outside `request_logs` |
| Stream failure cost | abort/fail a stream mid-response | Error log row written with estimated tokens and cost > 0; gauge returns to 0 |
| Model allow-list | request a model outside the team list | `403 model_forbidden` |
| Rate limit | burst above 10 req/min for the demo tenant | `429` with `Retry-After` and `X-RateLimit-*` headers |
| Real completion | `modelgate-fast` | `200`, `provider=google`, `served_model=gemini/gemini-2.5-flash`, `cost_source=litellm` |
| Backup path | `modelgate-sim-fail` | `200`, `fallback=true`, `fallback_to=modelgate-fast`, provider cost recorded |
| Streaming | `modelgate-fallback` with `stream=true` | SSE chunks from `gemini/gemini-3.5-flash`, usage in final chunk and headers |
| Dashboard playground | `POST localhost:3000/api/playground` after admin sign-in | `200`; demo key stays server-side; 10 requests/min per visitor limit |
| Privacy | inspect request records | no prompt or completion text; metadata only |
| Metrics | `curl localhost:8000/metrics` | request, token, latency, cost and rejection series |
| Traces | Jaeger UI `:16686` | gateway span with a LiteLLM child span |
| Logs and budgets | dashboard pages | rows appear immediately; daily caps and budget reflect live spend |

Provider limits observed during verification: `gemini-3.1-pro-preview` returned
`429` from Google on that account, so LiteLLM retried and fell back to
`modelgate-fast`. This is shown in the UI rather than hidden.

## 6. Screenshot evidence

Screenshots are captured with headless Chrome (no new dependency or account) and
live in `docs/screenshots/`. The current set was captured from the local Docker
stack in live mode; the deployed dashboard is verified with the UI smoke test
and live API checks in section 3.

| File | What it shows |
| --- | --- |
| `login.png` | Dashboard sign-in gate shown before any dashboard data loads |
| `overview.png` | Live mode, traffic, spend, model health, request flow |
| `light-overview.png` | Overview with the light theme enabled |
| `playground-response.png` | Real Gemini reply with provider, tokens, estimated cost and routing timeline |
| `playground-fallback.png` | Simulated outage answered by the backup model |
| `models.png` | Model names, underlying deployments, backup paths, retry policy |
| `teams-admin.png` | Signed-in team and limit management |
| `usage.png` | Requests, tokens, wait time, cost and grouped errors |
| `logs.png` | Request records with no message text |
| `logs-detail.png` | Metadata detail for one request |
| `settings.png` | Health checks, privacy guarantees, server reference |
| `grafana.png` | Provisioned Grafana dashboard (local observability stack) |
| `ui-light-overview.png` | Light theme captured by the UI smoke test while the light theme is active |
| `ui-dropdown-logs.png` | Styled Logs filter dropdown with icons, hints, selected mark and option count |
| `ui-dropdown-playground.png` | Playground model menu with descriptions and the test-model badge |
| `ui-dropdown-mobile.png` | Mobile dropdown staying inside the 390px viewport |
| `ui-mobile-nav.png` | Mobile navigation drawer with readable close button |
| `ui-mobile-overview.png` | Full mobile Overview page |

Screenshots can lag a UI change. Regenerate them and run the interactive UI
checks with the checked-in scripts:

```bash
# Against the local stack
docker compose up -d --build frontend
./scripts/ui-smoke.mjs
./scripts/capture-screenshots.mjs

# Smoke test against the deployed dashboard (skip screenshot writes)
BASE_URL=https://modelgate-zeta.vercel.app SKIP_SCREENSHOTS=1 ./scripts/ui-smoke.mjs
# optional overrides: BASE_URL, API_URL, ADMIN_PASSWORD, VIEWER_PASSWORD, CHROME_PATH, OUT_DIR
```

The UI smoke test covers 54 checks when `VIEWER_PASSWORD` is set (48 without
it): sign-in gate, unauthenticated playground rejection, admin sign-in, theme
toggle to light and back to dark, page render and skip link on all seven pages,
desktop horizontal overflow, a custom 404 page, the Overview retry state when
its API call is blocked and recovery after Retry, dropdown open/select/close by
mouse and keyboard, the Logs Clear filters action, modal focus and Escape,
Playground Reset restoring the sample prompt, mobile navigation and dropdown
bounds at 390px, sign out, viewer sign-in, hidden Playground navigation,
read-only Teams page, blocked Playground page and `403` from the Playground
route for viewer sessions, and zero uncaught exceptions or console errors.

Security and accounting checks added in the hardening pass:

- Dashboard read APIs (`overview`, `analytics/*`, `logs`, `teams`, `models`) return `401` without an admin token.
- Login throttling is atomic and cannot be bypassed by rotating client-IP headers; both IP and global buckets are enforced.
- Startup rejects empty, placeholder and previously public secrets, reporting only variable names.
- Monthly spend and daily quotas live in `usage_counters`; log pruning never resets them.
- Rejected requests do not count toward the daily request quota.
- One request reserves a daily slot and estimated maximum cost under a row lock; actual cost settles afterwards so concurrent calls cannot overshoot the budget.
- Failed streams charge estimated partial tokens and cost; cancelled streams finalize logging in tracked background tasks so rows are not lost.
- The active-request gauge is owned by ASGI middleware and always returns to zero after success, rejection, stream failure or disconnect.
- Dashboard reads accept admin or read-only viewer tokens; mutations, audit and Playground reject viewers with `403`.
- Viewer passwords are optional and validated for length, placeholders and difference from the admin password.
- Playground calls require an admin session and have a 10-requests/minute per-visitor limit in the Next.js route.
- Versioned startup migrations record applied steps; legacy login tables are upgraded in place.
- `team.create` and `key.create` audit rows store the real target UUID; null updates to required team fields return `422`; duplicate slugs return `409`.

## 7. Known gaps

- No load test, chaos test, full Playwright suite, visual regression baseline or
  coverage threshold. Browser behaviour is covered by the 54-check
  headless-Chrome smoke script and five Node tests for the API client.
- Live-provider Gemini tests are opt-in and skipped in the default 58-passing-test run;
  real Redis integration tests run locally and in CI.
- CI launches Chrome against a Docker demo stack and provides Redis, but does not
  call Gemini or enforce a coverage threshold.
- Public deployment requires a backend host and payment/plan approval; see
  `docs/DEPLOYMENT.md`. The tunnel helper mitigates the quick tunnel but is not a permanent host.
- Token counts in demo mode come from a local estimator and are approximate.
- The dashboard has dark and light themes; there is no translation layer.
