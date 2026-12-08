"""录音转写/整理解耦与云端 ASR 断点续跑测试。"""
from __future__ import annotations

import importlib.util
import io
import json
import uuid
import wave
from contextlib import asynccontextmanager
from pathlib import Path

import pytest
import pytest_asyncio
from fastapi import BackgroundTasks, UploadFile
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

_spec = importlib.util.spec_from_file_location("_pipeline_sqlite_types", Path(__file__).parent / "sqlite_types.py")
_mod = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_mod)

from app.models.note.asr import NoteAsrSettings, NoteCommonTerm  # noqa: E402
from app.models.note.note import Note  # noqa: E402
from app.models.note.recording import NoteRecording, NoteTranscript  # noqa: E402
from app.models.user import User  # noqa: E402
from app.services.note.recording import NoteAsrSettingsService, NoteRecordingService, NoteTranscriptionService  # noqa: E402
from app.services.note.recording.configured_asr_client import ConfiguredAsrClient, ConfiguredAsrConfig  # noqa: E402

engine = create_async_engine("sqlite+aiosqlite:///:memory:")
Session = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)


@pytest_asyncio.fixture
async def db():
    async with engine.begin() as conn:
        for table in (User, Note, NoteRecording, NoteTranscript, NoteAsrSettings, NoteCommonTerm):
            await conn.run_sync(lambda sync, t=table: t.__table__.create(sync, checkfirst=True))
    async with Session() as session:
        yield session
    async with engine.begin() as conn:
        for table in reversed((User, Note, NoteRecording, NoteTranscript, NoteAsrSettings, NoteCommonTerm)):
            await conn.run_sync(lambda sync, t=table: t.__table__.drop(sync, checkfirst=True))


async def user(db, name="pipeline@test.com"):
    row = User(email=name, password_hash="x", name=name)
    db.add(row)
    await db.commit()
    return row


def session_context(session):
    @asynccontextmanager
    async def factory():
        yield session
    return factory


async def recording(db, owner, status="Uploaded"):
    row = NoteRecording(user_id=owner.id, file_name="a.webm", file_size=1, storage_path=f"{uuid.uuid4()}.webm", status=status)
    db.add(row)
    await db.commit()
    return row


async def return_value(value):
    return value


@pytest.mark.asyncio
@pytest.mark.parametrize("segments", [[], [object()]])
async def test_empty_transcription_fails_without_refining(db, monkeypatch, segments):
    from app.services.note.recording.transcription_service import TranscriptSegment
    from app.services.note.recording import transcript_refinement_service as trs

    owner = await user(db)
    row = await recording(db, owner)

    class FakeTranscriber:
        _language = "zh"
        _asr_mode = "local"
        _model_size = "small"

        async def transcribe(self, storage_path, progress_callback=None):
            return [] if not segments else [TranscriptSegment(0, 1, "")]

    async def forbidden(*args, **kwargs):
        raise AssertionError("转写不得自动整理")

    monkeypatch.setattr("app.database.AsyncSessionLocal", session_context(db))
    monkeypatch.setattr(NoteTranscriptionService, "create", classmethod(lambda cls, session: return_value(FakeTranscriber())))
    monkeypatch.setattr(trs, "apply_refinement_to_recording", forbidden)
    service = NoteRecordingService()
    _, run_id = await service.start_transcription(db, row.id)
    await service.run_transcription(row.id, run_id)
    refreshed = await db.get(NoteRecording, row.id)
    assert refreshed.status == "Failed"
    assert refreshed.progress_pct == 0
    assert "为空" in refreshed.error_message
    assert refreshed.refinement_status == "idle"


