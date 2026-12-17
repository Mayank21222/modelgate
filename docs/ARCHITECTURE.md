# ModelGate architecture

> **Demo build note:** dashboard authentication is disabled in this build; dashboard endpoints are open. Sign-in, role and token checks below describe the earlier build.


This document is the high-level design (HLD) and low-level design (LLD) for the
repository as it exists today. It describes what runs, what each process owns,
how a request moves, where data lives and what happens when a dependency fails.

ModelGate is a **reference implementation**, not a hosted service. The only
provider configured is Google Gemini, reached through a pinned LiteLLM proxy.
No public deployment or multi-vendor redundancy is claimed.

---

## 1. Design goals

| Goal | How the design meets it |
| --- | --- |
| One control plane for several teams | Teams, virtual keys, limits, budgets and records live in PostgreSQL behind the FastAPI management layer. |
| OpenAI-compatible API | `/v1/chat/completions` and `/v1/models` accept the familiar request shape; provider translation is delegated to LiteLLM. |
| Protect provider spend | Authentication, a shared Redis token bucket, monthly budget and daily request/token caps are evaluated **before** the provider call. |
| No prompt retention | Request records are metadata-only by schema. Prompt/completion columns do not exist. |
| Inspectable behaviour | Every response carries request and trace IDs plus routing metadata; logs, Prometheus metrics, Jaeger traces and a Grafana dashboard are provisioned. |
| Honest demo mode | With no Gemini key the same control plane runs and returns clearly labelled local replies with `mode=demo`, cost `$0` and `cost_source=demo`. |

Non-goals: billing, signup, OAuth, per-user accounts or fine-grained RBAC (there
is disabled for this demo build), prompt storage,
evaluation pipelines, multi-region active-active, or independent multi-provider
failover.

---

## 2. System context (HLD)

```mermaid
flowchart LR
    subgraph Browser
        UI[Next.js dashboard<br/>React client components]
    end

    subgraph Dashboard["Next.js server (port 3000)"]
        SSR[Page rendering]
        PLAY[/api/playground<br/>server route/]
    end

    subgraph Control["FastAPI management layer (port 8000)"]
        PUB[Public read APIs]
        ADM[Admin APIs]
        GW[Gateway /v1/*]
        OBS[Metrics /metrics]
    end

    subgraph Engine["LiteLLM proxy (port 4000)"]
        ROUTER[Aliases, retries,<br/>cooldowns, fallbacks]
    end

    PG[(PostgreSQL)]
    RD[(Redis)]
    GEM[Google Gemini API]
    OTC[OTel collector]
    JAE[Jaeger]
    PROM[Prometheus]
    GRAF[Grafana]

    UI -->|read-only JSON| PUB
    UI -->|admin password → short-lived token| ADM
    UI -->|same-origin POST| PLAY
    PLAY -->|Bearer demo team key, server-side| GW
    UI -.->|optional direct calls with a team key| GW

    GW --> PG
    GW --> RD
    GW --> ROUTER
    ROUTER --> GEM
    PUB --> PG
    PUB --> RD
    PUB --> ROUTER
    ADM --> PG
    ADM --> RD

    GW --> OTC --> JAE
    PROM --> OBS
    PROM --> ROUTER
    GRAF --> PROM
    GRAF --> JAE

    SSR --> UI
```

### Process responsibilities

| Process | Owns | Does **not** own |
| --- | --- | --- |
| Next.js dashboard | Rendering, browser state, one server route that holds the demo key | Provider credentials, tenant data, routing decisions |
| FastAPI | Virtual keys, teams, budgets, Redis limits, daily caps, request metadata, analytics, admin auth, audit | Provider protocol translation, retries, fallbacks |
| LiteLLM | Gemini translation, OpenAI-compatible response shape, retries, timeouts, cooldowns, model-group fallbacks, provider error normalization | Tenancy, public keys, budgets, dashboard |
| PostgreSQL | Teams, hashed keys, request metadata, audit, login attempts | Prompt/completion text |
| Redis | Atomic token buckets, admin login throttling | Durable business records |

The split is deliberate: ModelGate records what LiteLLM reports instead of
reimplementing a second router.

---

## 3. Deployment topology

```mermaid
flowchart TB
    subgraph Host["Docker Compose host"]
        FE[frontend :3000]
        API[api :8000]
        LL[litellm :4000]
        PG[(postgres :5432)]
        RD[(redis :6379)]
        OC[otel-collector :4317/:4318]
        JA[jaeger :16686]
        PR[prometheus :9090]
        GF[grafana :3001]
    end
    FE --> API
    API --> LL
    LL -->|HTTPS| GEM[Gemini]
    API --> PG
    API --> RD
    API --> OC
    LL --> OC
    OC --> JA
    PR --> API
    PR --> LL
    GF --> PR
    GF --> JA
```

