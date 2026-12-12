import os
from pathlib import Path
from collections.abc import Generator
from dotenv import load_dotenv
from sqlalchemy import create_engine
from sqlalchemy.engine import make_url
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker
from sqlalchemy.pool import NullPool

# Load environment variables from local .env if present (safe in production where env vars are injected)
ENV_FILE = Path(__file__).resolve().parent / ".env"
if ENV_FILE.exists():
    load_dotenv(ENV_FILE)
else:
    load_dotenv()

# Read the database address from the environment and stop if it is missing
raw_url = os.environ.get("DATABASE_URL", "").strip()
if not raw_url:
    raise RuntimeError("DATABASE_URL is not set or is empty")

# SQLAlchemy expects "postgresql://" instead of the older "postgres://" prefix
if raw_url.startswith("postgres://"):
    DATABASE_URL = raw_url.replace("postgres://", "postgresql://", 1)
else:
    DATABASE_URL = raw_url

parsed_url = make_url(DATABASE_URL)
connect_args: dict[str, object] = {}

# Enforce TLS if sslmode is not already specified in DATABASE_URL (and not local socket/localhost)
host = (parsed_url.host or "").lower()
if "sslmode" not in parsed_url.query and host not in {"", "localhost", "127.0.0.1"}:
    connect_args["sslmode"] = "require"

# Connect to the database without keeping idle pooled connections open
engine = create_engine(
    DATABASE_URL,
    poolclass=NullPool,
    connect_args=connect_args,
)

# Factory used to create a new database session for each request
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False)


# Base class that all database models inherit from
class Base(DeclarativeBase):
    pass


# Open a database session for a request, pass it to the route, and always close it afterward
def get_db() -> Generator[Session, None, None]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()