@pytest.mark.asyncio
async def test_transcription_success_does_not_auto_refine(db, monkeypatch):
    from app.services.note.recording import transcript_refinement_service as trs
    from app.services.note.recording.transcription_service import TranscriptSegment

    owner = await user(db)
    row = await recording(db, owner)

    class FakeTranscriber:
        _language = "zh"
        _asr_mode = "local"
        _model_size = "small"

        async def transcribe(self, storage_path, progress_callback=None):
            return [TranscriptSegment(0, 2, "原始識別文本")]

    async def forbidden(*args, **kwargs):
        raise AssertionError("转写不得自动整理")

    monkeypatch.setattr("app.database.AsyncSessionLocal", session_context(db))
    monkeypatch.setattr(NoteTranscriptionService, "create", classmethod(lambda cls, session: return_value(FakeTranscriber())))
    monkeypatch.setattr(trs, "apply_refinement_to_recording", forbidden)
    service = NoteRecordingService()
    _, run_id = await service.start_transcription(db, row.id)
    await service.run_transcription(row.id, run_id)
    refreshed = await db.get(NoteRecording, row.id)
    segments = await service.get_full_transcript(db, row.id)
    assert refreshed.status == "Transcribed" and refreshed.progress_pct == 100
    assert refreshed.refinement_status == "idle" and refreshed.asr_source == "local"
    assert segments[0].raw_text == "原始識別文本" and segments[0].is_draft is False


@pytest.mark.asyncio
async def test_refinement_failure_preserves_original(db, monkeypatch):
    from app.services.note.recording import transcript_refinement_service as trs

    owner = await user(db)
    row = await recording(db, owner, "Transcribed")
    db.add(NoteTranscript(recording_id=row.id, text="原始转写", raw_text="原始 ASR", start_time=0, end_time=1))
    await db.commit()
    service = NoteRecordingService()
    _, run_id = await service.start_refinement(db, row.id, user_id=owner.id)

    async def fail(*args, **kwargs):
        raise RuntimeError("模型服务不可用")

    monkeypatch.setattr("app.database.AsyncSessionLocal", session_context(db))
    monkeypatch.setattr(trs.TranscriptRefinementService, "refine", fail)
    await service.run_refinement(row.id, owner.id, run_id)
    await db.refresh(row)
    refreshed = row
    rows = (await db.execute(NoteTranscript.__table__.select())).all()
    assert refreshed.refinement_status == "failed"
    assert "模型服务不可用" in refreshed.refinement_error
    assert len(rows) == 1 and rows[0].is_deleted is False
    assert rows[0].text == "原始转写" and rows[0].raw_text == "原始 ASR"


@pytest.mark.asyncio
async def test_draft_cannot_be_refined(db):
    from app.services.note.recording.transcript_refinement_service import NoteRefinementError, apply_refinement_to_recording

    owner = await user(db)
    row = await recording(db, owner)
    db.add(NoteTranscript(recording_id=row.id, text="草稿", raw_text="草稿", is_draft=True))
    await db.commit()
    with pytest.raises(NoteRefinementError, match="非草稿"):
        await apply_refinement_to_recording(db, row.id, user_id=owner.id, run_id=uuid.uuid4())


@pytest.mark.asyncio
async def test_refinement_dispatch_receives_user_id(db, monkeypatch):
    from app.services.note.recording import transcript_refinement_service as trs

    owner = await user(db)
    row = await recording(db, owner)
    row.refinement_status = "processing"
    row.refinement_run_id = uuid.uuid4()
    db.add(NoteTranscript(recording_id=row.id, text="需要整理的原始转写内容", start_time=0, end_time=2))
    await db.commit()
    seen = {}

    async def fake_dispatch(session, **kwargs):
        seen.update(kwargs)
        return '[{"start":0,"end":2,"text":"整理后的内容"}]', "model"

    monkeypatch.setattr("app.services.note.recording.llm_dispatch.dispatch_llm", fake_dispatch)
    await trs.apply_refinement_to_recording(db, row.id, model="model", user_id=owner.id, run_id=row.refinement_run_id)
    assert seen["user_id"] == owner.id