Local ports and health endpoints are listed in the README.

### Managed deployment target

```mermaid
flowchart LR
    U[Browser] -->|HTTPS| V["Vercel<br/>Next.js dashboard + /api/playground"]
    V -->|HTTPS + Bearer demo key| A["Container host<br/>FastAPI :$PORT"]
    A -->|private network| L["LiteLLM :$PORT"]
    L -->|HTTPS| G[Gemini]
    A --> P[(Managed PostgreSQL)]
    A --> R[(Managed Redis)]
```

The dashboard is the only public entry point for browsers. FastAPI is public
because browser code calls it directly; LiteLLM stays on the host's private
network (`http://litellm.railway.internal:4000` on Railway). Both Dockerfiles
honor `PORT`. Managed Postgres URLs (`postgres://`, `postgresql://`) are
normalized to `postgresql+asyncpg://` at startup. The public reference deploy
sets `OTEL_ENABLED=false` unless a collector is also hosted; Prometheus metrics
remain on `/metrics`.

`docs/DEPLOYMENT.md` contains the exact Railway and Vercel commands.

### Trust boundaries

1. **Browser → dashboard/API.** The browser is untrusted. It never receives
   `GEMINI_API_KEY`, `LITELLM_MASTER_KEY`, `ADMIN_PASSWORD`, `ADMIN_JWT_SECRET`
   or a full team key. `NEXT_PUBLIC_*` values are public by definition. The
   dashboard is open. Overview, analytics, logs, teams and
   models are open in this demo build. Mutations,
   audit and Playground require the admin role. Only health, settings and meta
   remain public.
2. **Dashboard server → API.** Only `/api/playground` holds `MODELGATE_DEMO_KEY`.
   It checks the caller's role against `/api/admin/session` (viewer sessions get
   `403`), enforces a 10-requests/minute per-visitor limit, and forwards a
   deliberately narrow payload and a fixed model allow-list.
3. **API → LiteLLM.** Authenticated with the LiteLLM master key. The browser
   cannot choose `api_base`, `api_key`, `mock_response` or arbitrary headers;
   unknown request fields are ignored by Pydantic.
4. **LiteLLM → Gemini.** The provider key exists only in the API/LiteLLM
   containers (Compose passes it to those two services).
5. **Admin or viewer → API.** A password-derived short-lived token is stored in
   `sessionStorage` with an `admin` or `viewer` scope. Mutations are audit-logged.
   Login throttling uses atomic Redis Lua counters for both the client IP and a
   global bucket; the API ignores the caller-controlled left-most
   `X-Forwarded-For` value and uses `CF-Connecting-IP` only when Cloudflare set it.

---

## 4. Request lifecycle

### 4.1 Non-streaming chat

```mermaid
sequenceDiagram
    autonumber
    participant C as Client
    participant A as FastAPI /v1/chat/completions
    participant DB as PostgreSQL
    participant R as Redis
    participant L as LiteLLM
    participant G as Gemini

    C->>A: POST + Bearer sk-mg-…
    A->>A: request_id, trace span
    A->>DB: look up SHA-256(key hash)
    DB-->>A: team + key or 401
    A->>A: alias exists? team allow-list?
    A->>R: Lua token bucket (capacity=burst, refill=rpm/60)
    R-->>A: allowed, remaining, retry_after
    A->>DB: lock usage_counters; check budget/daily caps; reserve request + max cost
    DB-->>A: admitted or rejected (no reservation on reject)
    alt any check fails
        A->>DB: persist rejection metadata (daily quota unchanged)
        A-->>C: 4xx/503 + error envelope + request id
    else mode = demo
        A->>A: build labelled local completion
        A->>DB: settle reservation (cost 0, actual tokens)
        A->>DB: persist metadata (cost 0, source demo)
        A-->>C: 200 + modelgate metadata
    else mode = live
        A->>L: POST /v1/chat/completions (alias)
        L->>G: Gemini request (retry/fallback inside LiteLLM)
        G-->>L: completion + usage
        L-->>A: OpenAI-shaped JSON + x-litellm-* headers
        A->>A: normalize cost, fallback, provider
        A->>DB: settle actual cost/tokens against reservation
        A->>DB: persist metadata (no prompt text)
        A-->>C: 200 + modelgate metadata + rate headers
    end
    Note over A,DB: gateway_active_requests is owned by ASGI middleware and released on every exit path
```

