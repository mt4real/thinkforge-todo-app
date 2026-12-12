from datetime import datetime, timedelta, timezone
import logging
import os
import re
import threading
import time
import uuid
from typing import Any
from dotenv import load_dotenv
import jwt
from pwdlib import PasswordHash

# Load environment variables from a .env file if present
load_dotenv()

# Secret key used to sign and verify JWT tokens (read from environment)
JWT_SECRET = os.environ.get("JWT_SECRET", "").strip()
if not JWT_SECRET:
    raise RuntimeError("JWT_SECRET must be set in the environment or .env file.")

# Signing algorithm used for JWT tokens
ALGORITHM = "HS256"

# Short access token lifetime (15 minutes by default) to limit exposure after logout
ACCESS_TOKEN_EXPIRE_MINUTES = int(os.getenv("ACCESS_TOKEN_EXPIRE_MINUTES", "15"))

# Password hasher configured with recommended secure defaults
password_hash = PasswordHash.recommended()

# Keys whose values must be masked before logging (normalized to lowercase underscores)
REDACTED_KEYS = {
    "authorization",
    "cookie",
    "set_cookie",
    "password",
    "password_hash",
    "token",
    "access_token",
    "accesstoken",
    "refresh_token",
    "refreshtoken",
    "jwt_secret",
    "secret",
    "api_key",
    "apikey",
    "database_url",
    "email",
    "user_email",
}

# Inline patterns scrubbed from string values before logging
_BEARER_RE = re.compile(r"(?i)\bbearer\s+[a-z0-9\-._~+/]+=*")
_JWT_RE = re.compile(r"\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\b")
_DB_URL_RE = re.compile(r"(?i)\b([a-z][a-z0-9+.-]*://[^:\s/@]+:)([^@\s/]+)(@)")

# Thread-safe in-memory revocation store mapping revoked jti -> expiration epoch seconds.
# Note: Process-local (resets on restart/multiple workers).
_revoked_jtis: dict[str, float] = {}
_revocation_lock = threading.Lock()


def _normalize_key(key: Any) -> str:
    return str(key).strip().lower().replace("-", "_").replace(" ", "_")


def _purge_expired_locked(now_ts: float) -> None:
    expired_jtis = [jti for jti, exp_ts in _revoked_jtis.items() if exp_ts <= now_ts]
    for jti in expired_jtis:
        del _revoked_jtis[jti]


def _sanitize_string(value: str) -> str:
    cleaned = _BEARER_RE.sub("Bearer [REDACTED]", value)
    cleaned = _JWT_RE.sub("[REDACTED_JWT]", cleaned)
    cleaned = _DB_URL_RE.sub(r"\1[REDACTED]\3", cleaned)
    return cleaned


# Recursively redact sensitive keys and scrub inline tokens/credentials in strings
def sanitize_log_data(data: Any) -> Any:
    if isinstance(data, dict):
        sanitized: dict[Any, Any] = {}
        for key, value in data.items():
            if _normalize_key(key) in REDACTED_KEYS:
                sanitized[key] = "[REDACTED]"
            else:
                sanitized[key] = sanitize_log_data(value)
        return sanitized
    if isinstance(data, list):
        return [sanitize_log_data(item) for item in data]
    if isinstance(data, tuple):
        return tuple(sanitize_log_data(item) for item in data)
    if isinstance(data, str):
        return _sanitize_string(data)
    return data


def configure_logging(level_name: str | None = None) -> logging.Logger:
    app_logger = logging.getLogger("todo_api")
    log_level = getattr(
        logging,
        (level_name or os.getenv("LOG_LEVEL", "INFO")).upper(),
        logging.INFO,
    )
    app_logger.setLevel(log_level)
    app_logger.propagate = False

    if not app_logger.handlers:
        handler = logging.StreamHandler()
        handler.setFormatter(
            logging.Formatter("%(asctime)s %(levelname)s [%(name)s] %(message)s")
        )
        app_logger.addHandler(handler)

    return app_logger


# Application logger configured with explicit formatting and no duplicate propagation
logger = configure_logging()


# Turn a plain-text password into a secure salted hash before saving to the database
def hash_password(plain_password: str) -> str:
    return password_hash.hash(plain_password)


# Check a plain-text password against the stored password hash during login
def verify_password(plain_password: str, hashed_password: str) -> bool:
    return password_hash.verify(plain_password, hashed_password)


# Create a short-lived signed JWT access token with non-PII claims
def create_access_token(user_id: int) -> str:
    now = datetime.now(timezone.utc)
    expire = now + timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES)
    payload = {
        "sub": str(user_id),  # Subject identifier (user ID as string)
        "jti": str(uuid.uuid4()),  # Unique token ID for revocation support
        "iat": now,  # Issued-at timestamp in UTC
        "exp": expire,  # Expiration timestamp in UTC
    }
    return jwt.encode(payload, JWT_SECRET, algorithm=ALGORITHM)


# Revoke directly from already-decoded JWT claims to avoid a second jwt.decode call on logout
def revoke_claims(payload: dict[str, Any]) -> None:
    jti = payload.get("jti")
    exp = payload.get("exp")
    if not jti or exp is None:
        return

    exp_ts = float(exp.timestamp()) if isinstance(exp, datetime) else float(exp)
    now_ts = time.time()
    if exp_ts <= now_ts:
        return

    with _revocation_lock:
        _purge_expired_locked(now_ts)
        _revoked_jtis[str(jti)] = exp_ts


# Mark a token's jti as revoked until its natural expiration time (for standalone string calls)
def revoke_token(token: str) -> None:
    payload = jwt.decode(token, JWT_SECRET, algorithms=[ALGORITHM])
    revoke_claims(payload)


# Return True if the given jti is currently on the revocation list
def is_token_revoked(jti: str | None) -> bool:
    if not jti:
        return False

    now_ts = time.time()
    with _revocation_lock:
        _purge_expired_locked(now_ts)
        exp_ts = _revoked_jtis.get(jti)
        return exp_ts is not None and exp_ts > now_ts


# Decode and verify a JWT token; raises PyJWTError if invalid, expired, or revoked
def decode_access_token(token: str) -> dict:
    payload = jwt.decode(token, JWT_SECRET, algorithms=[ALGORITHM])
    if is_token_revoked(payload.get("jti")):
        raise jwt.InvalidTokenError("Token has been revoked")
    return payload