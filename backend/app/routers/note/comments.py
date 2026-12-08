"""Comment threads, @ completion and user-isolated notification SSE."""
from __future__ import annotations

import asyncio
from datetime import datetime
from typing import Any
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request, Response
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, field_validator
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import get_current_user, require_write_scope
from app.database import get_db
from app.models.user import User
from app.services.note.comment_service import (
    CommentRecord,
    CommentService,
    ThreadRecord,
    encode_sse,
    notification_broker,
)

router = APIRouter(tags=["Note Comments"])
SSE_HEARTBEAT_SECONDS = 15
SSE_HEADERS = {
    "Cache-Control": "no-cache",
    "Connection": "keep-alive",
    "X-Accel-Buffering": "no",
}


class CommentCreate(BaseModel):
    content: str = Field(min_length=1, max_length=10_000)
    thread_id: UUID | None = None
    block_id: str | None = Field(default=None, max_length=128)
    mention_user_ids: list[UUID] = Field(default_factory=list, max_length=20)

    @field_validator("content")
    @classmethod
    def content_not_blank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("评论内容不能为空")
        return value


    @field_validator("block_id")
    @classmethod
    def block_id_not_blank(cls, value: str | None) -> str | None:
        if value is not None and not value.strip():
            raise ValueError("块锚点不能为空")
        return value


class CommentUpdate(BaseModel):
    content: str = Field(min_length=1, max_length=10_000)

    @field_validator("content")
    @classmethod
    def content_not_blank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("评论内容不能为空")
        return value


class CommentOut(BaseModel):
    id: UUID
    thread_id: UUID
    author_id: UUID
    author_name: str | None = None
    content: str
    mention_user_ids: list[UUID] = Field(default_factory=list)
    created_at: datetime
    updated_at: datetime


class CommentThreadOut(BaseModel):
    id: UUID
    note_id: UUID
    block_id: str | None = None
    created_by: UUID
    resolved: bool
    resolved_by: UUID | None = None
    resolved_at: datetime | None = None
    created_at: datetime
    updated_at: datetime
    comments: list[CommentOut] = Field(default_factory=list)


class MentionableUserOut(BaseModel):
    id: UUID
    name: str
    email: str


class NotificationOut(BaseModel):
    id: UUID
    type: str
    title: str
    note_id: UUID | None = None
    note_title: str | None = None
    thread_id: UUID | None = None
    comment_id: UUID | None = None
    actor_id: UUID | None = None
    actor_name: str | None = None
    read: bool
    created_at: datetime


def _comment_out(record: CommentRecord) -> CommentOut:
    return CommentOut(
        id=record.comment.id,
        thread_id=record.comment.thread_id,
        author_id=record.comment.author_id,
        author_name=record.author_name,
        content=record.comment.body,
        mention_user_ids=record.mention_user_ids,
        created_at=record.comment.created_at,
        updated_at=record.comment.updated_at,
    )


def _thread_out(record: ThreadRecord) -> CommentThreadOut:
    thread = record.thread
    return CommentThreadOut(
        id=thread.id,
        note_id=thread.note_id,
        block_id=thread.block_id,
        created_by=thread.created_by,
        resolved=thread.status == "resolved",
        resolved_by=thread.resolved_by,
        resolved_at=thread.resolved_at,
        created_at=thread.created_at,
        updated_at=thread.updated_at,
        comments=[_comment_out(comment) for comment in record.comments],
    )


@router.get("/notes/{note_id}/comments", response_model=list[CommentThreadOut])
async def list_comments(
    note_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> list[CommentThreadOut]:
    records = await CommentService.list_threads(db, note_id, user)
    return [_thread_out(record) for record in records]


@router.post(
    "/notes/{note_id}/comments",
    response_model=CommentThreadOut,
    status_code=201,
)
async def create_comment(
    note_id: UUID,
    body: CommentCreate,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
) -> CommentThreadOut:
    record = await CommentService.create_comment(
        db,
        note_id,
        user,
        content=body.content,
        block_id=body.block_id,
        thread_id=body.thread_id,
        mention_user_ids=body.mention_user_ids,
    )
    return _thread_out(record)


@router.get("/notes/{note_id}/mentionable-users", response_model=list[MentionableUserOut])
async def list_mentionable_users(
    note_id: UUID,
    q: str | None = Query(default=None, max_length=100),
    limit: int = Query(default=20, ge=1, le=50),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> list[MentionableUserOut]:
    users = await CommentService.mentionable_users(db, note_id, user, query=q, limit=limit)
    return [MentionableUserOut(id=item.id, name=item.name, email=item.email) for item in users]


@router.patch("/comments/{comment_id}", response_model=CommentOut)
async def update_comment(
    comment_id: UUID,
    body: CommentUpdate,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
) -> CommentOut:
    comment = await CommentService.update_comment(db, comment_id, user, content=body.content)
    record = await CommentService._thread_with_comments(db, comment.thread_id)
    updated = next(item for item in record.comments if item.comment.id == comment.id)
    return _comment_out(updated)


@router.delete("/comments/{comment_id}", status_code=204)
async def delete_comment(
    comment_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
) -> Response:
    await CommentService.delete_comment(db, comment_id, user)
    return Response(status_code=204)


@router.post("/comments/{thread_id}/resolve", response_model=CommentThreadOut)
async def resolve_thread(
    thread_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
) -> CommentThreadOut:
    record = await CommentService.set_thread_resolved(db, thread_id, user, resolved=True)
    return _thread_out(record)


@router.post("/comments/{thread_id}/reopen", response_model=CommentThreadOut)
async def reopen_thread(
    thread_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
) -> CommentThreadOut:
    record = await CommentService.set_thread_resolved(db, thread_id, user, resolved=False)
    return _thread_out(record)


@router.get("/notifications", response_model=list[NotificationOut])
async def list_notifications(
    unread_only: bool = False,
    limit: int = Query(default=50, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> list[dict[str, Any]]:
    return await CommentService.list_notifications(db, user.id, unread_only=unread_only, limit=limit)


@router.post("/notifications/{notification_id}/read")
async def mark_notification_read(
    notification_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
) -> dict[str, bool]:
    await CommentService.mark_notification_read(db, notification_id, user.id)
    return {"success": True}


@router.get("/notifications/stream")
async def stream_notifications(
    request: Request,
    user: User = Depends(get_current_user),
) -> StreamingResponse:
    queue = notification_broker.subscribe(user.id)

    async def events():
        try:
            yield "event: ready\ndata: {}\n\n"
            while True:
                if await request.is_disconnected():
                    break
                try:
                    payload = await asyncio.wait_for(queue.get(), timeout=SSE_HEARTBEAT_SECONDS)
                except TimeoutError:
                    yield ": heartbeat\n\n"
                else:
                    yield encode_sse(payload)
        finally:
            notification_broker.unsubscribe(user.id, queue)

    return StreamingResponse(events(), media_type="text/event-stream", headers=SSE_HEADERS)