### 4.2 Streaming chat

1. The same authentication, allow-list, rate-limit and budget checks run before
   the upstream connection is opened.
2. ModelGate calls LiteLLM with `stream: true` and
   `stream_options.include_usage: true`.
3. SSE bytes are relayed unchanged to the client. Metadata that is only known
   after the stream starts (which model answered, usage, cost) is mirrored in
   `X-ModelGate-*` response headers.
4. A tracked background finalizer collects the last usage chunk, settles actual
   cost/tokens against the reservation, persists one metadata row and updates
   metrics. If the stream fails or the client disconnects, it estimates
   partial tokens/cost from what was relayed and still writes the error log; the
   finalizer task is shielded from generator cancellation so rows are not lost.
   The ASGI middleware releases the active-request gauge when the response ends
   or the connection closes.

### 4.3 Demo vs live

| Mode | Selection | Provider call | Stored cost |
| --- | --- | --- | --- |
| `demo` | `GATEWAY_MODE=demo`, or `auto` with no key | None | `0`, `cost_source=demo` |
| `live` | `GATEWAY_MODE=live`, or `auto` with a key | LiteLLM → Gemini | LiteLLM header, local table, or `0`/`none` |
| `auto` (default) | resolves at startup and per request from key presence | as above | as above |

Demo mode is not a mock of the control plane: authentication, Redis limits,
budgets, logging, metrics and traces all execute. Only the provider call is
replaced.

---

## 5. Low-level design

### 5.1 Backend module map

| Module | Responsibility | Key entry points |
| --- | --- | --- |
| `app/main.py` | App factory, middleware (active-request gauge), exception handlers, lifespan, retention loop, `/metrics` | `create_app`, `request_context`, `GatewayActiveRequestsMiddleware`, `_retention_loop` |
| `app/config.py` | Typed settings, mode resolution, strict startup validation | `Settings`, `effective_mode`, `validate_for_startup` |
| `app/deps.py` | Key authentication, dashboard role checks, team allow-list, DI | `get_auth_context`, `require_dashboard`, `require_admin`, `team_allowed_models` |
| `app/routers/gateway.py` | `/v1/chat/completions`, `/v1/models`, demo/live branches, streaming | `chat_completions`, `_reject`, `_demo_meta` |
| `app/routers/admin.py` | Login, team/key mutations, audit, pruning | `/api/admin/login`, `/api/teams`, `/api/keys/{id}/revoke` |
| `app/routers/public.py` | Open dashboard read APIs (demo build) and public health/settings | `/api/overview`, `/api/logs`, `/api/models`, `/api/health` |
| `app/db.py` | Engine setup and versioned startup migrations | `MIGRATIONS`, `run_migrations`, `init_db` |
| `app/gateway_helpers.py` | Payload building, cost resolution, routing timeline, log persistence, error envelope | `upstream_payload`, `resolve_cost`, `persist_log`, `build_routing` |
| `app/litellm_client.py` | Thin async LiteLLM client, header parsing, error normalization | `LiteLLMClient`, `parse_upstream_meta`, `normalize_upstream_error` |
| `app/rate_limit.py` | Redis token bucket Lua script | `TokenBucketLimiter.consume` |
| `app/budgets.py` | Durable counters, atomic reservation/settlement, retention cutoff | `reserve_quota`, `settle_reservation`, `backfill_usage_counters`, `budget_snapshot` |
| `app/analytics.py` | In-process aggregation over bounded log sets | `overview`, `timeseries`, `breakdown`, `routing_status` |
| `app/model_registry.py` | Public alias registry and local price table | `build_model_registry`, `registry_to_public` |
| `app/observability.py` | Prometheus counters/histograms and OTel setup | `record_request_metrics`, `setup_tracing` |
| `app/logging_config.py` | JSON logs with request/trace context, no bodies | `configure_logging` |
| `app/security.py` | Constant-time password checks, scoped dashboard tokens, hashing, secret redaction | `create_admin_token`, `decode_admin_token`, `hash_api_key`, `redact_secrets` |
| `app/seed.py` | Idempotent demo team/key seeding and stale demo-key revocation | `seed_data` |

### 5.2 Frontend module map

