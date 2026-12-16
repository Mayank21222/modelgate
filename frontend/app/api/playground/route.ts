import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const API_URL = (
  process.env.MODELGATE_API_URL ||
  process.env.NEXT_PUBLIC_API_URL ||
  "http://localhost:8000"
).replace(/\/$/, "");

// The demo gateway key is server-side only. There is no hardcoded fallback.
const DEMO_KEY = process.env.MODELGATE_DEMO_KEY || "";

const ALLOWED_MODELS = new Set([
  "modelgate-fast",
  "modelgate-fallback",
  "modelgate-pro",
  "modelgate-sim-fail",
]);

// Defense in depth for the shared demo key: one visitor cannot drain the whole
// demo budget in a burst. This is in addition to the dashboard admin session.
const VISITOR_LIMIT = 10;
const VISITOR_WINDOW_MS = 60_000;
const visitorBuckets = new Map<string, { count: number; resetAt: number }>();

function visitorKey(request: Request): string {
  const cf = request.headers.get("cf-connecting-ip")?.trim();
  if (cf) return cf;
  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const parts = forwarded.split(",").map((part) => part.trim()).filter(Boolean);
    if (parts.length) return parts[parts.length - 1];
  }
  return "unknown";
}

function checkVisitorLimit(request: Request): { allowed: boolean; retryAfter: number } {
  const now = Date.now();
  if (visitorBuckets.size > 2000) {
    for (const [key, bucket] of visitorBuckets) {
      if (bucket.resetAt <= now) visitorBuckets.delete(key);
    }
  }
  const key = visitorKey(request);
  const current = visitorBuckets.get(key);
  if (!current || current.resetAt <= now) {
    visitorBuckets.set(key, { count: 1, resetAt: now + VISITOR_WINDOW_MS });
    return { allowed: true, retryAfter: 0 };
  }
  current.count += 1;
  if (current.count > VISITOR_LIMIT) {
    return { allowed: false, retryAfter: Math.max(1, Math.ceil((current.resetAt - now) / 1000)) };
  }
  return { allowed: true, retryAfter: 0 };
}

const FORWARD_HEADERS = [
  "x-modelgate-request-id",
  "x-modelgate-mode",
  "x-modelgate-model",
  "x-modelgate-served-model",
  "x-modelgate-provider",
  "x-modelgate-fallback",
  "x-modelgate-fallback-to",
  "x-modelgate-team",
  "x-modelgate-cost-usd",
  "x-modelgate-cost-source",
  "x-modelgate-input-tokens",
  "x-modelgate-output-tokens",
  "x-modelgate-trace-id",
  "x-trace-id",
  "x-request-id",
  "x-ratelimit-limit",
  "x-ratelimit-remaining",
  "x-ratelimit-reset",
  "x-ratelimit-policy",
  "retry-after",
];

function metaHeaders(source: Headers): Headers {
  const headers = new Headers();
  for (const name of FORWARD_HEADERS) {
    const value = source.get(name);
    if (value) headers.set(name, value);
  }
  return headers;
}

function errorResponse(status: number, message: string, code: string, headers?: HeadersInit) {
  return NextResponse.json(
    { error: { message, type: "gateway_error", code }, request_id: null },
    { status, headers },
  );
}

async function sessionRole(request: Request): Promise<"admin" | "viewer" | null> {
  const authorization = request.headers.get("authorization") || "";
  if (!authorization.startsWith("Bearer ")) return null;
  if (!authorization.slice(7).trim()) return null;
  try {
    const response = await fetch(`${API_URL}/api/admin/session`, {
      headers: { Authorization: authorization },
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return null;
    const session = (await response.json()) as { scope?: string };
    if (session.scope === "admin" || session.scope === "viewer") return session.scope;
    return null;
  } catch {
    return null;
  }
}

export async function POST(request: Request) {
  if (!DEMO_KEY) {
    return errorResponse(
      503,
      "The playground demo key is not configured. Set MODELGATE_DEMO_KEY on the frontend server.",
      "playground_not_configured",
    );
  }

  const role = await sessionRole(request);
  if (!role) {
    return errorResponse(
      401,
      "Administrator sign-in required for the playground.",
      "admin_session_required",
      { "WWW-Authenticate": "Bearer" },
    );
  }
  if (role !== "admin") {
    return errorResponse(
      403,
      "Administrator role required for the playground. Read-only viewer sessions cannot send requests.",
      "admin_role_required",
    );
  }

  const limit = checkVisitorLimit(request);
  if (!limit.allowed) {
    return errorResponse(
      429,
      "Too many playground requests from this visitor. Try again shortly.",
      "visitor_rate_limit",
      { "Retry-After": String(limit.retryAfter) },
    );
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return errorResponse(400, "Request body must be valid JSON.", "invalid_json");
  }

  const model = typeof body.model === "string" ? body.model : "";
  if (!ALLOWED_MODELS.has(model)) {
    return errorResponse(400, "Unknown playground model.", "model_not_found");
  }

  const rawMessages = Array.isArray(body.messages) ? body.messages : [];
  const messages = rawMessages
    .filter(
      (message): message is { role: string; content: string } =>
        typeof message === "object" &&
        message !== null &&
        typeof (message as { role?: unknown }).role === "string" &&
        typeof (message as { content?: unknown }).content === "string",
    )
    .slice(-20)
    .map((message) => ({
      role: message.role,
      content: message.content.slice(0, 32_000),
    }));

  if (!messages.length) {
    return errorResponse(400, "At least one message is required.", "invalid_request");
  }

  const stream = body.stream === true;
  const payload: Record<string, unknown> = { model, messages, stream };
  if (typeof body.temperature === "number") {
    payload.temperature = Math.min(2, Math.max(0, body.temperature));
  }
  if (typeof body.max_tokens === "number") {
    payload.max_tokens = Math.min(8192, Math.max(1, Math.round(body.max_tokens)));
  }

  let upstream: Response;
  try {
    upstream = await fetch(`${API_URL}/v1/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${DEMO_KEY}`,
        "Content-Type": "application/json",
        "X-ModelGate-Client": "dashboard-playground",
      },
      body: JSON.stringify(payload),
      cache: "no-store",
      signal: AbortSignal.timeout(90_000),
    });
  } catch {
    return errorResponse(
      502,
      `The ModelGate API is unreachable at ${API_URL}. Start the backend and retry.`,
      "api_unreachable",
    );
  }

  const headers = metaHeaders(upstream.headers);

  if (stream && upstream.ok) {
    headers.set("Content-Type", "text/event-stream; charset=utf-8");
    headers.set("Cache-Control", "no-cache, no-transform");
    headers.set("Connection", "keep-alive");
    headers.set("X-Accel-Buffering", "no");
    return new Response(upstream.body, { status: 200, headers });
  }

  const text = await upstream.text();
  headers.set("Content-Type", upstream.headers.get("content-type") || "application/json");
  headers.set("Cache-Control", "no-store");
  return new Response(text, { status: upstream.status, headers });
}
