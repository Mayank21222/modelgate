"use client";

import { useState } from "react";
import { ArrowRight, GitBranch } from "lucide-react";

import type { LogEntry } from "@/lib/types";
import { formatCurrency, formatDate, formatLatency, formatNumber } from "@/lib/format";
import { costSourceLabel, errorLabel, modelLabel, providerLabel, statusTone } from "@/lib/status";
import { Badge, CopyButton, EmptyState, Modal } from "@/components/ui";

function StatusBadge({ log }: { log: LogEntry }) {
  return (
    <Badge tone={statusTone(log.status)} dot>
      {log.status === "success" ? `${log.http_status} OK` : `${log.http_status} ${errorLabel(log.error_category)}`}
    </Badge>
  );
}

export function LogTable({
  logs,
  compact = false,
  onSelect,
}: {
  logs: LogEntry[];
  compact?: boolean;
  onSelect?: (log: LogEntry) => void;
}) {
  if (!logs.length) {
    return (
      <EmptyState
        title="No requests in this window"
        description="Send a request from the Playground or with curl. Request details will appear here; message text is never stored."
        icon={<GitBranch className="h-6 w-6" />}
      />
    );
  }
  return (
    <div className="overflow-x-auto">
      <table className="data-table">
        <thead>
          <tr>
            <th>Time</th>
            <th>Team</th>
            <th>Model</th>
            {!compact ? <th>Provider</th> : null}
            <th>Status</th>
            {!compact ? <th className="text-right">Tokens</th> : null}
            {!compact ? <th className="text-right">Latency</th> : null}
            {!compact ? <th className="text-right">Cost</th> : null}
            {!compact ? <th>Request ID</th> : null}
          </tr>
        </thead>
        <tbody>
          {logs.map((log) => (
            <tr
              key={log.request_id}
              onClick={() => onSelect?.(log)}
              onKeyDown={
                onSelect
                  ? (event) => {
                      if (event.target !== event.currentTarget) return;
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        onSelect(log);
                      }
                    }
                  : undefined
              }
              tabIndex={onSelect ? 0 : undefined}
              role={onSelect ? "button" : undefined}
              aria-label={onSelect ? `Open request ${log.request_id} from ${log.team.name}` : undefined}
              className={onSelect ? "cursor-pointer focus-visible:bg-elevated/60 focus-visible:outline-none" : undefined}
            >
              <td className="font-mono text-[11px] whitespace-nowrap text-faint">{formatDate(log.created_at)}</td>
              <td>
                <div className="flex items-center gap-1.5">
                  <span className="max-w-[150px] truncate text-[12.5px] text-fg" title={log.team.name}>
                    {log.team.name}
                  </span>
                  {!compact && log.team.slug === "demo-sandbox" ? <Badge tone="warn">DEMO</Badge> : null}
                </div>
              </td>
              <td>
                <div className="flex flex-col gap-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <code className="font-mono text-[11px] whitespace-nowrap text-muted">{log.requested_model}</code>
                    {log.stream ? <Badge tone="info">STREAMED</Badge> : null}
                  </div>
                  {log.fallback_used && log.fallback_to ? (
                    <span className="flex items-center gap-1 font-mono text-[9.5px] text-warn">
                      <ArrowRight className="h-2.5 w-2.5" />
                      {log.fallback_to}
                    </span>
                  ) : null}
                </div>
              </td>
              {!compact ? (
                <td className="text-[12px] text-muted">
                  {log.provider === "demo" ? "Demo (local)" : providerLabel(log.provider)}
                </td>
              ) : null}
              <td>
                <div className="whitespace-nowrap">
                  <StatusBadge log={log} />
                </div>
              </td>
              {!compact ? (
                <td className="text-right font-mono text-[11.5px] text-muted tabular">
                  {formatNumber(log.input_tokens + log.output_tokens)}
                </td>
              ) : null}
              {!compact ? (
                <td className="text-right font-mono text-[11.5px] text-muted tabular">
                  {formatLatency(log.latency_ms)}
                </td>
              ) : null}
              {!compact ? (
                <td className="text-right font-mono text-[11.5px] whitespace-nowrap text-muted tabular">
                  {formatCurrency(log.cost_usd, 4)}
                </td>
              ) : null}
              {!compact ? (
                <td>
                  <div className="flex items-center gap-1.5">
                    <code className="font-mono text-[10.5px] text-faint">{log.request_id.slice(0, 15)}…</code>
                    <CopyButton value={log.request_id} />
                  </div>
                </td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function LogDetail({ log, onClose }: { log: LogEntry | null; onClose: () => void }) {
  return (
    <Modal
      open={Boolean(log)}
      onClose={onClose}
      title="Request details"
      description="Stored details only. Message text is never saved."
      width="max-w-2xl"
    >
      {log ? (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Detail label="Request ID" value={log.request_id} mono copy />
            <Detail label="Trace ID" value={log.trace_id} mono copy />
            <Detail label="Team" value={`${log.team.name} (${log.team.slug})`} />
            <Detail label="Client" value={log.client ?? "—"} />
            <Detail label="Model requested" value={log.requested_model} mono />
            <Detail
              label="Model that answered"
              value={log.mode === "demo" ? "no provider call (demo)" : modelLabel(log.served_model)}
              mono
            />
            <Detail
              label="Provider"
              value={log.provider === "demo" ? "Demo (local)" : providerLabel(log.provider)}
            />
            <Detail label="Mode" value={log.mode.toUpperCase()} />
            <Detail label="Created" value={formatDate(log.created_at)} />
            <Detail label="Latency" value={formatLatency(log.latency_ms)} />
            <Detail label="Input tokens" value={formatNumber(log.input_tokens)} />
            <Detail label="Output tokens" value={formatNumber(log.output_tokens)} />
            <Detail
              label="Estimated cost"
              value={`${formatCurrency(log.cost_usd, 6)} · ${costSourceLabel(log.cost_source)}`}
            />
            <Detail label="Streamed live" value={log.stream ? "Yes" : "No"} />
          </div>

          {log.fallback_used ? (
            <div className="rounded-lg border border-warn/20 bg-warn/[0.04] px-3 py-2.5 text-[12px] text-muted">
              <span className="font-medium text-warn">Backup model used.</span>{" "}
              <code className="font-mono text-[11px]">{log.fallback_from}</code> →{" "}
              <code className="font-mono text-[11px]">{log.fallback_to}</code>
            </div>
          ) : null}

          {log.error_category ? (
            <div className="rounded-lg border border-danger/20 bg-danger/[0.04] px-3 py-2.5">
              <p className="font-mono text-[10px] tracking-wide text-danger uppercase">
                {errorLabel(log.error_category)} · HTTP {log.http_status}
              </p>
              <p className="mt-1 text-[12px] leading-relaxed text-muted">{log.error_message ?? "No detail recorded."}</p>
            </div>
          ) : null}

          <p className="font-mono text-[10px] leading-relaxed text-faint">
            Metrics are labelled with the team ID, never the team name. Share the trace ID with support to follow
            every step of this request in the tracing view.
          </p>
        </div>
      ) : null}
    </Modal>
  );
}

function Detail({
  label,
  value,
  mono,
  copy,
}: {
  label: string;
  value: string | null;
  mono?: boolean;
  copy?: boolean;
}) {
  return (
    <div className="rounded-lg border border-line/70 bg-base/40 px-2.5 py-2">
      <p className="font-mono text-[9.5px] tracking-[0.12em] text-faint uppercase">{label}</p>
      <div className="mt-1 flex items-center gap-1.5">
        <p className={mono ? "truncate font-mono text-[11px] text-fg" : "truncate text-[12px] text-fg"}>
          {value ?? "—"}
        </p>
        {copy && value ? <CopyButton value={value} /> : null}
      </div>
    </div>
  );
}
