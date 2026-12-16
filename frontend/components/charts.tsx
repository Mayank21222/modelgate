"use client";

import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import type { TimeseriesPoint } from "@/lib/types";
import { formatCurrency, formatLatency, formatNumber } from "@/lib/format";

const ACCENT = "var(--color-accent)";
const DANGER = "var(--color-danger)";
const INFO = "var(--color-info)";
const VIOLET = "var(--color-violet)";
const WARN = "var(--color-warn)";
const GRID = "var(--color-line)";
const AXIS = "var(--color-faint)";

function shortTime(value: string, range: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  if (range === "1h" || range === "24h") {
    return new Intl.DateTimeFormat("en-US", { hour: "2-digit", minute: "2-digit" }).format(date);
  }
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" }).format(date);
}

function ChartTooltip({
  active,
  payload,
  label,
  formatter,
}: {
  active?: boolean;
  payload?: { name?: string; value?: number | string; color?: string; dataKey?: string }[];
  label?: string;
  formatter?: (value: number, key: string) => string;
}) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-lg border border-line-strong/70 bg-panel/95 px-3 py-2 shadow-2xl backdrop-blur">
      <p className="mb-1.5 font-mono text-[10px] tracking-wide text-faint">{label}</p>
      <div className="space-y-1">
        {payload.map((entry) => (
          <div key={entry.dataKey ?? entry.name} className="flex items-center gap-2 text-[11.5px]">
            <span className="h-1.5 w-1.5 rounded-full" style={{ background: entry.color }} />
            <span className="text-muted">{entry.name}</span>
            <span className="ml-auto font-mono text-fg tabular">
              {formatter && typeof entry.value === "number"
                ? formatter(entry.value, String(entry.dataKey))
                : typeof entry.value === "number"
                  ? formatNumber(entry.value)
                  : entry.value}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function TrafficChart({ data, range }: { data: TimeseriesPoint[]; range: string }) {
  return (
    <div className="h-[248px] w-full">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <defs>
            <linearGradient id="requestsFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={ACCENT} stopOpacity={0.28} />
              <stop offset="100%" stopColor={ACCENT} stopOpacity={0} />
            </linearGradient>
            <linearGradient id="errorsFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={DANGER} stopOpacity={0.22} />
              <stop offset="100%" stopColor={DANGER} stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid stroke={GRID} strokeDasharray="3 3" vertical={false} />
          <XAxis
            dataKey="timestamp"
            tickFormatter={(value: string) => shortTime(value, range)}
            stroke={AXIS}
            tick={{ fontSize: 10 }}
            tickLine={false}
            axisLine={{ stroke: GRID }}
            minTickGap={32}
          />
          <YAxis
            stroke={AXIS}
            tick={{ fontSize: 10 }}
            tickLine={false}
            axisLine={false}
            allowDecimals={false}
            width={46}
          />
          <Tooltip
            content={<ChartTooltip formatter={(value) => formatNumber(value)} />}
            labelFormatter={(value) => shortTime(String(value), range)}
            cursor={{ stroke: GRID, strokeWidth: 1 }}
          />
          <Legend iconType="circle" iconSize={6} wrapperStyle={{ fontSize: 10, paddingTop: 2 }} />
          <Area
            type="monotone"
            dataKey="requests"
            name="Requests"
            stroke={ACCENT}
            strokeWidth={1.7}
            fill="url(#requestsFill)"
            isAnimationActive={false}
          />
          <Area
            type="monotone"
            dataKey="errors"
            name="Errors"
            stroke={DANGER}
            strokeWidth={1.4}
            fill="url(#errorsFill)"
            isAnimationActive={false}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

export function TokenChart({ data, range }: { data: TimeseriesPoint[]; range: string }) {
  return (
    <div className="h-[232px] w-full">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid stroke={GRID} strokeDasharray="3 3" vertical={false} />
          <XAxis
            dataKey="timestamp"
            tickFormatter={(value: string) => shortTime(value, range)}
            stroke={AXIS}
            tick={{ fontSize: 10 }}
            tickLine={false}
            axisLine={{ stroke: GRID }}
            minTickGap={32}
          />
          <YAxis stroke={AXIS} tick={{ fontSize: 10 }} tickLine={false} axisLine={false} width={46} />
          <Tooltip
            content={<ChartTooltip formatter={(value) => formatNumber(value)} />}
            labelFormatter={(value) => shortTime(String(value), range)}
            cursor={{ fill: "rgb(255 255 255 / 0.03)" }}
          />
          <Legend iconType="circle" iconSize={6} wrapperStyle={{ fontSize: 10, paddingTop: 2 }} />
          <Bar dataKey="input_tokens" name="Input tokens" stackId="tokens" fill={INFO} isAnimationActive={false} />
          <Bar
            dataKey="output_tokens"
            name="Output tokens"
            stackId="tokens"
            fill={VIOLET}
            radius={[3, 3, 0, 0]}
            isAnimationActive={false}
          />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

export function LatencyChart({ data, range }: { data: TimeseriesPoint[]; range: string }) {
  return (
    <div className="h-[232px] w-full">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid stroke={GRID} strokeDasharray="3 3" vertical={false} />
          <XAxis
            dataKey="timestamp"
            tickFormatter={(value: string) => shortTime(value, range)}
            stroke={AXIS}
            tick={{ fontSize: 10 }}
            tickLine={false}
            axisLine={{ stroke: GRID }}
            minTickGap={32}
          />
          <YAxis stroke={AXIS} tick={{ fontSize: 10 }} tickLine={false} axisLine={false} width={46} />
          <Tooltip
            content={<ChartTooltip formatter={(value) => formatLatency(value)} />}
            labelFormatter={(value) => shortTime(String(value), range)}
            cursor={{ stroke: GRID, strokeWidth: 1 }}
          />
          <Legend iconType="circle" iconSize={6} wrapperStyle={{ fontSize: 10, paddingTop: 2 }} />
          <Line
            type="monotone"
            dataKey="avg_latency_ms"
            name="Average"
            stroke={ACCENT}
            strokeWidth={1.7}
            dot={false}
            isAnimationActive={false}
          />
          <Line
            type="monotone"
            dataKey="p95_latency_ms"
            name="Slowest 5%"
            stroke={WARN}
            strokeWidth={1.4}
            strokeDasharray="4 3"
            dot={false}
            isAnimationActive={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

export function CostChart({ data, range }: { data: TimeseriesPoint[]; range: string }) {
  const hasCost = data.some((point) => (point.cost_usd ?? 0) > 0);
  if (!hasCost) {
    return (
      <div className="flex h-[232px] flex-col items-center justify-center gap-1.5 px-6 text-center">
        <p className="font-mono text-[11px] text-muted">NO COST RECORDED IN THIS WINDOW</p>
        <p className="max-w-[300px] text-[11px] leading-relaxed text-faint">
          Demo replies are priced at $0 by design. Live cost appears here when the provider reports it or our
          price list applies.
        </p>
      </div>
    );
  }
  return (
    <div className="h-[232px] w-full">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <defs>
            <linearGradient id="costFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={VIOLET} stopOpacity={0.25} />
              <stop offset="100%" stopColor={VIOLET} stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid stroke={GRID} strokeDasharray="3 3" vertical={false} />
          <XAxis
            dataKey="timestamp"
            tickFormatter={(value: string) => shortTime(value, range)}
            stroke={AXIS}
            tick={{ fontSize: 10 }}
            tickLine={false}
            axisLine={{ stroke: GRID }}
            minTickGap={32}
          />
          <YAxis stroke={AXIS} tick={{ fontSize: 10 }} tickLine={false} axisLine={false} width={56} />
          <Tooltip
            content={<ChartTooltip formatter={(value) => formatCurrency(value, 6)} />}
            labelFormatter={(value) => shortTime(String(value), range)}
            cursor={{ stroke: GRID, strokeWidth: 1 }}
          />
          <Area
            type="monotone"
            dataKey="cost_usd"
            name="Estimated cost"
            stroke={VIOLET}
            strokeWidth={1.7}
            fill="url(#costFill)"
            isAnimationActive={false}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}
