from __future__ import annotations

import json
import uuid
from contextlib import asynccontextmanager
from datetime import timedelta

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import get_current_user
from app.main import app
from app.exceptions import ForbiddenException
from app.models.note.intelligence import Agent, AgentRun, AgentTrigger
from app.models.user import User
from app.services.ai.agent_service import AgentService, utcnow
from app.services.ai.agent_worker import process_pending_agent_runs
from app.services.note.note_service import NoteService, NoteTemplateService

API = "/api/v1"


async def _note(db: AsyncSession, user: User, title: str = "Agent 测试笔记"):
    return await NoteService.create_note(db, {
        "title": title,
        "note_type": "markdown",
        "content": {"text": "研究结论与下一步"},
        "created_by": user.id,
        "updated_by": user.id,
    })


def _authenticate(client, user: User) -> None:
    app.dependency_overrides[get_current_user] = lambda: user


@pytest.mark.asyncio
async def test_agent_http_crud_run_trigger_and_audit_contracts(client, db_session, test_user):
    _authenticate(client, test_user)
    response = await client.post(f"{API}/ai/agents", json={
        "name": "研究助手",
        "instructions": "只读整理研究资料",
        "model": "configured-small-model",
        "scope": {"type": "all"},
        "write_policy": "none",
        "budget": {"maxTokens": 2000, "maxToolCalls": 4},
    })
    assert response.status_code == 201, response.text
    agent = response.json()
    assert agent["model"] == "configured-small-model"
    assert agent["enabled"] is True and agent["scope"] == {"type": "all"}
    assert agent["budget"]["maxTokens"] == 2000
    agent_id = agent["id"]

    response = await client.get(f"{API}/ai/agents")
    assert response.status_code == 200 and len(response.json()) == 1
    response = await client.patch(f"{API}/ai/agents/{agent_id}", json={"enabled": False})
    assert response.status_code == 200 and response.json()["enabled"] is False
    response = await client.patch(f"{API}/ai/agents/{agent_id}", json={"enabled": True})
    assert response.status_code == 200 and response.json()["enabled"] is True

    response = await client.post(f"{API}/ai/agents/{agent_id}/triggers", json={
        "kind": "cron", "cron_expr": "daily 09:00", "tz": "Asia/Shanghai", "debounce_s": 0,
    })
    assert response.status_code == 201, response.text
    trigger = response.json()
    assert trigger["nextRunAt"] is not None

    note = await _note(db_session, test_user)
    response = await client.post(f"{API}/ai/agents/{agent_id}/runs", json={"input": {"noteId": str(note.id)}})
    assert response.status_code == 202, response.text
    run = response.json()
    assert run["status"] == "queued" and run["kind"] == "manual"
    assert json.loads(run["source"]["input"]) == {"noteId": str(note.id)}
    response = await client.get(f"{API}/ai/agents/runs/{run['id']}/actions")
    assert response.status_code == 200 and response.json() == []

    response = await client.post(f"{API}/ai/agents/runs/{run['id']}/cancel")
    assert response.status_code == 200 and response.json()["status"] == "cancelled"
    response = await client.delete(f"{API}/ai/agents/{agent_id}")
    assert response.status_code == 204
    app.dependency_overrides.pop(get_current_user, None)


@pytest.mark.asyncio
async def test_worker_claims_queued_runs_and_records_success(db_session, test_user, monkeypatch):
    agent = await AgentService.create_agent(db_session, test_user.id, {
        "name": "队列助手", "instructions": "只读", "scope": {"type": "all"},
    })
    run = await AgentService.enqueue_run(db_session, test_user.id, agent.id)

    async def execute(_db, run_id):
        current = await _db.get(AgentRun, run_id)
        current.status = "succeeded"
        current.output = {"summary": "完成"}
        current.finished_at = utcnow()
        await _db.commit()

    monkeypatch.setattr(AgentService, "execute_run", execute)

    @asynccontextmanager
    async def session_context():
        yield db_session

    class SessionFactory:
        def __call__(self):
            return session_context()

    assert await process_pending_agent_runs(session_factory=SessionFactory()) == 1
    await db_session.refresh(run)
    assert run.status == "succeeded" and run.output == {"summary": "完成"}


