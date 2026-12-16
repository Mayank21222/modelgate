"use client";

import { useMemo, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  RefreshCw,
  ScrollText,
  ShieldCheck,
  TriangleAlert,
} from "lucide-react";

import { api } from "@/lib/api";
import type { LogEntry, LogsResponse, ModelsResponse, Team } from "@/lib/types";
import { formatNumber } from "@/lib/format";
import { useApi } from "@/lib/use-api";
import {
  Badge,
  Button,
  Card,
  CardHeader,
  EmptyState,
  Field,
  PageHeader,
  Segmented,
  Skeleton,
} from "@/components/ui";
import { LogDetail, LogTable } from "@/components/log-table";
import { InfoNote } from "@/components/banner";

type Range = "1h" | "24h" | "7d" | "30d";
const RANGE_OPTIONS: { value: Range; label: string }[] = [
  { value: "1h", label: "1H" },
  { value: "24h", label: "24H" },
  { value: "7d", label: "7D" },
  { value: "30d", label: "30D" },
];

const PAGE_SIZE = 50;

export default function LogsPage() {
  const [range, setRange] = useState<Range>("24h");
  const [teamId, setTeamId] = useState("");
  const [model, setModel] = useState("");
  const [status, setStatus] = useState("");
  const [fallback, setFallback] = useState("");
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<LogEntry | null>(null);

  const teams = useApi<Team[]>(
    (signal) => api<{ data: Team[] }>("/api/teams", { signal }).then((response) => response.data),
    [],
  );
  const models = useApi<ModelsResponse>((signal) => api("/api/models", { signal }), []);

  const query = useMemo(() => {
    const params = new URLSearchParams({
      range,
      limit: String(PAGE_SIZE),
      offset: String(page * PAGE_SIZE),
    });
    if (teamId) params.set("team_id", teamId);
    if (model) params.set("model", model);
    if (status) params.set("status", status);
    if (fallback) params.set("fallback", fallback);
    return params.toString();
  }, [range, teamId, model, status, fallback, page]);

  const logs = useApi<LogsResponse>(
    (signal) => api(`/api/logs?${query}`, { signal }),
    [query],
    { intervalMs: 20_000 },
  );

  const rows = logs.data?.data ?? [];
  const total = logs.data?.pagination.total ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));

  function resetPage() {
    setPage(0);
  }

  function exportCsv() {
    if (!rows.length) return;
    const columns = [
      "created_at",
      "request_id",
      "trace_id",
      "team",
      "requested_model",
      "served_model",
      "provider",
      "status",
      "http_status",
      "input_tokens",
      "output_tokens",
      "latency_ms",
      "cost_usd",
      "cost_source",
      "fallback_used",
      "fallback_to",
      "stream",
      "mode",
      "error_category",
    ];
    const escape = (value: unknown) => `"${String(value ?? "").replace(/"/g, '""')}"`;
    const lines = [
      columns.join(","),
      ...rows.map((log) =>
        [
          log.created_at,
          log.request_id,
          log.trace_id,
          log.team.name,
          log.requested_model,
          log.served_model,
          log.provider,
          log.status,
          log.http_status,
          log.input_tokens,
          log.output_tokens,
          log.latency_ms,
          log.cost_usd,
          log.cost_source,
          log.fallback_used,
          log.fallback_to,
          log.stream,
          log.mode,
          log.error_category,
        ]
          .map(escape)
          .join(","),
      ),
    ];
    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `modelgate-logs-${range}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div>
      <PageHeader
        eyebrow={
          <>
            <Badge tone="accent" dot>
              REQUEST RECORDS ONLY
            </Badge>
            <span className="font-mono text-[10px] tracking-wide text-faint">
              MESSAGE TEXT NOT STORED · KEPT {logs.data?.retention_days ?? 30} DAYS
            </span>
          </>
        }
        title="Request logs"
        description="Every request — accepted, rejected or failed — is recorded with its IDs, team, model, usage, wait time, estimated cost and grouped error type. Message content is never saved."
        actions={
          <>
            <Button size="sm" onClick={exportCsv} disabled={!rows.length}>
              <Download className="h-3.5 w-3.5" /> CSV
            </Button>
            <Button size="sm" onClick={logs.refresh}>
              <RefreshCw className="h-3.5 w-3.5" /> Refresh
            </Button>
          </>
        }
      />

      <Card className="mb-4 overflow-hidden">
        <div className="flex flex-wrap items-end gap-3 px-4 py-3.5">
          <div className="flex flex-col gap-1.5">
            <span className="label-mono">Range</span>
            <Segmented options={RANGE_OPTIONS} value={range} onChange={(value) => { setRange(value); resetPage(); }} />
          </div>
          <div className="min-w-[150px]">
            <Field label="Team" htmlFor="filter-team">
              <select
                id="filter-team"
                className="input py-1.5 text-[12px]"
                value={teamId}
                onChange={(event) => { setTeamId(event.target.value); resetPage(); }}
              >
                <option value="" className="bg-panel">All teams</option>
                {(teams.data ?? []).map((team) => (
                  <option key={team.id} value={team.id} className="bg-panel">
                    {team.name}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <div className="min-w-[160px]">
            <Field label="Model" htmlFor="filter-model">
              <select
                id="filter-model"
                className="input py-1.5 text-[12px]"
                value={model}
                onChange={(event) => { setModel(event.target.value); resetPage(); }}
              >
                <option value="" className="bg-panel">All models</option>
                {(models.data?.models ?? []).map((entry) => (
                  <option key={entry.alias} value={entry.alias} className="bg-panel">
                    {entry.alias}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <div className="min-w-[125px]">
            <Field label="Status" htmlFor="filter-status">
              <select
                id="filter-status"
                className="input py-1.5 text-[12px]"
                value={status}
                onChange={(event) => { setStatus(event.target.value); resetPage(); }}
              >
                <option value="" className="bg-panel">Any status</option>
                <option value="success" className="bg-panel">Success</option>
                <option value="error" className="bg-panel">Error</option>
              </select>
            </Field>
          </div>
          <div className="min-w-[135px]">
            <Field label="Backup model" htmlFor="filter-fallback">
              <select
                id="filter-fallback"
                className="input py-1.5 text-[12px]"
                value={fallback}
                onChange={(event) => { setFallback(event.target.value); resetPage(); }}
              >
                <option value="" className="bg-panel">Any</option>
                <option value="true" className="bg-panel">Backup used</option>
                <option value="false" className="bg-panel">First choice answered</option>
              </select>
            </Field>
          </div>
          <div className="ml-auto pb-1 font-mono text-[10px] text-faint">
            {formatNumber(total)} matching · showing {formatNumber(rows.length)}
          </div>
        </div>
        <div className="border-t border-line/70 px-4 py-2">
          <p className="font-mono text-[9.5px] tracking-wide text-faint">
            FILTERS RUN ON THE SERVER · AUTO-REFRESH 20S · CLICK A ROW FOR FULL DETAILS
          </p>
        </div>
      </Card>

      <Card className="overflow-hidden">
        <CardHeader
          title="Requests"
          subtitle="Newest first. Old records are removed automatically."
          icon={<ScrollText className="h-4 w-4" />}
          action={
            <span className="flex items-center gap-1.5 font-mono text-[9.5px] text-faint">
              <ShieldCheck className="h-3 w-3 text-accent" /> MESSAGE TEXT NOT STORED
            </span>
          }
        />
        {logs.loading && !logs.data ? (
          <div className="space-y-2 p-4">
            {Array.from({ length: 8 }).map((_, index) => (
              <Skeleton key={index} className="h-9" />
            ))}
          </div>
        ) : logs.error ? (
          <EmptyState title="Could not load logs" description={logs.error} icon={<TriangleAlert className="h-6 w-6" />} />
        ) : (
          <LogTable logs={rows} onSelect={setSelected} />
        )}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line/70 px-4 py-3">
          <p className="text-[11px] text-faint">
            {logs.data?.note ?? "Message text is never stored."}
          </p>
          <div className="flex items-center gap-2">
            <Button size="sm" disabled={page === 0} onClick={() => setPage((value) => Math.max(0, value - 1))}>
              <ChevronLeft className="h-3.5 w-3.5" /> Prev
            </Button>
            <span className="font-mono text-[10px] text-faint">
              PAGE {page + 1} / {pageCount}
            </span>
            <Button size="sm" disabled={page + 1 >= pageCount} onClick={() => setPage((value) => value + 1)}>
              Next <ChevronRight className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      </Card>

      <div className="mt-4">
        <InfoNote>
          <span className="font-medium text-muted">What is stored:</span> request and trace IDs, team, the model asked
          for and the model that answered, provider, token counts, wait time, estimated cost, status, error type and
          whether a backup model was used. <span className="text-muted">What is not stored:</span> anything you or your
          users typed, raw headers, gateway keys or provider keys.
        </InfoNote>
      </div>

      <LogDetail log={selected} onClose={() => setSelected(null)} />
    </div>
  );
}
