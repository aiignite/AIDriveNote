"""笔记录音上传、转写与整理编排。"""
from __future__ import annotations

import asyncio
import logging
import math
import uuid
from typing import Any, BinaryIO

from sqlalchemy import delete as sql_delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.note.note import Note
from app.models.note.recording import NoteRecording, NoteTranscript
from app.services.note.recording.audio_storage import (
    build_storage_path, delete_recording_file, save_recording_file,
)
from app.services.note.recording.transcription_service import NoteTranscriptionError, NoteTranscriptionService

logger = logging.getLogger(__name__)
_GLOBAL_TRANSCRIPTION_SEMAPHORE = asyncio.Semaphore(1)


class RecordingConflict(RuntimeError):
    """同一录音已有任务正在处理。"""


class _StaleRecordingRun(RuntimeError):
    """任务代次已被新任务替换，必须停止写回。"""


class NoteRecordingService:
    def __init__(self) -> None:
        self._semaphore = _GLOBAL_TRANSCRIPTION_SEMAPHORE
        self._latest_progress: dict[tuple[uuid.UUID, uuid.UUID], int] = {}
        self._main_loop: asyncio.AbstractEventLoop | None = None

    async def _assert_note_owner(self, db: AsyncSession, note_id: uuid.UUID, user_id: uuid.UUID) -> Note | None:
        note = (await db.execute(select(Note).where(Note.id == note_id, Note.is_deleted == False))).scalar_one_or_none()  # noqa: E712
        if note is None:
            raise PermissionError(f"note {note_id} not found")
        owner = getattr(note, "user_id", None) or getattr(note, "created_by", None)
        if owner is not None and owner != user_id:
            raise PermissionError(f"user {user_id} does not own note {note_id}")
        return note

    async def create_recording(
        self, db: AsyncSession, *, note_id: uuid.UUID | None, user_id: uuid.UUID,
        file_obj: BinaryIO, file_name: str, mime_type: str | None, max_bytes: int,
    ) -> NoteRecording:
        if note_id is not None:
            await self._assert_note_owner(db, note_id, user_id)
        recording_id = uuid.uuid4()
        storage_path = build_storage_path(str(recording_id), file_name)
        save_recording_file(file_obj, storage_path, max_bytes=max_bytes)
        try:
            duration = NoteTranscriptionService.probe_duration_seconds(storage_path)
        except Exception:
            duration = -1
        from app.services.note.recording.audio_storage import absolute_path
        from app.services.note.recording.asr_settings_service import NoteAsrSettingsService
        defaults = NoteAsrSettingsService._env_defaults()
        try:
            size = absolute_path(storage_path).stat().st_size
        except OSError:
            size = 0
        recording = NoteRecording(
            id=recording_id, note_id=note_id, user_id=user_id, file_name=file_name,
            file_size=size,
            duration_seconds=duration if duration > 0 else None, mime_type=mime_type,
            storage_path=storage_path, status="Uploaded", progress_pct=0,
            model_size=defaults.get("model"), language=defaults.get("language") or None,
            refinement_status="idle", is_deleted=False,
        )
        db.add(recording)
        await db.commit()
        return await self.get_recording_detail(db, recording.id)

    async def start_transcription(
        self, db: AsyncSession, recording_id: uuid.UUID, *, user_id: uuid.UUID | None = None,
    ) -> tuple[NoteRecording | None, uuid.UUID | None]:
        """用条件更新领取转写任务；重复调用正在转写的录音不会新建代次。"""
        run_id = uuid.uuid4()
        stmt = update(NoteRecording).where(
            NoteRecording.id == recording_id,
            NoteRecording.is_deleted == False,  # noqa: E712
            NoteRecording.status.in_(("Uploaded", "Failed")),
        )
        if user_id is not None:
            stmt = stmt.where(NoteRecording.user_id == user_id)
        result = await db.execute(stmt.values(
            asr_run_id=run_id, status="Transcribing", progress_pct=1, error_message=None,
            refinement_status="idle", refinement_error=None, refinement_run_id=None,
        ))
        if result.rowcount != 1:
            await db.rollback()
            recording = await self.get_recording_detail(db, recording_id)
            if recording is None:
                return None, None
            if user_id is not None and recording.user_id != user_id:
                raise PermissionError(f"user {user_id} does not own recording {recording_id}")
            if recording.status == "Transcribing":
                return recording, None
            raise ValueError("仅 Uploaded 或 Failed 状态可以开始转写")
        await db.commit()
        return await self.get_recording_detail(db, recording_id), run_id

    async def run_transcription(self, recording_id: uuid.UUID, run_id: uuid.UUID) -> None:
        """执行指定代次的转写并保存 ASR 原文，不自动整理。"""
        from app.database import AsyncSessionLocal as SessionLocal

        self._main_loop = asyncio.get_running_loop()
        checkpoint = None
        async with SessionLocal() as db:
            recording = (await db.execute(select(NoteRecording).where(
                NoteRecording.id == recording_id,
                NoteRecording.is_deleted == False,  # noqa: E712
                NoteRecording.asr_run_id == run_id,
                NoteRecording.status == "Transcribing",
            ))).scalar_one_or_none()
            if recording is None:
                return
            storage_path = recording.storage_path
            checkpoint = recording.asr_checkpoint

        transcriber = None
        try:
            async with SessionLocal() as settings_db:
                transcriber = await NoteTranscriptionService.create(settings_db)
                if transcriber._asr_mode == "configured":
                    await transcriber.load_configured(settings_db)
            language = transcriber._language
            source = transcriber._asr_mode

            async def save_checkpoint(value: dict[str, Any]) -> None:
                async with SessionLocal() as db:
                    result = await db.execute(update(NoteRecording).where(
                        NoteRecording.id == recording_id,
                        NoteRecording.is_deleted == False,  # noqa: E712
                        NoteRecording.asr_run_id == run_id,
                        NoteRecording.status == "Transcribing",
                    ).values(asr_checkpoint=value))
                    await db.commit()
                    if result.rowcount != 1:
                        raise _StaleRecordingRun("转写代次已失效")

            async with self._semaphore:
                await self._assert_current_run(recording_id, run_id)
                if source == "configured":
                    if not (isinstance(checkpoint, dict) and checkpoint.get("signature") == transcriber._configured_signature):
                        checkpoint = None
                    segments = await transcriber._transcribe_configured(
                        NoteTranscriptionService._resolve_absolute(storage_path),
                        lambda pct: self._update_progress_sync(recording_id, run_id, pct),
                        checkpoint=checkpoint, checkpoint_callback=save_checkpoint,
                    )
                else:
                    segments = await transcriber.transcribe(
                        storage_path,
                        progress_callback=lambda pct: self._update_progress_sync(recording_id, run_id, pct),
                    )
            if not segments or not any(str(seg.text or "").strip() for seg in segments):
                raise NoteTranscriptionError("未识别到语音内容，转写结果为空")
            source = transcriber._asr_mode
        except _StaleRecordingRun:
            logger.info("stale transcription run exited: %s/%s", recording_id, run_id)
            return
        except Exception as exc:
            logger.warning("transcription failed for %s/%s: %s", recording_id, run_id, exc)
            async with SessionLocal() as db:
                await self._mark_failed(db, recording_id, run_id, str(exc))
            return

        async with SessionLocal() as db:
            try:
                result = await db.execute(update(NoteRecording).where(
                    NoteRecording.id == recording_id,
                    NoteRecording.is_deleted == False,  # noqa: E712
                    NoteRecording.asr_run_id == run_id,
                    NoteRecording.status == "Transcribing",
                ).values(
                    status="Transcribed", progress_pct=100, error_message=None,
                    asr_source=source, asr_checkpoint=None,
                    model_size=transcriber._configured_model if source == "configured" else transcriber._model_size,
                ))
                if result.rowcount != 1:
                    await db.rollback()
                    return
                # 条件 UPDATE 已锁定当前代次，替换分段与状态在同一事务提交。
                await self._replace_transcripts(db, recording_id, segments, language=language, source=source)
                await db.commit()
            except Exception as exc:
                await db.rollback()
                logger.exception("failed to save transcripts for %s/%s", recording_id, run_id)
                async with SessionLocal() as failed_db:
                    await self._mark_failed(failed_db, recording_id, run_id, f"转写结果保存失败：{exc}")
        self._latest_progress.pop((recording_id, run_id), None)

    async def run_refinement(
        self, recording_id: uuid.UUID, user_id: uuid.UUID, run_id: uuid.UUID,
    ) -> None:
        """后台执行指定代次的显式 AI 整理；失败时保留当前非草稿转写。"""
        from app.database import AsyncSessionLocal as SessionLocal
        from app.services.note.recording.transcript_refinement_service import apply_refinement_to_recording

        async with SessionLocal() as db:
            recording = (await db.execute(select(NoteRecording).where(
                NoteRecording.id == recording_id,
                NoteRecording.is_deleted == False,  # noqa: E712
                NoteRecording.user_id == user_id,
                NoteRecording.refinement_run_id == run_id,
                NoteRecording.refinement_status == "processing",
            ))).scalar_one_or_none()
            if recording is None:
                return
            try:
                count = await apply_refinement_to_recording(
                    db, recording_id, user_id=user_id, strict=True, run_id=run_id,
                )
                if count:
                    await db.execute(update(NoteRecording).where(
                        NoteRecording.id == recording_id,
                        NoteRecording.is_deleted == False,  # noqa: E712
                        NoteRecording.refinement_run_id == run_id,
                        NoteRecording.refinement_status == "processing",
                    ).values(refinement_status="completed", refinement_error=None))
                    await db.commit()
            except Exception as exc:
                await db.rollback()
                logger.warning("refinement failed for %s/%s: %s", recording_id, run_id, exc)
                async with SessionLocal() as failed_db:
                    await failed_db.execute(update(NoteRecording).where(
                        NoteRecording.id == recording_id,
                        NoteRecording.is_deleted == False,  # noqa: E712
                        NoteRecording.refinement_run_id == run_id,
                        NoteRecording.refinement_status == "processing",
                    ).values(
                        refinement_status="failed",
                        refinement_error=str(exc)[:2000] or "AI 整理失败",
                    ))
                    await failed_db.commit()

    async def _assert_current_run(self, recording_id: uuid.UUID, run_id: uuid.UUID) -> None:
        from app.database import AsyncSessionLocal as SessionLocal
        async with SessionLocal() as db:
            result = await db.execute(update(NoteRecording).where(
                NoteRecording.id == recording_id,
                NoteRecording.is_deleted == False,  # noqa: E712
                NoteRecording.asr_run_id == run_id,
                NoteRecording.status == "Transcribing",
            ).values(progress_pct=1))
            await db.commit()
            if result.rowcount != 1:
                raise _StaleRecordingRun("转写代次已失效")

    def _update_progress_sync(self, recording_id: uuid.UUID, run_id: uuid.UUID, pct: int) -> None:
        key = (recording_id, run_id)
        self._latest_progress[key] = max(0, min(100, int(pct)))
        loop = self._main_loop
        if loop is None or loop.is_closed():
            return
        try:
            if asyncio.get_running_loop() is loop:
                loop.create_task(self._update_progress(recording_id, run_id, pct))
            else:
                asyncio.run_coroutine_threadsafe(self._update_progress(recording_id, run_id, pct), loop)
        except RuntimeError:
            pass

    async def _update_progress(self, recording_id: uuid.UUID, run_id: uuid.UUID, pct: int) -> None:
        from app.database import AsyncSessionLocal as SessionLocal
        async with SessionLocal() as db:
            result = await db.execute(update(NoteRecording).where(
                NoteRecording.id == recording_id,
                NoteRecording.is_deleted == False,  # noqa: E712
                NoteRecording.asr_run_id == run_id,
                NoteRecording.status == "Transcribing",
            ).values(progress_pct=max(0, min(100, int(pct)))))
            await db.commit()
            if result.rowcount != 1:
                self._latest_progress.pop((recording_id, run_id), None)

    async def _mark_failed(
        self, db: AsyncSession, recording_id: uuid.UUID, run_id: uuid.UUID, message: str,
    ) -> None:
        await db.execute(update(NoteRecording).where(
            NoteRecording.id == recording_id,
            NoteRecording.is_deleted == False,  # noqa: E712
            NoteRecording.asr_run_id == run_id,
            NoteRecording.status == "Transcribing",
        ).values(status="Failed", error_message=message[:2000], progress_pct=0))
        await db.commit()

    async def _replace_transcripts(
        self, db: AsyncSession, recording_id: uuid.UUID, segments: list[Any], *, language: str | None = None, source: str = "local",
    ) -> None:
        from app.services.note.recording.transcript_refinement_service import _simplify_chinese
        await db.execute(sql_delete(NoteTranscript).where(NoteTranscript.recording_id == recording_id))
        await db.flush()
        for idx, seg in enumerate(segments):
            raw_text = str(seg.text or "").strip()
            if not raw_text:
                continue
            db.add(NoteTranscript(
                id=uuid.uuid4(), recording_id=recording_id, segment_index=idx,
                start_time=float(seg.start), end_time=float(seg.end), text=_simplify_chinese(raw_text),
                raw_text=raw_text, is_draft=False, confidence=getattr(seg, "confidence", None), language=language,
            ))
        await db.flush()

    async def save_browser_transcripts(
        self, db: AsyncSession, recording_id: uuid.UUID, segments: list[dict[str, Any]], *,
        duration_seconds: float | None = None, language: str | None = None,
    ) -> NoteRecording | None:
        """浏览器结果仅保存为草稿，录音保持待转写。"""
        from app.services.note.recording.transcript_refinement_service import _simplify_chinese

        normalized = []
        for seg in segments:
            if not isinstance(seg, dict):
                raise ValueError("浏览器转写分段必须是对象")
            raw_text = str(seg.get("text") or "").strip()
            if not raw_text:
                continue
            try:
                start = float(seg.get("start_time") or 0)
                end = float(seg.get("end_time") or 0)
            except (TypeError, ValueError) as exc:
                raise ValueError("浏览器转写分段时间无效") from exc
            if not math.isfinite(start) or not math.isfinite(end) or start < 0 or end < start:
                raise ValueError("浏览器转写分段时间无效")
            normalized.append((raw_text, start, end))

        recording = await self.get_recording_detail(db, recording_id)
        if recording is None:
            return None
        try:
            if duration_seconds is not None and math.isfinite(duration_seconds) and duration_seconds > 0:
                recording.duration_seconds = int(duration_seconds)
            await db.execute(sql_delete(NoteTranscript).where(NoteTranscript.recording_id == recording_id))
            await db.flush()
            for segment_index, (raw_text, start, end) in enumerate(normalized):
                db.add(NoteTranscript(
                    recording_id=recording_id, segment_index=segment_index,
                    start_time=start, end_time=end,
                    text=_simplify_chinese(raw_text), raw_text=raw_text, is_draft=True, language=language,
                ))
            recording.status = "Uploaded"
            recording.progress_pct = 0
            recording.error_message = None
            recording.asr_checkpoint = None
            recording.asr_source = "browser"
            recording.refinement_status = "idle"
            recording.refinement_error = None
            if language:
                recording.language = language
            await db.commit()
        except Exception:
            await db.rollback()
            raise
        return await self.get_recording_detail(db, recording_id)

    async def get_recording_detail(self, db: AsyncSession, recording_id: uuid.UUID) -> NoteRecording | None:
        result = await db.execute(select(NoteRecording).where(NoteRecording.id == recording_id, NoteRecording.is_deleted == False))  # noqa: E712
        return result.scalar_one_or_none()

    async def list_recordings(self, db: AsyncSession, *, note_id: uuid.UUID, user_id: uuid.UUID | None = None, limit: int = 50, offset: int = 0, status: str | None = None) -> list[NoteRecording]:
        if user_id is not None:
            await self._assert_note_owner(db, note_id, user_id)
        stmt = select(NoteRecording).where(NoteRecording.note_id == note_id, NoteRecording.is_deleted == False).order_by(NoteRecording.created_at.desc()).limit(limit).offset(offset)  # noqa: E712
        if status:
            stmt = stmt.where(NoteRecording.status == status)
        return list((await db.execute(stmt)).scalars().unique().all())

    async def list_user_recordings(self, db: AsyncSession, *, user_id: uuid.UUID, limit: int = 50, offset: int = 0, status: str | None = None) -> list[NoteRecording]:
        stmt = select(NoteRecording).where(NoteRecording.user_id == user_id, NoteRecording.is_deleted == False).order_by(NoteRecording.created_at.desc()).limit(limit).offset(offset)  # noqa: E712
        if status:
            stmt = stmt.where(NoteRecording.status == status)
        return list((await db.execute(stmt)).scalars().unique().all())

    async def get_full_transcript(self, db: AsyncSession, recording_id: uuid.UUID) -> list[NoteTranscript]:
        result = await db.execute(select(NoteTranscript).where(NoteTranscript.recording_id == recording_id, NoteTranscript.is_deleted == False).order_by(NoteTranscript.segment_index.asc()))  # noqa: E712
        return list(result.scalars().all())

    async def delete_recording(self, db: AsyncSession, recording_id: uuid.UUID, *, user_id: uuid.UUID | None = None) -> bool:
        recording = await self.get_recording_detail(db, recording_id)
        if recording is None:
            return False
        if user_id is not None and recording.user_id != user_id:
            raise PermissionError(f"user {user_id} does not own recording {recording_id}")
        recording.is_deleted = True
        await db.commit()
        try:
            delete_recording_file(recording.storage_path)
        except Exception:
            logger.exception("delete file failed for recording %s", recording_id)
        return True

    async def retranscribe(
        self, db: AsyncSession, recording_id: uuid.UUID, *, user_id: uuid.UUID | None = None,
    ) -> tuple[NoteRecording | None, uuid.UUID | None]:
        """原子重转写：领取新代次并清空旧转写和断点。"""
        run_id = uuid.uuid4()
        stmt = update(NoteRecording).where(
            NoteRecording.id == recording_id,
            NoteRecording.is_deleted == False,  # noqa: E712
            NoteRecording.status != "Transcribing",
        )
        if user_id is not None:
            stmt = stmt.where(NoteRecording.user_id == user_id)
        result = await db.execute(stmt.values(
            asr_run_id=run_id, status="Transcribing", progress_pct=1, error_message=None,
            asr_checkpoint=None, asr_source=None,
            refinement_status="idle", refinement_error=None, refinement_run_id=None,
        ))
        if result.rowcount != 1:
            await db.rollback()
            recording = await self.get_recording_detail(db, recording_id)
            if recording is None:
                return None, None
            if user_id is not None and recording.user_id != user_id:
                raise PermissionError(f"user {user_id} does not own recording {recording_id}")
            if recording.status == "Transcribing":
                raise RecordingConflict("录音正在转写，请稍后再试")
            return None, None
        await db.execute(sql_delete(NoteTranscript).where(NoteTranscript.recording_id == recording_id))
        await db.commit()
        return await self.get_recording_detail(db, recording_id), run_id

    async def start_refinement(
        self, db: AsyncSession, recording_id: uuid.UUID, *, user_id: uuid.UUID,
    ) -> tuple[NoteRecording | None, uuid.UUID | None]:
        """用条件更新领取整理任务；processing 时重复请求幂等。"""
        run_id = uuid.uuid4()
        result = await db.execute(update(NoteRecording).where(
            NoteRecording.id == recording_id,
            NoteRecording.is_deleted == False,  # noqa: E712
            NoteRecording.user_id == user_id,
            NoteRecording.refinement_status != "processing",
        ).values(
            refinement_run_id=run_id, refinement_status="processing", refinement_error=None,
        ))
        if result.rowcount != 1:
            await db.rollback()
            recording = await self.get_recording_detail(db, recording_id)
            if recording is None:
                return None, None
            if recording.user_id != user_id:
                raise PermissionError(f"user {user_id} does not own recording {recording_id}")
            if recording.refinement_status == "processing":
                return recording, None
            return None, None
        await db.commit()
        return await self.get_recording_detail(db, recording_id), run_id
