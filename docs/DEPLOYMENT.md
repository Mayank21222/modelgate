# Deploying ModelGate

> **Demo build note:** dashboard authentication is disabled in this build; the dashboard opens without sign-in. Login, role and token checks below describe the earlier build.


This document describes how to take the local stack public. The dashboard **is** deployed (<https://modelgate-zeta.vercel.app>); the API, LiteLLM, PostgreSQL and Redis still need a permanent host, so the public dashboard is bridged to the local Docker stack for the demo. Section 8 records exactly what is and is not deployed. Deployment stops wherever an account, payment method or manual approval is required, and this document says so rather than implying success.

ModelGate splits into four deployable pieces:

1. **Next.js dashboard** — Vercel (recommended) or any Node host.
2. **FastAPI management layer** — a container host (Railway, Render, Fly.io, ECS, a VM).
3. **LiteLLM proxy** — a second container on the same host/provider.
4. **PostgreSQL + Redis** — managed services.

You need accounts (and potentially payment methods) for the host, database, Redis and Vercel, plus a Google AI Studio API key for live traffic. Free tiers can work for a portfolio demo, but idle spin-down and Redis limits are real. Railway, for example, requires an active plan after its trial expires; that is a hard stop, not something code can work around.

---

## 0. Prepare secrets

Generate values now; never commit them.

| Secret | Notes |
| --- | --- |
| `GEMINI_API_KEY` | Google AI Studio key. Only backend + LiteLLM see it. |
| `LITELLM_MASTER_KEY` | Long random string, shared by API → LiteLLM. |
| `ADMIN_PASSWORD` | Strong administrator password for the dashboard. |
| `VIEWER_PASSWORD` | Legacy optional read-only viewer password. Empty disables viewer access. Not used by the open demo dashboard. |
| `ADMIN_JWT_SECRET` | ≥ 32 random bytes. Rotating it invalidates sessions. |
| `DEMO_TEAM_KEY` | A fresh `sk-mg-…` value for the public playground. Must be chosen **before first boot**. |
| `POSTGRES_PASSWORD` | Local Compose only: password for PostgreSQL and the API URL. |
| `MODELGATE_DEMO_KEY` | Frontend server-only value that must match `DEMO_TEAM_KEY`. |

There are no secret defaults in source or Compose. The API **fails at startup** if any of `ADMIN_PASSWORD`, `ADMIN_JWT_SECRET`, `DEMO_TEAM_KEY` or `LITELLM_MASTER_KEY` is empty, too short, a placeholder from `.env.example`, or one of the old public defaults. If `VIEWER_PASSWORD` is non-empty it must be at least 12 characters, not a placeholder and different from `ADMIN_PASSWORD`. The error lists variable names only, never values.

Locally everything lives in the root `.env`, which `.gitignore` excludes. Compose reads that file and injects `GEMINI_API_KEY` into the `api` and `litellm` services only; recreate those services after any change (`docker compose up -d api litellm`). In production use your host's secret manager, and never a `NEXT_PUBLIC_*` variable, which ships to the browser.

Generate locally:

```bash
python3 -c "import secrets; print('sk-mg-' + secrets.token_urlsafe(32))"   # demo key
python3 -c "import secrets; print(secrets.token_urlsafe(48))"               # JWT secret / admin password
python3 -c "import secrets; print('sk-' + secrets.token_urlsafe(32))"       # LiteLLM master key
python3 -c "import secrets; print(secrets.token_hex(24))"                   # Postgres password
```

Update `POSTGRES_PASSWORD`, `DATABASE_URL` (if explicitly set), `ADMIN_PASSWORD`, optional `VIEWER_PASSWORD`, `ADMIN_JWT_SECRET`, `LITELLM_MASTER_KEY`, `DEMO_TEAM_KEY` and `MODELGATE_DEMO_KEY` (same as `DEMO_TEAM_KEY`). If you change `DEMO_TEAM_KEY` after the database has been seeded, restart the API with both key values updated. Seeding adds the new key and revokes the old `Public demo key`; other keys you created are left unchanged. Rotating the local Postgres password also needs `ALTER USER modelgate WITH PASSWORD '<new>';` before recreating the API.

---

## 1. PostgreSQL and Redis

Any managed providers work.

**PostgreSQL** (Neon, Supabase, Render Postgres, RDS, Railway Postgres):

- Copy the connection string. The API normalizes `postgres://` and `postgresql://` to `postgresql+asyncpg://` automatically; an explicit async URL is also accepted.
- Keep `?sslmode=require` where your provider requires TLS; `asyncpg` accepts `ssl=require` in the URL or use the provider's documented form.

**Redis** (Upstash, Redis Cloud, Render Key Value, Railway Redis):

- Use the TLS URL (`rediss://…`) where available. The rate limiter uses a Lua script and works over TLS.
- One shared Redis instance is required for multiple API replicas. There is no in-process fallback: if Redis is unreachable, gateway requests fail closed with `503` rather than allowing unmetered traffic.

No synthetic or seed data is inserted beyond the demo tenant; the schema is created at startup.

---

## 2. Deploy LiteLLM

The repository now includes `infra/litellm/Dockerfile`, so the proxy can be built from source control without a hand-written file:

```dockerfile
FROM ghcr.io/berriai/litellm:v1.113.4
WORKDIR /app
COPY config.yaml /app/config.yaml
ENV PORT=4000
EXPOSE 4000
ENTRYPOINT []
CMD ["sh", "-c", "exec litellm --config /app/config.yaml --host 0.0.0.0 --port ${PORT:-4000} --num_workers 1"]
```

Build context: `infra/litellm`. Health check: `GET /health/liveliness` → `200`. The port follows the platform's `PORT` variable.

Environment:

```dotenv
LITELLM_MASTER_KEY=<same value the API will use>
GEMINI_API_KEY=<your key>
GEMINI_PRIMARY_DEPLOYMENT=gemini/gemini-2.5-flash
GEMINI_FALLBACK_DEPLOYMENT=gemini/gemini-3.5-flash
GEMINI_PRO_DEPLOYMENT=gemini/gemini-3.1-pro-preview
LITELLM_LOCAL_MODEL_COST_MAP=True
```

Expose port `4000`. Health check: `GET /health/liveliness` → `200`. Do not expose the LiteLLM UI publicly without its own auth; the API talks to it with the master key.

> If your host cannot mount files, copy `infra/litellm/config.yaml` into the image as shown and rebuild on config changes.

---

## 3. Deploy the FastAPI management layer

Use **`backend/Dockerfile`** (build context: `backend`).

| Setting | Value |
| --- | --- |
| Health check path | `/health` |
| Port | platform `PORT` (fallback `8000`) |
| Start command | image default (`uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000}`) |

Environment:

```dotenv
ENVIRONMENT=production
LOG_LEVEL=INFO
GATEWAY_MODE=auto
CORS_ORIGINS=https://<your-vercel-domain>
DATABASE_URL=postgresql+asyncpg://…        # managed Postgres
REDIS_URL=rediss://…                       # managed Redis
LITELLM_BASE_URL=https://<litellm-host>
LITELLM_MASTER_KEY=<same as LiteLLM>
GEMINI_API_KEY=<your key>
GEMINI_PRIMARY_DEPLOYMENT=gemini/gemini-2.5-flash
GEMINI_FALLBACK_DEPLOYMENT=gemini/gemini-3.5-flash
GEMINI_PRO_DEPLOYMENT=gemini/gemini-3.1-pro-preview
ADMIN_PASSWORD=<strong password>
VIEWER_PASSWORD=<optional read-only password; leave empty to disable>
ADMIN_JWT_SECRET=<random 32+ bytes>
DEMO_TEAM_KEY=sk-mg-<fresh value>
DEMO_RPM_LIMIT=10
DEMO_BURST_LIMIT=5
DEMO_DAILY_REQUESTS=200
DEMO_DAILY_TOKENS=50000
DEMO_BUDGET_USD=1.0
DEMO_MAX_OUTPUT_TOKENS=512
LOG_RETENTION_DAYS=30
METRICS_ENABLED=true
# Set false unless you also run an OTLP collector; the public reference deploy
# has no Jaeger/Grafana stack.
OTEL_ENABLED=false
PUBLIC_API_DOCS_URL=https://<api-host>/docs
PUBLIC_GRAFANA_URL=                    # optional
```

Notes:

- Leave `GEMINI_API_KEY` empty to run the public demo in demo mode; the dashboard is still fully functional.
- Startup rejects `GATEWAY_MODE=live` without a key and fails on empty, placeholder or previously public secrets (admin password, JWT secret, demo key, LiteLLM key), in every environment.
- The demo key must also be set on Vercel as `MODELGATE_DEMO_KEY` (server-side env), and it must match the seeded team.
- Dashboard APIs and Playground are open in this demo build. Gateway API keys remain required for `/v1/*`.
- Schema migrations run at API startup and record applied versions in `schema_migrations`. Migration 2 adds the role column to older login tables without dropping data. Take a provider snapshot before future migrations.
- Login throttling uses atomic global + per-IP Redis counters. The API ignores the caller-controlled left-most `X-Forwarded-For`; it uses Cloudflare's `CF-Connecting-IP` when present, otherwise the socket peer address. If another proxy sits in front, make sure it overwrites that header.
- Restrict `/metrics` at the edge if you do not run a private Prometheus network.
- Run behind HTTPS.

Verify after deploy:

```bash
curl -s https://<api-host>/health
curl -s https://<api-host>/health/ready
curl -s -o /dev/null -w "%{http_code}\n" https://<api-host>/docs

curl -s -X POST https://<api-host>/v1/chat/completions \
  -H "Authorization: Bearer sk-mg-wrong" -H "Content-Type: application/json" \
  -d '{"model":"modelgate-fast","messages":[{"role":"user","content":"hi"}]}'
# expect 401
```

### Railway reference deployment

Railway can host all four backend pieces in one project. The CLI is already
supported by the committed `backend/railway.json`, `infra/litellm/railway.json`
and Dockerfiles.

```bash
# From the repository root, after `railway login`
railway init --name modelgate
railway add --database postgres
railway add --database redis
railway add --service litellm
railway add --service api

# Deploy each service from its own build context
railway up infra/litellm --service litellm --ci
railway up backend      --service api      --ci
```

Set the variables (use a secret manager or `railway variable set`, never a
committed file). `${{Postgres.DATABASE_URL}}` and `${{Redis.REDIS_URL}}` are
Railway reference variables; the API normalizes the Postgres scheme itself.

```bash
# litellm service
railway variable set LITELLM_MASTER_KEY=<random> --service litellm
railway variable set GEMINI_API_KEY=<key> --service litellm
railway variable set GEMINI_PRIMARY_DEPLOYMENT=gemini/gemini-2.5-flash --service litellm
railway variable set GEMINI_FALLBACK_DEPLOYMENT=gemini/gemini-3.5-flash --service litellm
railway variable set GEMINI_PRO_DEPLOYMENT=gemini/gemini-3.1-pro-preview --service litellm
railway variable set LITELLM_LOCAL_MODEL_COST_MAP=True --service litellm

# api service
railway variable set ENVIRONMENT=production --service api
railway variable set DATABASE_URL='${{Postgres.DATABASE_URL}}' --service api
railway variable set REDIS_URL='${{Redis.REDIS_URL}}' --service api
railway variable set LITELLM_BASE_URL=http://litellm.railway.internal:4000 --service api
railway variable set LITELLM_MASTER_KEY=<same random> --service api
railway variable set GEMINI_API_KEY=<key> --service api
railway variable set GATEWAY_MODE=auto --service api
railway variable set ADMIN_PASSWORD=<strong password> --service api
railway variable set ADMIN_JWT_SECRET=<32+ random bytes> --service api
railway variable set DEMO_TEAM_KEY=sk-mg-<fresh value> --service api
railway variable set OTEL_ENABLED=false --service api
railway variable set CORS_ORIGINS=https://<vercel-domain> --service api

railway domain --service api   # gives https://<api>.up.railway.app
```

Notes:

- LiteLLM private networking uses `http://litellm.railway.internal:4000`. Do not
  attach a public domain to LiteLLM; the API is the only public entry point.
- Railway injects `PORT`; both Dockerfiles already honor it.
- `railway init` stops and asks for a plan if the trial has expired. That is the
  point where a payment method or manual approval is required; code cannot and
  should not bypass it.
- After the API domain exists, set `CORS_ORIGINS` to the final Vercel domain and
  redeploy the API (`railway up backend --service api --ci`).

---

## 4. Deploy the dashboard on Vercel

1. Import the repository in Vercel **or** use the CLI from `frontend/`.
2. Set **Root Directory** to `frontend`. Framework preset: Next.js. Build command and output are auto-detected.
3. Add environment variables (Production and Preview):

   ```dotenv
   NEXT_PUBLIC_API_URL=https://<api-host>
   MODELGATE_API_URL=https://<api-host>
   MODELGATE_DEMO_KEY=sk-mg-<the seeded demo key>
   ```

   `MODELGATE_DEMO_KEY` and `MODELGATE_API_URL` are **server-side only** — never prefix them with `NEXT_PUBLIC_`.

   Keep `NEXT_PUBLIC_API_URL` and `MODELGATE_API_URL` as **Config** (or Encrypted) variables, not **Sensitive**. The GitHub Actions deploy runs `vercel pull`, and Vercel masks Sensitive values as `[SENSITIVE]`; that text would be compiled into the browser bundle. `MODELGATE_DEMO_KEY` should stay Sensitive because it is read only at runtime.

   CLI equivalent:

   ```bash
   cd frontend
   vercel link --yes --project modelgate
   vercel env add NEXT_PUBLIC_API_URL production --value "https://<api-host>" --yes
   vercel env add MODELGATE_API_URL production --value "https://<api-host>" --yes
   vercel env add MODELGATE_DEMO_KEY production --value "sk-mg-<demo key>" --yes
   vercel --prod
   ```

4. Deploy. Then update the API's `CORS_ORIGINS` to the final Vercel domain (and any preview domains you use) and redeploy the API.
5. Open the playground once. Requests should return `mode=live` if a Gemini key is configured, otherwise `mode=demo`.

If the playground returns `502`/`500`, check that `MODELGATE_API_URL` is reachable from Vercel's servers and that the demo key exists in the API database.

> A frontend-only Vercel deployment is not useful: it has no gateway, database or
> Redis. Deploy the API first and point `NEXT_PUBLIC_API_URL` at its public
> HTTPS domain.

---

## 5. Optional: observability

- Run Prometheus with a scrape target for the API (`/metrics`) and LiteLLM (`/metrics/`, master-key header if you re-enable auth).
- Point `OTEL_EXPORTER_OTLP_ENDPOINT` at an OTLP/HTTP collector; spans land in Jaeger/Tempo.
- Provision `infra/grafana/dashboards/modelgate.json` and a Prometheus datasource in your Grafana instance.
- On managed platforms you can skip the local collector and send OTLP directly to your vendor endpoint.

---

## 6. Production checks

- [ ] `ADMIN_PASSWORD`, `ADMIN_JWT_SECRET`, `LITELLM_MASTER_KEY`, `DEMO_TEAM_KEY` are fresh non-placeholder values; API startup succeeds and would fail if any were the old public defaults.
- [ ] Legacy login build only: optional `VIEWER_PASSWORD` is set only when read-only access is wanted, is different from `ADMIN_PASSWORD`, and viewer sessions cannot mutate or use Playground (`403`). The open demo build does not use it.
- [ ] Startup logs show migrations applied once; `schema_migrations` contains the expected versions.
- [ ] `DEMO_TEAM_KEY` is present only in server-side envs; `MODELGATE_DEMO_KEY` on Vercel matches it. The old public demo key returns `401`.
- [ ] `CORS_ORIGINS` lists the dashboard domain only.
- [ ] HTTPS is enforced on both domains.
- [ ] `GATEWAY_MODE=auto` and a valid Gemini key produce `mode=live` responses.
- [ ] A wrong key returns `401`; a disallowed alias returns `403`; burst traffic returns `429`.
- [ ] Dashboard opens without a token; `/api/playground` works without a token.
- [ ] `/api/playground` is open in this demo build, keeps the demo key server-side and applies its 10-requests/minute per-visitor limit.
- [ ] Login throttling is atomic and cannot be bypassed by rotating `X-Forwarded-For`/`CF-Connecting-IP`; the front proxy overwrites client-IP headers correctly.
- [ ] Monthly spend survives pruning old logs; rejected requests do not consume daily quota.
- [ ] Backend tests cover reservation/concurrency and failed/disconnected stream charging; backend health shows Redis and database ready.
- [ ] Logs contain metadata but no prompt/completion text.
- [ ] `/metrics` is not publicly enumerable (restrict at the proxy) or is intentionally public for the demo.
- [ ] Dashboard opens directly without a password gate.
- [ ] Retention job is running (`LOG_RETENTION_DAYS`) and does not delete `usage_counters`.

## 7. Rollback

- Frontend: Vercel → Deployments → promote the previous build.
- API/LiteLLM: redeploy the previous image tag.
- Database: startup migrations are additive and versioned in `schema_migrations`; there is no automatic downgrade. Take a provider snapshot before changing schema-related code.

## 8. Deployment status in this repository

What is actually deployed and verified:

| Piece | State | Where |
| --- | --- | --- |
| Next.js dashboard | **Deployed** | <https://modelgate-zeta.vercel.app> (Vercel project `modelgate`, team `mayankbits22-2760s-projects`) |
| FastAPI API | **Not on a permanent host** | Local Docker stack, exposed for the demo through a Cloudflare quick tunnel (HTTP/2) or the Tunnelmole fallback |
| LiteLLM proxy | **Not on a permanent host** | Local Docker container `litellm` |
| PostgreSQL + Redis | **Not managed** | Local Docker containers |
| Gemini | **Live** | `gemini/gemini-2.5-flash` primary, `gemini-3.5-flash` fallback |

Verified against the public URL (latest Production deployment, aliased to <https://modelgate-zeta.vercel.app>, 2026-12-18):

- All seven dashboard pages return `200`; an unknown path returns the custom `404`
  page. The dashboard opens directly in this demo build and offers a light/dark theme toggle.
- `BASE_URL=https://modelgate-zeta.vercel.app SKIP_SCREENSHOTS=1 node scripts/ui-smoke.mjs`
  → Browser checks cover the open dashboard, theme toggle/restore, all pages,
  skip links, overflow, custom 404, Overview API-failure retry and recovery,
  dropdown mouse and keyboard use, Clear filters, modal focus, Reset flow, mobile
  navigation and zero console errors.
- Dashboard read APIs (`/api/overview`, `/api/analytics/*`, `/api/logs`, `/api/teams`,
  `/api/models`) return `200` without a session in the demo build.
- `POST /api/playground` without a token returns `200` in the demo build with
  `mode=live`, `served_model=gemini/gemini-2.5-flash`, `provider=google` and
  `cost_source=litellm`.
- The old public default demo key returns `401 revoked_api_key`; the rotated key
  in local `.env` and the updated Vercel `MODELGATE_DEMO_KEY` work, and the old
  stored demo key is marked revoked.
- Local backend tests: `48 passed, 2 skipped` (two opt-in live Gemini tests);
  real Redis integration tests pass; frontend Node tests `5 passed`; browser
  smoke `46/46` locally and against the public URL.
- Dashboard authentication is disabled in this demo build; legacy login tests
  still cover password checks, scoped tokens and throttling. Startup migrations
  `1` and `2` are recorded in `schema_migrations`. Theme toggle switches
  light/dark and persists per browser.
- Tunnel helper `./scripts/tunnel-sync.sh --check` reports the healthy tunnel
  and prints the current URL; `tunnel-sync.sh --sync-vercel` updates Vercel and
  redeploys when the hostname changes. The bridge uses Cloudflare over HTTP/2
  with a Tunnelmole fallback when Cloudflare is not reachable.
- `API_URL=<tunnel> ./scripts/demo.py` → normal request, simulated fallback,
  `429` with `Retry-After`, `402 budget_exceeded`, and all four Prometheus
  series present.
- `docs/screenshots/*.png` were regenerated from the local Docker stack in live
  mode with `./scripts/capture-screenshots.mjs` and `./scripts/ui-smoke.mjs`, so
  the committed images do not depend on the tunnel staying online.

Vercel environment variables used by that deployment (Production):

```dotenv
NEXT_PUBLIC_API_URL=https://<api-host>
MODELGATE_API_URL=https://<api-host>
MODELGATE_DEMO_KEY=sk-mg-<demo key>
```

`MODELGATE_DEMO_KEY` and `MODELGATE_API_URL` are server-side only; the browser
never receives the demo key. The public dashboard is open in this demo build.

After rotating `DEMO_TEAM_KEY`, update the Vercel value before redeploying:

```bash
cd frontend
vercel env rm MODELGATE_DEMO_KEY production --yes
printf '%s\n' "<new demo key>" | vercel env add MODELGATE_DEMO_KEY production
vercel --prod --yes
```

### Auto-deploy from GitHub

The CI workflow (`.github/workflows/ci.yml`) has a `deploy` job that runs on
every push to `main` (and on manual `workflow_dispatch`). It waits for the
backend, frontend, browser smoke and Docker jobs, then runs `vercel pull`,
`vercel build --prod` and `vercel deploy --prebuilt --prod` in `frontend/`.
A guard step fails the deploy if `vercel pull` wrote `[SENSITIVE]` as
`NEXT_PUBLIC_API_URL`, which would break every browser API call.

Authentication uses GitHub OIDC, so no long-lived Vercel token is stored in
GitHub. The Vercel team has one CLI OIDC policy (OIDC Policies under
**Settings → Build and Deployment**):

- Claims: `aud=https://github.com/Mayank21222`, `repository=Mayank21222/modelgate`, `ref=refs/heads/main`
- Project: `modelgate`
- Commands: `deploy`, `env pull (production)`

GitHub repository variables (not secrets) `VERCEL_ORG_ID` and
`VERCEL_PROJECT_ID` hold the Vercel team and project IDs. To recreate the
policy after a team change, run:

```bash
npx vercel@latest oidc-policies create --scope mayankbits22-2760s-projects \
  --name github-actions-deploy-modelgate \
  --issuer https://token.actions.githubusercontent.com \
  --claim aud=https://github.com/Mayank21222 \
  --claim repository=Mayank21222/modelgate \
  --claim ref=refs/heads/main \
  --command deploy --command "env pull (production)" \
  --project modelgate
```

The Vercel project is not linked to GitHub through the Vercel GitHub app
(`vercel git connect` still needs a Login Connection on the Vercel account).
Deploys from this machine also work with `cd frontend && vercel --prod --yes`,
or run `./scripts/tunnel-sync.sh --sync-vercel` after a tunnel URL change.

### Why the API is not on Vercel

Vercel runs the Next.js dashboard, not the gateway. The API needs a long-lived
process, PostgreSQL, Redis and a separate LiteLLM proxy, none of which Vercel
hosts. Railway was the intended target and the committed `railway.json` files
are ready, but `railway init` stops with *"Your trial has expired. Please select
a plan to continue using Railway."* That is an account/plan decision for the
repository owner; no payment was made and no Railway service is claimed.

### Making it permanent

1. Host the backend on any Docker host with private networking:
   Railway (needs an active plan), Render, Fly.io, ECS or a small VM.
   Build contexts: `backend` (API) and `infra/litellm` (proxy).
2. Create managed PostgreSQL and Redis, then set on the API service:
   `DATABASE_URL`, `REDIS_URL` (`rediss://` for TLS), `LITELLM_BASE_URL`,
   `LITELLM_MASTER_KEY`, `GEMINI_API_KEY`, `GATEWAY_MODE=live`,
   `ADMIN_PASSWORD`, optional `VIEWER_PASSWORD`, `ADMIN_JWT_SECRET`, `DEMO_TEAM_KEY`, `OTEL_ENABLED=false`,
   `CORS_ORIGINS=https://modelgate-zeta.vercel.app`.
3. Publish only the API domain. Keep LiteLLM on the private network.
4. Update the Vercel variables and redeploy:
   ```bash
   cd frontend
   vercel env rm NEXT_PUBLIC_API_URL production --yes
   vercel env add NEXT_PUBLIC_API_URL production --value "https://<api-host>" --yes
   vercel env rm MODELGATE_API_URL production --yes
   vercel env add MODELGATE_API_URL production --value "https://<api-host>" --yes
   vercel --prod --yes
   ```
5. Re-run `API_URL=https://<api-host> ./scripts/demo.py` and update this table.

Until step 1 happens, the quick tunnel (Cloudflare, or the Tunnelmole fallback
when Cloudflare is not reachable) is the bridge. It is deliberately obvious in
the UI: if it stops, the dashboard renders the *"Dashboard cannot reach the
gateway API"* banner with the URL it tried and a retry button.

The bridge helper repairs the tunnel and can sync Vercel when the hostname changes:

```bash
# Check the current URL without changing anything
./scripts/tunnel-sync.sh --check

# Ensure the tunnel is healthy; replace it and update .env if needed
./scripts/tunnel-sync.sh

# Also update Vercel Production API URLs and redeploy
./scripts/tunnel-sync.sh --sync-vercel

# Keep checking every 30 seconds
./scripts/tunnel-sync.sh --watch --sync-vercel
```

The script uses the existing `cloudflared` with a `tunnelmole` fallback and optional Vercel CLI login; it does
not create an account or print secrets. It updates only `PUBLIC_API_DOCS_URL` in
`.env` and the two public API URL variables in Vercel. The cloudflared quick
tunnel runs with `--protocol http2` because QUIC is blocked on some networks and
leaves the trycloudflare hostname unresolved. The raw manual equivalent is
`cloudflared tunnel --url http://localhost:8000 --protocol http2 --no-autoupdate`,
then setting `NEXT_PUBLIC_API_URL` and `MODELGATE_API_URL` in Vercel and
redeploying. To keep repairing the bridge automatically while the Mac is on, run
`./scripts/tunnel-sync.sh --watch --sync-vercel` (for example under `nohup` or a
login item).

Set `CORS_ORIGINS=https://modelgate-zeta.vercel.app` on the API and recreate the
container (`docker compose up -d --force-recreate api`). A quick-tunnel hostname
changes on every restart, and a Tunnelmole free hostname embeds your public IP,
so this is a demo bridge, not a deployment target.

## What is intentionally not included

- User signup, OAuth, payments or per-user accounts/fine-grained RBAC. Dashboard authentication is disabled for this demo build.
- A permanent hosted API. The Vercel deployment is real; the backend bridge is a
  tunnel and is labelled as such.
- Multi-region rate-limit replication beyond what your managed Redis provides.
