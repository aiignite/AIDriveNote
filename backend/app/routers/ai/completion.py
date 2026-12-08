"""Ghost-text completion endpoints."""
from __future__ import annotations

import asyncio
import re
from uuid import UUID

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import get_current_user
from app.database import get_db
from app.exceptions import BadRequestException, ForbiddenException, NotFoundException
from app.models.user import User
from app.services.ai.completion_service import CompletionService

router = APIRouter(prefix="/ai/complete", tags=["AI"])
_RUN_ID = re.compile(r"^[A-Za-z0-9_-]{8,80}$")


class CompletionRequest(BaseModel):
    note_id: UUID
    text: str = Field(max_length=6000)
    run_id: str


class CompletionCancelRequest(BaseModel):
    run_id: str


def _validate_run_id(value: str) -> str:
    if not _RUN_ID.fullmatch(value):
        raise BadRequestException("run_id 格式不合法")
    return value


@router.post("")
async def complete(
    body: CompletionRequest,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    _validate_run_id(body.run_id)
    try:
        return await CompletionService.complete(
            db,
            user.id,
            note_id=body.note_id,
            text=body.text,
            run_id=body.run_id,
            is_guest=bool(getattr(user, "is_guest", False)),
        )
    except ValueError as exc:
        raise NotFoundException(str(exc)) from exc
    except PermissionError as exc:
        raise ForbiddenException(str(exc)) from exc
    except asyncio.CancelledError:
        return {"runId": body.run_id, "text": "", "cancelled": True}


@router.post("/cancel")
async def cancel(
    body: CompletionCancelRequest,
    user: User = Depends(get_current_user),
):
    return {"cancelled": await CompletionService.cancel(_validate_run_id(body.run_id), user.id)}
