"""Model registry and pricing.

The registry mirrors the LiteLLM `config.yaml` aliases. It is deliberately
small: model aliases are configurable through environment variables and the
UI reads this registry, but LiteLLM remains the source of truth for routing.

Pricing is not invented. LiteLLM returns the provider cost in the
`x-litellm-response-cost` header; when that header is absent we fall back to
an explicitly configured local table (currently only for the primary Flash
model) and report `cost_source` so the UI can be honest about it.
"""

from __future__ import annotations

from dataclasses import dataclass, field

from .config import Settings


@dataclass(frozen=True)
class ModelSpec:
    alias: str
    deployment: str
    display_name: str
    description: str
    fallbacks: tuple[str, ...] = ()
    is_simulation: bool = False
    input_price_per_1m: float | None = None
    output_price_per_1m: float | None = None
    context_window: int | None = None
    tags: tuple[str, ...] = field(default_factory=tuple)

    @property
    def provider(self) -> str:
        # LiteLLM deployment identifiers are `provider/model`.
        return self.deployment.split("/", 1)[0] if "/" in self.deployment else "unknown"

    @property
    def model_name(self) -> str:
        return self.deployment.split("/", 1)[1] if "/" in self.deployment else self.deployment

    def estimate_cost(self, input_tokens: int, output_tokens: int) -> float | None:
        if self.input_price_per_1m is None or self.output_price_per_1m is None:
            return None
        return (
            input_tokens / 1_000_000 * self.input_price_per_1m
            + output_tokens / 1_000_000 * self.output_price_per_1m
        )


def build_model_registry(settings: Settings) -> dict[str, ModelSpec]:
    primary = ModelSpec(
        alias="modelgate-fast",
        deployment=settings.gemini_primary_deployment,
        display_name="Gemini Flash (primary)",
        description="Low-latency default route with an automatic secondary Gemini fallback.",
        fallbacks=("modelgate-fallback",),
        context_window=1_048_576,
        # Public list price for Gemini 2.5 Flash; only used if LiteLLM omits cost.
        input_price_per_1m=0.30,
        output_price_per_1m=2.50,
        tags=("default", "fast"),
    )
    fallback = ModelSpec(
        alias="modelgate-fallback",
        deployment=settings.gemini_fallback_deployment,
        display_name="Gemini Flash (fallback)",
        description="Stable secondary Gemini deployment used when the primary route fails.",
        context_window=1_048_576,
        tags=("fallback",),
    )
    pro = ModelSpec(
        alias="modelgate-pro",
        deployment=settings.gemini_pro_deployment,
        display_name="Gemini Pro",
        description="Higher-reasoning route with two fallback hops.",
        fallbacks=("modelgate-fast", "modelgate-fallback"),
        tags=("reasoning",),
    )
    simulated = ModelSpec(
        alias="modelgate-sim-fail",
        deployment="gemini/modelgate-simulated-outage",
        display_name="Simulated outage (safe demo alias)",
        description=(
            "A deliberately invalid model used to demonstrate automatic backup routing "
            "without touching provider quota controls. Not a real model."
        ),
        fallbacks=("modelgate-fast",),
        is_simulation=True,
        tags=("simulation",),
    )
    return {spec.alias: spec for spec in (primary, fallback, pro, simulated)}


def registry_to_public(registry: dict[str, ModelSpec], settings: Settings) -> list[dict]:
    return [
        {
            "alias": spec.alias,
            "display_name": spec.display_name,
            "description": spec.description,
            "provider": (
                provider := ("google" if spec.deployment.startswith("gemini/") else spec.provider)
            ),
            "provider_label": (
                "Google Gemini" if provider in {"google", "gemini"} else provider.title()
            ),
            "deployment": spec.deployment,
            "model_name": spec.model_name,
            "fallbacks": list(spec.fallbacks),
            "is_simulation": spec.is_simulation,
            "context_window": spec.context_window,
            "pricing": {
                "input_per_1m_usd": spec.input_price_per_1m,
                "output_per_1m_usd": spec.output_price_per_1m,
                "source": "litellm_cost_map" if spec.input_price_per_1m is None else "local_table",
            },
            "tags": list(spec.tags),
        }
        for spec in registry.values()
    ]
