"use client";

import { useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  CircleX,
  Coins,
  Copy,
  Cpu,
  GitBranch,
  Layers,
  LockKeyhole,
  Play,
  RotateCcw,
  Send,
  ShieldCheck,
  Sparkles,
  SquareTerminal,
  Zap,
} from "lucide-react";

import { API_URL, api, errorMessage, getAdminToken } from "@/lib/api";
import type { GatewayMeta, ModelsResponse, PlaygroundResult, PublicSettings } from "@/lib/types";
import {
  formatCurrency,
  formatLatency,
  formatNumber,
} from "@/lib/format";
import { costSourceLabel, modelLabel, providerLabel, stageLabel } from "@/lib/status";
import { useApi } from "@/lib/use-api";
import { Badge, Button, Card, CardHeader, CopyButton, EmptyState, Field, ModeBadge, PageHeader, Toggle } from "@/components/ui";
import { Select, type SelectOption } from "@/components/select";
import { DemoBanner, InfoNote } from "@/components/banner";
import { useAdminSession } from "@/components/admin";

const SAMPLE_PROMPT =
  "Explain why an LLM gateway should enforce rate limits and budgets before calling the provider.";
const SAMPLE_SYSTEM =
  "You are a concise assistant embedded in a gateway demo. Answer in at most three sentences.";

const MODELS = [
  { value: "modelgate-fast", label: "modelgate-fast" },
  { value: "modelgate-fallback", label: "modelgate-fallback" },
  { value: "modelgate-pro", label: "modelgate-pro" },
  { value: "modelgate-sim-fail", label: "modelgate-sim-fail" },
];

type Turn = { role: "user" | "assistant"; content: string };

interface HeaderMeta {
  requestId: string | null;
  traceId: string | null;
  mode: "demo" | "live" | null;
  servedModel: string | null;
  provider: string | null;
  fallback: boolean;
  fallbackTo: string | null;
  costUsd: number | null;
  costSource: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  rateRemaining: number | null;
  rateLimit: number | null;
}

function readHeaders(headers: Headers): HeaderMeta {
  const number = (value: string | null) => {
    if (!value) return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  };
  return {
    requestId: headers.get("x-modelgate-request-id") ?? headers.get("x-request-id"),
    traceId: headers.get("x-modelgate-trace-id") ?? headers.get("x-trace-id"),
    mode: (headers.get("x-modelgate-mode") as "demo" | "live" | null) ?? null,
    servedModel: headers.get("x-modelgate-served-model"),
    provider: headers.get("x-modelgate-provider"),
    fallback: headers.get("x-modelgate-fallback") === "true",
    fallbackTo: headers.get("x-modelgate-fallback-to"),
    costUsd: number(headers.get("x-modelgate-cost-usd")),
    costSource: headers.get("x-modelgate-cost-source"),
    inputTokens: number(headers.get("x-modelgate-input-tokens")),
    outputTokens: number(headers.get("x-modelgate-output-tokens")),
    rateRemaining: number(headers.get("x-ratelimit-remaining")),
    rateLimit: number(headers.get("x-ratelimit-limit")),
  };
}

function streamedRouting(headers: HeaderMeta, requestedModel: string) {
  const rateDetail =
    headers.rateRemaining !== null
      ? `${headers.rateRemaining} of ${headers.rateLimit ?? "?"} immediate requests left`
      : "passed";
  const routing: NonNullable<GatewayMeta["routing"]> = [
    {
      stage: "authenticate",
      label: "Team key checked",
      status: "ok",
      detail: "The server attached the demo team key",
    },
    { stage: "rate_limit", label: "Request limit", status: "ok", detail: rateDetail },
    { stage: "budget", label: "Budget and quota", status: "ok", detail: "Checked before the stream opened" },
  ];
  if (headers.mode === "demo") {
    routing.push({
      stage: "demo",
      label: "Demo response generated",
      status: "simulated",
      detail: "No provider call was made. GEMINI_API_KEY is not configured.",
    });
  } else {
    routing.push({
      stage: "litellm",
      label: "Model service",
      status: "ok",
      detail: "The model service makes the call, retries and picks a backup",
    });
    routing.push({
      stage: "provider",
      label: "Google Gemini",
      status: headers.fallback ? "fallback" : "ok",
      detail: headers.fallback
        ? `Backup model answered: ${headers.fallbackTo ?? "secondary model"}`
        : `Served by ${modelLabel(headers.servedModel) || requestedModel}`,
    });
  }
  return routing;
}

