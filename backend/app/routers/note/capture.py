"""每日日志、统一捕获与待办 API。"""
from __future__ import annotations

from datetime import date, datetime
from typing import Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.auth import get_current_user, require_write_scope
from app.database import get_db
from app.models.note.intelligence import DailyNote
from app.models.user import User
from app.services.note.capture_service import CaptureService
from sqlalchemy.ext.asyncio import AsyncSession

router = APIRouter(tags=["Daily notes", "Captures", "Tasks"])
CaptureStatus = Literal["inbox", "suggested", "filed", "dismissed"]


class CaptureCreate(BaseModel):
    raw_text: str = Field(default="", max_length=100_000)
    url: str | None = Field(default=None, max_length=2048)
    source: str = Field(default="manual", max_length=50)
    attachments: list[dict[str, Any]] = Field(default_factory=list, max_length=50)
    daily_date: date | None = None

    @field_validator("url")
    @classmethod
    def validate_url(cls, value: str | None) -> str | None:
        if value and not value.startswith(("http://", "https://")):
            raise ValueError("url 必须是 http/https 链接")
        return value


class CaptureFile(BaseModel):
    target_note_id: UUID | None = None
    create_note: bool = False


class TaskToggle(BaseModel):
    done: bool | None = None


class DailyNoteContent(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    title: str
    note_type: str
    content: dict[str, Any] | None = None
    created_at: datetime | None = None
    updated_at: datetime | None = None


class DailyNoteOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    user_id: UUID
    date: date
    period: str | None = None
    note_id: UUID
    template_id: UUID | None = None
    note: DailyNoteContent


class CaptureOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    user_id: UUID
    source: str
    raw_text: str
    url: str | None = None
    attachments: list[dict[str, Any]] = Field(default_factory=list)
    status: CaptureStatus
    daily_date: date | None = None
    target_note_id: UUID | None = None
    ai_suggestion: dict[str, Any] | None = None
    filed_at: datetime | None = None
    dismissed_at: datetime | None = None
    created_at: datetime | None = None
    updated_at: datetime | None = None


class TaskOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    note_id: UUID
    block_id: str | None = None
    text: str
    done: bool
    due_at: datetime | None = None
    completed_at: datetime | None = None
    position: int = 0


def _daily_out(daily: DailyNote, note: Any) -> DailyNoteOut:
    return DailyNoteOut(
        id=daily.id,
        user_id=daily.user_id,
        date=daily.date,
        period=getattr(daily, "period", None),
        note_id=daily.note_id,
        template_id=getattr(daily, "template_id", None),
        note=DailyNoteContent.model_validate(note),
    )


@router.get("/daily/{date}", response_model=DailyNoteOut)
@router.post("/daily/{date}", response_model=DailyNoteOut)
async def get_or_create_daily_note(
    date: date,
    period: Literal["daily", "weekly", "monthly"] = Query(default="daily"),
    template_id: UUID | None = Query(default=None),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    """读取或幂等创建日志；week/month 以周期首日为锚点。"""
    daily, note = await CaptureService.ensure_daily_note(
        db, user.id, date, period=period, template_id=template_id,
    )
    return _daily_out(daily, note)


@router.get("/daily/{date}/tasks", response_model=list[TaskOut])
async def get_daily_tasks(
    date: date,
    done: bool | None = None,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    return await CaptureService.daily_tasks(db, user.id, date, done=done)


@router.post("/captures", response_model=CaptureOut, status_code=201)
async def create_capture(
    body: CaptureCreate,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    return await CaptureService.create_capture(
        db,
        user.id,
        raw_text=body.raw_text,
        url=body.url,
        source=body.source,
        attachments=body.attachments,
        daily_date=body.daily_date,
    )


@router.get("/captures", response_model=list[CaptureOut])
async def list_captures(
    status: CaptureStatus | None = None,
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    return await CaptureService.list_captures(
        db, user.id, status=status, limit=limit, offset=offset,
    )


@router.post("/captures/{capture_id}/process", response_model=CaptureOut)
async def process_capture(
    capture_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    return await CaptureService.process_capture(db, capture_id, user.id)


@router.post("/captures/{capture_id}/file", response_model=CaptureOut)
async def file_capture(
    capture_id: UUID,
    body: CaptureFile | None = None,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    payload = body or CaptureFile()
    return await CaptureService.file_capture(
        db,
        capture_id,
        user.id,
        target_note_id=payload.target_note_id,
        create_note=payload.create_note,
    )


@router.post("/captures/{capture_id}/dismiss", response_model=CaptureOut)
async def dismiss_capture(
    capture_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    return await CaptureService.dismiss_capture(db, capture_id, user.id)


@router.post("/tasks/{task_id}/toggle", response_model=TaskOut)
async def toggle_task(
    task_id: UUID,
    body: TaskToggle | None = None,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    return await CaptureService.toggle_task(
        db, task_id, user.id, done=body.done if body else None,
    )
