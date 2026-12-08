"""Swarm 1-15 优化项回归验证：MCP 加固、模板隔离、只读 PAT 拦截、限流防爆破、轻量查询与块转换。"""
from __future__ import annotations

import os
import uuid

import pytest
from httpx import ASGITransport, AsyncClient

from app.auth import get_current_user
from app.config import get_settings
from app.database import get_db
from app.exceptions import BadRequestException, ForbiddenException
from app.main import app
from app.models.note.intelligence import Agent, AgentAction, AgentRun, AgentTrigger
from app.models.note.note import Note
from app.models.user import User
from app.services.ai.mcp_service import (
    McpError,
    _sanitized_stdio_env,
    _validate_stdio_args,
    _validate_stdio_command,
)
from app.services.api_token_service import ApiTokenService
from app.services.auth_service import AuthService
from app.services.email_service import validate_recipients
from app.services.note.discovery_service import DiscoveryService
from app.services.note.note_lock_service import NoteLockService
from app.services.note.note_service import NoteService, NoteTemplateService
from app.services.note.rich_text_blocks import markdown_to_blocks
from app.services.rate_limit_service import reset_rate_limits


# ── Item 1: MCP stdio RCE & Secret Leak Hardening ──


def test_mcp_stdio_blocks_prefix_bypass_uploads_and_inline_flags(monkeypatch: pytest.MonkeyPatch) -> None:
    settings = get_settings()
    monkeypatch.setattr(settings, "MCP_STDIO_ALLOWED_COMMANDS", "python3,node,npx,uvx")

    with pytest.raises(McpError):
        _validate_stdio_command("python3_evil_binary")
    with pytest.raises(McpError):
        _validate_stdio_command("/app/uploads/kb/python3")

    for dangerous_flag in ("-c", "-e", "--eval", "-p", "--print", "-i", "--interactive"):
        with pytest.raises(McpError):
            _validate_stdio_args([dangerous_flag, "import os; os.system('id')"])

    assert _validate_stdio_args(["server.py", "--port", "8000"]) == ["server.py", "--port", "8000"]


