"""Application configuration.

All secrets are read from environment variables. Nothing in this module is
imported by the Next.js client. `GEMINI_API_KEY` never leaves the backend /
LiteLLM network boundary.
"""

from __future__ import annotations

from functools import lru_cache
from typing import Literal

from pydantic import Field, SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=(".env", "../.env"),
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

    # Runtime
    app_name: str = "ModelGate"
    environment: str = "development"
    log_level: str = "INFO"
    gateway_mode: Literal["auto", "live", "demo"] = "auto"
    api_host: str = "0.0.0.0"
    api_port: int = 8000
    cors_origins: str = "http://localhost:3000"

    # Data stores
    database_url: str = "postgresql+asyncpg://modelgate:modelgate@localhost:5432/modelgate"
    redis_url: str = "redis://localhost:6379/0"

    # LiteLLM proxy
    litellm_base_url: str = "http://localhost:4000"
    litellm_master_key: SecretStr = SecretStr("sk-litellm-master-change-me")
    litellm_timeout_seconds: float = 45.0

    # Provider
    gemini_api_key: SecretStr | None = None
    gemini_primary_deployment: str = "gemini/gemini-2.5-flash"
    gemini_fallback_deployment: str = "gemini/gemini-3.5-flash"
    gemini_pro_deployment: str = "gemini/gemini-3.1-pro-preview"

    # Admin
    admin_password: SecretStr = SecretStr("change-me-before-deploying")
    admin_jwt_secret: SecretStr = SecretStr("change-me-to-a-long-random-string")
    admin_token_ttl_minutes: int = 480

    # Demo tenant
    demo_team_key: SecretStr = SecretStr("sk-mg-demo-local-only-7f5c1c")
    demo_rpm_limit: int = 10
    demo_burst_limit: int = 5
    demo_daily_requests: int = 200
    demo_daily_tokens: int = 50_000
    demo_budget_usd: float = 1.0
    demo_max_output_tokens: int = 512
    demo_latency_ms: int = 120
    seed_demo_team: bool = True

    # Retention
    log_retention_days: int = 30

    # Observability
    metrics_enabled: bool = True
    otel_enabled: bool = True
    otel_service_name: str = "modelgate-api"
    otel_exporter_otlp_endpoint: str | None = None
    otel_traces_sampler_ratio: float = 1.0

    # Public links (non-secret)
    public_api_docs_url: str | None = None
    public_grafana_url: str | None = None

    # Tests override this to keep date math deterministic.
    now_override: str | None = Field(default=None, exclude=True)

    @field_validator("gemini_api_key", mode="before")
    @classmethod
    def empty_key_is_none(cls, value: object) -> object:
        if value is None:
            return None
        if isinstance(value, SecretStr):
            return value if value.get_secret_value().strip() else None
        if isinstance(value, str) and not value.strip():
            return None
        return value

    @field_validator("database_url", mode="before")
    @classmethod
    def normalize_database_url(cls, value: object) -> object:
        """Accept the URL forms managed platforms hand out.

        Railway, Render and Heroku expose ``postgres://`` or ``postgresql://``
        URLs. SQLAlchemy's async engine needs the ``+asyncpg`` driver prefix, so
        normalize here instead of asking operators to rewrite the value.
        """
        if not isinstance(value, str):
            return value
        if value.startswith("postgres://"):
            return "postgresql+asyncpg://" + value[len("postgres://") :]
        if value.startswith("postgresql://"):
            return "postgresql+asyncpg://" + value[len("postgresql://") :]
        return value

    @property
    def cors_origin_list(self) -> list[str]:
        return [origin.strip() for origin in self.cors_origins.split(",") if origin.strip()]

    @property
    def gemini_configured(self) -> bool:
        return self.gemini_api_key is not None and bool(
            self.gemini_api_key.get_secret_value().strip()
        )

    @property
    def effective_mode(self) -> Literal["live", "demo"]:
        if self.gateway_mode == "demo":
            return "demo"
        if self.gateway_mode == "live":
            return "live"
        return "live" if self.gemini_configured else "demo"

    @property
    def is_production(self) -> bool:
        return self.environment.lower() in {"production", "prod"}

    def validate_for_startup(self) -> list[str]:
        """Return human-readable configuration warnings (never secret values)."""
        warnings: list[str] = []
        if self.effective_mode == "live" and not self.gemini_configured:
            raise RuntimeError(
                "GATEWAY_MODE=live requires GEMINI_API_KEY. Set the key or use GATEWAY_MODE=demo."
            )
        if self.is_production:
            if self.admin_password.get_secret_value() == "change-me-before-deploying":
                warnings.append("ADMIN_PASSWORD is still the development default.")
            if self.admin_jwt_secret.get_secret_value() == "change-me-to-a-long-random-string":
                warnings.append("ADMIN_JWT_SECRET is still the development default.")
            if self.litellm_master_key.get_secret_value() == "sk-litellm-master-change-me":
                warnings.append("LITELLM_MASTER_KEY is still the development default.")
        if not self.database_url.startswith(("postgresql", "sqlite")):
            warnings.append("DATABASE_URL is not PostgreSQL; production should use PostgreSQL.")
        return warnings


@lru_cache
def get_cached_settings() -> Settings:
    return Settings()