@pytest.mark.asyncio
@pytest.mark.parametrize("auto,has_draft,expected_tasks", [
    (False, True, 0), (False, False, 1), (True, True, 1), (True, False, 1),
])
async def test_upload_draft_auto_policy(db, test_user, monkeypatch, auto, has_draft, expected_tasks):
    from unittest.mock import AsyncMock
    from app.routers.note.recordings import upload_recording

    async def fake_create(session, **kwargs):
        return await recording(session, test_user)

    monkeypatch.setattr("app.routers.note.recordings._recording_service.create_recording", fake_create)
    monkeypatch.setattr(NoteAsrSettingsService, "get_effective_settings", AsyncMock(return_value={"auto_transcribe": auto}))
    tasks = BackgroundTasks()
    transcripts = json.dumps([{"text": "只有开头的草稿", "start_time": 0, "end_time": 1}]) if has_draft else None
    result = await upload_recording(
        background_tasks=tasks,
        file=UploadFile(filename="a.webm", file=io.BytesIO(b"abc"), headers={"content-type": "audio/webm"}),
        transcripts=transcripts, duration_seconds=120.0, language="zh-CN", db=db, user=test_user,
    )
    assert len(tasks.tasks) == expected_tasks
    assert result["status"] == ("Transcribing" if expected_tasks else "Uploaded")
    if expected_tasks:
        assert tasks.tasks[0].args[1] is not None
    rows = (await db.execute(NoteTranscript.__table__.select())).all()
    assert bool(rows) is has_draft
    if rows:
        assert rows[0].is_draft is True and rows[0].raw_text == "只有开头的草稿"


@pytest.mark.asyncio
@pytest.mark.parametrize("status,expected_tasks", [("Uploaded", 1), ("Failed", 1), ("Transcribing", 0)])
async def test_transcribe_route_state_machine(db, test_user, monkeypatch, status, expected_tasks):
    from unittest.mock import AsyncMock
    from app.exceptions import BadRequestException
    from app.routers.note.recordings import transcribe_recording

    row = await recording(db, test_user, status)
    monkeypatch.setattr("app.routers.note.recordings._validate_transcription_config", AsyncMock())
    tasks = BackgroundTasks()
    result = await transcribe_recording(row.id, tasks, db=db, user=test_user)
    assert len(tasks.tasks) == expected_tasks
    assert result["status"] == ("Transcribing" if status != "Transcribing" else status)
    if expected_tasks:
        assert tasks.tasks[0].args == (row.id, row.asr_run_id)

    row.status = "Transcribed"
    await db.commit()
    with pytest.raises(BadRequestException, match="仅 Uploaded 或 Failed"):
        await transcribe_recording(row.id, BackgroundTasks(), db=db, user=test_user)


@pytest.mark.asyncio
async def test_refine_route_passes_owner_to_background(db, test_user, monkeypatch):
    from app.routers.note.recordings import refine_recording

    row = await recording(db, test_user, "Transcribed")
    db.add(NoteTranscript(recording_id=row.id, text="服务端转写", raw_text="服务端转写", start_time=0, end_time=1))
    await db.commit()
    seen = []

    async def background(recording_id, user_id, run_id):
        seen.append((recording_id, user_id, run_id))

    monkeypatch.setattr("app.routers.note.recordings._run_refinement_safe", background)
    tasks = BackgroundTasks()
    result = await refine_recording(row.id, tasks, db=db, user=test_user)
    assert result["refinement_status"] == "processing"
    assert tasks.tasks[0].args == (row.id, test_user.id, row.refinement_run_id)


@pytest.mark.asyncio
async def test_browser_draft_validation_keeps_old_rows(db, monkeypatch):
    owner = await user(db)
    row = await recording(db, owner)
    original = NoteTranscript(recording_id=row.id, text="原转写", raw_text="原 ASR", start_time=0, end_time=1)
    db.add(original)
    await db.commit()
    service = NoteRecordingService()
    with pytest.raises(ValueError, match="分段必须是对象"):
        await service.save_browser_transcripts(db, row.id, ["坏数据"])
    refreshed = await db.get(NoteRecording, row.id)
    rows = await service.get_full_transcript(db, row.id)
    assert refreshed.status == "Uploaded" and refreshed.asr_source is None
    assert len(rows) == 1 and rows[0].id == original.id

    await service.save_browser_transcripts(db, row.id, [{"text": "草稿", "start_time": 0, "end_time": 1}])
    refreshed = await db.get(NoteRecording, row.id)
    rows = await service.get_full_transcript(db, row.id)
    assert refreshed.status == "Uploaded" and refreshed.progress_pct == 0
    assert refreshed.asr_source == "browser" and rows[0].is_draft is True


def configured_service():
    service = NoteTranscriptionService()
    service._configured_config = ConfiguredAsrConfig(
        protocol="openai", model="whisper-1", endpoint="https://example.test/v1/audio/transcriptions",
        api_key="secret", chunk_seconds=30, language="zh",
    )
    service._configured_signature = "signature"
    return service


