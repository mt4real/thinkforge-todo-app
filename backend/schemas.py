from datetime import date, datetime
from typing import Optional
from pydantic import (
    BaseModel,
    ConfigDict,
    EmailStr,
    Field,
    field_validator,
    model_validator,
)

# Common weak/guessable passphrases and sequences rejected on signup
COMMON_WEAK_PASSWORDS = {
    "password",
    "password123",
    "password1234",
    "password12345",
    "password123456",
    "qwertyuiopasdf",
    "qwertyuiopasdfg",
    "123456789012345",
    "letmeinplease1",
    "letmeinplease12",
    "welcome1234567",
    "adminpassword12",
    "changemeplease1",
}


# Trim extra spaces and reject blank strings (like "" or "   ")
def _strip_non_empty(value: str, field_name: str) -> str:
    cleaned = value.strip()
    if not cleaned:
        raise ValueError(f"{field_name} must not be empty")
    return cleaned


# --- Auth Schemas ---

# Data expected when a new user registers
class SignupRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    email: EmailStr  # Must be a valid email address
    # 15-char minimum for single-factor auth; no forced complexity rules; spaces & Unicode allowed
    password: str = Field(min_length=15, max_length=128)

    @field_validator("email")
    @classmethod
    def normalize_email(cls, v: EmailStr) -> str:
        return str(v).strip().lower()

    @field_validator("password")
    @classmethod
    def validate_password_policy(cls, v: str) -> str:
        if not v.strip():
            raise ValueError("Password must not be blank")
        normalized = v.lower().strip()
        if normalized in COMMON_WEAK_PASSWORDS:
            raise ValueError("Password is too common; choose a stronger passphrase")
        if len(set(v)) < 4:
            raise ValueError("Password must contain at least 4 distinct characters")
        return v

    @model_validator(mode="after")
    def reject_email_derived_password(self) -> "SignupRequest":
        email_lower = self.email.lower()
        local_part = email_lower.split("@", 1)[0]
        pw_lower = self.password.lower()
        if email_lower in pw_lower or (len(local_part) >= 4 and local_part in pw_lower):
            raise ValueError("Password must not contain your email address")
        return self


# Data expected when an existing user logs in
class LoginRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    email: EmailStr  # User's registered email
    password: str = Field(min_length=1, max_length=128)  # Non-empty password to verify

    @field_validator("email")
    @classmethod
    def normalize_email(cls, v: EmailStr) -> str:
        return str(v).strip().lower()


# Data returned after a successful login
class TokenResponse(BaseModel):
    access_token: str  # JWT token used for authenticated requests
    token_type: str = "bearer"  # Auth scheme type


# Safe user info returned by the API (password_hash is never included)
class UserOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)  # Read values directly from SQLAlchemy User objects

    id: int  # User ID
    email: EmailStr  # User email
    created_at: datetime  # Account creation timestamp


# --- TodoList Schemas ---

# Data expected when creating a new to-do list
class TodoListCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=120)  # List title up to 120 characters

    # Clean and check that the list name is not blank
    @field_validator("name")
    @classmethod
    def validate_name(cls, v: str) -> str:
        return _strip_non_empty(v, "List name")


# Data expected when renaming an existing to-do list
class TodoListUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=120)  # Updated list title

    # Clean and check that the updated list name is not blank
    @field_validator("name")
    @classmethod
    def validate_name(cls, v: str) -> str:
        return _strip_non_empty(v, "List name")


# To-do list data returned to the client
class TodoListOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)  # Read values directly from SQLAlchemy TodoList objects

    id: int  # List ID
    name: str  # List title
    user_id: int  # ID of the user who owns this list
    created_at: datetime  # List creation timestamp
    open_count: int = 0  # Number of incomplete tasks in this list


# --- TodoItem Schemas ---

# Data expected when adding a new task to a list
class TodoItemCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: str = Field(min_length=1, max_length=255)  # Task text up to 255 characters
    position: int = Field(default=0, ge=0)  # Display position (0 or higher; matches non-null DB column)
    due_date: Optional[date] = None  # Optional target date for the task

    # Clean and check that the task title is not blank
    @field_validator("title")
    @classmethod
    def validate_title(cls, v: str) -> str:
        return _strip_non_empty(v, "Task title")


# Data expected when editing a task (all fields are optional for partial PATCH updates)
class TodoItemUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: Optional[str] = Field(default=None, min_length=1, max_length=255)  # New task text, if changing
    completed: Optional[bool] = None  # True if finished, False if still open
    position: Optional[int] = Field(default=None, ge=0)  # New display order (0 or higher), if changing
    due_date: Optional[date] = None  # New target date, or null to clear an existing due date

    # If a title is provided, clean it and reject blank text
    @field_validator("title")
    @classmethod
    def validate_title(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        return _strip_non_empty(v, "Task title")

    # Reject explicit null for non-nullable boolean/integer columns on PATCH
    @model_validator(mode="after")
    def reject_null_required_fields(self) -> "TodoItemUpdate":
        if "completed" in self.model_fields_set and self.completed is None:
            raise ValueError("completed must not be null")
        if "position" in self.model_fields_set and self.position is None:
            raise ValueError("position must not be null")
        return self


# Task data returned to the client
class TodoItemOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)  # Read values directly from SQLAlchemy TodoItem objects

    id: int  # Task ID
    title: str  # Task text
    completed: bool  # Completion status
    position: int = 0  # Display order in the list
    due_date: Optional[date] = None  # Optional target date for the task
    list_id: int  # Parent to-do list ID
    created_at: datetime  # Task creation timestamp