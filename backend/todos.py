from fastapi import APIRouter, Depends, HTTPException, Path, status
from sqlalchemy import func, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from auth import get_current_user
from db import get_db
from models import TodoItem, TodoList, User
from schemas import (
    TodoItemCreate,
    TodoItemOut,
    TodoItemUpdate,
    TodoListCreate,
    TodoListOut,
    TodoListUpdate,
)
from security import logger, sanitize_log_data

router = APIRouter(tags=["todos"])

ALLOWED_ITEM_UPDATE_FIELDS = {"title", "completed", "position", "due_date"}


def _log_audit(action: str, user_id: int, **details: object) -> None:
    payload = sanitize_log_data({"action": action, "user_id": user_id, **details})
    logger.info("Todo audit: %s", payload)


def _reject_null_bytes(value: str | None, field_name: str) -> None:
    if value is not None and "\x00" in value:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"{field_name} must not contain null bytes",
        )


def _commit_or_500(db: Session, user_id: int, action: str) -> None:
    try:
        db.commit()
    except SQLAlchemyError:
        db.rollback()
        logger.exception(
            "Database error during %s for user_id=%s",
            action,
            user_id,
        )
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Database operation failed",
        )


def _get_user_list_or_404(db: Session, list_id: int, user_id: int) -> TodoList:
    todo_list = db.scalar(
        select(TodoList).where(TodoList.id == list_id, TodoList.user_id == user_id)
    )
    if todo_list is None:
        logger.debug(
            "Todo list lookup missed or unauthorized: %s",
            sanitize_log_data({"user_id": user_id, "list_id": list_id}),
        )
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="List not found",
        )
    return todo_list


def _get_user_item_or_404(
    db: Session, item_id: int, list_id: int, user_id: int
) -> TodoItem:
    item = db.scalar(
        select(TodoItem).where(
            TodoItem.id == item_id,
            TodoItem.list_id == list_id,
            TodoItem.user_id == user_id,
        )
    )
    if item is None:
        logger.debug(
            "Todo item lookup missed or unauthorized: %s",
            sanitize_log_data({"user_id": user_id, "list_id": list_id, "item_id": item_id}),
        )
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Item not found",
        )
    return item


# --- TodoList Endpoints ---

