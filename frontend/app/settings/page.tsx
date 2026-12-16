"use client";

import { useState } from "react";
import Link from "next/link";
import {
  Activity,
  ArrowUpRight,
  CircleCheck,
  Database,
  ExternalLink,
  Gauge,
  KeyRound,
  LockKeyhole,
  RefreshCw,
  ScrollText,
  Server,
  Settings as SettingsIcon,
  ShieldCheck,
  TriangleAlert,
  Wifi,
} from "lucide-react";

import { API_URL, api } from "@/lib/api";
import type { Health, PublicSettings } from "@/lib/types";
import { formatDate, formatNumber, formatPercent } from "@/lib/format";
import { useApi } from "@/lib/use-api";
import { AdminLoginCard, AdminSessionBar, useAdminSession } from "@/components/admin";
import {
  Badge,
  Button,
  Card,
  CardHeader,
  CopyButton,
  EmptyState,
  ModeBadge,
  PageHeader,
  Skeleton,
} from "@/components/ui";
import { InfoNote } from "@/components/banner";

export default function SettingsPage() {
  const settings = useApi<PublicSettings>((signal) => api("/api/settings", { signal }), [], { intervalMs: 30_000 });
  const health = useApi<Health>((signal) => api("/api/health", { signal }), [], { intervalMs: 20_000 });
  const admin = useAdminSession();

  const data = settings.data;

  const curl = `curl -s ${API_URL}/v1/chat/completions \\
  -H "Authorization: Bearer sk-mg-your-team-key" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "modelgate-fast",
    "messages": [{"role": "user", "content": "Hello gateway"}]
  }'`;

  return (
    <div>
      <PageHeader
        eyebrow={
          <>
            <ModeBadge mode={data?.mode} />
            <Badge tone={health.data?.status === "ok" ? "accent" : "warn"} dot>
              {health.data?.status === "ok" ? "HEALTHY" : health.data ? "DEGRADED" : "CHECKING"}
            </Badge>
          </>
        }
        title="Settings & health"
        description="Public settings, service health, privacy and administrator access. Secrets stay on the server and are never returned by the API."
        actions={
          <>
            <Button size="sm" onClick={() => { settings.refresh(); health.refresh(); }}>
              <RefreshCw className="h-3.5 w-3.5" /> Refresh
            </Button>
            {data?.links.api_docs ? (
              <a href={data.links.api_docs} target="_blank" rel="noreferrer">
                <Button size="sm" variant="primary">
                  <ExternalLink className="h-3.5 w-3.5" /> API docs
                </Button>
              </a>
            ) : null}
          </>
        }
      />

      {settings.error && !data ? (
        <Card>
          <EmptyState
            title="Could not load settings"
            description={settings.error}
            icon={<TriangleAlert className="h-6 w-6" />}
            action={
              <Button size="sm" onClick={() => { settings.refresh(); health.refresh(); }}>
                <RefreshCw className="h-3.5 w-3.5" /> Retry
              </Button>
            }
          />
        </Card>
      ) : (
        <>
      <div className="grid gap-4 xl:grid-cols-[1.1fr_1fr]">
        <Card className="overflow-hidden">
          <CardHeader
            title="Service health"
            subtitle="Live checks from the server"
            icon={<Activity className="h-4 w-4" />}
            action={
              health.data ? (
                <span className="font-mono text-[9.5px] text-faint">{formatDate(health.data.timestamp)}</span>
              ) : null
            }
          />
          {health.loading && !health.data ? (
            <div className="space-y-2 p-4">
              <Skeleton className="h-14" />
              <Skeleton className="h-14" />
            </div>
          ) : health.error ? (
            <p className="px-4 py-4 text-[11.5px] leading-relaxed text-faint">
              Service health is unavailable right now.
            </p>
          ) : health.data ? (
            <div className="grid gap-px bg-line/60 sm:grid-cols-2">
              <HealthCell
                label="Database"
                value={health.data.checks.database.status}
                ok={health.data.checks.database.status === "ok"}
                icon={<Database className="h-3.5 w-3.5" />}
                detail="Teams, budgets, request records"
              />
              <HealthCell
                label="Request limits"
                value={health.data.checks.redis.status}
                ok={health.data.checks.redis.status === "connected"}
                icon={<Wifi className="h-3.5 w-3.5" />}
                detail="Limits shared across all servers"
              />
              <HealthCell
                label="Model service"
                value={health.data.checks.litellm.status}
                ok={health.data.checks.litellm.reachable}
                icon={<Server className="h-3.5 w-3.5" />}
                detail={
                  health.data.checks.litellm.status_code
                    ? `Responded with HTTP ${health.data.checks.litellm.status_code}`
                    : "Handles retries and backup models"
                }
              />
              <HealthCell
                label="Gemini API key"
                value={health.data.checks.gemini.status.replace("_", " ")}
                ok={health.data.checks.gemini.status === "configured"}
                icon={<KeyRound className="h-3.5 w-3.5" />}
                detail={health.data.checks.gemini.status === "configured" ? "Server-side only" : "Demo mode active"}
              />
            </div>
          ) : null}
          <div className="border-t border-line/70 px-4 py-3">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[10px] text-faint">
              <span>ENVIRONMENT {health.data?.environment ?? "—"}</span>
              <span>MODE {health.data?.mode?.toUpperCase() ?? "—"}</span>
              <span>METRICS {health.data?.observability.metrics ? "ON" : "OFF"}</span>
              <span>REQUEST TRACING {health.data?.observability.traces ? "ON" : "OFF"}</span>
            </div>
          </div>
        </Card>

        <Card className="overflow-hidden">
          <CardHeader
            title="Demo limits"
            subtitle="Applied to the demo team in both modes"
            icon={<Gauge className="h-4 w-4" />}
          />
          {data ? (
            <div className="px-4 py-4">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[12px] leading-relaxed text-muted">{data.demo.notice}</p>
                <Badge tone={data.demo.active ? "warn" : "accent"} dot>
                  {data.demo.active ? "ACTIVE" : "LIVE"}
                </Badge>
              </div>
              <div className="mt-3.5 grid grid-cols-2 gap-2 sm:grid-cols-3">
                <Guardrail label="Requests / min" value={formatNumber(data.demo.rpm_limit)} />
                <Guardrail label="Short bursts" value={formatNumber(data.demo.burst_limit)} />
                <Guardrail label="Daily requests" value={formatNumber(data.demo.daily_requests)} />
                <Guardrail label="Daily tokens" value={formatNumber(data.demo.daily_tokens)} />
                <Guardrail label="Max reply length" value={formatNumber(data.demo.max_output_tokens)} />
                <Guardrail label="Records kept" value={`${data.retention_days}d`} />
              </div>
              <div className="mt-3.5 rounded-lg border border-line/60 bg-base/30 px-3 py-2.5">
                <div className="flex items-center justify-between font-mono text-[9.5px] text-faint">
                  <span>MONTHLY BUDGET APPLIED TO DEMO TEAM</span>
                  <Link href="/teams" className="text-accent hover:underline">
                    SEE ACTUAL USAGE →
                  </Link>
                </div>
                <p className="mt-1 text-[11px] leading-relaxed text-faint">
                  Demo replies are priced at $0 by design, so this panel does not invent a spend percentage. The live
                  budget bar and remaining balance are on Teams &amp; keys.
                </p>
              </div>
            </div>
          ) : (
            <div className="space-y-2 p-4">
              <Skeleton className="h-20" />
              <Skeleton className="h-16" />
            </div>
          )}
        </Card>
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-[1.1fr_1fr]">
        <Card className="overflow-hidden">
          <CardHeader
            title="Administrator session"
            subtitle="Changes need a password and are written to an audit log"
            icon={<LockKeyhole className="h-4 w-4" />}
            action={<AdminSessionBar isAdmin={admin.isAdmin} role={admin.role} expiry={admin.expiry} onLogout={admin.logout} />}
          />
          <div className="px-4 py-4">
            {admin.isAdmin ? (
              <div className="space-y-3">
                <div className="flex items-start gap-2.5 rounded-lg border border-accent/20 bg-accent/[0.04] px-3 py-2.5">
                  <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-accent" />
                  <div>
                    <p className="text-[12.5px] font-medium text-fg">Admin controls unlocked</p>
                    <p className="mt-0.5 text-[11.5px] leading-relaxed text-faint">
                      Team creation, key issuance, limit updates and revocation are enabled on{" "}
                      <Link href="/teams" className="text-accent hover:underline">
                        Teams & keys
                      </Link>
                      . Your sign-in lasts only for this browser tab and expires automatically.
                    </p>
                  </div>
                </div>
                <AuditPanel />
              </div>
            ) : admin.role === "viewer" ? (
              <div className="space-y-2">
                <p className="text-[12.5px] font-medium text-fg">Read-only viewer session active</p>
                <p className="text-[11.5px] leading-relaxed text-faint">
                  You can open Overview, Models, Teams, Usage, Logs and Settings. The Playground and all
                  mutations need an administrator session. Sign out from the sidebar, then sign in with the
                  administrator password.
                </p>
              </div>
            ) : (
              <div>
                <p className="mb-3 text-[12px] leading-relaxed text-muted">
                  The dashboard is read-only without an administrator sign-in. The password is checked on the server,
                  never stored in the browser, and repeated attempts are slowed down.
                </p>
                <AdminLoginCard onLogin={admin.login} />
                <p className="mt-2 font-mono text-[10px] text-faint">
                  ACCESS IS CHECKED ON THE SERVER · THE SESSION EXPIRES AUTOMATICALLY
                </p>
              </div>
            )}
          </div>
        </Card>

        <Card className="overflow-hidden">
          <CardHeader
            title="Privacy & data kept"
            subtitle="Useful records without storing what people write"
            icon={<ShieldCheck className="h-4 w-4" />}
          />
          {data ? (
            <div className="px-4 py-4">
              <div className="grid grid-cols-2 gap-2">
                <PrivacyCell label="Prompts stored" value="No" ok />
                <PrivacyCell label="Completions stored" value="No" ok />
                <PrivacyCell label="Full API keys stored" value="No" ok />
                <PrivacyCell label="Prompt hashes stored" value="No" ok />
              </div>
              <div className="mt-3">
                <p className="label-mono">What we store</p>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {data.privacy.stored_fields.map((field) => (
                    <Badge key={field} tone="neutral">
                      {field}
                    </Badge>
                  ))}
                </div>
              </div>
              <div className="mt-3 flex items-center gap-2 font-mono text-[10px] text-faint">
                <ScrollText className="h-3 w-3" /> KEPT {data.retention_days} DAYS · CLEANED EVERY 6 HOURS
              </div>
            </div>
          ) : (
            <Skeleton className="m-4 h-32" />
          )}
        </Card>
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-[1fr_1fr]">
        <Card className="overflow-hidden">
          <CardHeader
            title="Quickstart"
            subtitle="Use any OpenAI-style client with a team key"
            icon={<KeyRound className="h-4 w-4" />}
            action={<CopyButton value={curl} />}
          />
          <pre className="overflow-x-auto px-4 py-3 font-mono text-[10.5px] leading-relaxed whitespace-pre-wrap text-muted">
            {curl}
          </pre>
          <div className="border-t border-line/70 px-4 py-2.5">
            <p className="text-[11px] leading-relaxed text-faint">
              Create a team and issue a key on{" "}
              <Link href="/teams" className="text-accent hover:underline">
                Teams & keys
              </Link>
              . The raw key is shown once. Replace the placeholder above; never commit it.
            </p>
          </div>
        </Card>

        <Card className="overflow-hidden">
          <CardHeader
            title="Server configuration reference"
            subtitle="Variable names for operators; values are never shown"
            icon={<SettingsIcon className="h-4 w-4" />}
          />
          <div className="divide-y divide-line/60">
            {[
              ["GEMINI_API_KEY", "Google Gemini key, used on the server only"],
              ["GATEWAY_MODE", "auto · demo · live. Auto goes live when a Gemini key is set."],
              ["LITELLM_BASE_URL", "Internal model service address; ModelGate never calls Gemini directly"],
              ["DATABASE_URL", "PostgreSQL in deployment, SQLite in tests"],
              ["REDIS_URL", "Where request limits are shared between servers"],
              ["ADMIN_PASSWORD", "Administrator sign-in password"],
              ["VIEWER_PASSWORD", "Optional read-only viewer password; empty disables viewer access"],
              ["ADMIN_JWT_SECRET", "Signs temporary administrator sign-ins"],
              ["LOG_RETENTION_DAYS", "How long request records are kept; default 30"],
            ].map(([name, detail]) => (
              <div key={name} className="flex items-start justify-between gap-3 px-4 py-2.5">
                <code className="shrink-0 font-mono text-[10.5px] text-muted">{name}</code>
                <p className="text-right text-[10.5px] leading-relaxed text-faint">{detail}</p>
              </div>
            ))}
          </div>
        </Card>
      </div>

      <div className="mt-4 grid gap-3 lg:grid-cols-3">
        <Link
          href="/usage"
          className="panel group flex items-center gap-3 px-4 py-3.5 transition hover:border-line-strong"
        >
          <Activity className="h-4 w-4 text-faint group-hover:text-accent" />
          <div className="min-w-0 flex-1">
            <p className="text-[12.5px] font-medium text-fg">Analytics</p>
            <p className="text-[11px] text-faint">Requests, tokens, wait times, cost and error mix.</p>
          </div>
          <ArrowUpRight className="h-3.5 w-3.5 text-faint group-hover:text-accent" />
        </Link>
        {data?.links.grafana ? (
          <a
            href={data.links.grafana}
            target="_blank"
            rel="noreferrer"
            className="panel group flex items-center gap-3 px-4 py-3.5 transition hover:border-line-strong"
          >
            <Gauge className="h-4 w-4 text-faint group-hover:text-accent" />
            <div className="min-w-0 flex-1">
              <p className="text-[12.5px] font-medium text-fg">Grafana dashboards</p>
              <p className="text-[11px] text-faint">Request, wait-time and spend charts.</p>
            </div>
            <ArrowUpRight className="h-3.5 w-3.5 text-faint group-hover:text-accent" />
          </a>
        ) : (
          <div className="panel flex items-center gap-3 px-4 py-3.5 opacity-60">
            <Gauge className="h-4 w-4 text-faint" />
            <div>
              <p className="text-[12.5px] font-medium text-fg">Grafana dashboards</p>
              <p className="text-[11px] text-faint">Set PUBLIC_GRAFANA_URL to link your dashboard.</p>
            </div>
          </div>
        )}
        <a
          href="http://localhost:16686"
          target="_blank"
          rel="noreferrer"
          className="panel group flex items-center gap-3 px-4 py-3.5 transition hover:border-line-strong"
        >
          <Server className="h-4 w-4 text-faint group-hover:text-accent" />
          <div className="min-w-0 flex-1">
            <p className="text-[12.5px] font-medium text-fg">Request tracing</p>
            <p className="text-[11px] text-faint">Follow a request end to end with its trace ID.</p>
          </div>
          <ArrowUpRight className="h-3.5 w-3.5 text-faint group-hover:text-accent" />
        </a>
      </div>

      <div className="mt-4">
        <InfoNote tone="warn">
          <span className="font-medium text-warn">Security boundaries.</span> The browser never receives{" "}
          <code className="font-mono text-[10.5px]">GEMINI_API_KEY</code>,{" "}
          <code className="font-mono text-[10.5px]">LITELLM_MASTER_KEY</code>,{" "}
          <code className="font-mono text-[10.5px]">ADMIN_PASSWORD</code>,{" "}
          <code className="font-mono text-[10.5px]">VIEWER_PASSWORD</code>,{" "}
          <code className="font-mono text-[10.5px]">ADMIN_JWT_SECRET</code> or full team keys. Team keys are stored only
          as a scrambled fingerprint and just the first few characters are shown. Administrator sign-in uses a
          temporary token, so serve this dashboard over HTTPS in any public deployment.
        </InfoNote>
      </div>
        </>
      )}
    </div>
  );
}

