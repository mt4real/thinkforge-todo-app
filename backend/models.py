from datetime import date, datetime, timezone
from sqlalchemy import Boolean, Date, DateTime, ForeignKey, Integer, String
from sqlalchemy.orm import Mapped, mapped_column, relationship
from db import Base


# Return the current time in UTC so timestamps stay consistent across time zones
def utc_now() -> datetime:
    return datetime.now(timezone.utc)


# Represents a registered user account in the database
class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)  # Unique user ID
    email: Mapped[str] = mapped_column(String(255), unique=True, index=True, nullable=False)  # Login email (must be unique)
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)  # Hashed password (never plain text)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)  # Whether the account is active
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, nullable=False
    )  # When the user signed up

    # Delete a user's lists and items automatically if the user is deleted
    lists: Mapped[list["TodoList"]] = relationship(
        back_populates="owner", cascade="all, delete-orphan"
    )
    items: Mapped[list["TodoItem"]] = relationship(
        back_populates="owner", cascade="all, delete-orphan"
    )


# Represents a to-do list owned by a single user (for example: "Work" or "Groceries")
class TodoList(Base):
    __tablename__ = "todo_lists"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)  # Unique list ID
    name: Mapped[str] = mapped_column(String(120), nullable=False)  # Title of the to-do list
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, nullable=False
    )  # When the list was created
    user_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="CASCADE"), index=True, nullable=False
    )  # Links this list to its owner in the users table

    owner: Mapped["User"] = relationship(back_populates="lists")  # User who owns this list
    # Delete all items inside a list automatically if that list is deleted
    items: Mapped[list["TodoItem"]] = relationship(
        back_populates="todo_list", cascade="all, delete-orphan"
    )


# Represents an individual task inside a to-do list
class TodoItem(Base):
    __tablename__ = "todo_items"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)  # Unique item ID
    title: Mapped[str] = mapped_column(String(255), nullable=False)  # Task description or title
    completed: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)  # True when the task is done
    position: Mapped[int] = mapped_column(Integer, default=0, nullable=False)  # Display order inside the list
    due_date: Mapped[date | None] = mapped_column(Date, nullable=True, default=None)  # Optional target date for the task
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, nullable=False
    )  # When the task was created
    list_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("todo_lists.id", ondelete="CASCADE"), index=True, nullable=False
    )  # Links this item to its parent to-do list
    user_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="CASCADE"), index=True, nullable=False
    )  # Links this item to the user who owns it

    todo_list: Mapped["TodoList"] = relationship(back_populates="items")  # Parent list for this item
    owner: Mapped["User"] = relationship(back_populates="items")  # User who owns this item