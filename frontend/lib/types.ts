export type Mode = "demo" | "live";

export interface PublicSettings {
  app_name: string;
  mode: Mode;
  gemini_configured: boolean;
  demo: {
    active: boolean;
    notice: string;
    rpm_limit: number;
    burst_limit: number;
    daily_requests: number;
    daily_tokens: number;
    max_output_tokens: number;
  };
  admin: { protected: boolean; login_endpoint: string; note: string };
  retention_days: number;
  privacy: {
    stores_prompts: boolean;
    stores_completions: boolean;
    stored_fields: string[];
  };
  cost_methodology: string;
  links: { api_docs: string | null; grafana: string | null };
  time: string;
}

export interface Health {
  status: "ok" | "degraded";
  service: string;
  environment: string;
  mode: Mode;
  timestamp: string;
  checks: {
    database: { status: string };
    redis: { status: string };
    litellm: { status: string; status_code: number | null; reachable: boolean };
    gemini: { status: "configured" | "not_configured" };
  };
  observability: { metrics: string | null; traces: string | null };
}

export interface Totals {
  requests: number;
  successful: number;
  errors: number;
  error_rate: number;
  input_tokens: number;
  output_tokens: number;
  tokens: number;
  cost_usd: number;
  avg_latency_ms: number;
  p95_latency_ms: number;
  fallbacks: number;
}

export interface RoutingStatus {
  alias: string;
  status: "healthy" | "watch" | "degraded" | "unknown" | "simulation";
  requests_24h: number;
  errors_24h: number;
  fallbacks_24h: number;
  last_error: { category: string | null; message: string | null; at: string } | null;
}

export interface LogEntry {
  request_id: string;
  trace_id: string | null;
  team: { id: string; name: string; slug: string };
  requested_model: string;
  served_model: string | null;
  provider: string | null;
  input_tokens: number;
  output_tokens: number;
  latency_ms: number;
  cost_usd: number;
  cost_source: string | null;
  status: "success" | "error";
  http_status: number;
  error_category: string | null;
  error_message: string | null;
  fallback_used: boolean;
  fallback_from: string | null;
  fallback_to: string | null;
  stream: boolean;
  mode: Mode;
  client: string | null;
  created_at: string;
}

export interface Overview {
  generated_at: string;
  window: string;
  totals: Totals;
  previous: Totals;
  active_teams: number;
  configured_models: number;
  routing: RoutingStatus[];
  recent: LogEntry[];
  mode: Mode;
  retention_days: number;
}

export interface TimeseriesPoint {
  timestamp: string;
  requests: number;
  errors: number;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number;
  avg_latency_ms: number;
  p95_latency_ms: number;
  fallbacks: number;
}

export interface TimeseriesResponse {
  range: string;
  summary: Totals;
  series: TimeseriesPoint[];
}

export interface TeamBreakdown {
  team_id: string;
  team_name: string;
  team_slug: string;
  requests: number;
  tokens: number;
  cost_usd: number;
  errors: number;
}

export interface ModelBreakdown {
  model: string;
  requests: number;
  tokens: number;
  cost_usd: number;
  errors: number;
  fallbacks: number;
}

export interface ProviderBreakdown {
  provider: string;
  requests: number;
  tokens: number;
  cost_usd: number;
}

export interface BreakdownResponse {
  range: string;
  summary: Totals;
  by_team: TeamBreakdown[];
  by_model: ModelBreakdown[];
  by_provider: ProviderBreakdown[];
  by_error: { category: string; count: number }[];
}

export interface Budget {
  monthly_budget_usd: number;
  month_spend_usd: number;
  remaining_usd: number;
  utilization: number;
  status: "ok" | "warning" | "exceeded";
}

export interface TeamKey {
  id: string;
  name: string;
  prefix: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

export interface Team {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  is_demo: boolean;
  active: boolean;
  created_at: string;
  limits: {
    rpm: number;
    burst: number;
    daily_request_limit: number | null;
    daily_token_limit: number | null;
    max_output_tokens: number | null;
    allowed_models: string[];
  };
  budget: Budget;
  usage: {
    month_requests: number;
    month_tokens: number;
    today_requests: number;
    today_tokens: number;
  };
  keys: TeamKey[];
}

export interface ModelInfo {
  alias: string;
  display_name: string;
  description: string;
  provider: string;
  provider_label: string;
  deployment: string;
  model_name: string;
  fallbacks: string[];
  is_simulation: boolean;
  context_window: number | null;
  pricing: { input_per_1m_usd: number | null; output_per_1m_usd: number | null; source: string };
  tags: string[];
}

export interface ModelsResponse {
  mode: Mode;
  gemini_configured: boolean;
  litellm: { reachable: boolean; status_code: number | null };
  models: ModelInfo[];
  routing_status: RoutingStatus[];
  routing_note: string;
  simulation: { model_alias: string; description: string };
  retry_policy: {
    num_retries: number;
    timeout_seconds: number;
    cooldown_seconds: number;
    allowed_fails: number;
    source: string;
  };
}

export interface LogsResponse {
  range: string;
  data: LogEntry[];
  pagination: { limit: number; offset: number; total: number };
  retention_days: number;
  note: string;
}

export interface GatewayMeta {
  request_id: string;
  trace_id: string | null;
  mode: Mode;
  demo: boolean;
  notice?: string;
  team: { id: string; name: string; slug: string };
  requested_model: string;
  served_model: string;
  served_alias: string | null;
  provider: string;
  fallback: {
    used: boolean;
    from: string | null;
    to: string | null;
    reason: string | null;
    attempts?: number;
  };
  usage?: {
    input_tokens: number;
    output_tokens: number;
    total_tokens: number;
    cost_usd: number;
    cost_source: string;
  };
  latency_ms?: number;
  routing: {
    stage: string;
    label: string;
    status: string;
    detail?: string;
  }[];
  budget: Budget | null;
}

export interface ChatResponse {
  id: string;
  object: string;
  created: number;
  model: string;
  choices: {
    index: number;
    message: { role: string; content: string };
    finish_reason: string;
  }[];
  usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
  modelgate: GatewayMeta;
}

export interface PlaygroundResult {
  content: string;
  meta: Partial<GatewayMeta> | null;
  usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number } | null;
  raw: unknown;
  headers: Record<string, string>;
  latencyMs: number;
}