@router.get("/lists", response_model=list[TodoListOut])
def get_lists(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> list[TodoListOut]:
    rows = db.execute(
        select(
            TodoList,
            func.count(TodoItem.id).filter(TodoItem.completed.is_(False)).label("open_count"),
        )
        .outerjoin(
            TodoItem,
            (TodoItem.list_id == TodoList.id) & (TodoItem.user_id == current_user.id),
        )
        .where(TodoList.user_id == current_user.id)
        .group_by(TodoList.id)
        .order_by(TodoList.created_at.asc(), TodoList.id.asc())
    ).all()

    return [
        TodoListOut(
            id=todo_list.id,
            name=todo_list.name,
            user_id=todo_list.user_id,
            created_at=todo_list.created_at,
            open_count=open_count,
        )
        for todo_list, open_count in rows
    ]


@router.post("/lists", response_model=TodoListOut, status_code=status.HTTP_201_CREATED)
def create_list(
    payload: TodoListCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> TodoListOut:
    _reject_null_bytes(payload.name, "List name")
    todo_list = TodoList(name=payload.name, user_id=current_user.id)
    db.add(todo_list)
    _commit_or_500(db, current_user.id, "create_list")
    db.refresh(todo_list)
    _log_audit("create_list", current_user.id, list_id=todo_list.id)
    return TodoListOut(
        id=todo_list.id,
        name=todo_list.name,
        user_id=todo_list.user_id,
        created_at=todo_list.created_at,
        open_count=0,
    )


@router.patch("/lists/{list_id}", response_model=TodoListOut)
def update_list(
    list_id: int = Path(..., gt=0),
    payload: TodoListUpdate = ...,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> TodoListOut:
    _reject_null_bytes(payload.name, "List name")
    todo_list = _get_user_list_or_404(db, list_id, current_user.id)
    todo_list.name = payload.name
    _commit_or_500(db, current_user.id, "update_list")
    db.refresh(todo_list)

    open_count = (
        db.scalar(
            select(func.count(TodoItem.id)).where(
                TodoItem.list_id == todo_list.id,
                TodoItem.user_id == current_user.id,
                TodoItem.completed.is_(False),
            )
        )
        or 0
    )
    _log_audit("update_list", current_user.id, list_id=todo_list.id)
    return TodoListOut(
        id=todo_list.id,
        name=todo_list.name,
        user_id=todo_list.user_id,
        created_at=todo_list.created_at,
        open_count=open_count,
    )


@router.delete("/lists/{list_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_list(
    list_id: int = Path(..., gt=0),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> None:
    todo_list = _get_user_list_or_404(db, list_id, current_user.id)
    db.delete(todo_list)
    _commit_or_500(db, current_user.id, "delete_list")
    _log_audit("delete_list", current_user.id, list_id=list_id)


# --- TodoItem Endpoints ---

@router.get("/lists/{list_id}/items", response_model=list[TodoItemOut])
def get_items(
    list_id: int = Path(..., gt=0),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> list[TodoItem]:
    _get_user_list_or_404(db, list_id, current_user.id)
    items = db.scalars(
        select(TodoItem)
        .where(TodoItem.list_id == list_id, TodoItem.user_id == current_user.id)
        .order_by(
            TodoItem.completed.asc(),
            TodoItem.position.asc(),
            TodoItem.created_at.asc(),
            TodoItem.id.asc(),
        )
    ).all()
    return list(items)


@router.post(
    "/lists/{list_id}/items",
    response_model=TodoItemOut,
    status_code=status.HTTP_201_CREATED,
)
def create_item(
    list_id: int = Path(..., gt=0),
    payload: TodoItemCreate = ...,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> TodoItem:
    _reject_null_bytes(payload.title, "Task title")
    _get_user_list_or_404(db, list_id, current_user.id)
    item = TodoItem(
        title=payload.title,
        position=payload.position,
        due_date=payload.due_date,
        completed=False,
        list_id=list_id,
        user_id=current_user.id,
    )
    db.add(item)
    _commit_or_500(db, current_user.id, "create_item")
    db.refresh(item)
    _log_audit("create_item", current_user.id, list_id=list_id, item_id=item.id)
    return item


@router.patch("/lists/{list_id}/items/{item_id}", response_model=TodoItemOut)
def update_item(
    list_id: int = Path(..., gt=0),
    item_id: int = Path(..., gt=0),
    payload: TodoItemUpdate = ...,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> TodoItem:
    updates = {
        field: value
        for field, value in payload.model_dump(exclude_unset=True).items()
        if field in ALLOWED_ITEM_UPDATE_FIELDS
    }
    if not updates:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="At least one updatable field is required",
        )
    if "title" in updates:
        _reject_null_bytes(updates["title"], "Task title")
    if "completed" in updates and updates["completed"] is None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="completed must be a boolean",
        )
    if "position" in updates and updates["position"] is None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="position must be an integer",
        )

    _get_user_list_or_404(db, list_id, current_user.id)
    item = _get_user_item_or_404(db, item_id, list_id, current_user.id)

    for field, value in updates.items():
        setattr(item, field, value)

    _commit_or_500(db, current_user.id, "update_item")
    db.refresh(item)
    _log_audit(
        "update_item",
        current_user.id,
        list_id=list_id,
        item_id=item.id,
        updated_fields=sorted(updates.keys()),
    )
    return item


@router.delete("/lists/{list_id}/items/{item_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_item(
    list_id: int = Path(..., gt=0),
    item_id: int = Path(..., gt=0),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> None:
    _get_user_list_or_404(db, list_id, current_user.id)
    item = _get_user_item_or_404(db, item_id, list_id, current_user.id)
    db.delete(item)
    _commit_or_500(db, current_user.id, "delete_item")
    _log_audit("delete_item", current_user.id, list_id=list_id, item_id=item_id)