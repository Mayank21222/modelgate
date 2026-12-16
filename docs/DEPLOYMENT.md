# Deploying ModelGate

This document describes how to take the local stack public. **No public URL is claimed by this repository** — deployment stops wherever an account, payment method or manual approval is required. The steps below are the honest, account-dependent path and have been exercised up to the hosting-plan prompt.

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
| `ADMIN_PASSWORD` | Strong operator password for the dashboard. |
| `ADMIN_JWT_SECRET` | ≥ 32 random bytes. Rotating it invalidates sessions. |
| `DEMO_TEAM_KEY` | A fresh `sk-mg-…` value for the public playground. Must be chosen **before first boot**. |

Locally everything lives in the root `.env`, which `.gitignore` excludes. Compose reads that file and injects `GEMINI_API_KEY` into the `api` and `litellm` services only; recreate those services after any change (`docker compose up -d api litellm`). In production use your host's secret manager, and never a `NEXT_PUBLIC_*` variable, which ships to the browser.

Generate locally:

```bash
python3 -c "import secrets; print('sk-mg-' + secrets.token_urlsafe(32))"   # demo key
python3 -c "import secrets; print(secrets.token_urlsafe(48))"               # JWT secret
python3 -c "import secrets; print('sk-' + secrets.token_urlsafe(32))"       # LiteLLM master key
```

If you change `DEMO_TEAM_KEY` after the database has been seeded, the existing demo team keeps its old hash. Either rotate the demo key through the admin UI (create a new key and update `MODELGATE_DEMO_KEY`) or start from a fresh database.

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
- In production, startup rejects `GATEWAY_MODE=live` without a key and warns if admin defaults remain.
- The demo key must also be set on Vercel as `MODELGATE_DEMO_KEY` (server-side env), and it must match the seeded team.
- Restrict `/metrics` at the edge if you do not run a private Prometheus network.
- The API trusts `X-Forwarded-*` only as far as your proxy does; run behind HTTPS.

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

- [ ] `ADMIN_PASSWORD`, `ADMIN_JWT_SECRET`, `LITELLM_MASTER_KEY` are not defaults.
- [ ] `DEMO_TEAM_KEY` is fresh and only present in server-side envs.
- [ ] `CORS_ORIGINS` lists the dashboard domain only.
- [ ] HTTPS is enforced on both domains.
- [ ] `GATEWAY_MODE=auto` and a valid Gemini key produce `mode=live` responses.
- [ ] A wrong key returns `401`; a disallowed alias returns `403`; burst traffic returns `429`.
- [ ] Logs contain metadata but no prompt/completion text.
- [ ] `/metrics` is not publicly enumerable (restrict at the proxy) or is intentionally public for the demo.
- [ ] Admin sign-in works and the default password is not documented in the public UI.
- [ ] Retention job is running (`LOG_RETENTION_DAYS`).

## 7. Rollback

- Frontend: Vercel → Deployments → promote the previous build.
- API/LiteLLM: redeploy the previous image tag.
- Database: schema creation is additive (`create_all`); there are no destructive migrations in this project. Take a provider snapshot before changing schema-related code.

## 8. Deployment status in this repository

- The full stack is verified locally with Docker Compose.
- GitHub Actions runs backend tests/lint, frontend typecheck/build and an API
  container build on every push. The repository is
  <https://github.com/Mayank21222/modelgate> and CI is green.
- Vercel CLI is authenticated, but the dashboard was **not** deployed because
  the backend has no public host yet. A frontend-only deploy would show
  connection errors, so it was intentionally skipped.
- Railway CLI is authenticated, but project creation stops at “Your trial has
  expired. Please select a plan.” That requires the account owner to choose a
  plan or provide another Docker host. No payment was made and no deployment is
  claimed.

Resume from section 3 once a backend host is available, then deploy the
dashboard from section 4 and record both URLs here and in the README.

## What is intentionally not included

- User signup, OAuth, payments or per-user RBAC.
- A hosted demo URL that works without the accounts and secrets above.
- Multi-region rate-limit replication beyond what your managed Redis provides.
