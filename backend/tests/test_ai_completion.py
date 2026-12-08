from __future__ import annotations

import asyncio

import pytest

from app.services.ai.completion_service import CompletionService
from app.services.note.note_service import NoteService


async def _note(db, user, *, encrypted=False):
    return await NoteService.create_note(db, {
        "title": "补全测试",
        "note_type": "rich_text",
        "content": {"blocks": []},
        "is_encrypted": encrypted,
        "created_by": user.id,
        "updated_by": user.id,
    })


@pytest.mark.asyncio
async def test_completion_never_returns_provider_error_text(db_session, test_user, monkeypatch):
    note = await _note(db_session, test_user)

    async def error_text(*args, **kwargs):
        return "OpenAI 请求失败：Client error '400 Bad Request'", "broken-model"

    monkeypatch.setattr(
        "app.services.ai.completion_service.dispatch_llm", error_text,
    )
    result = await CompletionService.complete(
        db_session, test_user.id, note_id=note.id, text="今天准备", run_id="run-error-1",
    )
    assert result["text"] == ""
    assert result["degraded"] == "provider_error"


@pytest.mark.asyncio
async def test_completion_degrades_when_model_call_raises(db_session, test_user, monkeypatch):
    note = await _note(db_session, test_user)

    async def boom(*args, **kwargs):
        raise RuntimeError("upstream down")

    monkeypatch.setattr(
        "app.services.ai.completion_service.dispatch_llm", boom,
    )
    result = await CompletionService.complete(
        db_session, test_user.id, note_id=note.id, text="今天准备", run_id="run-error-2",
    )
    assert result["text"] == ""
    assert result["degraded"] == "model_unavailable"


@pytest.mark.asyncio
async def test_completion_is_short_and_stops_at_punctuation(db_session, test_user, monkeypatch):
    note = await _note(db_session, test_user)

    async def fake_dispatch(*args, **kwargs):
        assert kwargs["max_tokens"] == 80
        return "完成初稿。后面不再输出", "test-model"

    monkeypatch.setattr(
        "app.services.ai.completion_service.dispatch_llm",
        fake_dispatch,
    )
    result = await CompletionService.complete(
        db_session, test_user.id, note_id=note.id, text="今天准备", run_id="run-complete-1",
    )
    assert result["text"] == "完成初稿。"


@pytest.mark.asyncio
async def test_completion_rejects_encrypted_note(db_session, test_user):
    note = await _note(db_session, test_user, encrypted=True)
    with pytest.raises(PermissionError):
        await CompletionService.complete(
            db_session, test_user.id, note_id=note.id, text="秘密", run_id="run-complete-2",
        )


@pytest.mark.asyncio
async def test_new_run_cancels_previous_completion(db_session, test_user, monkeypatch):
    note = await _note(db_session, test_user)

    started = asyncio.Event()

    async def fake_dispatch(*args, **kwargs):
        started.set()
        if "第二段" in kwargs["user_prompt"]:
            return "新结果", "test-model"
        await asyncio.sleep(30)
        return "不应返回", "test-model"

    monkeypatch.setattr(
        "app.services.ai.completion_service.dispatch_llm",
        fake_dispatch,
    )

    async def fake_get_note(db, note_id):
        return note

    monkeypatch.setattr(
        "app.services.ai.completion_service.NoteService.get_note",
        fake_get_note,
    )
    first = asyncio.create_task(CompletionService.complete(
        db_session, test_user.id, note_id=note.id, text="第一段", run_id="run-complete-3",
    ))
    await asyncio.wait_for(started.wait(), timeout=1)
    result = await CompletionService.complete(
        db_session, test_user.id, note_id=note.id, text="第二段", run_id="run-complete-4",
    )
    assert await first == {"runId": "run-complete-3", "text": "", "cancelled": True}
    assert result["runId"] == "run-complete-4"