@pytest.mark.asyncio
async def test_event_trigger_deduplicates_and_does_not_retrigger_own_write(db_session, test_user):
    agent = await AgentService.create_agent(db_session, test_user.id, {
        "name": "事件助手", "instructions": "只读", "scope": {"type": "all"},
    })
    trigger = await AgentService.create_trigger(db_session, test_user.id, agent.id, {
        "kind": "note_created", "debounce_s": 0,
    })
    note = await _note(db_session, test_user)
    assert await AgentService.schedule_due_triggers(db_session) == 1
    assert await AgentService.schedule_due_triggers(db_session) == 0

    from app.models.note.intelligence import AgentAction
    db_session.add(AgentAction(
        user_id=test_user.id, run_id=None, seq=1, tool="create_note", args={},
        note_id=note.id, status="executed",
    ))
    await db_session.commit()
    trigger.cursor_at = utcnow() - timedelta(seconds=1)
    trigger.next_run_at = utcnow() - timedelta(seconds=1)
    await db_session.commit()
    assert await AgentService.schedule_due_triggers(db_session) == 0


@pytest.mark.asyncio
async def test_agent_scope_rejects_other_users_notes(db_session, test_user):
    other = User(email=f"agent-other-{uuid.uuid4().hex}@test.com", password_hash="hash", name="Other")
    db_session.add(other)
    await db_session.commit()
    await db_session.refresh(other)
    foreign = await _note(db_session, other, "他人的笔记")
    agent = await AgentService.create_agent(db_session, test_user.id, {
        "name": "范围助手", "instructions": "只读", "scope": {"type": "all"},
    })
    with pytest.raises(ForbiddenException):
        await AgentService._validate_arguments(db_session, test_user.id, agent, "search_notes", {"note_id": str(foreign.id)})


@pytest.mark.asyncio
async def test_weekly_review_agent_schedules_once_per_week_and_can_write_weekly_note(
    db_session, test_user,
):
    from datetime import timezone
    from zoneinfo import ZoneInfo

    from app.services.ai.agent_service import next_cron_run

    agent = await AgentService.create_agent(db_session, test_user.id, {
        "name": "每周回顾助手",
        "instructions": "回顾本周笔记并写入每周回顾模板",
        "scope": {"type": "all"},
        "write_policy": "reversible_auto",
        "tool_allowlist": ["create_note_from_template", "list_notes"],
    })
    trigger = await AgentService.create_trigger(db_session, test_user.id, agent.id, {
        "kind": "cron", "cron_expr": "weekly mon:09:00", "tz": "Asia/Shanghai",
    })
    scheduled = trigger.next_run_at
    assert scheduled is not None
    tz = ZoneInfo("Asia/Shanghai")
    # SQLite drops tzinfo on DateTime(timezone=True); treat stored value as UTC.
    stored = scheduled if scheduled.tzinfo else scheduled.replace(tzinfo=timezone.utc)
    local = stored.astimezone(tz)
    assert local.weekday() == 0 and (local.hour, local.minute) == (9, 0)

    # Next weekly run must be exactly one week later and still Monday 09:00.
    following = next_cron_run("weekly mon:09:00", "Asia/Shanghai", stored)
    assert (following - stored).days == 7
    following_local = following.astimezone(tz)
    assert following_local.weekday() == 0 and following_local.hour == 9

    await NoteTemplateService.ensure_builtin_templates(db_session)
    templates = await NoteTemplateService.list_templates(db_session, note_type="markdown")
    review = next(item for item in templates if item.name == "每周回顾")
    note = await NoteTemplateService.create_note_from_template(
        db_session, review.id, test_user.id,
    )
    assert note is not None
    assert note.title == "每周回顾"
    assert "## 本周完成" in note.content["text"]

@pytest.mark.asyncio
async def test_stale_running_runs_recover_without_replaying_writes(db_session, test_user):
    """设计第五章：worker 崩溃后，有写入的运行必须失败并暂停，无写入才可重入队。"""
    from app.models.note.intelligence import AgentAction

    agent = await AgentService.create_agent(db_session, test_user.id, {
        "name": "恢复助手", "instructions": "只读", "scope": {"type": "all"},
        "budget": {"failurePauseAfter": 1},
    })
    clean = await AgentService.enqueue_run(db_session, test_user.id, agent.id)
    wrote = await AgentService.enqueue_run(db_session, test_user.id, agent.id)
    stale = utcnow() - timedelta(hours=2)
    for run in (clean, wrote):
        run.status = "running"
        run.started_at = stale
    db_session.add(AgentAction(
        user_id=test_user.id, run_id=wrote.id, seq=1, tool="create_note", args={},
        status="executed", annotations={"readOnlyHint": False, "destructiveHint": False},
    ))
    await db_session.commit()

    from app.services.ai.agent_worker import _recover_stale_runs

    await _recover_stale_runs(db_session)
    await db_session.refresh(clean)
    await db_session.refresh(wrote)
    await db_session.refresh(agent)

    assert clean.status == "queued"
    assert "重新入队" in (clean.error_message or "")
    assert wrote.status == "failed"
    assert "禁止自动重放" in (wrote.error_message or "")
    assert agent.status == "paused"