| Module | Responsibility |
| --- | --- |
| `frontend/app/*/page.tsx` | Overview, playground, models, teams, usage, logs, settings |
| `frontend/app/error.tsx`, `frontend/app/global-error.tsx`, `frontend/app/not-found.tsx` | Friendly recoverable route errors, root fallback and 404 pages |
| `frontend/app/api/playground/route.ts` | Admin-session verification, 10/min per-visitor limit, server-only demo key, model allow-list, header forwarding |
| `frontend/components/shell.tsx` | Global sign-in gate, role-aware navigation, sidebar sign-out, theme toggle, skip link, mobile drawer, global mode/service status |
| `frontend/components/theme.tsx` | Light/dark theme toggle stored per browser; inline layout script prevents a theme flash |
| `frontend/tests/api.test.mjs` | Node tests for API client session helpers, token attachment, expiry and `401` handling |
| `frontend/components/select.tsx` | Accessible listbox select rendered in a portal (icons, hints, meta badges, keyboard support, viewport clamping) |
| `frontend/components/ui.tsx` | Cards, badges, modal with focus trap, fields, toggles, segmented control, copy button, empty states |
| `frontend/components/charts.tsx` | Recharts traffic/token/latency/cost views |
| `frontend/components/log-table.tsx` | Metadata table (keyboard-openable rows) and request detail modal |
| `frontend/components/admin.tsx`, `banner.tsx` | Admin/viewer login and gate session UI, live/demo/offline notices |
| `frontend/lib/api.ts` | Typed fetch wrapper, scoped session storage, error mapping |
| `frontend/lib/use-api.ts`, `use-health.ts` | Polling fetch hook with abort handling and health polling |
| `frontend/lib/status.ts` | Plain-language labels for routing, errors, cost sources |
| `frontend/lib/format.ts` | Number, currency, date and latency formatting |

The dashboard loads all read APIs only after a user signs in. The typed API
client attaches the session token to every request, clears the session and
returns to sign-in on `401`. Admin tokens can mutate teams and use the
Playground; viewer tokens can only read. The Playground sends the token to the
Next.js route, which checks the admin scope with the API and then uses the
server-held gateway key. Theme choice is stored in `localStorage` and applied
through CSS token overrides so both themes share one component tree.

### 5.2.1 Dashboard request flow (LLD)

```mermaid
sequenceDiagram
    autonumber
    participant U as Browser UI
    participant P as Next.js page
    participant R as /api/playground route
    participant A as FastAPI
    participant L as LiteLLM

    U->>P: open dashboard page
    P-->>U: sign-in gate (no data loaded)
    U->>P: enter admin or viewer password
    P->>A: POST /api/admin/login (atomic throttled)
    A-->>P: short-lived JWT with scope in sessionStorage
    P->>A: dashboard read APIs + Authorization: Bearer JWT
    A-->>P: JSON (no prompts or secrets); 401 clears session
    U->>P: edit prompt, choose model, press Send
    P->>R: POST same-origin JSON + admin JWT
    R->>A: GET /api/admin/session (verify role; viewer gets 403)
    R->>R: per-visitor 10/min limit
    R->>A: POST /v1/chat/completions + server-held demo key
    A->>A: auth, allow-list, Redis bucket, quota reservation
    A->>L: live call (or build labelled demo reply)
    L-->>A: completion + usage + fallback headers
    A->>A: settle actual cost/tokens; log + metrics
    A-->>R: JSON or SSE stream + X-ModelGate-* headers
    R-->>P: stream/JSON (demo key never reaches browser)
    P-->>U: reply, latency, tokens, cost, routing timeline
```

### 5.2.2 UI/UX design system and interaction rules

**Design tokens** live in `frontend/app/globals.css`: a dark palette (`base`,
`panel`, `raised`, `elevated`, `line`, `line-strong`, text `fg`/`muted`/`faint`)
plus semantic accents (`accent` teal, `info`, `warn`, `danger`, `violet`), Inter
for prose and JetBrains Mono for IDs, metrics and controls, a subtle grid and
radial background, shared `.panel`, `.input`, `.btn` and `.label-mono` classes.

**Component rules**

| Component | States and behaviour |
| --- | --- |
| `Button` | `primary`, `ghost`, `danger`, `bare`; `md`/`sm`; hover lift, icon scale, active press, disabled fade, visible focus ring. |
| `Select` | Closed trigger shows icon box, label, optional meta badge and rotating chevron. Open menu renders in a portal with a heading (label + option count), accent top line, slide-in animation, option rows with icon, hint, badge, left accent bar for the saved option and a round check mark. Keyboard: Enter/Space/Arrow opens; Up/Down/Home/End moves; Enter/Space selects; Escape closes and restores focus; Tab closes. Outside click and scroll/resize repositioning handled. Menu flips above when space is short and width is clamped to the viewport. |
| `Modal` | Focus moves into the dialog, Tab/Shift+Tab are trapped, dialog is labelled by title/description, Escape closes, focus returns to the trigger, background scroll is locked. |
| `Segmented` | Accent-tinted moving pill with soft glow, `aria-pressed`, arrow/Home/End keyboard navigation. |
| `Toggle` | Switch role, checked state, glow when on, disabled clarity. |
| `CopyButton` | Async clipboard with `execCommand` fallback, copied state and `aria-live`. |
| Lists/tables | Metadata rows are focusable when clickable and open details with Enter/Space. Empty, loading and error states are separate. |