function HealthCell({
  label,
  value,
  ok,
  detail,
  icon,
}: {
  label: string;
  value: string;
  ok: boolean;
  detail: string;
  icon: React.ReactNode;
}) {
  return (
    <div className="bg-panel px-4 py-3">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 font-mono text-[9px] tracking-[0.12em] text-faint uppercase">
          {icon} {label}
        </span>
        <Badge tone={ok ? "accent" : "danger"} dot>
          {value.toUpperCase()}
        </Badge>
      </div>
      <p className="mt-1.5 text-[10.5px] text-faint">{detail}</p>
    </div>
  );
}

function Guardrail({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border border-line/60 bg-base/30 px-2.5 py-2">
      <p className="font-mono text-[8.5px] tracking-[0.1em] text-faint uppercase">{label}</p>
      <p className="mt-0.5 font-mono text-[12px] text-fg tabular">{value}</p>
    </div>
  );
}

function PrivacyCell({ label, value, ok }: { label: string; value: string; ok: boolean }) {
  return (
    <div className="flex items-center gap-2 rounded-md border border-line/60 bg-base/30 px-2.5 py-2">
      <CircleCheck className={`h-3.5 w-3.5 ${ok ? "text-accent" : "text-danger"}`} />
      <div>
        <p className="text-[10px] text-faint">{label}</p>
        <p className="font-mono text-[11px] text-fg">{value}</p>
      </div>
    </div>
  );
}

