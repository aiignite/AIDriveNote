"""Editor AI SSE suggestions, optimistic application and diagram previews."""
from __future__ import annotations

import asyncio
import json
import logging
import uuid
from datetime import datetime
from typing import Literal

from fastapi import APIRouter, Depends
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import get_current_user, require_write_scope
from app.database import get_db
from app.exceptions import AppException, BadRequestException
from app.models.note.note import Note
from app.models.user import User
from app.services.ai import inline_ai_service
from app.services.ai.inline_ai_service import GENERATION_TIMEOUT_SECONDS, InlineAIError

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/ai", tags=["AI"])

InlineAction = Literal["polish", "translate", "summarize", "continue", "list", "table", "diagram", "custom"]
DiagramFormat = Literal["mindmap", "flowchart"]
PatchFormat = Literal["text", "markdown", "blocks", "mindmap", "flowchart"]


class InlineRequest(BaseModel):
    note_id: uuid.UUID
    block_id: str = Field(min_length=1, max_length=200)
    action: InlineAction
    text: str = Field(default="", max_length=20_000)
    instruction: str = Field(default="", max_length=2_000)
    context_note_ids: list[uuid.UUID] = Field(default_factory=list, max_length=5)
    target_language: str | None = Field(default=None, max_length=100)


class InlineApplyRequest(BaseModel):
    note_id: uuid.UUID
    block_id: str = Field(min_length=1, max_length=200)
    expected_text: str = Field(max_length=20_000)
    replacement: str = Field(max_length=64_000)
    format: PatchFormat
    action: InlineAction


class InlineRevisionOut(BaseModel):
    id: uuid.UUID
    note_id: uuid.UUID
    seq: int
    change_summary: str | None = None
    changed_by: uuid.UUID | None = None
    created_at: datetime


class InlineTagOut(BaseModel):
    id: uuid.UUID
    name: str
    color: str


class InlineNoteOut(BaseModel):
    """The standard note fields needed by the editor after an inline save."""

    id: uuid.UUID
    note_no: str
    title: str
    note_type: str
    content: dict | None = None
    folder_id: uuid.UUID | None = None
    description: str | None = None
    status: str
    is_pinned: bool = False
    is_deleted: bool
    deleted_at: datetime | None = None
    is_encrypted: bool = False
    is_locked: bool = False
    locked_scope: str | None = None
    locked_id: uuid.UUID | None = None
    created_by: uuid.UUID | None = None
    updated_by: uuid.UUID | None = None
    created_at: datetime
    updated_at: datetime
    preview_text: str | None = None
    is_favorite: bool = False
    index_status: str | None = None
    tags: list[InlineTagOut] = []


class InlineApplyOut(BaseModel):
    note: InlineNoteOut
    revision: InlineRevisionOut


async def _note_out(db: AsyncSession, note: Note, user: User) -> InlineNoteOut:
    from app.services.note.note_enhance_service import (
        NoteFavoriteService,
        NoteTagService,
        note_preview_text,
    )

    tags = await NoteTagService.get_note_tags(db, note.id)
    return InlineNoteOut(
        id=note.id, note_no=note.note_no, title=note.title, note_type=note.note_type,
        content=note.content, folder_id=note.folder_id, description=note.description,
        status=note.status, is_pinned=note.is_pinned, is_deleted=note.is_deleted,
        deleted_at=note.deleted_at, is_encrypted=note.is_encrypted,
        created_by=note.created_by, updated_by=note.updated_by,
        created_at=note.created_at, updated_at=note.updated_at,
        preview_text=note_preview_text(note),
        is_favorite=await NoteFavoriteService.is_favorited(db, user.id, note.id),
        tags=[InlineTagOut.model_validate(tag) for tag in tags],
    )


class DiagramRequest(BaseModel):
    note_id: uuid.UUID
    format: DiagramFormat | None = None
    text: str = Field(default="", max_length=20_000)
    instruction: str = Field(default="", max_length=2_000)
    context_note_ids: list[uuid.UUID] = Field(default_factory=list, max_length=5)