**UX flows**

1. **Playground:** Reset clears the conversation, stops any stream and restores
the sample system prompt and user prompt. The empty response state offers
Restore the sample prompt. While running, the request controls and send button
disable and streaming text appears live.
2. **Logs:** Team, Model, Status and Backup selects filter on the server and
reset pagination; Clear filters appears only when a filter is active.
3. **Mobile navigation:** below the `lg` breakpoint the sidebar becomes a drawer;
Escape or the overlay closes it, and the close button has reserved header space
so it never overlaps the version badge.
4. **Failure states:** API-unreachable banner with the attempted URL and retry,
page-level error boundary with retry, root global error fallback, custom 404,
per-page retry cards on Overview, Models, Logs, Usage and Settings, inline
chart/health unavailable notes, and skeletons while loading. The Overview
retry flow is covered by the browser smoke test.
5. **Accessibility:** skip link to `#main-content`, `aria-current` on the active
nav item, `aria-expanded`/`aria-controls` on nav and selects, `focus-visible`
outlines, semantic landmarks (`aside`, `nav`, `main`, `table`) and reduced-motion
support that disables animations and transitions.

Remaining UX limitations: one dark theme only, no translation layer and no
visual-regression snapshot baseline.

### 5.2.3 Backend correctness and security guarantees

- `team.create` and `key.create` flush the row before writing the audit entry,
  so `audit_logs.target_id` holds the new UUID instead of `NULL`.
- `PATCH /api/teams/{id}` rejects explicit `null` for non-nullable fields
  (`name`, `monthly_budget_usd`, `rpm_limit`, `burst_limit`, `active`) with
  `422`; nullable limits remain clearable.
- Duplicate slugs are checked before insert and a concurrent `IntegrityError`
  is rolled back and mapped to `409`.
- Dashboard read endpoints require an admin JWT; health, settings and meta stay public.
- Login attempts increment IP and global Redis buckets with one atomic Lua script. `client_ip` uses the Cloudflare-set header or the socket peer, never the caller's left-most `X-Forwarded-For`.
- Startup rejects empty, placeholder and previously public secrets (admin password, JWT secret, demo key, LiteLLM key), listing only variable names. Compose has no secret defaults.
- `gateway_active_requests` is owned by ASGI middleware that increments on entry and releases once on response end, exception or client disconnect; route code never edits the gauge by hand.
- Budget and daily counters live in `usage_counters`. Admission locks month/day rows, reserves one request slot plus estimated maximum cost, and rejects without changing counters. Actual cost/tokens settle later; provider rejection refunds unused cost. Failed streams charge estimated partial cost.
- Streaming finalizers run as tracked background tasks shielded from generator cancellation; app shutdown waits for them, so cancellation cannot lose a log row or settlement.
- Demo-key seeding revokes any stale `Public demo key` whose hash no longer matches `DEMO_TEAM_KEY`.

### 5.3 Data model

```mermaid
erDiagram
    TEAM ||--o{ API_KEY : issues
    TEAM ||--o{ REQUEST_LOG : owns
    TEAM ||--o{ USAGE_COUNTER : tracks
    REQUEST_LOG }o--|| TEAM : "team_id (RESTRICT)"

    TEAM {
        string id PK
        string name
        string slug UK
        numeric monthly_budget_usd
        int rpm_limit
        int burst_limit
        int daily_request_limit
        int daily_token_limit
        int max_output_tokens
        json allowed_models
        bool is_demo
        bool active
        datetime created_at
        datetime updated_at
    }

    API_KEY {
        string id PK
        string team_id FK
        string name
        string key_prefix
        string key_hash UK
        datetime last_used_at
        datetime revoked_at
    }

    REQUEST_LOG {
        string request_id PK
        string trace_id
        string team_id FK
        string api_key_id
        string requested_model
        string served_model
        string provider
        int input_tokens
        int output_tokens
        int latency_ms
        numeric cost_usd
        string cost_source
        string status
        int http_status
        string error_category
        string error_message
        bool fallback_used
        string fallback_from
        string fallback_to
        bool stream
        string mode
        string client
        datetime created_at
    }

    USAGE_COUNTER {
        string team_id PK
        string window_type PK
        datetime window_start PK
        numeric spend_usd
        int requests
        int tokens
    }

    AUDIT_LOG {
        string id PK
        string actor
        string action
        string target_type
        string target_id
        json detail
        datetime created_at
    }

    LOGIN_ATTEMPT {
        string id PK
        string ip
        bool success
        datetime created_at
    }
```

