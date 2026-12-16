import type { BadgeTone } from "@/components/ui";

export function routingTone(status: string): BadgeTone {
  switch (status) {
    case "healthy":
      return "accent";
    case "watch":
      return "warn";
    case "degraded":
      return "danger";
    case "simulation":
      return "violet";
    default:
      return "neutral";
  }
}

export function routingLabel(status: string): string {
  switch (status) {
    case "healthy":
      return "HEALTHY";
    case "watch":
      return "WATCH";
    case "degraded":
      return "NEEDS ATTENTION";
    case "simulation":
      return "TEST";
    default:
      return "NO TRAFFIC";
  }
}

export function budgetTone(status: string): BadgeTone {
  if (status === "exceeded") return "danger";
  if (status === "warning") return "warn";
  return "accent";
}

export function statusTone(status: string): BadgeTone {
  return status === "success" ? "accent" : "danger";
}

export function providerLabel(provider: string | null | undefined): string {
  if (!provider) return "—";
  if (provider === "google" || provider === "gemini") return "Google";
  if (provider === "demo") return "Demo";
  return provider;
}

/** Plain-language names for the normalized error categories in request records. */
export function errorLabel(category: string | null | undefined): string {
  if (!category) return "Error";
  const labels: Record<string, string> = {
    authentication_error: "Invalid key",
    rate_limit: "Too many requests",
    provider_rate_limited: "Provider is busy",
    daily_request_limit: "Daily request cap reached",
    daily_token_limit: "Daily token cap reached",
    budget_exceeded: "Budget reached",
    invalid_request: "Invalid request",
    model_not_found: "Unknown model",
    model_forbidden: "Model not allowed",
    timeout: "Timed out",
    provider_error: "Provider error",
    provider_unavailable: "Provider unavailable",
    upstream_unavailable: "Model service unreachable",
    invalid_upstream_response: "Bad reply from model service",
    provider_auth: "Provider key rejected",
    forbidden: "Not allowed",
  };
  if (labels[category]) return labels[category];
  return category.replace(/_/g, " ").replace(/^\w/, (letter) => letter.toUpperCase());
}

/** Explain where a cost figure came from without exposing internal codes. */
export function costSourceLabel(source: string | null | undefined): string {
  switch (source) {
    case "litellm":
      return "reported by the provider";
    case "local_table":
      return "our price list";
    case "demo":
      return "demo reply · $0";
    case "none":
    case null:
    case undefined:
      return "source unknown";
    case "unavailable_stream":
      return "not available for streamed replies";
    default:
      return source.replace(/_/g, " ");
  }
}

/** Friendly name for a request-history step (used in the playground timeline). */
export function stageLabel(stage: string): string {
  const labels: Record<string, string> = {
    authenticate: "Access",
    rate_limit: "Rate limit",
    budget: "Budget",
    quota: "Daily cap",
    litellm: "Model service",
    provider: "Model provider",
    demo: "Demo reply",
    gateway: "Gateway",
  };
  return labels[stage] ?? stage.replace(/_/g, " ");
}

/** Show a model name without LiteLLM's provider prefix. */
export function modelLabel(model: string | null | undefined): string {
  if (!model) return "—";
  return model.replace(/^gemini\//, "");
}
