"""Comment threads, mention permissions, notifications and SSE contracts."""
from __future__ import annotations

import asyncio
import json
import uuid
from collections.abc import AsyncIterator
from unittest.mock import AsyncMock, Mock

import pytest
import pytest_asyncio
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.exceptions import AppException
from app.models.note.intelligence import AuditLog, Mention, Notification, NoteBlock
from app.models.note.note import Note, NoteFolder, NoteShare
from app.models.user import User
from app.routers.note.comments import router as comments_router, stream_notifications
from app.services.auth_service import AuthService
from app.services.note.comment_service import notification_broker

PREFIX = "/api/v1"


@pytest_asyncio.fixture
async def client(db_session: AsyncSession) -> AsyncIterator[AsyncClient]:
    """Mount only the collaboration router, independently of unrelated agents."""
    app = FastAPI()

    async def override_get_db():
        yield db_session

    @app.exception_handler(AppException)
    async def handle_app_error(_request: Request, exc: AppException) -> JSONResponse:
        return JSONResponse(status_code=exc.status_code, content={"detail": exc.detail})

    app.dependency_overrides[get_db] = override_get_db
    app.include_router(comments_router, prefix=PREFIX)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test",
    ) as test_client:
        yield test_client
    app.dependency_overrides.clear()


def _headers(user: User) -> dict[str, str]:
    token, _ = AuthService.create_access_token(user.id)
    return {"Authorization": f"Bearer {token}"}


async def _user(
    db: AsyncSession, name: str, *, status: str = "Active", is_guest: bool = False,
) -> User:
    user = User(
        email=f"{uuid.uuid4().hex}@test.com",
        password_hash="hash",
        name=name,
        status=status,
        is_guest=is_guest,
    )
    db.add(user)
    await db.commit()
    await db.refresh(user)
    return user


async def _note(db: AsyncSession, owner: User, *, encrypted: bool = False, folder_id=None) -> Note:
    note = Note(
        note_no=f"NT2026{uuid.uuid4().hex[:8].upper()}",
        title=f"Note {uuid.uuid4().hex[:8]}",
        note_type="rich_text",
        content={"type": "doc", "content": []},
        created_by=owner.id,
        updated_by=owner.id,
        is_encrypted=encrypted,
        folder_id=folder_id,
    )
    db.add(note)
    await db.commit()
    await db.refresh(note)
    return note


async def _share(db: AsyncSession, note: Note, user: User, permission: str) -> None:
    db.add(NoteShare(
        note_id=note.id,
        shared_with_user_id=user.id,
        permission=permission,
        created_by=note.created_by,
    ))
    await db.commit()


async def _block(db: AsyncSession, note: Note, user: User) -> str:
    block_id = f"block-{uuid.uuid4().hex}"
    db.add(NoteBlock(user_id=user.id, note_id=note.id, block_id=block_id))
    await db.commit()
    return block_id


def _request() -> Mock:
    request = Mock()
    request.is_disconnected = AsyncMock(return_value=False)
    return request