Notes:

- There is **no prompt/completion column**. This is a schema-level guarantee,
  not a configuration switch.
- `api_key_id` is stored without a foreign-key constraint so deleting a key does
  not erase historical usage attribution.
- `request_log_id` is the public request ID (`req_…`), so logs, headers, traces
  and user reports can be correlated.
- SQLite is used for tests; PostgreSQL is the deployment target. Startup applies
  ordered migrations and records each version in `schema_migrations`. Migration 1
  creates the baseline schema; migration 2 adds `login_attempts.scope` to older
  databases. This is a lightweight migration runner, not a replacement for
  Alembic on complex schema changes.
- `usage_counters` is independent of `request_logs`, so log retention never
  removes budget spend or daily caps. Existing logs are backfilled into counters
  once at startup when a counter row is missing.

### 5.4 Authentication and key storage

1. A key is generated as `sk-mg-<urlsafe random>` and returned once.
2. Only `key_prefix` (first characters) and `sha256(key)` are stored.
3. Lookup hashes the presented key and compares hashes; revoked or inactive
   teams fail with `401`.
4. Team allow-lists are checked after the key is resolved (`403` on mismatch).

Dashboard authentication compares the submitted password in constant time
against `ADMIN_PASSWORD` and optional `VIEWER_PASSWORD`. The server throttles
repeated attempts in Redis with an atomic global and per-IP counter and issues a
short-lived signed token with `scope` set to `admin` or `viewer`. Dashboard read
APIs accept both scopes; team/key mutations, audit, pruning and Playground
require `admin`. The dashboard stores the token and role in `sessionStorage`,
sends them automatically, and returns to the sign-in gate on `401`. Viewer
passwords are optional; when set they must be at least 12 characters, not a
placeholder and different from the admin password.

### 5.5 Rate limiting

Each team has one Redis hash and one Lua script performs refill + consume
atomically, using Redis' clock:

```
capacity = burst_limit
refill_per_second = rpm_limit / 60
tokens = min(capacity, tokens + elapsed * refill_per_second)
allowed = tokens >= cost
retry_after = ceil((cost - tokens) / refill_per_second)
```

Properties:

- Atomic across API replicas; no process-local fallback.
- `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset` and
  `X-RateLimit-Policy` are returned on gateway responses.
- A rejection returns `429` with `Retry-After` and is persisted as a log row.
- If Redis is unavailable the gateway **fails closed** with `503`; it does not
  silently allow traffic.

### 5.6 Budgets and daily quotas

`reserve_quota` locks the team's month and day `usage_counters` rows and runs
checks in this order before any provider call:

1. Monthly budget `<= 0` → `402 budget_exceeded`.
2. Month spend ≥ budget → `402 budget_exceeded`.
3. Month spend + estimated maximum cost of this request > budget → `402 budget_exceeded` (prevents concurrent overshoot).
4. Daily request count ≥ cap → `429 daily_request_limit`.
5. Daily token count ≥ cap → `429 daily_token_limit`.

On admission, one request is added to both month and day counters and the
estimated cost is reserved under the row lock. After the call,
`settle_reservation` replaces the reserved cost with actual cost, adds actual
tokens and releases the rest. Provider rejection refunds the reserved cost.
Rejected requests leave counters unchanged, so they do not consume daily quota.
Counters are durable and are not affected by request-log pruning. A failed or
cancelled stream charges the local-table estimate for tokens actually relayed.
A blocked request never spends provider money.

### 5.7 Cost accounting

`resolve_cost` returns `(usd, source)`:

| Source | Meaning |
| --- | --- |
| `litellm` | `x-litellm-response-cost` from the proxy |
| `local_table` | Local price table when the header is absent |
| `demo` | Demo reply, always `$0` |
| `none` | No price available; recorded as `$0` |

Costs are estimates for operator visibility, not invoices. The UI translates
these codes into plain language.

### 5.8 Fallbacks and routing metadata

LiteLLM owns routing. ModelGate parses:

- `x-litellm-model-name` → served deployment
- `x-litellm-model-group` → served alias
- `x-litellm-attempted-fallbacks` → fallback used (`> 0`)
- `x-litellm-fallback-reason` → reason
- `x-litellm-response-cost` → provider cost
- `x-litellm-call-id` / `x-litellm-model-id` → correlation

