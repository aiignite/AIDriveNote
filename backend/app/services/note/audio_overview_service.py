"""Audio overview (TTS) for a note.

The LLM first condenses the note into a short spoken script; the provider then
synthesises it through an OpenAI-compatible ``/audio/speech`` endpoint using the
same configured model credentials. Both steps degrade explicitly: no script or
no audio capability returns a structured error instead of silent empty bytes.
"""
from __future__ import annotations

import base64
import uuid
from typing import Any

import httpx
from sqlalchemy.ext.asyncio import AsyncSession

from app.exceptions import BadRequestException, ForbiddenException, NotFoundException
from app.models.note.note import Note
from app.models.user import User
from app.services.ai.llm_router import LLMRouter
from app.services.note.note_lock_service import NoteLockService
from app.services.note.note_service import NoteService
from app.services.note.recording.llm_dispatch import dispatch_llm

MAX_SCRIPT_CHARS = 4000
DEFAULT_VOICE = "alloy"
DEFAULT_TTS_MODEL = "tts-1"


class TTSUnavailable(RuntimeError):
    """Provider has no speech endpoint or rejected the request."""


def _speech_url(endpoint: str | None) -> str | None:
    base = (endpoint or "").strip().rstrip("/")
    if not base or not base.startswith(("http://", "https://")):
        return None
    if base.endswith("/audio/speech"):
        return base
    return f"{base}/audio/speech"


async def build_overview_script(
    db: AsyncSession, user: User, note: Note, *, max_chars: int = 1200,
) -> str:
    """Condense a note into an audio-friendly script; LLM failure is explicit."""
    if note.content is None:
        raise BadRequestException("笔记没有可朗读的正文")
    text = str((note.content or {}).get("text") or "") if note.note_type == "markdown" else ""
    if not text:
        from app.services.note.rich_text_blocks import content_to_preview_text

        text = content_to_preview_text(note.note_type, note.content, max_chars=MAX_SCRIPT_CHARS)
    if not text.strip():
        raise BadRequestException("笔记没有可朗读的正文")
    try:
        script, _model = await dispatch_llm(
            db,
            system_prompt=(
                "你是播客撰稿人。把笔记改写成 60-90 秒的中文口播稿："
                "直接说结论，不要 Markdown、标题符号、链接和代码。"
            ),
            user_prompt=f"标题：{note.title}\n\n{text[:MAX_SCRIPT_CHARS]}",
            user_id=user.id,
            max_tokens=700,
            temperature=0.3,
            is_guest=bool(getattr(user, "is_guest", False)),
        )
    except Exception as exc:  # noqa: BLE001 — 概览生成必须可解释地失败
        raise TTSUnavailable("音频概览需要可用的大模型") from exc
    script = (script or "").strip()
    if not script:
        raise BadRequestException("模型未返回概览内容")
    return script[:max_chars]


async def synthesize_speech(
    db: AsyncSession,
    user: User,
    script: str,
    *,
    voice: str = DEFAULT_VOICE,
    request_model: str | None = None,
) -> dict[str, Any]:
    """Call an OpenAI-compatible TTS endpoint with the user's resolved model."""
    resolution = await LLMRouter.resolve(
        db, user.id, request_model=request_model,
        is_guest=bool(getattr(user, "is_guest", False)),
    )
    url = _speech_url(resolution.endpoint)
    if url is None:
        raise TTSUnavailable("当前模型没有可用的语音合成端点")
    payload = {
        "model": resolution.model_id or DEFAULT_TTS_MODEL,
        "voice": voice or DEFAULT_VOICE,
        "input": script[:MAX_SCRIPT_CHARS],
        "response_format": "mp3",
    }
    headers = {"Content-Type": "application/json"}
    if resolution.api_key:
        headers["Authorization"] = f"Bearer {resolution.api_key}"
    try:
        async with httpx.AsyncClient(timeout=60) as client:
            response = await client.post(url, json=payload, headers=headers)
    except httpx.HTTPError as exc:
        raise TTSUnavailable("语音合成请求失败") from exc
    if response.status_code >= 400:
        raise TTSUnavailable(f"语音合成失败（{response.status_code}）")
    audio = response.content
    if not audio:
        raise TTSUnavailable("语音合成返回空音频")
    return {
        "audio_base64": base64.b64encode(audio).decode("ascii"),
        "mime_type": "audio/mpeg",
        "voice": payload["voice"],
        "model": payload["model"],
        "script": script,
        "bytes": len(audio),
    }


async def note_for_overview(
    db: AsyncSession, note_id: uuid.UUID, user: User,
) -> Note:
    note = await NoteService.get_note(db, note_id)
    if note is None:
        raise NotFoundException("Note", str(note_id))
    if note.created_by != user.id:
        raise ForbiddenException("Note")
    if note.is_encrypted or await NoteLockService.resolve_lock(db, note) is not None:
        raise ForbiddenException("加密笔记不支持音频概览")
    return note