function headerMetaToGatewayMeta(headers: HeaderMeta, requestedModel: string): Partial<GatewayMeta> | null {
  if (!headers.requestId && !headers.mode) return null;
  return {
    request_id: headers.requestId ?? "",
    trace_id: headers.traceId,
    mode: headers.mode ?? "demo",
    demo: headers.mode === "demo",
    served_model: headers.servedModel ?? "",
    provider: headers.provider ?? "unknown",
    fallback: {
      used: headers.fallback,
      from: headers.fallback ? requestedModel : null,
      to: headers.fallbackTo,
      reason: null,
    },
  };
}

export default function PlaygroundPage() {
  const admin = useAdminSession();
  const models = useApi<ModelsResponse>((signal) => api("/api/models", { signal }), []);
  const settings = useApi<PublicSettings>((signal) => api("/api/settings", { signal }), []);

  const [model, setModel] = useState("modelgate-fast");
  const [system, setSystem] = useState(SAMPLE_SYSTEM);
  const [input, setInput] = useState(SAMPLE_PROMPT);
  const [temperature, setTemperature] = useState(0.4);
  const [maxTokens, setMaxTokens] = useState(512);
  const [stream, setStream] = useState(true);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [result, setResult] = useState<PlaygroundResult | null>(null);
  const [streamingText, setStreamingText] = useState("");
  const [error, setError] = useState<{ message: string; code?: string; requestId?: string } | null>(null);
  const [running, setRunning] = useState(false);
  const [showRaw, setShowRaw] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const selectedMeta = useMemo(
    () => models.data?.models.find((entry) => entry.alias === model),
    [models.data, model],
  );
  const isSimulation = selectedMeta?.is_simulation ?? model === "modelgate-sim-fail";

  const modelOptions = useMemo<SelectOption<string>[]>(() => {
    const list = models.data?.models;
    if (list?.length) {
      return list.map((entry) => ({
        value: entry.alias,
        label: entry.alias,
        hint: entry.description,
        meta: entry.is_simulation ? "TEST" : undefined,
        icon: <Cpu className="h-3.5 w-3.5" />,
      }));
    }
    return MODELS.map((option) => ({
      value: option.value,
      label: option.label,
      icon: <Cpu className="h-3.5 w-3.5" />,
    }));
  }, [models.data]);

  const messages = useMemo(() => {
    const list: { role: string; content: string }[] = [];
    if (system.trim()) list.push({ role: "system", content: system.trim() });
    for (const turn of turns) list.push(turn);
    if (input.trim()) list.push({ role: "user", content: input.trim() });
    return list;
  }, [system, turns, input]);

  const curl = useMemo(() => {
    const payload = {
      model,
      messages: messages.length ? messages : [{ role: "user", content: "Hello from ModelGate" }],
      temperature,
      max_tokens: maxTokens,
      stream,
    };
    return `curl -s ${API_URL}/v1/chat/completions \\\n  -H "Authorization: Bearer $MODELGATE_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d '${JSON.stringify(payload)}'`;
  }, [model, messages, temperature, maxTokens, stream]);

  async function send() {
    const outgoing = messages;
    if (!outgoing.length || running) return;
    if (turns.length === 0) setTurns([{ role: "user", content: input.trim() }]);
    setInput("");
    setRunning(true);
    setError(null);
    setResult(null);
    setStreamingText("");
    setShowRaw(false);
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const started = performance.now();

    try {
      const response = await fetch("/api/playground", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${getAdminToken() ?? ""}`,
        },
        body: JSON.stringify({
          model,
          messages: outgoing,
          temperature,
          max_tokens: maxTokens,
          stream,
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        let body: { error?: { message?: string; code?: string }; request_id?: string } | null = null;
        try {
          body = (await response.json()) as {
            error?: { message?: string; code?: string };
            request_id?: string;
          };
        } catch {
          body = null;
        }
        throw new PlaygroundError(
          body?.error?.message || `Gateway returned HTTP ${response.status}`,
          body?.error?.code,
          body?.request_id,
        );
      }

      const headers = readHeaders(response.headers);
      const headerMeta = headerMetaToGatewayMeta(headers, model);

      if (stream && response.body) {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let text = "";
        let usage: PlaygroundResult["usage"] = null;
        let lastModel = headers.servedModel ?? model;
        let chunkCount = 0;
        let finalChunk: unknown = null;

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const events = buffer.split("\n\n");
          buffer = events.pop() ?? "";
          for (const event of events) {
            const line = event
              .split("\n")
              .find((candidate) => candidate.startsWith("data:"));
            if (!line) continue;
            const data = line.slice(5).trim();
            if (!data || data === "[DONE]") continue;
            try {
              const parsed = JSON.parse(data) as {
                model?: string;
                choices?: { delta?: { content?: string }; finish_reason?: string | null }[];
                usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
                error?: { message?: string; code?: string };
              };
              if (parsed.error) {
                throw new PlaygroundError(parsed.error.message ?? "Stream error", parsed.error.code);
              }
              chunkCount += 1;
              lastModel = parsed.model || lastModel;
              const delta = parsed.choices?.[0]?.delta?.content;
              if (delta) {
                text += delta;
                setStreamingText(text);
              }
              if (parsed.usage) {
                usage = {
                  prompt_tokens: parsed.usage.prompt_tokens ?? 0,
                  completion_tokens: parsed.usage.completion_tokens ?? 0,
                  total_tokens: parsed.usage.total_tokens ?? 0,
                };
                finalChunk = parsed;
              }
            } catch (parseError) {
              if (parseError instanceof PlaygroundError) throw parseError;
            }
          }
        }

        const fallbackTo = headers.fallbackTo;
        setResult({
          content: text,
          meta: headerMeta
            ? {
                ...headerMeta,
                requested_model: model,
                served_model: headers.servedModel ?? lastModel,
                served_alias: fallbackTo ?? lastModel,
                routing: streamedRouting(headers, model),
                usage: usage
                  ? {
                      input_tokens: usage.prompt_tokens,
                      output_tokens: usage.completion_tokens,
                      total_tokens: usage.total_tokens,
                      cost_usd: headers.costUsd ?? 0,
                      cost_source:
                        headers.costSource ?? (headers.mode === "demo" ? "demo" : "unavailable_stream"),
                    }
                  : undefined,
              }
            : null,
          usage,
          raw: { streamed: true, chunks: chunkCount, final_chunk: finalChunk, headers },
          headers: Object.fromEntries(response.headers.entries()),
          latencyMs: Math.round(performance.now() - started),
        });
        setTurns((previous) => [...previous, { role: "assistant", content: text }]);
        setStreamingText("");
      } else {
        const data = (await response.json()) as {
          choices?: { message?: { content?: string } }[];
          usage?: PlaygroundResult["usage"];
          modelgate?: GatewayMeta;
          model?: string;
        };
        const content = data.choices?.[0]?.message?.content ?? "";
        setResult({
          content,
          meta: data.modelgate ?? headerMeta,
          usage: data.usage ?? null,
          raw: data,
          headers: Object.fromEntries(response.headers.entries()),
          latencyMs: Math.round(performance.now() - started),
        });
        setTurns((previous) => [...previous, { role: "assistant", content }]);
      }
    } catch (err) {
      if ((err as Error).name === "AbortError") return;
      if (err instanceof PlaygroundError) {
        setError({ message: err.message, code: err.code, requestId: err.requestId });
      } else {
        setError({ message: errorMessage(err) });
      }
    } finally {
      setRunning(false);
    }
  }

  function reset() {
    abortRef.current?.abort();
    setTurns([]);
    setResult(null);
    setStreamingText("");
    setError(null);
    setRunning(false);
    setSystem(SAMPLE_SYSTEM);
    setInput(SAMPLE_PROMPT);
  }

  function restoreSample() {
    setInput(SAMPLE_PROMPT);
    window.requestAnimationFrame(() => document.getElementById("playground-input")?.focus());
  }

  function tryFallback() {
    setModel("modelgate-sim-fail");
    setStream(false);
    setTurns([]);
    setInput("Trigger the simulated outage and show the backup path.");
  }

  const meta = result?.meta;
  const usage = result?.usage;
  const mode = settings.data?.mode ?? models.data?.mode ?? null;
  const displayedContent = running && stream ? streamingText : result?.content ?? "";
  const costValue =
    meta?.usage?.cost_usd ??
    (result?.raw as { modelgate?: GatewayMeta } | undefined)?.modelgate?.usage?.cost_usd ??
    0;
  const costPending = meta?.usage?.cost_source === "unavailable_stream";

  if (!admin.isAdmin) {
    return (
      <div>
        <PageHeader
          eyebrow={
            <>
              <ModeBadge mode={mode} />
              <Badge tone="neutral" dot>
                READ-ONLY VIEWER
              </Badge>
            </>
          }
          title="Playground"
          description="Sending test requests needs an administrator session."
        />
        <Card>
          <EmptyState
            title="Administrator access required"
            description="Sending test requests spends demo budget and calls the model service. Sign out from the sidebar, then sign in with the administrator password to use the playground."
            icon={<LockKeyhole className="h-6 w-6" />}
          />
        </Card>
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        eyebrow={
          <>
            <ModeBadge mode={mode} />
            <span className="font-mono text-[10px] tracking-wide text-faint">KEY STAYS ON THE SERVER · OPENAI-STYLE API</span>
          </>
        }
        title="Playground"
        description="Send a real request through the gateway. Your browser never sees the demo key or the Gemini key: the server adds the team key and sends the answer back."
        actions={
          <>
            <Button size="sm" onClick={reset}>
              <RotateCcw className="h-3.5 w-3.5" /> Reset
            </Button>
            <Button size="sm" variant="ghost" onClick={tryFallback}>
              <GitBranch className="h-3.5 w-3.5" /> Backup demo
            </Button>
          </>
        }
      />

      <DemoBanner settings={settings.data} />
      {models.error && !models.data ? (
        <div className="mb-4 rounded-lg border border-warn/20 bg-warn/[0.04] px-3.5 py-2.5 text-[11.5px] leading-relaxed text-muted">
          <span className="font-medium text-warn">Model list unavailable.</span> Showing the built-in model names.
          Request rates and budgets still apply on the server.
        </div>
      ) : null}

      <div className="grid items-start gap-4 xl:grid-cols-[380px_1fr]">
        <div className="space-y-4">
          <Card className="overflow-hidden">
            <CardHeader
              title="Request"
              subtitle="Model, reply settings and conversation"
              icon={<SquareTerminal className="h-4 w-4" />}
              action={<Badge tone="accent" dot>SANDBOX</Badge>}
            />
            <div className="space-y-3.5 px-4 py-4">
              <Field
                label="Model"
                htmlFor="playground-model"
                hint={selectedMeta?.description ?? "Model names are looked up on the server, never hardcoded in the browser."}
              >
                <Select
                  id="playground-model"
                  label="Model"
                  menuWidth={300}
                  value={model}
                  options={modelOptions}
                  onChange={setModel}
                  disabled={running}
                />
              </Field>

              {isSimulation ? (
                <div className="rounded-lg border border-warn/25 bg-warn/[0.05] px-2.5 py-2 text-[11px] leading-relaxed text-muted">
                  <span className="font-medium text-warn">Test model.</span> It points at a model that does not
                  exist, so the gateway switches to <code className="font-mono text-[10.5px]">modelgate-fast</code>.
                  {mode === "demo" ? " In demo mode this switch is simulated and labelled." : ""}
                </div>
              ) : null}

              <Field label="Instructions for the assistant" hint="Sent before the conversation. Stays in your browser.">
                <textarea
                  value={system}
                  onChange={(event) => setSystem(event.target.value)}
                  rows={3}
                  className="input resize-y text-[12px] leading-relaxed"
                  disabled={running}
                />
              </Field>

              <div className="grid grid-cols-2 gap-3">
                <Field label={`Creativity · ${temperature.toFixed(2)}`} htmlFor="playground-temperature">
                  <input
                    id="playground-temperature"
                    type="range"
                    min={0}
                    max={2}
                    step={0.05}
                    value={temperature}
                    onChange={(event) => setTemperature(Number(event.target.value))}
                    className="mt-2 w-full accent-[#5eead4]"
                    disabled={running}
                  />
                </Field>
                <Field label="Max reply tokens" htmlFor="playground-tokens">
                  <input
                    id="playground-tokens"
                    type="number"
                    min={1}
                    max={8192}
                    value={maxTokens}
                    onChange={(event) => setMaxTokens(Number(event.target.value))}
                    className="input font-mono text-[12px]"
                    disabled={running}
                  />
                </Field>
              </div>

              <div className="rounded-lg border border-line/70 bg-base/30 px-2.5 py-2">
                <Toggle checked={stream} onChange={setStream} label="Show the answer as it is written" id="stream-toggle" disabled={running} />
              </div>

              <Field label="User message" htmlFor="playground-input">
                <textarea
                  id="playground-input"
                  value={input}
                  onChange={(event) => setInput(event.target.value)}
                  onKeyDown={(event) => {
                    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                      event.preventDefault();
                      void send();
                    }
                  }}
                  rows={5}
                  placeholder="Ask the gateway something…  ⌘↵ to send"
                  className="input resize-y text-[12.5px] leading-relaxed"
                  disabled={running}
                />
              </Field>

              {turns.length > 0 ? (
                <div className="space-y-1.5">
                  <p className="label-mono">Conversation · {turns.length} messages</p>
                  <div className="max-h-36 space-y-1.5 overflow-y-auto rounded-lg border border-line/60 bg-base/30 p-2">
                    {turns.map((turn, index) => (
                      <div key={index} className="flex gap-2 text-[11px] leading-relaxed">
                        <span
                          className={
                            turn.role === "user"
                              ? "shrink-0 font-mono text-[9.5px] text-info"
                              : "shrink-0 font-mono text-[9.5px] text-accent"
                          }
                        >
                          {turn.role === "user" ? "USR" : "AST"}
                        </span>
                        <span className="line-clamp-3 text-muted">{turn.content}</span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}

              <Button
                variant="primary"
                className="w-full"
                onClick={() => void send()}
                disabled={running || !input.trim()}
              >
                {running ? (
                  <>
                    <span className="h-3 w-3 animate-spin rounded-full border-[1.5px] border-current border-t-transparent" />
                    {stream ? "Streaming…" : "Waiting for gateway…"}
                  </>
                ) : (
                  <>
                    <Send className="h-3.5 w-3.5" /> Send request
                  </>
                )}
              </Button>
              <p className="text-center font-mono text-[9.5px] tracking-wide text-faint">
                THE DEMO KEY NEVER LEAVES THE SERVER
              </p>
            </div>
          </Card>

          <Card className="overflow-hidden">
            <CardHeader
              title="Same request with curl"
              subtitle="Use your own team key from Teams & keys"
              icon={<Copy className="h-4 w-4" />}
              action={<CopyButton value={curl} />}
            />
            <pre className="max-h-[260px] overflow-auto px-4 py-3 font-mono text-[10.5px] leading-relaxed whitespace-pre text-muted">
              {curl}
            </pre>
          </Card>
        </div>

        <div className="space-y-4">
          <Card className="min-h-[380px] overflow-hidden">
            <CardHeader
              title="Response"
              subtitle={
                meta
                  ? `${meta.mode === "demo" ? "Labelled demo reply" : "Live provider reply"} · ${formatLatency(result?.latencyMs ?? 0)} round trip`
                  : "Authenticated, rate-limited, budget-checked and logged"
              }
              icon={<Sparkles className="h-4 w-4" />}
              action={
                result ? (
                  <div className="flex items-center gap-1.5">
                    <Badge tone={meta?.mode === "live" ? "accent" : "warn"}>
                      {meta?.mode === "live" ? "LIVE" : "DEMO"}
                    </Badge>
                    <Badge tone="neutral">{meta?.served_alias ?? model}</Badge>
                  </div>
                ) : null
              }
            />

            {error ? (
              <div className="m-4 rounded-lg border border-danger/25 bg-danger/[0.05] p-4">
                <p className="flex items-center gap-2 text-[12.5px] font-medium text-danger">
                  <CircleX className="h-4 w-4" /> Request rejected
                </p>
                <p className="mt-1.5 text-[12px] leading-relaxed text-muted">{error.message}</p>
                <div className="mt-3 flex flex-wrap gap-2 font-mono text-[10px] text-faint">
                  {error.code ? <Badge tone="danger">{error.code}</Badge> : null}
                  {error.requestId ? (
                    <span className="inline-flex items-center gap-1">
                      {error.requestId} <CopyButton value={error.requestId} />
                    </span>
                  ) : null}
                </div>
                <p className="mt-3 text-[11px] text-faint">
                  Try Reset, or lower the request rate. Rejections are still written to Gateway logs.
                </p>
              </div>
            ) : null}

            {!error && !result && !running ? (
              <EmptyState
                icon={<Play className="h-7 w-7" />}
                title="No request sent yet"
                description="Send the prompt on the left. You will see the labelled reply, usage, request ID, trace ID and routing timeline."
                action={
                  <Button size="sm" variant="ghost" onClick={restoreSample}>
                    <RotateCcw className="h-3 w-3" /> Restore the sample prompt
                  </Button>
                }
              />
            ) : null}

            {running && stream ? (
              <div className="px-4 py-4">
                <div className="mb-3 flex items-center gap-2 font-mono text-[10px] tracking-wide text-faint">
                  <span className="h-1.5 w-1.5 rounded-full bg-accent live-dot" />
                  RESPONDING LIVE
                </div>
                <pre className="min-h-[120px] font-sans text-[13px] leading-6 whitespace-pre-wrap text-fg">
                  {streamingText || "…"}
                  <span className="ml-0.5 inline-block h-3.5 w-[6px] animate-pulse bg-accent align-middle" />
                </pre>
              </div>
            ) : null}

            {result ? (
              <div>
                <pre className="max-h-[340px] overflow-y-auto px-4 py-4 font-sans text-[13px] leading-6 whitespace-pre-wrap text-fg">
                  {displayedContent || "The gateway returned an empty reply."}
                </pre>

                {meta?.fallback?.used ? (
                  <div className="mx-4 mb-4 rounded-lg border border-warn/25 bg-warn/[0.05] px-3 py-2.5">
                    <p className="flex items-center gap-1.5 font-mono text-[10px] tracking-wide text-warn">
                      <GitBranch className="h-3 w-3" /> BACKUP MODEL USED
                    </p>
                    <p className="mt-1 text-[11.5px] text-muted">
                      <code className="font-mono text-[11px]">{meta.requested_model ?? model}</code> →{" "}
                      <code className="font-mono text-[11px]">{meta.fallback.to ?? meta.served_alias}</code>
                      {meta.fallback.reason ? (
                        <span className="text-faint"> · reason: {meta.fallback.reason}</span>
                      ) : null}
                      {meta.mode === "demo" ? <span className="text-warn"> · simulated in demo mode</span> : null}
                    </p>
                  </div>
                ) : null}

                <div className="grid grid-cols-2 gap-2 border-t border-line/70 px-4 py-3 sm:grid-cols-4">
                  <Metric label="Wait time" value={formatLatency(result.latencyMs)} icon={<Zap className="h-3 w-3" />} />
                  <Metric
                    label="Tokens"
                    value={formatNumber((usage?.prompt_tokens ?? 0) + (usage?.completion_tokens ?? 0))}
                    icon={<Layers className="h-3 w-3" />}
                    hint={`${formatNumber(usage?.prompt_tokens ?? 0)} in / ${formatNumber(usage?.completion_tokens ?? 0)} out`}
                  />
                  <Metric
                    label="Est. cost"
                    value={costPending ? "—" : formatCurrency(costValue, 6)}
                    icon={<Coins className="h-3 w-3" />}
                    hint={
                      costPending
                        ? "logged when the reply ends"
                        : costSourceLabel(meta?.usage?.cost_source ?? "unavailable_stream")
                    }
                  />
                  <Metric
                    label="Provider"
                    value={meta?.mode === "demo" ? "Demo (local)" : providerLabel(meta?.provider)}
                    icon={<ShieldCheck className="h-3 w-3" />}
                    hint={
                      meta?.mode === "demo"
                        ? meta?.served_model
                          ? `would route to ${modelLabel(meta.served_model)}`
                          : "no provider call"
                        : modelLabel(meta?.served_model)
                    }
                  />
                </div>

                <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line/70 px-4 py-2.5">
                  {meta?.request_id ? (
                    <span className="flex items-center gap-1.5 font-mono text-[10px] text-faint">
                      REQ <span className="text-muted">{meta.request_id}</span>
                      <CopyButton value={meta.request_id} />
                    </span>
                  ) : null}
                  {meta?.trace_id ? (
                    <span className="flex items-center gap-1.5 font-mono text-[10px] text-faint">
                      TRACE ID <span className="text-muted">{meta.trace_id}</span>
                      <CopyButton value={meta.trace_id} />
                    </span>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => setShowRaw((value) => !value)}
                    className="focus-ring ml-auto font-mono text-[10px] text-faint hover:text-accent"
                  >
                    {showRaw ? "hide raw" : "raw data"}
                  </button>
                </div>

                {showRaw ? (
                  <pre className="max-h-[280px] overflow-auto border-t border-line/70 bg-base/60 px-4 py-3 font-mono text-[10.5px] leading-relaxed text-muted">
                    {JSON.stringify(result.raw, null, 2)}
                  </pre>
                ) : null}
              </div>
            ) : null}
          </Card>

          {meta?.routing?.length ? (
            <Card className="overflow-hidden">
              <CardHeader
                title="What happened"
                subtitle="Step by step for this one request"
                icon={<GitBranch className="h-4 w-4" />}
                action={
                  <Link href="/logs" className="font-mono text-[10px] text-faint hover:text-accent">
                    inspect log →
                  </Link>
                }
              />
              <div className="divide-y divide-line/60">
                {meta.routing.map((step, index) => (
                  <div key={`${step.stage}-${index}`} className="flex items-start gap-3 px-4 py-2.5">
                    <span
                      className={`mt-1 h-1.5 w-1.5 shrink-0 rounded-full ${
                        step.status === "error"
                          ? "bg-danger"
                          : step.status === "simulated" || step.status === "fallback"
                            ? "bg-warn"
                            : step.status === "skipped"
                              ? "bg-faint"
                              : "bg-accent"
                      }`}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-[12px] text-fg">{step.label}</p>
                        <span className="text-[9.5px] tracking-wide text-faint uppercase">
                          {stageLabel(step.stage)}
                        </span>
                      </div>
                      {step.detail ? <p className="mt-0.5 text-[11px] leading-relaxed text-faint">{step.detail}</p> : null}
                    </div>
                  </div>
                ))}
              </div>
              {meta.budget ? (
                <div className="border-t border-line/70 px-4 py-2.5 font-mono text-[10px] text-faint">
                  BUDGET · ${meta.budget.month_spend_usd.toFixed(4)} spent / ${meta.budget.monthly_budget_usd.toFixed(2)} ·
                  ${meta.budget.remaining_usd.toFixed(4)} remaining
                </div>
              ) : null}
            </Card>
          ) : null}

          <InfoNote tone={mode === "live" ? "neutral" : "warn"}>
            {mode === "live" ? (
              <>
                <span className="font-medium text-fg">Live mode.</span> Replies come from Google Gemini through
                the model service. Your browser never receives the Gemini key or a full team key. Demo replies,
                when you switch modes, are always labelled and never shown as real model output.
              </>
            ) : (
              <>
                <span className="font-medium text-warn">Demo mode.</span> Replies are written locally by this
                server and clearly marked <code className="font-mono text-[10.5px]">mode=demo</code>. They are not
                Gemini output. Add a Gemini key on the server to switch to live.
              </>
            )}
          </InfoNote>
        </div>
      </div>
    </div>
  );
}

class PlaygroundError extends Error {
  code?: string;
  requestId?: string;
  constructor(message: string, code?: string, requestId?: string) {
    super(message);
    this.name = "PlaygroundError";
    this.code = code;
    this.requestId = requestId;
  }
}

function Metric({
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
    <div>
      <p className="flex items-center gap-1 font-mono text-[9px] tracking-[0.12em] text-faint uppercase">
        {icon} {label}
      </p>
      <p className="mt-1 truncate font-mono text-[11.5px] text-fg">{value}</p>
      {hint ? <p className="mt-0.5 truncate font-mono text-[9px] text-faint">{hint}</p> : null}
    </div>
  );
}
