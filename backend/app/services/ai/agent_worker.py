"""Background Agent queue worker (SKIP LOCKED + bounded exponential retry + idle backoff)."""
from __future__ import annotations

import asyncio
import logging
import os
from datetime import timedelta
from typing import Any, Callable

from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import AsyncSessionLocal
from app.models.note.intelligence import AgentAction, AgentRun
from app.services.ai.agent_service import AgentService, as_utc, utcnow

logger = logging.getLogger(__name__)

WORKER_INTERVAL_SECONDS = 1.0
MAX_IDLE_INTERVAL_SECONDS = 5.0
MAX_ATTEMPTS = 3
STALE_RUN_SECONDS = 600
_WAKE_EVENT: asyncio.Event | None = None


def wake_agent_worker() -> None:
    """Signal the background worker to wake immediately when a run/trigger is scheduled."""
    if _WAKE_EVENT is not None:
        _WAKE_EVENT.set()


async def _recover_stale_runs(db: AsyncSession) -> None:
    """Recover crashed workers without replaying a run that already wrote data."""
    cutoff = utcnow() - timedelta(seconds=STALE_RUN_SECONDS)
    runs = list((await db.execute(select(AgentRun).where(
        AgentRun.status == "running",
        AgentRun.started_at.is_not(None),
        AgentRun.started_at < cutoff,
    ))).scalars().all())
    for run in runs:
        write = (await db.execute(select(AgentAction.id).where(
            AgentAction.run_id == run.id,
            AgentAction.status == "executed",
            AgentAction.annotations["readOnlyHint"].as_boolean() == False,  # noqa: E712
        ).limit(1))).scalar_one_or_none()
        if write is not None:
            run.status = "failed"
            run.error_message = "worker 中断且已有写入，禁止自动重放"
            run.finished_at = utcnow()
            await AgentService._pause_if_needed(db, run)
        else:
            run.status = "queued"
            run.error_message = "worker 中断，已重新入队"
            run.finished_at = None
            run.scheduled_at = utcnow()
    await db.commit()


async def _claim_runs(db: AsyncSession, limit: int) -> list[dict[str, Any]]:
    if db.bind is not None and db.bind.dialect.name == "sqlite":
        # SQLite has no SKIP LOCKED; tests and single-process development use this fallback.
        candidates = list((await db.execute(select(AgentRun).where(
            AgentRun.status == "queued",
        ).order_by(AgentRun.created_at).limit(limit * 4))).scalars().all())
        now = utcnow()
        runs = [run for run in candidates if as_utc(run.scheduled_at) <= now][:limit]
        claimed = []
        for run in runs:
            run.status = "running"
            run.attempts += 1
            run.started_at = now
            claimed.append({"id": run.id, "attempts": run.attempts})
        await db.commit()
        return claimed

    result = await db.execute(text(
        """
        UPDATE agent_runs
        SET status = 'running', started_at = now(),
            input = jsonb_set(
                jsonb_set(input, '{attempts}',
                    to_jsonb(coalesce((input->>'attempts')::int, 0) + 1)),
                '{last_attempt_at}', to_jsonb(now()::text)
            )
        WHERE id IN (
          SELECT id FROM agent_runs
          WHERE status = 'queued'
            AND coalesce((input->>'scheduled_at')::timestamptz, created_at) <= now()
          ORDER BY coalesce((input->>'scheduled_at')::timestamptz, created_at)
          LIMIT :limit
          FOR UPDATE SKIP LOCKED
        )
        RETURNING id, (input->>'attempts')::int AS attempts
        """
    ), {"limit": limit})
    rows = [dict(row._mapping) for row in result.fetchall()]
    await db.commit()
    return rows


async def process_pending_agent_runs(
    limit: int = 3, *, session_factory: Callable[[], AsyncSession] | None = None,
) -> int:
    factory: Any = session_factory or AsyncSessionLocal
    async with factory() as db:
        jobs = await _claim_runs(db, limit)
        for job in jobs:
            run_id = job["id"]
            attempts = int(job["attempts"])
            try:
                await AgentService.execute_run(db, run_id)
                run = await db.get(AgentRun, run_id)
                if run is not None and run.status == "failed":
                    await AgentService.finish_failed_run(db, run_id, attempts, MAX_ATTEMPTS)
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001 — one bad run must not stop the queue
                await db.rollback()
                logger.exception("Agent 运行失败：run=%s attempt=%s", run_id, attempts)
                try:
                    await AgentService.finish_failed_run(db, run_id, attempts, MAX_ATTEMPTS)
                except Exception:  # noqa: BLE001
                    await db.rollback()
                    logger.exception("Agent 失败状态落库失败：run=%s", run_id)
        return len(jobs)


async def _wait_or_wake(stop_event: asyncio.Event, wake_event: asyncio.Event, timeout: float) -> None:
    if stop_event.is_set():
        return
    stop_task = asyncio.create_task(stop_event.wait())
    wake_task = asyncio.create_task(wake_event.wait())
    try:
        await asyncio.wait(
            {stop_task, wake_task},
            timeout=timeout,
            return_when=asyncio.FIRST_COMPLETED,
        )
    finally:
        stop_task.cancel()
        wake_task.cancel()
        await asyncio.gather(stop_task, wake_task, return_exceptions=True)
        wake_event.clear()


async def run_agent_worker(stop_event: asyncio.Event) -> None:
    global _WAKE_EVENT
    if os.getenv("AIDRIVE_TESTING") == "1":
        return
    wake_event = asyncio.Event()
    _WAKE_EVENT = wake_event
    idle_interval = WORKER_INTERVAL_SECONDS
    async with AsyncSessionLocal() as db:
        await _recover_stale_runs(db)
    try:
        while not stop_event.is_set():
            try:
                async with AsyncSessionLocal() as db:
                    scheduled = await AgentService.schedule_due_triggers(db)
                processed = await process_pending_agent_runs()
                if scheduled or processed:
                    idle_interval = WORKER_INTERVAL_SECONDS
                    await _wait_or_wake(stop_event, wake_event, 0.1 if processed else WORKER_INTERVAL_SECONDS)
                else:
                    await _wait_or_wake(stop_event, wake_event, idle_interval)
                    idle_interval = min(MAX_IDLE_INTERVAL_SECONDS, idle_interval * 1.5)
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001
                logger.exception("Agent worker 异常，下一轮继续")
                await _wait_or_wake(stop_event, wake_event, WORKER_INTERVAL_SECONDS)
    finally:
        if _WAKE_EVENT is wake_event:
            _WAKE_EVENT = None