@pytest.mark.asyncio
async def test_configured_checkpoint_resumes_next_chunk(tmp_path, monkeypatch):
    service = configured_service()
    source = tmp_path / "source.webm"
    source.write_bytes(b"audio")
    monkeypatch.setattr(service, "probe_duration_exact", staticmethod(lambda path: 65.25))

    def extract(src, dst, start, end):
        dst.write_bytes(b"wav")

    monkeypatch.setattr(service, "_extract_wav_chunk", staticmethod(extract))
    checkpoints = []
    offsets = []
    fail_once = True

    class FakeClient:
        def __init__(self, config):
            pass

        async def transcribe_chunk(self, path, *, offset, duration):
            nonlocal fail_once
            offsets.append(offset)
            if offset == 30 and fail_once:
                fail_once = False
                raise RuntimeError("chunk failed")
            return [{"start": offset, "end": offset + 1, "text": f"第{offset}片"}]

    async def save(value):
        checkpoints.append(value)

    monkeypatch.setattr("app.services.note.recording.configured_asr_client.ConfiguredAsrClient", FakeClient)
    with pytest.raises(RuntimeError, match="chunk failed"):
        await service._transcribe_configured(source, checkpoint_callback=save)
    assert offsets == [0, 30]
    assert checkpoints[0]["next_chunk"] == 1
    assert checkpoints[0]["total_chunks"] == 3
    assert checkpoints[0]["chunk_seconds"] == 30
    assert checkpoints[0]["signature"] == "signature"
    assert checkpoints[0]["segments"][0]["text"] == "第0片"

    offsets.clear()
    result = await service._transcribe_configured(source, checkpoint=checkpoints[0], checkpoint_callback=save)
    assert offsets == [30, 60]
    assert [seg.text for seg in result] == ["第0片", "第30片", "第60片"]
    assert checkpoints[-1]["next_chunk"] == 3


@pytest.mark.asyncio
async def test_invalid_checkpoint_timestamps_restart(tmp_path, monkeypatch):
    service = configured_service()
    source = tmp_path / "source.webm"
    source.write_bytes(b"audio")
    monkeypatch.setattr(service, "probe_duration_exact", staticmethod(lambda path: 31.5))
    monkeypatch.setattr(service, "_extract_wav_chunk", staticmethod(lambda src, dst, start, end: dst.write_bytes(b"wav")))
    offsets = []

    class FakeClient:
        async def transcribe_chunk(self, path, *, offset, duration):
            offsets.append(offset)
            return [{"start": offset, "end": offset + 1, "text": "文本"}]

    service._configured_client = FakeClient()
    invalid = {
        "signature": "signature", "next_chunk": 1, "total_chunks": 2, "chunk_seconds": 30,
        "segments": [{"start": "nan", "end": 1, "text": "坏断点"}],
    }
    result = await service._transcribe_configured(source, checkpoint=invalid)
    assert offsets == [0, 30]
    assert [seg.text for seg in result] == ["文本", "文本"]


@pytest.mark.asyncio
async def test_checkpoint_commit_survives_failure_and_resumes(db, monkeypatch):
    owner = await user(db)
    row = await recording(db, owner)
    transcriber = configured_service()
    transcriber._asr_mode = "configured"
    transcriber._language = "zh"
    transcriber._configured_model = "whisper-1"
    transcriber.probe_duration_exact = staticmethod(lambda path: 65.25)
    transcriber._extract_wav_chunk = staticmethod(lambda src, dst, start, end: dst.write_bytes(b"wav"))
    fail_once = True
    offsets = []

    class FakeClient:
        async def transcribe_chunk(self, path, *, offset, duration):
            nonlocal fail_once
            offsets.append(offset)
            if offset == 30 and fail_once:
                fail_once = False
                raise RuntimeError("cloud failed")
            return [{"start": offset, "end": offset + 1, "text": f"第{offset}片"}]

    transcriber._configured_client = FakeClient()

    async def load_configured(session):
        return None

    transcriber.load_configured = load_configured
    monkeypatch.setattr("app.database.AsyncSessionLocal", session_context(db))
    monkeypatch.setattr(NoteTranscriptionService, "create", classmethod(lambda cls, session: return_value(transcriber)))
    service = NoteRecordingService()
    service._update_progress_sync = lambda recording_id, run_id, pct: None
    _, run_id = await service.start_transcription(db, row.id)
    await service.run_transcription(row.id, run_id)
    refreshed = await db.get(NoteRecording, row.id)
    assert refreshed.status == "Failed" and refreshed.asr_checkpoint["next_chunk"] == 1

    offsets.clear()
    _, resumed_run_id = await service.start_transcription(db, row.id)
    await service.run_transcription(row.id, resumed_run_id)
    refreshed = await db.get(NoteRecording, row.id)
    rows = await service.get_full_transcript(db, row.id)
    assert offsets == [30, 60]
    assert refreshed.status == "Transcribed" and refreshed.progress_pct == 100
    assert refreshed.refinement_status == "idle"
    assert [item.raw_text for item in rows] == ["第0片", "第30片", "第60片"]


