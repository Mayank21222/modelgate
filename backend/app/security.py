"""API-key generation, admin sessions, and secret redaction."""

from __future__ import annotations

import hashlib
import re
import secrets
from datetime import UTC, datetime, timedelta

import jwt

from .config import Settings

KEY_PREFIX = "sk-mg-"
JWT_ALGORITHM = "HS256"
JWT_ISSUER = "modelgate"


def generate_api_key() -> tuple[str, str, str]:
    """Return (raw_key, display_prefix, sha256_hash).

    Raw gateway keys are 256-bit random values. They are shown once at creation
    and only the hash is persisted. A fast unsalted SHA-256 is appropriate here
    because the input has full entropy (unlike a user password).
    """
    raw = f"{KEY_PREFIX}{secrets.token_urlsafe(32)}"
    return raw, raw[:14], hash_api_key(raw)


def hash_api_key(raw: str) -> str:
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def constant_time_equals(left: str, right: str) -> bool:
    return secrets.compare_digest(left.encode("utf-8"), right.encode("utf-8"))


def create_admin_token(
    settings: Settings,
    subject: str = "admin",
    scope: str | None = None,
) -> tuple[str, datetime]:
    """Issue a short-lived dashboard token for the admin or viewer role."""
    role = scope or ("admin" if subject == "admin" else subject)
    now = datetime.now(UTC)
    expires = now + timedelta(minutes=settings.admin_token_ttl_minutes)
    payload = {
        "sub": subject,
        "scope": role,
        "iss": JWT_ISSUER,
        "iat": int(now.timestamp()),
        "exp": int(expires.timestamp()),
        "jti": secrets.token_hex(8),
    }
    token = jwt.encode(
        payload, settings.admin_jwt_secret.get_secret_value(), algorithm=JWT_ALGORITHM
    )
    return token, expires


def decode_admin_token(token: str, settings: Settings) -> dict:
    return jwt.decode(
        token,
        settings.admin_jwt_secret.get_secret_value(),
        algorithms=[JWT_ALGORITHM],
        issuer=JWT_ISSUER,
        options={"require": ["exp", "sub", "iss", "scope"]},
    )


_SECRET_PATTERNS = [
    re.compile(r"sk-[A-Za-z0-9_\-]{8,}"),
    re.compile(r"AIza[0-9A-Za-z_\-]{20,}"),
    re.compile(r"Bearer\s+[A-Za-z0-9_\-.]+", re.IGNORECASE),
]


def redact_secrets(text: str | None, limit: int = 500) -> str | None:
    if not text:
        return None
    redacted = text
    for pattern in _SECRET_PATTERNS:
        redacted = pattern.sub("[redacted]", redacted)
    redacted = redacted.replace("\n", " ").strip()
    return redacted[:limit]
