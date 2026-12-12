from logging.handlers import RotatingFileHandler
import logging
import os
from pathlib import Path
import sys

from dotenv import load_dotenv
from fastapi import Depends, FastAPI, HTTPException, Request, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import create_engine, select
from sqlalchemy.engine import make_url
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.pool import NullPool

BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

# Load .env if present (repo root first, then backend/default)
PARENT_ENV = BACKEND_DIR.parent / ".env"
if PARENT_ENV.exists():
    load_dotenv(dotenv_path=PARENT_ENV)
else:
    load_dotenv()

from auth import get_current_user
from auth import router as auth_router
from security import logger, sanitize_log_data
from todos import router as todos_router

# Configure logging safely for both local development and Vercel serverless
log_level_name = os.getenv("LOG_LEVEL", "INFO").upper()
log_level = getattr(logging, log_level_name, logging.INFO)
formatter = logging.Formatter("%(asctime)s [%(levelname)s] %(name)s: %(message)s")

logging.basicConfig(
    level=log_level,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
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

raw_url = os.getenv("DATABASE_URL", "").strip()
if not raw_url:
    raise RuntimeError("DATABASE_URL is not set in environment or .env")

DATABASE_URL = (
    raw_url.replace("postgres://", "postgresql://", 1)
    if raw_url.startswith("postgres://")
    else raw_url
)

parsed_url = make_url(DATABASE_URL)
connect_args: dict[str, object] = {}
host = (parsed_url.host or "").lower()
if "sslmode" not in parsed_url.query and host not in {"", "localhost", "127.0.0.1"}:
    connect_args["sslmode"] = "require"

engine = create_engine(
    DATABASE_URL,
    poolclass=NullPool,
    connect_args=connect_args,
)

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

app = FastAPI(title="Todo API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "Accept"],
)


@app.exception_handler(Exception)
async def unhandled_exception_handler(request: Request, exc: Exception) -> JSONResponse:
    logger.exception(
        "Unhandled server error on %s",
        sanitize_log_data({"method": request.method, "path": request.url.path}),
    )
    return JSONResponse(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        content={"detail": "Internal server error"},
    )


@app.middleware("http")
async def log_http_requests(request: Request, call_next):
    safe_headers = sanitize_log_data(dict(request.headers))
    logger.debug(
        "Incoming request: %s",
        sanitize_log_data({
            "method": request.method,
            "path": request.url.path,
            "headers": safe_headers,
        }),
    )
    response = await call_next(request)
    logger.info(
        "Completed request: %s",
        sanitize_log_data({
            "method": request.method,
            "path": request.url.path,
            "status_code": response.status_code,
        }),
    )
    return response


@app.get("/api/health")
def health_check() -> dict[str, str]:
    try:
        with engine.connect() as conn:
            conn.execute(select(1))
    except SQLAlchemyError:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database unavailable",
        )
    return {"status": "ok", "database": "connected"}


app.include_router(auth_router, prefix="/api")
app.include_router(
    todos_router,
    prefix="/api",
    dependencies=[Depends(get_current_user)],
)