def _sse(event: dict) -> str:
    return f"data: {json.dumps(event, ensure_ascii=False)}\n\n"


def _error_event(exc: InlineAIError) -> dict:
    return {"type": "error", "code": exc.code, "error": exc.message, "message": exc.message}


@router.post("/inline")
async def inline_suggestions(
    body: InlineRequest,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    """Return one block-level patch as SSE, followed by a terminal done event."""
    async def stream():
        try:
            patch = await asyncio.wait_for(
                inline_ai_service.generate_patch(
                    db, user, note_id=body.note_id, block_id=body.block_id,
                    action=body.action, text=body.text, instruction=body.instruction,
                    context_note_ids=body.context_note_ids,
                    target_language=body.target_language,
                ),
                timeout=GENERATION_TIMEOUT_SECONDS,
            )
            yield _sse({"type": "patch", "patch": patch})
            yield _sse({"type": "done"})
        except asyncio.CancelledError:
            raise
        except asyncio.TimeoutError:
            yield _sse(_error_event(InlineAIError(504, "timeout", "AI 生成超时，请重试")))
        except InlineAIError as exc:
            yield _sse(_error_event(exc))
        except AppException as exc:
            yield _sse(_error_event(InlineAIError(exc.status_code, "request_rejected", str(exc.detail))))
        except Exception:
            logger.exception("Inline AI suggestion failed")
            yield _sse(_error_event(InlineAIError(500, "internal_error", "AI 生成失败，请稍后重试")))

    return StreamingResponse(
        stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.post("/inline/apply", response_model=InlineApplyOut)
async def inline_apply(
    body: InlineApplyRequest,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    """Apply an exact-match patch and return the note plus its undo revision."""
    if body.format == "blocks" and body.action not in ("list", "table"):
        raise BadRequestException("blocks 格式仅用于列表或表格建议")
    if body.format in ("mindmap", "flowchart") and body.action != "diagram":
        raise BadRequestException("图表格式仅用于 diagram 建议")
    if body.action == "diagram" and body.format not in ("mindmap", "flowchart"):
        raise BadRequestException("diagram 建议必须使用 mindmap 或 flowchart 格式")
    if body.action in ("list", "table") and body.format not in ("blocks", "markdown"):
        raise BadRequestException("列表或表格建议必须使用 blocks 或 markdown 格式")
    if body.action not in ("diagram", "list", "table") and body.format != "text":
        raise BadRequestException("当前动作必须使用 text 格式")
    note, revision = await inline_ai_service.apply_patch(
        db, user, note_id=body.note_id, block_id=body.block_id,
        expected_text=body.expected_text, replacement=body.replacement,
        output_format=body.format, action=body.action,
    )
    note_out = await _note_out(db, note, user)
    # Do not expose the full snapshot in this response; history remains available
    # through the existing note revision endpoints.
    await db.refresh(revision)
    return InlineApplyOut(
        note=note_out,
        revision=InlineRevisionOut(
            id=revision.id, note_id=revision.note_id, seq=revision.seq,
            change_summary=revision.change_summary, changed_by=revision.changed_by,
            created_at=revision.created_at,
        ),
    )


@router.post("/diagram")
async def diagram_preview(
    body: DiagramRequest,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """Generate native mindmap/flowchart JSON without writing note content."""
    try:
        return await asyncio.wait_for(
            inline_ai_service.generate_diagram(
                db, user, note_id=body.note_id, text=body.text,
                diagram_format=body.format, instruction=body.instruction,
                context_note_ids=body.context_note_ids,
            ),
            timeout=GENERATION_TIMEOUT_SECONDS,
        )
    except asyncio.TimeoutError as exc:
        raise inline_ai_service.InlineAIError(504, "timeout", "AI 生成超时，请重试") from exc
    except InlineAIError:
        raise
    except AppException:
        raise
    except Exception as exc:
        logger.exception("Diagram generation failed")
        raise inline_ai_service.InlineAIError(500, "internal_error", "AI 生成失败，请稍后重试") from exc
