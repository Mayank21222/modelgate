"use client";

import { useState } from "react";
import {
  Activity,
  ChartColumn,
  Clock,
  Coins,
  GitBranch,
  Layers,
  RefreshCw,
  TriangleAlert,
} from "lucide-react";

import { api } from "@/lib/api";
import type { BreakdownResponse, TimeseriesResponse } from "@/lib/types";
import {
  compactNumber,
  formatCurrency,
  formatLatency,
  formatNumber,
  formatPercent,
  percentOf,
} from "@/lib/format";
import { useApi } from "@/lib/use-api";
import { errorLabel, providerLabel } from "@/lib/status";
import {
  Badge,
  Button,
  Card,
  CardHeader,
  EmptyState,
  PageHeader,
  ProgressBar,
  Segmented,
  Skeleton,
  StatCard,
} from "@/components/ui";
import { CostChart, LatencyChart, TokenChart, TrafficChart } from "@/components/charts";
import { InfoNote } from "@/components/banner";

type Range = "1h" | "24h" | "7d" | "30d";

const RANGE_OPTIONS: { value: Range; label: string }[] = [
  { value: "1h", label: "1H" },
  { value: "24h", label: "24H" },
  { value: "7d", label: "7D" },
  { value: "30d", label: "30D" },
];

export default function UsagePage() {
  const [range, setRange] = useState<Range>("7d");
  const usage = useApi<{ timeseries: TimeseriesResponse; breakdown: BreakdownResponse }>(
    async (signal) => {
      const [timeseries, breakdown] = await Promise.all([
        api<TimeseriesResponse>(`/api/analytics/timeseries?range=${range}`, { signal }),
        api<BreakdownResponse>(`/api/analytics/breakdown?range=${range}`, { signal }),
      ]);
      return { timeseries, breakdown };
    },
    [range],
    { intervalMs: 30_000 },
  );

  const summary = usage.data?.timeseries.summary;
  const series = usage.data?.timeseries.series ?? [];
  const breakdown = usage.data?.breakdown;
  const teamTotal = breakdown?.by_team.reduce((sum, row) => sum + row.tokens, 0) ?? 0;

  return (
    <div>
      <PageHeader
        eyebrow={
          <>
            <Badge tone="accent" dot>
              REQUEST RECORDS
            </Badge>
            <span className="font-mono text-[10px] tracking-wide text-faint">
              NO MESSAGE TEXT · {range.toUpperCase()} WINDOW
            </span>
          </>
        }
        title="Usage & analytics"
        description="Requests, tokens, wait times, cost and grouped errors counted from request records. Nothing you or your users type is included."
        actions={
          <>
            <Segmented label="Time range" options={RANGE_OPTIONS} value={range} onChange={setRange} />
            <Button size="sm" onClick={usage.refresh} aria-label="Refresh analytics" className="px-2.5">
              <RefreshCw className="h-3.5 w-3.5" />
            </Button>
          </>
        }
      />

      {usage.error ? (
        <Card>
          <EmptyState
            title="Analytics unavailable"
            description={usage.error}
            icon={<TriangleAlert className="h-6 w-6" />}
            action={
              <Button size="sm" onClick={usage.refresh}>
                <RefreshCw className="h-3.5 w-3.5" /> Retry
              </Button>
            }
          />
        </Card>
      ) : null}

      {usage.loading && !usage.data ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-6">
          {Array.from({ length: 6 }).map((_, index) => (
            <Skeleton key={index} className="h-[118px]" />
          ))}
        </div>
      ) : summary ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-6">
          <StatCard label="Requests" value={compactNumber(summary.requests)} icon={<Activity className="h-4 w-4" />} hint={`${formatNumber(summary.successful)} successful`} deltaLabel={`${range} window`} />
          <StatCard label="Error rate" value={formatPercent(summary.error_rate)} icon={<TriangleAlert className="h-4 w-4" />} tone={summary.error_rate > 0.05 ? "danger" : "neutral"} hint={`${formatNumber(summary.errors)} rejected / failed`} />
          <StatCard label="Tokens" value={compactNumber(summary.tokens)} icon={<Layers className="h-4 w-4" />} hint={`${compactNumber(summary.input_tokens)} in · ${compactNumber(summary.output_tokens)} out`} />
          <StatCard label="Slowest 5% wait" value={formatLatency(summary.p95_latency_ms)} icon={<Clock className="h-4 w-4" />} hint={`average ${formatLatency(summary.avg_latency_ms)}`} />
          <StatCard label="Est. cost" value={formatCurrency(summary.cost_usd, 4)} icon={<Coins className="h-4 w-4" />} tone="accent" hint="from provider or our price list" />
          <StatCard label="Backups" value={formatNumber(summary.fallbacks)} icon={<GitBranch className="h-4 w-4" />} hint="switched to a backup model" tone={summary.fallbacks ? "warn" : "neutral"} />
        </div>
      ) : null}

      <div className="mt-4 grid gap-4 xl:grid-cols-2">
        <Card className="overflow-hidden">
          <CardHeader title="Requests & errors" subtitle="Grouped results over time" icon={<Activity className="h-4 w-4" />} />
          <div className="px-2 pt-3 pb-2">
            {usage.data ? (
              <TrafficChart data={series} range={range} />
            ) : usage.error ? (
              <p className="flex h-[232px] items-center justify-center px-4 text-center text-[11.5px] text-faint">
                Chart data is unavailable.
              </p>
            ) : (
              <Skeleton className="mx-3 h-[232px]" />
            )}
          </div>
        </Card>
        <Card className="overflow-hidden">
          <CardHeader title="Token mix" subtitle="Tokens sent in and written out over time" icon={<Layers className="h-4 w-4" />} />
          <div className="px-2 pt-3 pb-2">
            {usage.data ? (
              <TokenChart data={series} range={range} />
            ) : usage.error ? (
              <p className="flex h-[232px] items-center justify-center px-4 text-center text-[11.5px] text-faint">
                Chart data is unavailable.
              </p>
            ) : (
              <Skeleton className="mx-3 h-[232px]" />
            )}
          </div>
        </Card>
        <Card className="overflow-hidden">
          <CardHeader title="Wait time" subtitle="Full round trip, including logging" icon={<Clock className="h-4 w-4" />} />
          <div className="px-2 pt-3 pb-2">
            {usage.data ? (
              <LatencyChart data={series} range={range} />
            ) : usage.error ? (
              <p className="flex h-[232px] items-center justify-center px-4 text-center text-[11.5px] text-faint">
                Chart data is unavailable.
              </p>
            ) : (
              <Skeleton className="mx-3 h-[232px]" />
            )}
          </div>
        </Card>
        <Card className="overflow-hidden">
          <CardHeader title="Estimated cost" subtitle="Not an invoice" icon={<Coins className="h-4 w-4" />} />
          <div className="px-2 pt-3 pb-2">
            {usage.data ? (
              <CostChart data={series} range={range} />
            ) : usage.error ? (
              <p className="flex h-[232px] items-center justify-center px-4 text-center text-[11.5px] text-faint">
                Chart data is unavailable.
              </p>
            ) : (
              <Skeleton className="mx-3 h-[232px]" />
            )}
          </div>
        </Card>
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-2">
        <Card className="overflow-hidden">
          <CardHeader
            title="By team"
            subtitle="Tokens used and estimated spend per team"
            icon={<ChartColumn className="h-4 w-4" />}
          />
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Team</th>
                  <th className="text-right">Requests</th>
                  <th className="text-right">Tokens</th>
                  <th className="text-right">Errors</th>
                  <th className="text-right">Cost</th>
                </tr>
              </thead>
              <tbody>
                {(breakdown?.by_team ?? []).map((team) => (
                  <tr key={team.team_id}>
                    <td>
                      <p className="text-[12.5px] text-fg">{team.team_name}</p>
                      <div className="mt-1 flex items-center gap-2">
                        <ProgressBar value={percentOf(team.tokens, teamTotal)} className="w-20" height="h-1" />
                        <code className="font-mono text-[9.5px] text-faint">{team.team_slug}</code>
                      </div>
                    </td>
                    <td className="text-right font-mono text-[11.5px] text-muted tabular">{formatNumber(team.requests)}</td>
                    <td className="text-right font-mono text-[11.5px] text-muted tabular">{compactNumber(team.tokens)}</td>
                    <td className={`text-right font-mono text-[11.5px] tabular ${team.errors ? "text-danger" : "text-faint"}`}>{formatNumber(team.errors)}</td>
                    <td className="text-right font-mono text-[11.5px] text-muted tabular">{formatCurrency(team.cost_usd, 4)}</td>
                  </tr>
                ))}
                {breakdown && breakdown.by_team.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-[12px] text-faint">No team traffic in this window.</td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </Card>

        <Card className="overflow-hidden">
          <CardHeader
            title="By model"
            subtitle="The model each request asked for, with backup counts"
            icon={<Layers className="h-4 w-4" />}
          />
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Model</th>
                  <th className="text-right">Requests</th>
                  <th className="text-right">Tokens</th>
                  <th className="text-right">Backups</th>
                  <th className="text-right">Cost</th>
                </tr>
              </thead>
              <tbody>
                {(breakdown?.by_model ?? []).map((model) => (
                  <tr key={model.model}>
                    <td><code className="font-mono text-[11px] text-fg">{model.model}</code></td>
                    <td className="text-right font-mono text-[11.5px] text-muted tabular">{formatNumber(model.requests)}</td>
                    <td className="text-right font-mono text-[11.5px] text-muted tabular">{compactNumber(model.tokens)}</td>
                    <td className={`text-right font-mono text-[11.5px] tabular ${model.fallbacks ? "text-warn" : "text-faint"}`}>{formatNumber(model.fallbacks)}</td>
                    <td className="text-right font-mono text-[11.5px] text-muted tabular">{formatCurrency(model.cost_usd, 4)}</td>
                  </tr>
                ))}
                {breakdown && breakdown.by_model.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-[12px] text-faint">No model traffic in this window.</td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </Card>

        <Card className="overflow-hidden">
          <CardHeader title="By model provider" subtitle="Real provider calls versus locally written demo replies" icon={<ChartColumn className="h-4 w-4" />} />
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Provider</th>
                  <th className="text-right">Requests</th>
                  <th className="text-right">Tokens</th>
                  <th className="text-right">Cost</th>
                </tr>
              </thead>
              <tbody>
                {(breakdown?.by_provider ?? []).map((provider) => (
                  <tr key={provider.provider}>
                    <td className="text-[12.5px] text-fg">
                      {provider.provider === "demo" ? "Demo (local)" : providerLabel(provider.provider)}
                    </td>
                    <td className="text-right font-mono text-[11.5px] text-muted tabular">{formatNumber(provider.requests)}</td>
                    <td className="text-right font-mono text-[11.5px] text-muted tabular">{compactNumber(provider.tokens)}</td>
                    <td className="text-right font-mono text-[11.5px] text-muted tabular">{formatCurrency(provider.cost_usd, 4)}</td>
                  </tr>
                ))}
                {breakdown && breakdown.by_provider.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="py-8 text-center text-[12px] text-faint">No provider traffic yet.</td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </Card>

        <Card className="overflow-hidden">
          <CardHeader title="Grouped errors" subtitle="Our own categories, not raw provider messages" icon={<TriangleAlert className="h-4 w-4" />} />
          <div className="px-4 py-4">
            {breakdown?.by_error.length ? (
              <div className="space-y-3">
                {breakdown.by_error.map((error) => {
                  const total = breakdown.summary.errors || 1;
                  return (
                    <div key={error.category}>
                      <div className="flex items-center justify-between">
                        <span className="text-[11.5px] text-muted">{errorLabel(error.category)}</span>
                        <span className="font-mono text-[11px] text-fg tabular">{formatNumber(error.count)}</span>
                      </div>
                      <div className="mt-1.5">
                        <ProgressBar value={percentOf(error.count, total)} tone="danger" />
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="py-8 text-center text-[12px] text-faint">
                No errors recorded in this window. Rejections would appear here by category.
              </p>
            )}
          </div>
        </Card>
      </div>

      <div className="mt-4">
        <InfoNote tone="info">
          <span className="font-medium text-info">How cost is worked out.</span> We use the price the provider reports
          when it is available. Otherwise we use our published price list for the main Flash model. If neither
          applies, cost is recorded as <code className="font-mono text-[10.5px]">0</code> and marked as unknown. Demo
          replies always cost $0. These figures are estimates to help you understand usage, not an invoice, and no
          historic spend is made up.
        </InfoNote>
      </div>
    </div>
  );
}
