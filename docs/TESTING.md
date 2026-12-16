# Testing and verification

This project is verified locally, in GitHub Actions and against the deployed
Vercel dashboard. Every claim below was produced by running the commands and the
Docker stack on this machine.

## 1. Run the automated suites

```bash
# Backend
cd backend
.venv/bin/pytest -q
# 37 passed, 2 skipped

.venv/bin/ruff check app tests
.venv/bin/ruff format --check app tests
# All checks passed! / 30 files already formatted

# Frontend
cd ../frontend
npm run typecheck
npm run build
# compiled successfully; type check passed

cd ..
./scripts/ui-smoke.mjs
# 43/43 UI checks passed
```

The two skips are opt-in and require real infrastructure:

```bash
# Real Gemini call using the configured key
RUN_LIVE_GEMINI_TESTS=1 .venv/bin/pytest -q tests/test_live_gemini.py

# Real Redis token bucket (not fakeredis)
REDIS_URL=redis://localhost:6379/0 .venv/bin/pytest -q -m integration
```

## 2. What the tests cover

| File | Tests | Focus |
| --- | --- | --- |
| `tests/test_gateway_demo.py` | 12 | Demo replies, auth, allow-lists, rate limits, daily caps, input validation, `/v1/models` |
| `tests/test_gateway_live.py` | 9 | Live path with a mocked LiteLLM (`respx`): served model, fallback headers, provider cost, local price table, 429 `Retry-After`, streaming usage, timeouts, unavailability |
| `tests/test_admin.py` | 9 | Admin login, throttling, JWT scope, team/key mutations, audit target IDs, null update rejection, duplicate slug, pruning |
| `tests/test_contracts.py` | 3 | Public payload contracts: provider labels, privacy flags, honest single-provider routing note, cost methodology |
| `tests/test_config.py` | 2 | Platform database URL normalization (`postgres://` → `postgresql+asyncpg://`) |
| `tests/test_live_gemini.py` | 1 (+1 skip) | Opt-in real Gemini round trip |
| `tests/test_redis_integration.py` | 1 (+1 skip) | Opt-in real Redis Lua token bucket |
| `scripts/ui-smoke.mjs` | 43 browser checks | All pages, skip links, desktop/mobile overflow, custom 404, Overview API-failure retry and recovery, dropdown mouse+keyboard behaviour, Clear filters, modal focus, Reset flow, mobile nav, console errors |

Backend tests use SQLite and `fakeredis`, so they are deterministic and need no
provider key or running stack.

The suite deliberately locks in promises that are easy to drift:

- `cost_source` is one of `litellm`, `local_table`, `demo`, `none`.
- A provider `429` keeps `Retry-After` on the public response.
- Public model payloads label every model `Google Gemini` and describe the
  fallback as model-level, not multi-vendor.
- Public settings state that prompts and completions are not stored.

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