function AuditPanel() {
  const [version, setVersion] = useState(0);
  const audit = useApi<{ data: { id: string; actor: string; action: string; target_type: string; target_id: string | null; detail: unknown; created_at: string }[] }>(
    (signal) => api("/api/audit?limit=8", { signal }, { admin: true }),
    [version],
  );

  return (
    <div className="rounded-lg border border-line/70 bg-base/30">
      <div className="flex items-center justify-between border-b border-line/60 px-3 py-2">
        <p className="flex items-center gap-1.5 font-mono text-[9.5px] tracking-wide text-faint">
          <ScrollText className="h-3 w-3" /> RECENT ADMIN AUDIT
        </p>
        <button
          type="button"
          onClick={() => setVersion((value) => value + 1)}
          className="focus-ring rounded p-1 text-faint hover:text-fg"
          aria-label="Refresh audit log"
        >
          <RefreshCw className="h-3 w-3" />
        </button>
      </div>
      {audit.data?.data.length ? (
        <div className="divide-y divide-line/50">
          {audit.data.data.map((entry) => (
            <div key={entry.id} className="flex items-start justify-between gap-3 px-3 py-2">
              <div className="min-w-0">
                <code className="font-mono text-[10.5px] text-muted">{entry.action}</code>
                <p className="mt-0.5 truncate font-mono text-[9px] text-faint">
                  {entry.target_type}
                  {entry.target_id ? ` · ${entry.target_id.slice(0, 12)}…` : ""}
                </p>
              </div>
              <span className="shrink-0 font-mono text-[9px] text-faint">{formatDate(entry.created_at)}</span>
            </div>
          ))}
        </div>
      ) : (
        <p className="px-3 py-4 text-[11px] text-faint">
          {audit.error ? "Audit log unavailable." : "No admin actions recorded yet."}
        </p>
      )}
    </div>
  );
}
