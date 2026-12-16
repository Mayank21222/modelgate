from __future__ import annotations

from datetime import UTC, datetime
from typing import Literal

from pydantic import AliasChoices, BaseModel, ConfigDict, Field, field_validator


def iso_utc(value: datetime | None) -> str | None:
    if value is None:
        return None
    if value.tzinfo is None:
        return value.isoformat(timespec="seconds") + "Z"
    return value.astimezone(UTC).isoformat(timespec="seconds").replace("+00:00", "Z")


class ChatMessage(BaseModel):
    model_config = ConfigDict(extra="ignore")

    role: Literal["system", "user", "assistant"]
    content: str = Field(min_length=1, max_length=32_000)


class ChatCompletionRequest(BaseModel):
    """A deliberately narrow OpenAI-compatible request surface.

    Unknown fields are ignored. Parameters such as api_key, api_base,
    mock_response and extra_headers are never forwarded, so a caller cannot
    redirect the gateway or override provider credentials.
    """

    model_config = ConfigDict(extra="ignore")

    model: str = Field(min_length=1, max_length=100)
    messages: list[ChatMessage] = Field(min_length=1, max_length=50)
    temperature: float | None = Field(default=None, ge=0.0, le=2.0)
    top_p: float | None = Field(default=None, ge=0.0, le=1.0)
    max_tokens: int | None = Field(
        default=None,
        ge=1,
        le=8192,
        validation_alias=AliasChoices("max_tokens", "max_completion_tokens"),
    )
    stop: str | list[str] | None = None
    stream: bool = False

    @field_validator("messages")
    @classmethod
    def limit_total_size(cls, messages: list[ChatMessage]) -> list[ChatMessage]:
        total = sum(len(message.content) for message in messages)
        if total > 60_000:
            raise ValueError("Total message content exceeds 60,000 characters")
        return messages


class AdminLoginRequest(BaseModel):
    password: str = Field(min_length=1, max_length=300)


class TeamCreateRequest(BaseModel):
    name: str = Field(min_length=2, max_length=80)
    slug: str = Field(min_length=2, max_length=64, pattern=r"^[a-z0-9][a-z0-9-]*$")
    description: str | None = Field(default=None, max_length=300)
    monthly_budget_usd: float = Field(default=5.0, ge=0, le=100_000)
    rpm_limit: int = Field(default=60, ge=1, le=10_000)
    burst_limit: int = Field(default=10, ge=1, le=10_000)
    daily_request_limit: int | None = Field(default=None, ge=1, le=1_000_000)
    daily_token_limit: int | None = Field(default=None, ge=1, le=1_000_000_000)
    max_output_tokens: int | None = Field(default=None, ge=1, le=8192)
    allowed_models: list[str] | None = None
    is_demo: bool = False


class TeamUpdateRequest(BaseModel):
    name: str | None = Field(default=None, min_length=2, max_length=80)
    description: str | None = Field(default=None, max_length=300)
    monthly_budget_usd: float | None = Field(default=None, ge=0, le=100_000)
    rpm_limit: int | None = Field(default=None, ge=1, le=10_000)
    burst_limit: int | None = Field(default=None, ge=1, le=10_000)
    daily_request_limit: int | None = Field(default=None, ge=1, le=1_000_000)
    daily_token_limit: int | None = Field(default=None, ge=1, le=1_000_000_000)
    max_output_tokens: int | None = Field(default=None, ge=1, le=8192)
    allowed_models: list[str] | None = None
    active: bool | None = None


class ApiKeyCreateRequest(BaseModel):
    name: str = Field(default="Default key", min_length=1, max_length=80)


class LogsQuery(BaseModel):
    limit: int = Field(default=50, ge=1, le=200)
    offset: int = Field(default=0, ge=0)


class Pagination(BaseModel):
    limit: int
    offset: int
    total: int