Default aliases:

| Alias | Deployment | Fallback chain |
| --- | --- | --- |
| `modelgate-fast` | `gemini/gemini-2.5-flash` | `modelgate-fallback` |
| `modelgate-fallback` | `gemini/gemini-3.5-flash` | terminal |
| `modelgate-pro` | `gemini/gemini-3.1-pro-preview` | `modelgate-fast → modelgate-fallback` |
| `modelgate-sim-fail` | `gemini/modelgate-simulated-outage` | `modelgate-fast` |

Retry policy: 1 retry, 30 s timeout, 2 allowed fails, 30 s cooldown.

**Limitation:** both primary and fallback are Gemini models. This demonstrates
model-level fallback and cooldown, not independent multi-vendor redundancy.

### 5.9 Error taxonomy

| Upstream | Public status | Category | Code |
| --- | --- | --- | --- |
| 400 | 400 | `invalid_request` | `invalid_request_error` |
| 401/403 | 502 | `provider_auth` / `forbidden` | `upstream_auth_error` / `upstream_forbidden` |
| 404 | 400 | `model_not_found` | `model_not_found` |
| 408/504 | 504 | `timeout` | `upstream_timeout` |
| 429 | 429 | `provider_rate_limited` | `provider_rate_limited` |
| 5xx | 502 | `provider_error` / `provider_unavailable` | matching code |
| Redis down | 503 | `rate_limiter_unavailable` | `rate_limiter_unavailable` |
| Budget/daily cap | 402/429 | `budget_exceeded` / `daily_*` | matching code |

Provider credentials are never echoed. Error strings are passed through
`redact_secrets` and include the gateway request ID. `Retry-After` from a 429 is
preserved.

### 5.10 Observability

- **Prometheus:** request counts, duration histogram, tokens, errors, fallbacks,
  cost, rejections, active requests. Labels are team IDs and model aliases, never
  names, prompts or keys.
- **OpenTelemetry:** one HTTP span per request plus a LiteLLM child span.
  Exported over OTLP/HTTP to the collector, then Jaeger. Trace ID is returned in
  `X-Trace-Id`.
- **Grafana:** provisioned Prometheus + Jaeger datasources and a gateway
  dashboard.
- **Logs:** JSON lines with request ID and trace ID; request bodies and provider
  keys are never logged.

### 5.11 Retention

A background task runs every 6 hours and deletes request logs older than
`LOG_RETENTION_DAYS` (default 30). Audit logs and team records are not pruned.
Retention keeps analytics queries bounded; high-volume deployments should move
aggregation to materialized views or a warehouse.

### 5.12 Configuration matrix

| Variable | Default | Consumed by |
| --- | --- | --- |
| `GATEWAY_MODE` | `auto` | API |
| `PORT` | `8000` | API and LiteLLM Dockerfiles (platform-injected) |
| `GEMINI_API_KEY` | empty | API mode detection, LiteLLM |
| `GEMINI_PRIMARY_DEPLOYMENT` | `gemini/gemini-2.5-flash` | LiteLLM, registry |
| `GEMINI_FALLBACK_DEPLOYMENT` | `gemini/gemini-3.5-flash` | LiteLLM, registry |
| `GEMINI_PRO_DEPLOYMENT` | `gemini/gemini-3.1-pro-preview` | LiteLLM, registry |
| `DATABASE_URL` | local PostgreSQL | API; `postgres://`/`postgresql://` normalized to asyncpg |
| `REDIS_URL` | `redis://localhost:6379/0` | API |
| `LITELLM_BASE_URL` / `LITELLM_MASTER_KEY` | local proxy | API |
| `ADMIN_PASSWORD` / `ADMIN_JWT_SECRET` | required secrets, no defaults | API |
| `VIEWER_PASSWORD` | empty (viewer disabled) | API; optional read-only role |
| `DEMO_TEAM_KEY` / `DEMO_*` | local demo tenant | API, Next.js server |
| `LOG_RETENTION_DAYS` | `30` | API retention loop |
| `METRICS_ENABLED` / `OTEL_ENABLED` | `true` | API observability |
| `NEXT_PUBLIC_API_URL` | `http://localhost:8000` | Browser |
| `MODELGATE_API_URL` / `MODELGATE_DEMO_KEY` | compose-internal | Next.js server route |

Changing an environment variable requires recreating the affected container
(`docker compose up -d api litellm`); a plain restart does not reload env.

---

## 6. Failure modes

