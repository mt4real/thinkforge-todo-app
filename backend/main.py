from logging.handlers import RotatingFileHandler
import logging
import os
from pathlib import Path
import sys
import time
import uuid

from dotenv import load_dotenv
from fastapi import Depends, FastAPI, Request, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

# Load variables from .env into os.environ before importing app modules
ROOT_ENV = BACKEND_DIR.parent / ".env"
if ROOT_ENV.exists():
    load_dotenv(dotenv_path=ROOT_ENV)
else:
    load_dotenv()

from auth import get_current_user
from auth import router as auth_router
from security import logger, sanitize_log_data
from todos import router as todos_router

LOG_FORMAT = "%(asctime)s [%(levelname)s] %(name)s: %(message)s"
ALLOWED_HEADERS = ["Authorization", "Content-Type", "Accept", "X-Request-ID"]


def _parse_bool_env(name: str, default: bool = False) -> bool:
    raw = os.getenv(name)
    if raw is None:
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


# Configure application logging once at startup
log_level_name = os.getenv("LOG_LEVEL", "INFO").upper()
log_level = getattr(logging, log_level_name, logging.INFO)
skip_options_logs = _parse_bool_env("LOG_SKIP_OPTIONS", default=False)
formatter = logging.Formatter(LOG_FORMAT)

logging.basicConfig(
    level=log_level,
    format=LOG_FORMAT,
)

logger.setLevel(log_level)

if not any(
    isinstance(h, logging.StreamHandler) and not isinstance(h, logging.FileHandler)
    for h in logger.handlers
):
    stream_handler = logging.StreamHandler()
    stream_handler.setLevel(log_level)
    stream_handler.setFormatter(formatter)
    logger.addHandler(stream_handler)

# Only attach rotating file logging outside serverless environments
if not os.getenv("VERCEL") and not os.getenv("AWS_LAMBDA_FUNCTION_NAME"):
    log_dir = BACKEND_DIR / "logs"
    log_dir.mkdir(parents=True, exist_ok=True)
    log_file = (log_dir / "todo_api.log").resolve()

    if not any(
        isinstance(h, RotatingFileHandler)
        and Path(h.baseFilename).resolve() == log_file
        for h in logger.handlers
    ):
        file_handler = RotatingFileHandler(
            log_file,
            maxBytes=5 * 1024 * 1024,
            backupCount=5,
            encoding="utf-8",
        )
        file_handler.setLevel(log_level)
        file_handler.setFormatter(formatter)
        logger.addHandler(file_handler)

logger.propagate = False

# Read CORS_ORIGINS directly with no fallback argument and support comma-separated origins
origins_value = os.getenv("CORS_ORIGINS")
if not origins_value or not origins_value.strip():
    raise RuntimeError("Missing required environment variable: CORS_ORIGINS")

allowed_origins = [
    item.strip().rstrip("/")
    for item in origins_value.split(",")
    if item.strip().rstrip("/")
]

if not allowed_origins:
    raise RuntimeError("No valid origins found in CORS_ORIGINS")

# Create the main FastAPI web application
app = FastAPI(title="Todo API")

# Allow the React frontend in the browser to talk to this backend API safely
app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=ALLOWED_HEADERS,
)


@app.exception_handler(Exception)
async def unhandled_exception_handler(request: Request, exc: Exception) -> JSONResponse:
    request_id = getattr(request.state, "request_id", None) or str(uuid.uuid4())[:8]
    start_time = getattr(request.state, "start_time", None)
    duration_ms = round((time.perf_counter() - start_time) * 1000, 2) if start_time else None

    payload: dict[str, object] = {
        "request_id": request_id,
        "method": request.method,
        "path": request.url.path,
    }
    if duration_ms is not None:
        payload["duration_ms"] = duration_ms

    logger.exception("Unhandled server error: %s", sanitize_log_data(payload))
    return JSONResponse(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        content={"detail": "Internal server error"},
        headers={"X-Request-ID": request_id},
    )


# Log incoming requests and responses with sensitive headers redacted
@app.middleware("http")
async def log_http_requests(request: Request, call_next):
    incoming_id = request.headers.get("x-request-id", "").strip()
    request_id = incoming_id[:64] if incoming_id else str(uuid.uuid4())[:8]
    start_time = time.perf_counter()

    request.state.request_id = request_id
    request.state.start_time = start_time

    safe_headers = sanitize_log_data(dict(request.headers))
    logger.debug(
        "Incoming request: %s",
        sanitize_log_data({
            "request_id": request_id,
            "method": request.method,
            "path": request.url.path,
            "headers": safe_headers,
        }),
    )

    response = await call_next(request)
    duration_ms = round((time.perf_counter() - start_time) * 1000, 2)
    response.headers["X-Request-ID"] = request_id

    if not (skip_options_logs and request.method == "OPTIONS"):
        logger.info(
            "Completed request: %s",
            sanitize_log_data({
                "request_id": request_id,
                "method": request.method,
                "path": request.url.path,
                "status_code": response.status_code,
                "duration_ms": duration_ms,
            }),
        )

    return response


# Register signup, login, and logout routes under /api
app.include_router(auth_router, prefix="/api")

# Register to-do list and item routes under /api, requiring a valid login token
app.include_router(
    todos_router,
    prefix="/api",
    dependencies=[Depends(get_current_user)],
)


# Simple endpoint to check if the server is running
@app.get("/api/health")
def health_check() -> dict[str, str]:
    return {"status": "ok"}