@pytest.mark.asyncio
async def test_comment_thread_crud_resolve_reopen_and_audit(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    owner = await _user(db_session, "Owner")
    note = await _note(db_session, owner)
    block_id = await _block(db_session, note, owner)
    auth = _headers(owner)

    created = await client.post(
        f"{PREFIX}/notes/{note.id}/comments",
        headers=auth,
        json={"content": "请确认这一段", "block_id": block_id},
    )
    assert created.status_code == 201, created.text
    thread = created.json()
    assert thread["note_id"] == str(note.id)
    assert thread["block_id"] == block_id
    assert thread["resolved"] is False
    assert thread["comments"][0]["content"] == "请确认这一段"

    comment_id = thread["comments"][0]["id"]
    edited = await client.patch(
        f"{PREFIX}/comments/{comment_id}", headers=auth, json={"content": "请确认修订后的这一段"},
    )
    assert edited.status_code == 200, edited.text
    assert edited.json()["content"] == "请确认修订后的这一段"

    reply = await client.post(
        f"{PREFIX}/notes/{note.id}/comments",
        headers=auth,
        json={"thread_id": thread["id"], "content": "已确认"},
    )
    assert reply.status_code == 201, reply.text
    assert len(reply.json()["comments"]) == 2

    resolved = await client.post(f"{PREFIX}/comments/{thread['id']}/resolve", headers=auth)
    assert resolved.status_code == 200, resolved.text
    assert resolved.json()["resolved"] is True
    assert resolved.json()["resolved_by"] == str(owner.id)

    blocked = await client.post(
        f"{PREFIX}/notes/{note.id}/comments",
        headers=auth,
        json={"thread_id": thread["id"], "content": "解决后不能直接回复"},
    )
    assert blocked.status_code == 409

    reopened = await client.post(f"{PREFIX}/comments/{thread['id']}/reopen", headers=auth)
    assert reopened.status_code == 200
    assert reopened.json()["resolved"] is False
    assert reopened.json()["resolved_at"] is None

    deleted = await client.delete(f"{PREFIX}/comments/{comment_id}", headers=auth)
    assert deleted.status_code == 204
    listed = await client.get(f"{PREFIX}/notes/{note.id}/comments", headers=auth)
    assert listed.status_code == 200
    assert len(listed.json()) == 1
    assert [item["content"] for item in listed.json()[0]["comments"]] == ["已确认"]

    actions = set(
        (await db_session.execute(select(AuditLog.action).where(AuditLog.note_id == note.id)))
        .scalars().all()
    )
    assert {
        "comment.create", "comment.update", "comment.resolve", "comment.reopen", "comment.delete",
    } <= actions


@pytest.mark.asyncio
async def test_share_permissions_mention_completion_and_unauthorized_mention(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    owner = await _user(db_session, "Owner")
    editor = await _user(db_session, "Editor")
    viewer = await _user(db_session, "Viewer")
    outsider = await _user(db_session, "Outsider")
    inactive = await _user(db_session, "Inactive", status="Disabled")
    guest = await _user(db_session, "Guest", is_guest=True)
    note = await _note(db_session, owner)
    await _share(db_session, note, editor, "edit")
    await _share(db_session, note, viewer, "view")
    await _share(db_session, note, inactive, "view")
    await _share(db_session, note, guest, "view")
    other_note = await _note(db_session, owner)
    other_block_id = await _block(db_session, other_note, owner)

    invalid_anchor = await client.post(
        f"{PREFIX}/notes/{note.id}/comments",
        headers=_headers(editor),
        json={"content": "不能锚定其他笔记", "block_id": other_block_id},
    )
    assert invalid_anchor.status_code == 400
    assert "锚点" in invalid_anchor.json()["detail"]

    completion = await client.get(
        f"{PREFIX}/notes/{note.id}/mentionable-users", headers=_headers(editor),
    )
    assert completion.status_code == 200, completion.text
    assert {item["name"] for item in completion.json()} == {"Owner", "Editor", "Viewer"}

    denied_write = await client.post(
        f"{PREFIX}/notes/{note.id}/comments",
        headers=_headers(viewer),
        json={"content": "只读用户不能评论"},
    )
    assert denied_write.status_code == 403

    denied_mention = await client.post(
        f"{PREFIX}/notes/{note.id}/comments",
        headers=_headers(editor),
        json={"content": "@Outsider", "mention_user_ids": [str(outsider.id)]},
    )
    assert denied_mention.status_code == 403
    assert "同时分享" in denied_mention.json()["detail"]

    created = await client.post(
        f"{PREFIX}/notes/{note.id}/comments",
        headers=_headers(editor),
        json={"content": "@Viewer 请看", "mention_user_ids": [str(viewer.id), str(viewer.id)]},
    )
    assert created.status_code == 201, created.text
    assert created.json()["comments"][0]["mention_user_ids"] == [str(viewer.id)]

    viewer_read = await client.get(
        f"{PREFIX}/notes/{note.id}/comments", headers=_headers(viewer),
    )
    assert viewer_read.status_code == 200
    viewer_write = await client.patch(
        f"{PREFIX}/comments/{created.json()['comments'][0]['id']}",
        headers=_headers(viewer),
        json={"content": "不能修改"},
    )
    assert viewer_write.status_code == 403

    outsider_read = await client.get(
        f"{PREFIX}/notes/{note.id}/comments", headers=_headers(outsider),
    )
    assert outsider_read.status_code == 403


@pytest.mark.asyncio
async def test_encrypted_notes_and_folders_disable_comment_surfaces(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    owner = await _user(db_session, "Owner")
    encrypted_note = await _note(db_session, owner, encrypted=True)
    folder = NoteFolder(name="Encrypted", user_id=owner.id, is_encrypted=True)
    db_session.add(folder)
    await db_session.commit()
    await db_session.refresh(folder)
    folder_note = await _note(db_session, owner, folder_id=folder.id)
    auth = _headers(owner)

    for note in (encrypted_note, folder_note):
        listed = await client.get(f"{PREFIX}/notes/{note.id}/comments", headers=auth)
        assert listed.status_code == 403
        assert "加密笔记" in listed.json()["detail"]
        created = await client.post(
            f"{PREFIX}/notes/{note.id}/comments", headers=auth, json={"content": "不应落库"},
        )
        assert created.status_code == 403
        mentions = await client.get(
            f"{PREFIX}/notes/{note.id}/mentionable-users", headers=auth,
        )
        assert mentions.status_code == 403


@pytest.mark.asyncio
async def test_notifications_are_isolated_and_read_requires_ownership(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    owner = await _user(db_session, "Owner")
    editor = await _user(db_session, "Editor")
    outsider = await _user(db_session, "Outsider")
    note = await _note(db_session, owner)
    await _share(db_session, note, editor, "edit")

    created = await client.post(
        f"{PREFIX}/notes/{note.id}/comments",
        headers=_headers(owner),
        json={"content": "@Editor", "mention_user_ids": [str(editor.id)]},
    )
    assert created.status_code == 201, created.text

    editor_notifications = await client.get(
        f"{PREFIX}/notifications", headers=_headers(editor),
    )
    assert editor_notifications.status_code == 200
    items = editor_notifications.json()
    assert len(items) == 1
    assert items[0]["type"] == "mention"
    assert items[0]["actor_id"] == str(owner.id)
    assert items[0]["read"] is False

    for user in (owner, outsider):
        response = await client.get(f"{PREFIX}/notifications", headers=_headers(user))
        assert response.status_code == 200
        assert response.json() == []

    wrong_user = await client.post(
        f"{PREFIX}/notifications/{items[0]['id']}/read", headers=_headers(owner),
    )
    assert wrong_user.status_code == 404

    read = await client.post(
        f"{PREFIX}/notifications/{items[0]['id']}/read", headers=_headers(editor),
    )
    assert read.status_code == 200
    unread = await client.get(
        f"{PREFIX}/notifications?unread_only=true", headers=_headers(editor),
    )
    assert unread.json() == []
    persisted = (
        await db_session.execute(select(Notification).where(Notification.user_id == editor.id))
    ).scalar_one()
    assert persisted.status == "read"
    assert persisted.read_at is not None
    mention = (
        await db_session.execute(
            select(Mention).where(
                Mention.comment_id == persisted.comment_id,
                Mention.mentioned_user_id == editor.id,
            )
        )
    ).scalar_one()
    assert mention.read_at is not None


@pytest.mark.asyncio
async def test_reply_notification_and_comment_moderation(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    owner = await _user(db_session, "Owner")
    editor = await _user(db_session, "Editor")
    note = await _note(db_session, owner)
    await _share(db_session, note, editor, "edit")

    thread = (
        await client.post(
            f"{PREFIX}/notes/{note.id}/comments",
            headers=_headers(owner),
            json={"content": "线程发起"},
        )
    ).json()
    reply = await client.post(
        f"{PREFIX}/notes/{note.id}/comments",
        headers=_headers(editor),
        json={"thread_id": thread["id"], "content": "协作者回复"},
    )
    assert reply.status_code == 201, reply.text
    notifications = await client.get(f"{PREFIX}/notifications", headers=_headers(owner))
    assert [item["type"] for item in notifications.json()] == ["comment"]

    comment_id = next(
        item["id"] for item in reply.json()["comments"] if item["author_id"] == str(editor.id)
    )
    owner_edit = await client.patch(
        f"{PREFIX}/comments/{comment_id}", headers=_headers(owner), json={"content": "越权编辑"},
    )
    assert owner_edit.status_code == 403
    owner_delete = await client.delete(f"{PREFIX}/comments/{comment_id}", headers=_headers(owner))
    assert owner_delete.status_code == 204


@pytest.mark.asyncio
async def test_sse_ready_new_event_user_isolation_no_replay_and_cleanup(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    owner = await _user(db_session, "Owner")
    recipient = await _user(db_session, "Recipient")
    other = await _user(db_session, "Other")
    note = await _note(db_session, owner)
    await _share(db_session, note, recipient, "edit")

    # Persist a notification while offline. Connecting must not replay it.
    offline = await client.post(
        f"{PREFIX}/notes/{note.id}/comments",
        headers=_headers(owner),
        json={"content": "离线通知", "mention_user_ids": [str(recipient.id)]},
    )
    assert offline.status_code == 201
    offline_items = (await client.get(f"{PREFIX}/notifications", headers=_headers(recipient))).json()
    offline_id = offline_items[0]["id"]
    assert notification_broker.connection_count(recipient.id) == 0

    # httpx's ASGITransport buffers a complete response, so drive the endpoint's
    # StreamingResponse iterator directly while publishing through the real API.
    response = await stream_notifications(_request(), recipient)
    assert response.media_type == "text/event-stream"
    body = response.body_iterator
    try:
        assert await asyncio.wait_for(anext(body), 1) == "event: ready\ndata: {}\n\n"
        assert notification_broker.connection_count(recipient.id) == 1
        assert notification_broker.connection_count(other.id) == 0

        online = await client.post(
            f"{PREFIX}/notes/{note.id}/comments",
            headers=_headers(owner),
            json={"content": "在线通知", "mention_user_ids": [str(recipient.id)]},
        )
        assert online.status_code == 201
        event = await asyncio.wait_for(anext(body), 1)
        assert event.startswith("data: ")
        payload = json.loads(event[len("data: "):])
        assert payload["type"] == "mention"
        assert payload["id"] != offline_id
        assert payload["read"] is False
    finally:
        await body.aclose()

    assert notification_broker.connection_count(recipient.id) == 0
    # REST still exposes both persisted notifications; SSE did not replay either.
    rest = (await client.get(f"{PREFIX}/notifications", headers=_headers(recipient))).json()
    assert len(rest) == 2


@pytest.mark.asyncio
async def test_sse_heartbeat_and_broker_user_isolation(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = await _user(db_session, "Stream User")
    other = await _user(db_session, "Other Stream User")
    monkeypatch.setattr("app.routers.note.comments.SSE_HEARTBEAT_SECONDS", 0.01)

    first = notification_broker.subscribe(user.id)
    second = notification_broker.subscribe(user.id)
    other_queue = notification_broker.subscribe(other.id)
    try:
        assert notification_broker.publish(user.id, {"id": "only-this-user"}) is True
        assert (await asyncio.wait_for(first.get(), 1))["id"] == "only-this-user"
        assert (await asyncio.wait_for(second.get(), 1))["id"] == "only-this-user"
        assert other_queue.empty()
    finally:
        notification_broker.unsubscribe(user.id, first)
        notification_broker.unsubscribe(user.id, second)
        notification_broker.unsubscribe(other.id, other_queue)

    response = await stream_notifications(_request(), user)
    body = response.body_iterator
    try:
        assert await asyncio.wait_for(anext(body), 1) == "event: ready\ndata: {}\n\n"
        assert await asyncio.wait_for(anext(body), 1) == ": heartbeat\n\n"
    finally:
        await body.aclose()
    assert notification_broker.connection_count(user.id) == 0
