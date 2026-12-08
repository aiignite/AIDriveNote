"""Audio overview: permission, explicit degradation and speech synthesis."""
from __future__ import annotations

import base64
import uuid

import httpx
import pytest
from fastapi import HTTPException

from app.auth import get_current_user
from app.main import app
from app.models.user import User
from app.services.ai.llm_router import ProviderResolution
from app.services.note import audio_overview_service
from app.services.note.note_service import NoteService


async def _user(db, name: str) -> User:
    user = User(email=f"{name}-{uuid.uuid4().hex}@test.com", password_hash="hash", name=name)
    db.add(user)
    await db.commit()
    await db.refresh(user)
    return user


async def _note(db, owner: User, *, encrypted: bool = False):
    note = await NoteService.create_note(db, {
        "title": "音频概览笔记",
        "note_type": "markdown",
        "content": {"text": "## 结论\n\n采用方案 A，下周三上线。"},
        "created_by": owner.id,
        "updated_by": owner.id,
    })
    if encrypted:
        note.is_encrypted = True
        await db.commit()
    return note


def _resolution(endpoint: str | None, model_id: str = "tts-test") -> ProviderResolution:
    return ProviderResolution(
        provider="openai", model_id=model_id, model_name=model_id,
        endpoint=endpoint, api_key="test-key", temperature=0.2,
    )


@pytest.mark.asyncio
async def test_overview_script_rejects_encrypted_and_foreign_notes(db_session, monkeypatch):
    owner = await _user(db_session, "audio-owner")
    other = await _user(db_session, "audio-other")
    encrypted = await _note(db_session, owner, encrypted=True)
    plain = await _note(db_session, owner)

    with pytest.raises(Exception):
        await audio_overview_service.note_for_overview(db_session, encrypted.id, owner)
    with pytest.raises(Exception):
        await audio_overview_service.note_for_overview(db_session, plain.id, other)


@pytest.mark.asyncio
async def test_overview_audio_returns_503_when_provider_has_no_speech_endpoint(
    db_session, monkeypatch,
):
    owner = await _user(db_session, "audio-no-tts")
    note = await _note(db_session, owner)

    async def script(_db, _user, _note, **_kwargs):
        return "采用方案 A，下周三上线。"

    async def resolution(*_args, **_kwargs):
        return _resolution(endpoint="http://127.0.0.1:1")

    monkeypatch.setattr(audio_overview_service, "build_overview_script", script)
    monkeypatch.setattr(audio_overview_service.LLMRouter, "resolve", resolution)

    with pytest.raises(audio_overview_service.TTSUnavailable):
        await audio_overview_service.synthesize_speech(
            db_session, owner, "采用方案 A。", request_model="tts-test",
        )


@pytest.mark.asyncio
async def test_overview_audio_posts_openai_speech_payload(db_session, monkeypatch):
    owner = await _user(db_session, "audio-ok")
    captured: dict = {}

    class FakeResponse:
        status_code = 200
        content = b"ID3fake-mp3"

    class FakeClient:
        def __init__(self, *args, **kwargs): pass
        async def __aenter__(self): return self
        async def __aexit__(self, *args): return False
        async def post(self, url, json=None, headers=None):
            captured.update(url=url, json=json, headers=headers)
            return FakeResponse()

    async def resolution(*_args, **_kwargs):
        return _resolution(endpoint="https://api.example.com/v1")

    monkeypatch.setattr(audio_overview_service.httpx, "AsyncClient", FakeClient)
    monkeypatch.setattr(audio_overview_service.LLMRouter, "resolve", resolution)

    result = await audio_overview_service.synthesize_speech(
        db_session, owner, "采用方案 A。", voice="alloy", request_model="tts-test",
    )
    assert captured["url"] == "https://api.example.com/v1/audio/speech"
    assert captured["json"]["voice"] == "alloy"
    assert captured["json"]["model"] == "tts-test"
    assert captured["headers"]["Authorization"] == "Bearer test-key"
    assert base64.b64decode(result["audio_base64"]) == b"ID3fake-mp3"
    assert result["mime_type"] == "audio/mpeg"


@pytest.mark.asyncio
async def test_audio_overview_http_contract(client, db_session, test_user, monkeypatch):
    note = await _note(db_session, test_user)

    async def current_user():
        return test_user

    app.dependency_overrides[get_current_user] = current_user
    try:
        async def script(*_args, **_kwargs):
            return "采用方案 A，下周三上线。"

        monkeypatch.setattr(audio_overview_service, "build_overview_script", script)
        response = await client.post(f"/api/v1/notes/{note.id}/audio-overview")
        assert response.status_code == 200, response.text
        assert response.json()["script"].startswith("采用方案 A")

        async def unavailable(*_args, **_kwargs):
            raise audio_overview_service.TTSUnavailable("当前模型没有可用的语音合成端点")

        monkeypatch.setattr(audio_overview_service, "synthesize_speech", unavailable)
        audio = await client.post(f"/api/v1/notes/{note.id}/audio-overview/audio")
        assert audio.status_code == 503, audio.text
        assert audio.json()["detail"]["code"] == "tts_unavailable"
    finally:
        app.dependency_overrides.clear()