Run on 2026-12-16 against the latest Production deployment (<https://modelgate-zeta.vercel.app>, deployment `modelgate-3elvwsdz4`):

| Check | Command | Result |
| --- | --- | --- |
| Page routes | `curl` on `/`, `/playground`, `/models`, `/teams`, `/usage`, `/logs`, `/settings`, `/does-not-exist` | `200` for every dashboard page, `404` for the custom not-found page |
| Full browser UI smoke | `BASE_URL=https://modelgate-zeta.vercel.app SKIP_SCREENSHOTS=1 ./scripts/ui-smoke.mjs` | `43/43` checks passed, 0 exceptions, 0 console errors (includes custom 404 and Overview retry recovery) |
| Server-side playground route | `curl -X POST https://modelgate-zeta.vercel.app/api/playground` | `200`, `mode=live`, `served_model=gemini/gemini-2.5-flash`, `provider=google` |
| Local live dashboard | `./scripts/ui-smoke.mjs` | `43/43` checks passed; sidebar shows *All systems nominal / LIVE* |
| Full scripted demo against the public API | `API_URL=<public API> ./scripts/demo.py` | normal, fallback, `429 Retry-After=3`, `402 budget_exceeded`, metrics present |
| Degraded state | stop the tunnel and reload | *"Dashboard cannot reach the gateway API"* banner with the API URL and a retry button |

The public dashboard's API is bridged from the local Docker stack; see
`docs/DEPLOYMENT.md` §8 for what is permanent and what is not. Screenshots are
captured from the local live-mode stack so they do not depend on the tunnel
staying up.

## 4. CI

`.github/workflows/ci.yml` runs on every push and pull request:

- backend: install pinned dev requirements, `ruff check`, `ruff format --check`, `pytest`
- frontend: `npm ci`, `npm run typecheck`, `npm run build`
- container: build `backend/Dockerfile`

CI does not call Gemini or a real Redis; those remain opt-in local tests.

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
| Auth rejects unknown keys | `POST /v1/chat/completions` with `Bearer sk-mg-invalid` | `401 invalid_api_key` |
| Model allow-list | request a model outside the team list | `403 model_forbidden` |
| Rate limit | burst above 10 req/min for the demo tenant | `429` with `Retry-After` and `X-RateLimit-*` headers |
| Real completion | `modelgate-fast` | `200`, `provider=google`, `served_model=gemini/gemini-2.5-flash`, `cost_source=litellm` |
| Backup path | `modelgate-sim-fail` | `200`, `fallback=true`, `fallback_to=modelgate-fast`, provider cost recorded |
| Streaming | `modelgate-fallback` with `stream=true` | SSE chunks from `gemini/gemini-3.5-flash`, usage in final chunk and headers |
| Dashboard playground | `POST localhost:3000/api/playground` | `200`; demo key stays server-side |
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
| `overview.png` | Live mode, traffic, spend, model health, request flow |
| `playground-response.png` | Real Gemini reply with provider, tokens, estimated cost and routing timeline |
| `playground-fallback.png` | Simulated outage answered by the backup model |
| `models.png` | Model names, underlying deployments, backup paths, retry policy |
| `teams-admin.png` | Admin-unlocked team and limit management |
| `teams.png` | Read-only team view without an admin session |
| `usage.png` | Requests, tokens, wait time, cost and grouped errors |
| `logs.png` | Request records with no message text |
| `logs-detail.png` | Metadata detail for one request |
| `settings.png` | Health checks, privacy guarantees, server reference |
| `grafana.png` | Provisioned Grafana dashboard (local observability stack) |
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
# optional overrides: BASE_URL, API_URL, ADMIN_PASSWORD, CHROME_PATH, OUT_DIR
```

The UI smoke test covers 43 checks: page render and skip link on all seven pages,
desktop horizontal overflow, a custom 404 page, the Overview retry state when
its API call is blocked and recovery after Retry, dropdown open/select/close by
mouse and keyboard, the Logs Clear filters action, modal focus and Escape,
Playground Reset restoring the sample prompt, mobile navigation and dropdown
bounds at 390px, and zero uncaught exceptions or console errors.

Backend correctness checks added in this pass: `team.create` and `key.create`
audit rows store the real target UUID (the row is flushed before the audit
insert), `PATCH /api/teams/{id}` rejects explicit `null` for required fields
with `422` instead of a database error, duplicate slugs return `409`, and the
active-request gauge is decremented on every rejection and error path.

## 7. Known gaps

- No load test, chaos test, full Playwright suite, visual regression baseline or
  coverage threshold. Browser behaviour is covered by the 43-check
  headless-Chrome smoke script.
- Live-provider and real-Redis tests are opt-in; they are not part of the
  default 37-test run.
- CI syntax-checks the browser scripts and builds both halves, but does not
  launch Chrome or a full Docker stack.
- Public deployment requires a backend host and payment/plan approval; see
  `docs/DEPLOYMENT.md`.
- Token counts in demo mode come from a local estimator and are approximate.
- The dashboard has one dark theme and no translation layer.