| Failure | Behaviour | Operator signal |
| --- | --- | --- |
| Invalid/revoked key | `401`, rejection logged | logs, `modelgate_rejections_total` |
| Model not allowed | `403`, rejection logged | logs |
| Burst/steady rate exceeded | `429` + `Retry-After`, logged | logs, rejection metric |
| Redis unavailable | `503`, fail closed | health `redis: unavailable`, logs |
| Budget exhausted / reservation cannot cover max cost | `402`, no provider call, no reservation | dashboard budget bar, logs |
| Provider rejects after admission | reservation refunded; daily request slot stays used | logs, counters |
| Stream fails or client disconnects | tracked background finalizer charges partial estimate and logs error | logs, budget bar |
| Log pruning | only `request_logs` deleted; `usage_counters` retained | dashboard budget unaffected |
| Daily request/token cap | `429`, no provider call | dashboard usage, logs |
| LiteLLM unreachable | `502` (or `504` on timeout), logged | health `litellm: unreachable` |
| Gemini 429 | LiteLLM retries/falls back; final 429 preserves `Retry-After` | logs, fallback metric |
| Gemini 5xx | normalized `502`, provider message redacted | logs, traces |
| Log write fails | response is still returned; failure is logged | API logs |
| Retention job fails | logged; old rows remain | API logs |
| Viewer calls admin action or Playground | `403`, no mutation or provider call | UI hides Playground; read-only notice on Teams |
| Dashboard API down | UI shows explicit unavailable state | browser |

---

## 7. Testing strategy

| Layer | Tooling | What is covered |
| --- | --- | --- |
| Backend unit/integration | pytest, SQLite, `fakeredis`, `respx`, real Redis integration | auth, read-endpoint roles, allow-lists, rate limits, durable budgets and atomic reservations, rejected-request quotas, stream failure/cancel charging, secret startup validation, login throttle, versioned migrations, demo/live gateway, fallback headers, cost sources, 429 `Retry-After`, streaming usage, analytics, public contracts, platform DB URL normalization |
| Live provider (opt-in) | `RUN_LIVE_GEMINI_TESTS=1` | real Gemini call through the configured key |
| Redis integration | `pytest -m integration` with Redis | real Redis Lua token bucket and refill; runs locally and in CI |
| Frontend | Node test runner, TypeScript, `next build` | 5 API-client tests (session helpers, expiry, 401), types, production build |
| CI | GitHub Actions | backend tests/lint with Redis, frontend tests/typecheck/build, Docker-stack browser smoke, API container build |
| Scripted proof | `scripts/demo.py` | normal call, simulated fallback, 429, 402 and metrics against a running API |
| Browser UI smoke | `scripts/ui-smoke.mjs` | 54 headless-Chrome checks with viewer configured: sign-in gate, unauthenticated playground rejection, theme toggle/restore, all pages, skip links, desktop/mobile overflow, custom 404, Overview API-failure retry/recovery, dropdown mouse/keyboard, Clear filters, modal focus, Reset flow, mobile nav, viewer read-only role and playground denial, console errors; also run against the Vercel URL |
| Tunnel helper | `scripts/tunnel-sync.sh` | health check, replacement quick tunnel, `.env` update and optional Vercel env sync/redeploy |
| Screenshots | `scripts/capture-screenshots.mjs` | headless-Chrome captures, checked in so they can be regenerated |
| Manual stack | Docker Compose | health, 401/403/429, traces in Jaeger, Prometheus scrape, Grafana panels, live Gemini round trip |

The suite is intentionally deterministic and does not require a provider key by
default.

---

## 8. Known limitations and future work

- Single provider family. A second vendor is a LiteLLM config change, but it is
  not implemented or claimed.
- Demo replies are deterministic local text, not a model.
- Cost is an estimate; no invoice reconciliation.
- No billing, signup, OAuth or per-user accounts. One shared admin password and
  an optional shared read-only viewer password; no fine-grained RBAC.
- Startup migrations are a small custom versioned runner, not Alembic; no CLI
  or downgrade path.
- Analytics aggregate in Python; move to SQL/materialized views at high volume.
- Browser behaviour is checked by a headless-Chrome smoke script, but there is
  no full Playwright suite, visual regression baseline, load test or chaos test.
- CI does not call a real provider; live Gemini tests remain opt-in. It does
  run real Redis integration tests and a Docker-stack browser smoke run.
- The dashboard has dark and light themes; there is no translation layer.
- A public deployment needs a persistent Docker host plus managed Postgres and
  Redis. Vercel alone cannot run the gateway; hosting plans and payment methods
  are an operational prerequisite, not something the code can bypass. The
  tunnel helper repairs the current bridge and can sync Vercel, but it is not a
  permanent host.
