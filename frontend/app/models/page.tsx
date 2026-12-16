"use client";

import Link from "next/link";
import {
  ArrowRight,
  Boxes,
  CircleSlash,
  GitBranch,
  Layers,
  RefreshCw,
  Server,
  ShieldCheck,
  TriangleAlert,
  Zap,
} from "lucide-react";

import { api } from "@/lib/api";
import type { ModelsResponse, PublicSettings, RoutingStatus } from "@/lib/types";
import { compactNumber, formatNumber, relativeTime } from "@/lib/format";
import { errorLabel, providerLabel, routingLabel, routingTone } from "@/lib/status";
import { useApi } from "@/lib/use-api";
import { Badge, Button, Card, CardHeader, EmptyState, ModeBadge, PageHeader, Skeleton } from "@/components/ui";
import { DemoBanner, InfoNote } from "@/components/banner";

export default function ModelsPage() {
  const models = useApi<ModelsResponse>((signal) => api("/api/models", { signal }), [], { intervalMs: 30_000 });
  const settings = useApi<PublicSettings>((signal) => api("/api/settings", { signal }), []);
  const data = models.data;

  return (
    <div>
      <PageHeader
        eyebrow={
          <>
            <ModeBadge mode={data?.mode ?? settings.data?.mode} />
            <Badge tone={data?.litellm.reachable ? "accent" : "danger"} dot>
              MODEL SERVICE {data ? (data.litellm.reachable ? "ONLINE" : "OFFLINE") : "CHECKING"}
            </Badge>
          </>
        }
        title="Models & routing"
        description="These are the model names your teams use. Each name points to a Google Gemini model, and the model service handles retries and switching to a backup. The list is read-only; it never sends a request itself."
        actions={
          <Button size="sm" onClick={models.refresh}>
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </Button>
        }
      />

      <DemoBanner settings={settings.data} />

      {models.error && !data ? (
        <Card>
          <EmptyState
            title="Could not load models and routing"
            description={models.error}
            icon={<TriangleAlert className="h-6 w-6" />}
            action={
              <Button size="sm" onClick={models.refresh}>
                <RefreshCw className="h-3.5 w-3.5" /> Retry
              </Button>
            }
          />
        </Card>
      ) : (
        <>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <MiniStat label="Model names" value={data ? String(data.models.length) : "—"} hint="available to your teams" icon={<Boxes className="h-3.5 w-3.5" />} />
        <MiniStat label="Provider" value="Google Gemini" hint="one model provider" icon={<Server className="h-3.5 w-3.5" />} />
        <MiniStat
          label="Retry rules"
          value={
            data
              ? `${data.retry_policy.num_retries} ${data.retry_policy.num_retries === 1 ? "retry" : "retries"}`
              : "—"
          }
          hint={data ? `${data.retry_policy.timeout_seconds}s timeout · ${data.retry_policy.cooldown_seconds}s pause after a failure` : ""}
          icon={<GitBranch className="h-3.5 w-3.5" />}
        />
        <MiniStat
          label="Test model"
          value="modelgate-sim-fail"
          hint="points at a model that does not exist"
          icon={<CircleSlash className="h-3.5 w-3.5" />}
        />
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-[1.5fr_1fr]">
        <div className="grid gap-3 sm:grid-cols-2">
          {data?.models.map((model) => (
            <Card key={model.alias} className={`overflow-hidden ${model.is_simulation ? "border-warn/25" : ""}`}>
              <div className="flex items-start justify-between gap-3 border-b border-line px-4 py-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <code className="font-mono text-[11.5px] text-fg">{model.alias}</code>
                    {model.is_simulation ? <Badge tone="warn">SIMULATION</Badge> : null}
                    {model.tags.includes("default") ? <Badge tone="accent">DEFAULT</Badge> : null}
                  </div>
                  <p className="mt-1 text-[12px] text-muted">{model.display_name}</p>
                </div>
                <Zap className={`h-4 w-4 shrink-0 ${model.is_simulation ? "text-warn" : "text-accent"}`} />
              </div>
              <div className="space-y-3 px-4 py-3.5">
                <p className="text-[11.5px] leading-relaxed text-faint">{model.description}</p>
                <div className="rounded-lg border border-line/70 bg-base/40 px-2.5 py-2">
                  <p className="font-mono text-[9px] tracking-[0.12em] text-faint uppercase">Underlying model</p>
                  <code className="mt-0.5 block truncate font-mono text-[10.5px] text-muted">{model.deployment}</code>
                </div>
                <div className="grid grid-cols-2 gap-2 font-mono text-[10px]">
                  <div>
                    <p className="text-faint">PROVIDER</p>
                    <p className="mt-0.5 text-muted">{providerLabel(model.provider)}</p>
                  </div>
                  <div>
                    <p className="text-faint">CONTEXT WINDOW</p>
                    <p className="mt-0.5 text-muted">
                      {model.context_window ? `${compactNumber(model.context_window)} tok` : "provider default"}
                    </p>
                  </div>
                </div>
                <div>
                  <p className="font-mono text-[9px] tracking-[0.12em] text-faint uppercase">Backup models</p>
                  <div className="mt-1 flex flex-wrap items-center gap-1">
                    <span className="rounded border border-line-strong/60 bg-elevated px-1.5 py-0.5 font-mono text-[10px] text-fg">
                      {model.alias}
                    </span>
                    {model.fallbacks.length ? (
                      model.fallbacks.map((fallback) => (
                        <span key={fallback} className="flex items-center gap-1">
                          <ArrowRight className="h-2.5 w-2.5 text-warn" />
                          <span className="rounded border border-warn/20 bg-warn/[0.06] px-1.5 py-0.5 font-mono text-[10px] text-warn">
                            {fallback}
                          </span>
                        </span>
                      ))
                    ) : (
                      <span className="font-mono text-[10px] text-faint">· no backup</span>
                    )}
                  </div>
                </div>
                <div className="flex items-center justify-between gap-2 border-t border-line/60 pt-2.5 font-mono text-[9.5px] text-faint">
                  <span className="truncate">
                    PRICE · {model.pricing.source === "local_table" ? "OUR TABLE" : "PROVIDER"}
                  </span>
                  <span className="shrink-0 whitespace-nowrap">
                    {model.pricing.input_per_1m_usd !== null
                      ? `$${model.pricing.input_per_1m_usd.toFixed(2)} / $${model.pricing.output_per_1m_usd?.toFixed(2)} per 1M`
                      : "reported by provider"}
                  </span>
                </div>
              </div>
            </Card>
          ))}
          {!data ? (
            <>
              <Skeleton className="h-[290px]" />
              <Skeleton className="h-[290px]" />
              <Skeleton className="h-[290px]" />
              <Skeleton className="h-[290px]" />
            </>
          ) : null}
        </div>

        <div className="space-y-4">
          <Card className="overflow-hidden">
            <CardHeader
              title="Backup model paths"
              subtitle="Every option uses Gemini; this is a backup at the model level"
              icon={<GitBranch className="h-4 w-4" />}
            />
            <div className="space-y-3 px-4 py-4">
              <TopologyRow
                from="modelgate-fast"
                to={["modelgate-fallback"]}
                note="If the main Flash model fails, the stable secondary one answers."
              />
              <TopologyRow
                from="modelgate-pro"
                to={["modelgate-fast", "modelgate-fallback"]}
                note="Two steps: Pro → main Flash → secondary Flash."
              />
              <TopologyRow
                from="modelgate-sim-fail"
                to={["modelgate-fast"]}
                note="Points at a model that does not exist. A successful reply proves the backup ran."
                warn
              />
            </div>
            <div className="border-t border-line/70 px-4 py-3">
              <p className="text-[11px] leading-relaxed text-faint">{data?.routing_note}</p>
            </div>
          </Card>

          <Card className="overflow-hidden">
            <CardHeader
              title="Retry and pause rules"
              subtitle="Applied automatically by the model service"
              icon={<ShieldCheck className="h-4 w-4" />}
              action={<Badge tone="neutral">model service settings</Badge>}
            />
            <div className="grid grid-cols-2 gap-px bg-line/60">
              <PolicyCell label="Retries" value={data ? String(data.retry_policy.num_retries) : "—"} />
              <PolicyCell label="Timeout" value={data ? `${data.retry_policy.timeout_seconds}s` : "—"} />
              <PolicyCell label="Pause after failure" value={data ? `${data.retry_policy.cooldown_seconds}s` : "—"} />
              <PolicyCell label="Failures before pause" value={data ? String(data.retry_policy.allowed_fails) : "—"} />
            </div>
            <div className="px-4 py-3">
              <p className="text-[11px] leading-relaxed text-faint">
                The model service tidies up provider errors and reports which model answered. ModelGate records
                that information; it does not run a second routing system of its own.
              </p>
            </div>
          </Card>
        </div>
      </div>

      <Card className="mt-4 overflow-hidden">
        <CardHeader
          title="Model status · 24h"
          subtitle="Built from request records, refreshed every 30 seconds"
          icon={<Layers className="h-4 w-4" />}
          action={
            <Link href="/logs" className="font-mono text-[10px] text-faint hover:text-accent">
              request logs →
            </Link>
          }
        />
        <div className="overflow-x-auto">
          <table className="data-table">
            <thead>
              <tr>
                <th>Model</th>
                <th>Status</th>
                <th className="text-right">Requests</th>
                <th className="text-right">Errors</th>
                <th className="text-right">Backups</th>
                <th>Last error</th>
              </tr>
            </thead>
            <tbody>
              {(data?.routing_status ?? []).map((route: RoutingStatus) => (
                <tr key={route.alias}>
                  <td>
                    <code className="font-mono text-[11.5px] text-fg">{route.alias}</code>
                  </td>
                  <td>
                    <Badge tone={routingTone(route.status)} dot>
                      {routingLabel(route.status)}
                    </Badge>
                  </td>
                  <td className="text-right font-mono text-[11.5px] text-muted tabular">
                    {formatNumber(route.requests_24h)}
                  </td>
                  <td className={`text-right font-mono text-[11.5px] tabular ${route.errors_24h ? "text-danger" : "text-muted"}`}>
                    {formatNumber(route.errors_24h)}
                  </td>
                  <td className={`text-right font-mono text-[11.5px] tabular ${route.fallbacks_24h ? "text-warn" : "text-muted"}`}>
                    {formatNumber(route.fallbacks_24h)}
                  </td>
                  <td className="max-w-[360px]">
                    {route.last_error ? (
                      <span className="block truncate font-mono text-[10.5px] text-muted" title={route.last_error.message ?? ""}>
                        {errorLabel(route.last_error.category)} · {relativeTime(route.last_error.at)}
                      </span>
                    ) : (
                      <span className="font-mono text-[10.5px] text-faint">none recorded</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <div className="mt-4 grid gap-3 lg:grid-cols-2">
        <InfoNote tone="warn">
          <span className="font-medium text-warn">One provider, two models.</span> The main and backup options both
          call Google Gemini. This shows a backup at the model level, not two separate providers. Adding another
          provider is a settings change, not a rebuild.
        </InfoNote>
        <InfoNote>
          <span className="font-medium text-muted">Demo vs live.</span> In demo mode the test model still shows a
          backup, but it is produced locally and labelled. In live mode the model service makes the switch, and the
          response shows which model answered.{" "}
          <Link href="/playground" className="text-accent hover:underline">
            Try it →
          </Link>
        </InfoNote>
      </div>
        </>
      )}
    </div>
  );
}

function MiniStat({
  label,
  value,
  hint,
  icon,
}: {
  label: string;
  value: string;
  hint?: string;
  icon?: React.ReactNode;
}) {
  return (
    <div className="panel px-3.5 py-3">
      <div className="flex items-center justify-between gap-2">
        <p className="label-mono">{label}</p>
        <span className="text-faint">{icon}</span>
      </div>
      <p className="mt-1.5 truncate text-[14px] font-semibold text-fg">{value}</p>
      {hint ? <p className="mt-0.5 truncate font-mono text-[9.5px] text-faint">{hint}</p> : null}
    </div>
  );
}

function TopologyRow({
  from,
  to,
  note,
  warn,
}: {
  from: string;
  to: string[];
  note: string;
  warn?: boolean;
}) {
  return (
    <div className={`rounded-lg border px-3 py-2.5 ${warn ? "border-warn/20 bg-warn/[0.03]" : "border-line/70 bg-base/30"}`}>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="rounded border border-line-strong/70 bg-elevated px-1.5 py-0.5 font-mono text-[10px] text-fg">
          {from}
        </span>
        {to.map((target) => (
          <span key={target} className="flex items-center gap-1">
            <ArrowRight className={`h-2.5 w-2.5 ${warn ? "text-warn" : "text-faint"}`} />
            <span className="rounded border border-warn/20 bg-warn/[0.05] px-1.5 py-0.5 font-mono text-[10px] text-warn">
              {target}
            </span>
          </span>
        ))}
      </div>
      <p className="mt-1.5 text-[10.5px] leading-relaxed text-faint">{note}</p>
    </div>
  );
}

function PolicyCell({ label, value }: { label: string; value: string }) {
  return (
    <div className="bg-panel px-3.5 py-3">
      <p className="font-mono text-[9px] tracking-[0.12em] text-faint uppercase">{label}</p>
      <p className="mt-0.5 font-mono text-[14px] text-fg">{value}</p>
    </div>
  );
}
