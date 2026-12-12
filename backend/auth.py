import logging

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
import jwt
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import Session

from db import get_db
from models import User
from schemas import LoginRequest, SignupRequest, TokenResponse, UserOut
from security import (
    create_access_token,
    decode_access_token,
    hash_password,
    logger,
    revoke_token,
    sanitize_log_data,
    verify_password,
)

# Group all authentication routes under "/auth"
router = APIRouter(prefix="/auth", tags=["auth"])

# Read the "Authorization: Bearer <token>" header without auto-failing before our custom check
bearer_scheme = HTTPBearer(auto_error=False)


def _normalize_email(email: str) -> str:
    cleaned = email.strip().lower()
    if "\x00" in cleaned:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Email must not contain null bytes",
        )
    return cleaned


def _log_auth_event(level: int, event: str, **details: object) -> None:
    payload = sanitize_log_data({"event": event, **details})
    logger.log(level, "Auth event: %s", payload)


# Check the user's token on protected routes and return the logged-in User record
def get_current_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
    db: Session = Depends(get_db),
) -> User:
    credentials_exception = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Could not validate credentials",
        headers={"WWW-Authenticate": "Bearer"},
    )

    # Reject missing or non-Bearer authorization headers
    if credentials is None or credentials.scheme.lower() != "bearer":
        _log_auth_event(
            logging.WARNING,
            "token_rejected",
            reason="missing_or_non_bearer_scheme",
            authorization=credentials.credentials if credentials else None,
        )
        raise credentials_exception

    # Decode the JWT token (which also rejects revoked jti values) and extract user ID
    try:
        payload = decode_access_token(credentials.credentials)
        subject = payload.get("sub")
        jti = payload.get("jti")
        if subject is None:
            raise credentials_exception
        user_id = int(subject)
    except (jwt.PyJWTError, TypeError, ValueError):
        _log_auth_event(
            logging.WARNING,
            "token_rejected",
            reason="invalid_or_expired_or_revoked_token",
            token=credentials.credentials,
        )
        raise credentials_exception

    # Look up the user in the database and make sure the account is active
    user = db.scalar(select(User).where(User.id == user_id))
    if user is None or not user.is_active:
        _log_auth_event(
            logging.WARNING,
            "token_rejected",
            reason="user_not_found_or_inactive",
            user_id=user_id,
            jti=jti,
        )
        raise credentials_exception

    return user


# Create a new user account with a hashed password
@router.post("/signup", response_model=UserOut, status_code=status.HTTP_201_CREATED)
def signup(payload: SignupRequest, db: Session = Depends(get_db)) -> User:
    normalized_email = _normalize_email(payload.email)

    # Stop if another account already uses this email address
    existing_user = db.scalar(select(User).where(User.email == normalized_email))
    if existing_user is not None:
        _log_auth_event(
            logging.WARNING,
            "signup_conflict",
            user_id=existing_user.id,
        )
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Email already registered",
        )

    # Store only the hashed password—never the raw password
    user = User(
        email=normalized_email,
        password_hash=hash_password(payload.password),
        is_active=True,
    )
    db.add(user)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        _log_auth_event(logging.WARNING, "signup_conflict_race")
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Email already registered",
        )
    except SQLAlchemyError:
        db.rollback()
        logger.exception("Database error during signup")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Database operation failed",
        )

    db.refresh(user)
    _log_auth_event(logging.INFO, "signup_success", user_id=user.id)
    return user


# Verify email and password, then issue a JWT access token
@router.post("/login", response_model=TokenResponse)
def login(payload: LoginRequest, db: Session = Depends(get_db)) -> TokenResponse:
    normalized_email = _normalize_email(payload.email)
    user = db.scalar(select(User).where(User.email == normalized_email))

    # Reject unknown users, inactive accounts, or wrong passwords with the same 401 message
    if (
        user is None
        or not user.is_active
        or not verify_password(payload.password, user.password_hash)
    ):
        _log_auth_event(
            logging.WARNING,
            "login_failed",
            user_id=user.id if user is not None else None,
            reason="invalid_credentials_or_inactive_user",
        )
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password",
            headers={"WWW-Authenticate": "Bearer"},
        )

    token = create_access_token(user_id=user.id)
    _log_auth_event(
        logging.INFO,
        "login_success",
        user_id=user.id,
    )
    return TokenResponse(access_token=token, token_type="bearer")


# Revoke the current token on logout so reusing it returns 401
@router.post("/logout", status_code=status.HTTP_200_OK)
def logout(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
    current_user: User = Depends(get_current_user),
) -> dict[str, str]:
    if credentials is not None:
        try:
            revoke_token(credentials.credentials)
        except jwt.PyJWTError:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Could not validate credentials",
                headers={"WWW-Authenticate": "Bearer"},
            )

    _log_auth_event(logging.INFO, "logout_success", user_id=current_user.id)
    return {"message": "Logged out successfully"}