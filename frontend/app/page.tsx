"use client";

import Link from "next/link";
import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  Clock,
  Coins,
  Database,
  Gauge,
  GitBranch,
  KeyRound,
  Layers,
  RefreshCw,
  Server,
  ShieldCheck,
  SquareTerminal,
  TriangleAlert,
  Zap,
} from "lucide-react";

import { api } from "@/lib/api";
import type { BreakdownResponse, Overview, PublicSettings, TimeseriesResponse } from "@/lib/types";
import {
  compactNumber,
  delta,
  formatCurrency,
  formatLatency,
  formatNumber,
  formatPercent,
  percentOf,
  relativeTime,
} from "@/lib/format";
import { errorLabel, providerLabel, routingLabel, routingTone } from "@/lib/status";
import { useApi } from "@/lib/use-api";
import { Badge, Button, Card, CardHeader, EmptyState, ModeBadge, PageHeader, ProgressBar, Skeleton, StatCard } from "@/components/ui";
import { DemoBanner, InfoNote } from "@/components/banner";
import { TrafficChart } from "@/components/charts";
import { LogDetail, LogTable } from "@/components/log-table";
import { useState } from "react";

const PIPELINE = [
  {
    icon: SquareTerminal,
    title: "Your app",
    detail: "Sends a standard chat request",
    status: "ok",
  },
  { icon: KeyRound, title: "Team key", detail: "checked, stored only as a fingerprint", status: "ok" },
  { icon: Gauge, title: "Request limit", detail: "fair share per team", status: "ok" },
  { icon: Coins, title: "Budget check", detail: "monthly spend and daily caps", status: "ok" },
  { icon: Server, title: "Model service", detail: "retries and backup models", status: "ok" },
  { icon: Zap, title: "Google Gemini", detail: "writes the answer", status: "provider" },
];