@pytest.mark.asyncio
async def test_configured_signature_change_restarts(tmp_path, monkeypatch):
    service = configured_service()
    source = tmp_path / "source.webm"
    source.write_bytes(b"audio")
    monkeypatch.setattr(service, "probe_duration_exact", staticmethod(lambda path: 31.5))
    monkeypatch.setattr(service, "_extract_wav_chunk", staticmethod(lambda src, dst, start, end: dst.write_bytes(b"wav")))
    offsets = []

    class FakeClient:
        def __init__(self, config):
            pass

        async def transcribe_chunk(self, path, *, offset, duration):
            offsets.append(offset)
            return [{"start": offset, "end": offset + 1, "text": "文本"}]

    monkeypatch.setattr("app.services.note.recording.configured_asr_client.ConfiguredAsrClient", FakeClient)
    old = {"signature": "old", "next_chunk": 1, "total_chunks": 2, "chunk_seconds": 30, "segments": [{"start": 0, "end": 1, "text": "旧"}]}
    result = await service._transcribe_configured(source, checkpoint=old)
    assert offsets == [0, 30]
    assert all(seg.text == "文本" for seg in result)


@pytest.mark.asyncio
async def test_configured_empty_chunks_advance_but_all_empty_fails(tmp_path, monkeypatch):
    from app.services.note.recording.configured_asr_client import ConfiguredAsrError
    from app.services.note.recording.transcription_service import NoteTranscriptionError

    service = configured_service()
    source = tmp_path / "source.webm"
    source.write_bytes(b"audio")
    monkeypatch.setattr(service, "probe_duration_exact", staticmethod(lambda path: 31.5))
    monkeypatch.setattr(service, "_extract_wav_chunk", staticmethod(lambda src, dst, start, end: dst.write_bytes(b"wav")))
    offsets = []
    checkpoints = []
    responses = iter(([], [{"start": 30, "end": 31, "text": "有内容"}]))

    class FakeClient:
        async def transcribe_chunk(self, path, *, offset, duration):
            offsets.append(offset)
            return next(responses)

    service._configured_client = FakeClient()

    async def save(value):
        checkpoints.append(value)

    result = await service._transcribe_configured(source, checkpoint_callback=save)
    assert offsets == [0, 30]
    assert [checkpoint["next_chunk"] for checkpoint in checkpoints] == [1, 2]
    assert [seg.text for seg in result] == ["有内容"]

    class EmptyClient:
        async def transcribe_chunk(self, path, *, offset, duration):
            return []

    service._configured_client = EmptyClient()
    checkpoints.clear()
    with pytest.raises(NoteTranscriptionError, match="静音"):
        await service._transcribe_configured(source, checkpoint_callback=save)
    assert checkpoints[-1]["next_chunk"] == 2


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", ["network", "http", "json", "protocol"])
async def test_configured_bad_response_does_not_advance_checkpoint(tmp_path, monkeypatch, failure):
    import httpx
    from app.services.note.recording.configured_asr_client import ConfiguredAsrError
    from app.services.note.recording.transcription_service import NoteTranscriptionError

    real_client = ConfiguredAsrClient
    service = configured_service()
    source = tmp_path / "source.webm"
    source.write_bytes(b"audio")
    monkeypatch.setattr(service, "probe_duration_exact", staticmethod(lambda path: 65.25))
    monkeypatch.setattr(service, "_extract_wav_chunk", staticmethod(lambda src, dst, start, end: dst.write_bytes(b"wav")))
    calls = 0
    checkpoints = []

    class Response:
        text = "bad response"

        def __init__(self):
            self.status_code = 500 if failure == "http" else 200

        def json(self):
            if failure == "json":
                raise ValueError("invalid json")
            return {} if failure == "protocol" else {"text": ""}

    class HttpClient:
        def __init__(self, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            pass

        async def post(self, url, **kwargs):
            if failure == "network":
                raise httpx.ConnectError("offline")
            return Response()

    class Client:
        def __init__(self, config):
            pass

        async def transcribe_chunk(self, path, *, offset, duration):
            nonlocal calls
            calls += 1
            if calls == 1:
                return [{"start": offset, "end": offset + 1, "text": "第一片"}]
            client = real_client(ConfiguredAsrConfig(
                protocol="openai", model="whisper-1", endpoint="https://example.test", api_key="secret",
            ))
            return client.parse_segments(await client._post(path, verbose=False), "openai")

    monkeypatch.setattr("app.services.note.recording.configured_asr_client.httpx.AsyncClient", HttpClient)
    service._configured_client = Client(service._configured_config)

    async def save(value):
        checkpoints.append(value)

    with pytest.raises((ConfiguredAsrError, NoteTranscriptionError)):
        await service._transcribe_configured(source, checkpoint_callback=save)
    assert calls == 2
    assert len(checkpoints) == 1 and checkpoints[0]["next_chunk"] == 1


@pytest.mark.asyncio
async def test_stale_transcription_cannot_overwrite_new_run(db, monkeypatch):
    from app.services.note.recording.transcription_service import TranscriptSegment

    owner = await user(db)
    row = await recording(db, owner)
    service = NoteRecordingService()
    _, old_run = await service.start_transcription(db, row.id)

    class FakeTranscriber:
        _language = "zh"
        _asr_mode = "local"
        _model_size = "small"

        async def transcribe(self, storage_path, progress_callback=None):
            await db.execute(update(NoteRecording).where(NoteRecording.id == row.id).values(
                asr_run_id=uuid.uuid4(), status="Transcribing", progress_pct=42,
            ))
            await db.commit()
            return [TranscriptSegment(0, 1, "旧任务结果")]

    monkeypatch.setattr("app.database.AsyncSessionLocal", session_context(db))
    monkeypatch.setattr(NoteTranscriptionService, "create", classmethod(lambda cls, session: return_value(FakeTranscriber())))
    await service.run_transcription(row.id, old_run)
    await db.refresh(row)
    refreshed = row
    assert refreshed.status == "Transcribing" and refreshed.progress_pct == 42
    assert refreshed.asr_run_id != old_run
    assert await service.get_full_transcript(db, row.id) == []


@pytest.mark.asyncio
async def test_stale_checkpoint_cannot_overwrite_new_run(db, monkeypatch):
    owner = await user(db)
    row = await recording(db, owner)
    service = NoteRecordingService()
    _, old_run = await service.start_transcription(db, row.id)
    new_run = uuid.uuid4()
    transcriber = configured_service()
    transcriber._asr_mode = "configured"
    transcriber._language = "zh"
    transcriber._configured_model = "whisper-1"

    async def fake_configured(target, progress_callback=None, *, checkpoint=None, checkpoint_callback=None):
        await checkpoint_callback({"signature": "old", "next_chunk": 1})
        await db.execute(update(NoteRecording).where(NoteRecording.id == row.id).values(
            asr_run_id=new_run, asr_checkpoint={"signature": "new"}, status="Transcribing",
        ))
        await db.commit()
        await checkpoint_callback({"signature": "old", "next_chunk": 2})
        raise AssertionError("旧代次必须在第二次断点写入时退出")

    transcriber._transcribe_configured = fake_configured

    async def no_configured_load(session):
        return None

    transcriber.load_configured = no_configured_load
    monkeypatch.setattr("app.database.AsyncSessionLocal", session_context(db))
    monkeypatch.setattr(NoteTranscriptionService, "create", classmethod(lambda cls, session: return_value(transcriber)))
    await service.run_transcription(row.id, old_run)
    await db.refresh(row)
    assert row.asr_run_id == new_run and row.asr_checkpoint == {"signature": "new"}
    assert row.status == "Transcribing" and await service.get_full_transcript(db, row.id) == []


@pytest.mark.asyncio
async def test_stale_transcription_failure_cannot_overwrite_new_run(db, monkeypatch):
    owner = await user(db)
    row = await recording(db, owner)
    service = NoteRecordingService()
    _, old_run = await service.start_transcription(db, row.id)

    class FakeTranscriber:
        _language = "zh"
        _asr_mode = "local"
        _model_size = "small"

        async def transcribe(self, storage_path, progress_callback=None):
            await db.execute(update(NoteRecording).where(NoteRecording.id == row.id).values(
                asr_run_id=uuid.uuid4(), status="Transcribing", progress_pct=42,
            ))
            await db.commit()
            raise RuntimeError("旧任务失败")

    monkeypatch.setattr("app.database.AsyncSessionLocal", session_context(db))
    monkeypatch.setattr(NoteTranscriptionService, "create", classmethod(lambda cls, session: return_value(FakeTranscriber())))
    await service.run_transcription(row.id, old_run)
    refreshed = await db.get(NoteRecording, row.id)
    assert refreshed.status == "Transcribing" and refreshed.progress_pct == 42
    assert refreshed.error_message is None


@pytest.mark.asyncio
async def test_stale_refinement_preserves_new_run_and_original(db, monkeypatch):
    from app.services.note.recording import transcript_refinement_service as trs

    owner = await user(db)
    row = await recording(db, owner, "Transcribed")
    db.add(NoteTranscript(recording_id=row.id, text="原始转写", raw_text="原始 ASR", start_time=0, end_time=1))
    await db.commit()
    service = NoteRecordingService()
    _, old_run = await service.start_refinement(db, row.id, user_id=owner.id)
    new_run = uuid.uuid4()

    async def fake_refine(*args, **kwargs):
        await db.execute(update(NoteRecording).where(NoteRecording.id == row.id).values(refinement_run_id=new_run))
        await db.commit()
        return [trs.RefinedSegment(0, 1, "旧整理结果")]

    monkeypatch.setattr("app.database.AsyncSessionLocal", session_context(db))
    monkeypatch.setattr(trs.TranscriptRefinementService, "refine", fake_refine)
    await service.run_refinement(row.id, owner.id, old_run)
    await db.refresh(row)
    refreshed = row
    rows = await service.get_full_transcript(db, row.id)
    assert refreshed.refinement_run_id == new_run
    assert refreshed.refinement_status == "processing" and refreshed.refinement_error is None
    assert len(rows) == 1 and rows[0].text == "原始转写" and rows[0].raw_text == "原始 ASR"


@pytest.mark.asyncio
async def test_retranscribe_conflict_and_duplicate_refine_are_idempotent(db, test_user, monkeypatch):
    from unittest.mock import AsyncMock
    from app.exceptions import ConflictException
    from app.routers.note.recordings import refine_recording, retranscribe_recording

    row = await recording(db, test_user, "Transcribing")
    monkeypatch.setattr("app.routers.note.recordings._validate_transcription_config", AsyncMock())
    with pytest.raises(ConflictException):
        await retranscribe_recording(row.id, BackgroundTasks(), db=db, user=test_user)

    row.status = "Transcribed"
    row.refinement_status = "processing"
    row.refinement_run_id = uuid.uuid4()
    await db.commit()
    tasks = BackgroundTasks()
    result = await refine_recording(row.id, tasks, db=db, user=test_user)
    assert result["refinement_status"] == "processing" and tasks.tasks == []


def test_silent_wav_is_one_second():
    import tempfile
    payload = ConfiguredAsrClient.silent_wav()
    with tempfile.NamedTemporaryFile(suffix=".wav") as file:
        file.write(payload)
        file.flush()
        with wave.open(file.name, "rb") as wav:
            assert wav.getframerate() == 16000
            assert wav.getnchannels() == 1
            assert wav.getnframes() == 16000
