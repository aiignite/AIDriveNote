"""Audio overview endpoints: script generation and speech synthesis."""
from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import get_current_user, require_write_scope
from app.database import get_db
from app.models.user import User
from app.services.note import audio_overview_service
from app.services.note.audio_overview_service import (
    DEFAULT_VOICE,
    TTSUnavailable,
)

router = APIRouter(tags=["Audio overview"])


class OverviewScriptOut(BaseModel):
    note_id: uuid.UUID
    script: str


class OverviewAudioOut(BaseModel):
    note_id: uuid.UUID
    script: str
    audio_base64: str
    mime_type: str
    voice: str
    model: str | None = None
    bytes: int


@router.post("/notes/{note_id}/audio-overview", response_model=OverviewScriptOut)
async def overview_script(
    note_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    note = await audio_overview_service.note_for_overview(db, note_id, user)
    script = await audio_overview_service.build_overview_script(db, user, note)
    return OverviewScriptOut(note_id=note.id, script=script)


@router.post("/notes/{note_id}/audio-overview/audio", response_model=OverviewAudioOut)
async def overview_audio(
    note_id: uuid.UUID,
    voice: str = Query(default=DEFAULT_VOICE, max_length=40),
    model: str | None = Query(default=None, max_length=200),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    note = await audio_overview_service.note_for_overview(db, note_id, user)
    try:
        script = await audio_overview_service.build_overview_script(db, user, note)
        audio = await audio_overview_service.synthesize_speech(
            db, user, script, voice=voice, request_model=model,
        )
    except TTSUnavailable as exc:
        # 503 keeps "no model / no TTS endpoint" distinct from bad request data.
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={"code": "tts_unavailable", "message": str(exc)},
        ) from exc
    return OverviewAudioOut(note_id=note.id, **audio)