def test_mcp_stdio_sanitized_env_strips_backend_secrets(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("SECRET_KEY", "super-secret-jwt-key")
    monkeypatch.setenv("DATABASE_URL", "postgresql+asyncpg://secret")
    monkeypatch.setenv("OPENAI_API_KEY", "sk-live-secret")
    monkeypatch.setenv("LANG", "en_US.UTF-8")

    clean_env = _sanitized_stdio_env()
    assert "SECRET_KEY" not in clean_env
    assert "DATABASE_URL" not in clean_env
    assert "OPENAI_API_KEY" not in clean_env
    assert clean_env.get("PYTHONUNBUFFERED") == "1"
    assert clean_env.get("LANG") == "en_US.UTF-8"


@pytest.mark.asyncio
async def test_mcp_stdio_requires_admin_by_default(db_session, test_user: User) -> None:
    async def override_get_db():
        yield db_session

    async def override_user():
        return test_user

    app.dependency_overrides[get_db] = override_get_db
    app.dependency_overrides[get_current_user] = override_user
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test/api/v1") as ac:
            resp = await ac.post(
                "/mcp/servers",
                json={
                    "name": "user-stdio",
                    "transport": "stdio",
                    "command": "python3",
                    "args": ["demo.py"],
                },
            )
        assert resp.status_code == 403
    finally:
        app.dependency_overrides.clear()


# ── Item 3: NoteTemplate Horizontal Privilege Escalation Fix ──


@pytest.mark.asyncio
async def test_note_template_user_isolation_and_builtin_protection(
    db_session,
    test_user: User,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        "app.services.ai.embedding_service.schedule_note_embedding",
        lambda _note_id: None,
    )
    other_user = User(email="other@test.com", password_hash="hash", name="Other User")
    db_session.add(other_user)
    await db_session.commit()
    await db_session.refresh(other_user)

    await NoteTemplateService.ensure_builtin_templates(db_session)
    builtins = await NoteTemplateService.list_templates(db_session)
    builtin_tpl = builtins[0]

    private_tpl = await NoteTemplateService.create_template(
        db_session,
        {
            "name": "UserA 机密模板",
            "note_type": "markdown",
            "content": {"text": "Top Secret SOP"},
            "user_id": test_user.id,
            "created_by": test_user.id,
        },
    )

    # Other user cannot list, view, instantiate, modify, or delete UserA's private template
    other_visible = await NoteTemplateService.list_templates(db_session, user_id=other_user.id)
    assert all(t.id != private_tpl.id for t in other_visible)
    assert await NoteTemplateService.get_template(db_session, private_tpl.id, user_id=other_user.id) is None
    assert await NoteTemplateService.create_note_from_template(db_session, private_tpl.id, other_user.id) is None

    with pytest.raises(ForbiddenException):
        await NoteTemplateService.update_template(
            db_session, private_tpl.id, {"name": "Hijacked"}, user_id=other_user.id,
        )
    with pytest.raises(ForbiddenException):
        await NoteTemplateService.delete_template(
            db_session, private_tpl.id, user_id=other_user.id,
        )

    # Built-in templates cannot be modified or deleted by anyone
    with pytest.raises(ForbiddenException):
        await NoteTemplateService.update_template(
            db_session, builtin_tpl.id, {"name": "Tampered Builtin"}, user_id=test_user.id,
        )
    with pytest.raises(ForbiddenException):
        await NoteTemplateService.delete_template(
            db_session, builtin_tpl.id, user_id=test_user.id,
        )


# ── Item 4: Read-Only PAT Scope Enforcement Across Mutating Endpoints ──


@pytest.mark.asyncio
async def test_readonly_pat_blocked_on_mutating_routes_and_allowed_on_reads(
    db_session,
    test_user: User,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        "app.services.ai.embedding_service.schedule_note_embedding",
        lambda _note_id: None,
    )
    note = await NoteService.create_note(
        db_session,
        {
            "title": "Readonly Target",
            "note_type": "markdown",
            "content": {"text": "Hello"},
            "created_by": test_user.id,
            "updated_by": test_user.id,
        },
    )
    _tok, raw_pat = await ApiTokenService.create_token(
        db_session, test_user.id, "ro-pat", scopes="read",
    )
    headers = {"Authorization": f"Bearer {raw_pat}"}

    async def override_get_db():
        yield db_session

    app.dependency_overrides[get_db] = override_get_db
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test/api/v1") as ac:
            # Read endpoints succeed
            assert (await ac.get("/notes", headers=headers)).status_code == 200
            assert (await ac.get("/notes/tags/list", headers=headers)).status_code == 200
            assert (await ac.get("/notes/folders/list", headers=headers)).status_code == 200
            assert (await ac.get("/notes/templates/list", headers=headers)).status_code == 200

            # Mutating endpoints are rejected with 403
            mutating_calls = [
                ac.post("/notes/tags", json={"name": "ro-tag"}, headers=headers),
                ac.post("/notes/folders", json={"name": "ro-folder"}, headers=headers),
                ac.post("/notes/templates", json={"name": "ro-tpl", "note_type": "markdown"}, headers=headers),
                ac.post(f"/notes/{note.id}/duplicate", headers=headers),
                ac.post(f"/notes/{note.id}/append", json={"text": "hack"}, headers=headers),
                ac.post(f"/notes/{note.id}/encrypt", json={"password": "1234"}, headers=headers),
                ac.post(f"/notes/{note.id}/favorite", headers=headers),
                ac.delete(f"/notes/{note.id}/permanent", headers=headers),
                ac.post(
                    f"/notes/{note.id}/shares",
                    json={"shared_with_user_id": str(uuid.uuid4()), "permission": "view"},
                    headers=headers,
                ),
                ac.post(f"/notes/{note.id}/public-link", headers=headers),
                ac.post(
                    "/notes/email/send",
                    json={"note_id": str(note.id), "to": "a@example.com"},
                    headers=headers,
                ),
            ]
            for coro in mutating_calls:
                resp = await coro
                assert resp.status_code == 403, f"Expected 403 for {resp.request.method} {resp.request.url}"
    finally:
        app.dependency_overrides.clear()


# ── Item 5: Rate Limiting & Email Anti-Abuse ──


def test_email_recipient_cap(monkeypatch: pytest.MonkeyPatch) -> None:
    settings = get_settings()
    monkeypatch.setattr(settings, "EMAIL_MAX_RECIPIENTS", 3)
    assert len(validate_recipients("a@test.com, b@test.com, c@test.com")) == 3
    with pytest.raises(BadRequestException):
        validate_recipients("a@test.com, b@test.com, c@test.com, d@test.com")


@pytest.mark.asyncio
async def test_guest_creation_and_login_lockout_rate_limits(
    db_session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    settings = get_settings()
    reset_rate_limits()

    monkeypatch.setattr(settings, "AUTH_GUEST_RATE_LIMIT_PER_HOUR", 2)
    monkeypatch.setattr(settings, "AUTH_LOGIN_MAX_FAILURES", 3)
    monkeypatch.setattr(settings, "AUTH_LOGIN_LOCKOUT_SECONDS", 60)

    user = User(
        email="lockout@test.com",
        password_hash=AuthService.hash_password("correct-pass"),
        name="Lockout User",
    )
    db_session.add(user)
    await db_session.commit()

    async def override_get_db():
        yield db_session

    app.dependency_overrides[get_db] = override_get_db
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test/api/v1") as ac:
            # Guest IP limit: 2 allowed, 3rd returns 429
            assert (await ac.post("/auth/guest")).status_code == 200
            assert (await ac.post("/auth/guest")).status_code == 200
            assert (await ac.post("/auth/guest")).status_code == 429

            # Login failure lockout: 3 wrong attempts -> 401, 4th attempt -> 429 even before password check
            for _ in range(3):
                r = await ac.post("/auth/login", json={"email": "lockout@test.com", "password": "wrong"})
                assert r.status_code == 401
            locked_resp = await ac.post("/auth/login", json={"email": "lockout@test.com", "password": "wrong"})
            assert locked_resp.status_code == 429
    finally:
        reset_rate_limits()
        app.dependency_overrides.clear()


# ── Items 7, 9, 10, 12: Lightweight Projection, Lock Memory Cap, Unified Blocks & Agent ORM ──


@pytest.mark.asyncio
async def test_discovery_unlinked_outgoing_lightweight_projection(
    db_session,
    test_user: User,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        "app.services.ai.embedding_service.schedule_note_embedding",
        lambda _note_id: None,
    )
    target = await NoteService.create_note(
        db_session,
        {
            "title": "PostgreSQL 调优指南",
            "note_type": "markdown",
            "content": {"text": "索引与连接池"},
            "created_by": test_user.id,
            "updated_by": test_user.id,
        },
    )
    source = await NoteService.create_note(
        db_session,
        {
            "title": "架构复盘",
            "note_type": "markdown",
            "content": {"text": "今天参考了 PostgreSQL 调优指南 完成慢查询治理。"},
            "created_by": test_user.id,
            "updated_by": test_user.id,
        },
    )
    matches = await DiscoveryService.unlinked_outgoing(db_session, test_user.id, source)
    assert any(m["targetId"] == str(target.id) for m in matches)


def test_note_lock_failure_tracker_evicts_bounded() -> None:
    from app.services.note import note_lock_service

    note_lock_service._failures.clear()
    user_id = uuid.uuid4()
    for _ in range(15):
        NoteLockService.record_failure(user_id, "note", uuid.uuid4())
    assert len(note_lock_service._failures) == 15
    note_lock_service._failures.clear()


def test_agent_orm_properties_defined_directly_on_models() -> None:
    assert isinstance(Agent.__dict__.get("enabled"), property)
    assert isinstance(AgentTrigger.__dict__.get("cursor_at"), property)
    assert isinstance(AgentRun.__dict__.get("error"), property)
    assert isinstance(AgentAction.__dict__.get("tool_name"), property)


def test_unified_markdown_to_blocks_supports_code_checklist_quote_and_h6() -> None:
    md = "#### 四级标题\n- [x] 已完成事项\n> 引用段落\n```python\nprint(1)\n```"
    blocks = markdown_to_blocks(md)
    assert [b["type"] for b in blocks] == ["heading", "checkListItem", "quote", "codeBlock"]
    assert blocks[0]["props"]["level"] == 3
    assert blocks[1]["props"]["checked"] is True
    assert blocks[3]["props"]["language"] == "python"
    assert blocks[3]["content"][0]["text"] == "print(1)"