export default function OverviewPage() {
  const overview = useApi<Overview>((signal) => api("/api/overview", { signal }), [], { intervalMs: 20_000 });
  const series = useApi<TimeseriesResponse>(
    (signal) => api("/api/analytics/timeseries?range=24h", { signal }),
    [],
    { intervalMs: 20_000 },
  );
  const breakdown = useApi<BreakdownResponse>(
    (signal) => api("/api/analytics/breakdown?range=24h", { signal }),
    [],
    { intervalMs: 30_000 },
  );
  const settings = useApi<PublicSettings>((signal) => api("/api/settings", { signal }), []);
  const [selected, setSelected] = useState<Overview["recent"][number] | null>(null);

  const totals = overview.data?.totals;
  const previous = overview.data?.previous;
  const mode = overview.data?.mode ?? settings.data?.mode;
  const loading = overview.loading && !overview.data;
  const failed = Boolean(overview.error && !overview.data);

  return (
    <div>
      <PageHeader
        eyebrow={
          <>
            <ModeBadge mode={mode} />
            <span className="font-mono text-[10px] tracking-wide text-faint">24-HOUR WINDOW · AUTO-REFRESH 20S</span>
          </>
        }
        title="Overview"
        description="One place to manage your teams, keys, AI traffic and spending. ModelGate handles access, limits, records and this dashboard; the model service makes the provider call."
        meta={
          overview.data ? (
            <span className="font-mono text-[10px] text-faint">updated {relativeTime(overview.data.generated_at)}</span>
          ) : null
        }
        actions={
          <>
            <Button size="sm" onClick={() => { overview.refresh(); series.refresh(); breakdown.refresh(); }}>
              <RefreshCw className="h-3.5 w-3.5" /> Refresh
            </Button>
            <Link href="/playground">
              <Button size="sm" variant="primary">
                <SquareTerminal className="h-3.5 w-3.5" /> Send a request
              </Button>
            </Link>
          </>
        }
      />

      <DemoBanner settings={settings.data} />

      {failed ? (
        <Card>
          <EmptyState
            title="Could not load the overview"
            description={overview.error ?? "The gateway API did not answer."}
            icon={<TriangleAlert className="h-6 w-6" />}
            action={
              <Button
                size="sm"
                onClick={() => {
                  overview.refresh();
                  series.refresh();
                  breakdown.refresh();
                }}
              >
                <RefreshCw className="h-3.5 w-3.5" /> Retry
              </Button>
            }
          />
        </Card>
      ) : (
        <>
      {loading ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
          {Array.from({ length: 5 }).map((_, index) => (
            <Skeleton key={index} className="h-[118px]" />
          ))}
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
          <StatCard
            label="Requests · 24h"
            value={compactNumber(totals?.requests ?? 0)}
            icon={<Activity className="h-4 w-4" />}
            delta={delta(totals?.requests ?? 0, previous?.requests ?? 0)}
            deltaLabel={(previous?.requests ?? 0) > 0 ? "vs prior 24h" : "no prior 24h baseline"}
            hint={`${formatNumber(totals?.successful ?? 0)} successful`}
          />
          <StatCard
            label="Error rate"
            value={formatPercent(totals?.error_rate ?? 0)}
            icon={<ShieldCheck className="h-4 w-4" />}
            tone={(totals?.error_rate ?? 0) > 0.05 ? "danger" : "neutral"}
            hint={`${formatNumber(totals?.errors ?? 0)} failed requests`}
            deltaLabel="grouped error types"
          />
          <StatCard
            label="Slowest 5% wait"
            value={formatLatency(totals?.p95_latency_ms ?? 0)}
            icon={<Clock className="h-4 w-4" />}
            hint={`average ${formatLatency(totals?.avg_latency_ms ?? 0)}`}
            deltaLabel="full round trip"
          />
          <StatCard
            label="Tokens"
            value={compactNumber(totals?.tokens ?? 0)}
            icon={<Layers className="h-4 w-4" />}
            hint={`${compactNumber(totals?.input_tokens ?? 0)} in · ${compactNumber(totals?.output_tokens ?? 0)} out`}
            deltaLabel="reported by the provider"
          />
          <StatCard
            label="Est. spend · 24h"
            value={formatCurrency(totals?.cost_usd ?? 0, 4)}
            icon={<Coins className="h-4 w-4" />}
            tone="accent"
            hint={mode === "demo" ? "demo replies cost $0 by design" : "from the provider or our price list"}
            deltaLabel={`${formatNumber(totals?.fallbacks ?? 0)} backup model ${totals?.fallbacks === 1 ? "use" : "uses"}`}
          />
        </div>
      )}

      <div className="mt-4 grid gap-4 xl:grid-cols-[1.65fr_1fr]">
        <Card className="overflow-hidden">
          <CardHeader
            title="Request traffic"
            subtitle="Requests and errors over the last 24 hours"
            icon={<Activity className="h-4 w-4" />}
            action={<Badge tone="accent" dot>LIVE DATA</Badge>}
          />
          <div className="px-2 pt-3 pb-2">
            {series.data ? (
              <TrafficChart data={series.data.series} range="24h" />
            ) : series.error ? (
              <p className="flex h-[240px] items-center justify-center px-4 text-center text-[11.5px] text-faint">
                Request traffic is unavailable right now.
              </p>
            ) : (
              <Skeleton className="mx-3 h-[240px]" />
            )}
          </div>
        </Card>

        <Card className="overflow-hidden">
          <CardHeader
            title="Model health"
            subtitle="How each model name is doing, based on request records"
            icon={<GitBranch className="h-4 w-4" />}
            action={<Link href="/models" className="font-mono text-[10px] text-faint hover:text-accent">details →</Link>}
          />
          <div className="divide-y divide-line/70">
            {(overview.data?.routing ?? []).map((route) => (
              <div key={route.alias} className="px-4 py-3">
                <div className="flex items-center justify-between gap-2">
                  <code className="font-mono text-[11.5px] text-fg">{route.alias}</code>
                  <Badge tone={routingTone(route.status)} dot>
                    {routingLabel(route.status)}
                  </Badge>
                </div>
                <div className="mt-2 grid grid-cols-3 gap-2 font-mono text-[10px] text-faint">
                  <span>
                    <span className="text-muted">{formatNumber(route.requests_24h)}</span> requests
                  </span>
                  <span>
                    <span className={route.errors_24h ? "text-danger" : "text-muted"}>{formatNumber(route.errors_24h)}</span> errors
                  </span>
                  <span>
                    <span className={route.fallbacks_24h ? "text-warn" : "text-muted"}>{formatNumber(route.fallbacks_24h)}</span> backups
                  </span>
                </div>
                {route.last_error ? (
                  <p className="mt-1.5 truncate font-mono text-[10px] text-danger/80" title={route.last_error.message ?? ""}>
                    last: {errorLabel(route.last_error.category)} · {relativeTime(route.last_error.at)}
                  </p>
                ) : null}
              </div>
            ))}
            {!overview.data ? <Skeleton className="mx-4 my-4 h-24" /> : null}
          </div>
        </Card>
      </div>

      <Card className="mt-4 overflow-hidden">
        <CardHeader
          title="How a request flows"
          subtitle={
            mode === "demo"
              ? "The same access, limit and logging steps run in demo mode; only the model call is replaced."
              : "Every request is checked for access, rate and budget, then sent on and logged with an ID."
          }
          icon={<Database className="h-4 w-4" />}
          action={<Badge tone={mode === "demo" ? "warn" : "accent"}>{mode === "demo" ? "SIMULATED ANSWER" : "REAL MODEL CALL"}</Badge>}
        />
        <div className="overflow-x-auto px-4 py-4">
          <div className="flex min-w-[760px] items-stretch">
            {PIPELINE.map((step, index) => {
              const Icon = step.icon;
              const demoProvider = step.status === "provider" && mode === "demo";
              return (
                <div key={step.title} className="flex flex-1 items-center">
                  <div className="min-w-0 flex-1 rounded-lg border border-line/80 bg-base/40 px-3 py-2.5">
                    <div className="flex items-center gap-1.5">
                      <Icon className={`h-3.5 w-3.5 ${demoProvider ? "text-warn" : "text-accent"}`} />
                      <p className="truncate text-[11.5px] font-medium text-fg">{demoProvider ? "Demo engine" : step.title}</p>
                    </div>
                    <p className="mt-1 line-clamp-2 text-[10px] leading-snug text-faint">
                      {demoProvider ? "written locally, no model call" : step.detail}
                    </p>
                  </div>
                  {index < PIPELINE.length - 1 ? <ArrowRight className="mx-1 h-3 w-3 shrink-0 text-line-strong" /> : null}
                </div>
              );
            })}
          </div>
        </div>
        <div className="border-t border-line/70 px-4 py-2.5">
          <p className="font-mono text-[9.5px] tracking-wide text-faint">
            A REQUEST IS BLOCKED IF ANY CHECK FAILS · REQUEST AND TRACE IDS COME BACK WITH EVERY RESPONSE
          </p>
        </div>
      </Card>

      <div className="mt-4 grid gap-4 xl:grid-cols-[1.65fr_1fr]">
        <Card className="overflow-hidden">
          <CardHeader
            title="Recent requests"
            subtitle="Request details only — message text is never stored"
            icon={<Activity className="h-4 w-4" />}
            action={
              <Link href="/logs" className="font-mono text-[10px] text-faint hover:text-accent">
                all logs →
              </Link>
            }
          />
          <LogTable logs={overview.data?.recent ?? []} compact onSelect={(log) => setSelected(log)} />
        </Card>

        <Card className="overflow-hidden">
          <CardHeader
            title="Traffic &amp; spend by team · 24h"
            subtitle="Share of tokens used, with estimated cost beside it"
            icon={<Coins className="h-4 w-4" />}
          />
          <div className="space-y-3.5 px-4 py-4">
            {(breakdown.data?.by_team ?? []).slice(0, 5).map((team) => {
              const total = breakdown.data?.summary.tokens ?? 0;
              return (
                <div key={team.team_id}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-[12px] text-fg">{team.team_name}</span>
                    <span className="font-mono text-[11px] text-muted tabular">{formatCurrency(team.cost_usd, 4)}</span>
                  </div>
                  <div className="mt-1.5 flex items-center gap-2">
                    <ProgressBar value={percentOf(team.tokens, total)} tone="accent" />
                    <span className="w-16 shrink-0 text-right font-mono text-[9.5px] text-faint">
                      {compactNumber(team.tokens)} tok
                    </span>
                  </div>
                </div>
              );
            })}
            {breakdown.data && breakdown.data.by_team.length === 0 ? (
              <p className="py-6 text-center text-[12px] text-faint">No team traffic in this window yet.</p>
            ) : null}
            {breakdown.error && !breakdown.data ? (
              <p className="py-6 text-center text-[12px] text-faint">Team spend is unavailable right now.</p>
            ) : null}
          </div>
          <div className="border-t border-line/70 px-4 py-3">
            <p className="text-[11px] leading-relaxed text-faint">
              Cost comes from the figure the provider reports when available, otherwise from our published price
              list, otherwise it is shown as <code className="font-mono text-[10px]">none</code>. These are estimates,
              not invoices.
            </p>
          </div>
        </Card>
      </div>

      <div className="mt-4 grid gap-3 lg:grid-cols-3">
        <Link href="/teams" className="panel group flex items-center gap-3 px-4 py-3.5 transition hover:border-line-strong">
          <KeyRound className="h-4 w-4 text-faint group-hover:text-accent" />
          <div className="min-w-0 flex-1">
            <p className="text-[12.5px] font-medium text-fg">Create a team key</p>
            <p className="text-[11px] text-faint">Each team gets its own key, request limit, budget and allowed models.</p>
          </div>
          <ArrowUpRight className="h-3.5 w-3.5 text-faint group-hover:text-accent" />
        </Link>
        <Link href="/models" className="panel group flex items-center gap-3 px-4 py-3.5 transition hover:border-line-strong">
          <GitBranch className="h-4 w-4 text-faint group-hover:text-accent" />
          <div className="min-w-0 flex-1">
            <p className="text-[12.5px] font-medium text-fg">See backup model paths</p>
            <p className="text-[11px] text-faint">Which model takes over when the first one fails, plus a safe test path.</p>
          </div>
          <ArrowUpRight className="h-3.5 w-3.5 text-faint group-hover:text-accent" />
        </Link>
        <Link href="/usage" className="panel group flex items-center gap-3 px-4 py-3.5 transition hover:border-line-strong">
          <Coins className="h-4 w-4 text-faint group-hover:text-accent" />
          <div className="min-w-0 flex-1">
            <p className="text-[12.5px] font-medium text-fg">See usage</p>
            <p className="text-[11px] text-faint">Requests, tokens, wait times, cost and grouped error types.</p>
          </div>
          <ArrowUpRight className="h-3.5 w-3.5 text-faint group-hover:text-accent" />
        </Link>
      </div>

      <div className="mt-4">
        <InfoNote>
          {mode === "demo" ? (
            <>
              Demo traffic is real traffic through this gateway: keys are checked, request limits apply, a record is
              written and counters go up. Only the Gemini call is replaced by a labelled local reply. Logs may include
              earlier demo requests from this session — no fake history is added.
            </>
          ) : (
            <>
              Requests are real Gemini calls made through the model service and this server. Usage and cost figures
              are estimates; actual billing comes from Google Cloud.
            </>
          )}{" "}
          Provider shown per request: <span className="text-muted">{providerLabel("google")}</span> when live,{" "}
          <span className="text-muted">Demo</span> otherwise.
        </InfoNote>
      </div>
        </>
      )}

      <LogDetail log={selected} onClose={() => setSelected(null)} />
    </div>
  );
}
