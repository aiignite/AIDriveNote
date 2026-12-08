"""Yjs collaboration authentication, authorization and persistence tests."""
from __future__ import annotations

import asyncio

import anyio
from uuid import uuid4

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.database import Base, get_db
from app.models.note.intelligence import BlockRef, CollabDocument, NoteBlock
from app.models.note.note import Note, NoteFolder, NoteLink, NoteRevision, NoteShare
from app.models.user import User
from app.services.auth_service import AuthService
from app.services.note.collab_codec import (
    apply_content_transaction,
    content_map,
    derived_content,
    document_binary,
    load_document,
    new_document,
)
from app.services.note.collab_service import (
    CollaborationServer,
    CollabStorage,
    enable_collaboration,
)


@pytest.fixture
def collab_engine():
    return create_async_engine("sqlite+aiosqlite:///:memory:")


@pytest_asyncio.fixture
async def collab_db(collab_engine):
    tables = [
        User.__table__, NoteFolder.__table__, Note.__table__, NoteLink.__table__,
        NoteRevision.__table__, NoteShare.__table__, CollabDocument.__table__,
        NoteBlock.__table__, BlockRef.__table__,
    ]
    async with collab_engine.begin() as conn:
        for table in tables:
            await conn.run_sync(lambda sync, t=table: t.create(sync))
    factory = async_sessionmaker(collab_engine, expire_on_commit=False)
    async with factory() as db:
        yield db, factory
    async with collab_engine.begin() as conn:
        for table in reversed(tables):
            await conn.run_sync(lambda sync, t=table: t.drop(sync))
    await collab_engine.dispose()


async def _user(db, name="owner"):
    user = User(email=f"{name}-{uuid4()}@test.com", password_hash="hash", name=name)
    db.add(user)
    await db.commit()
    await db.refresh(user)
    return user


async def _note(db, owner, **values):
    data = {
        "note_no": f"NT{uuid4().hex[:12]}", "title": "Collab note", "note_type": "markdown",
        "content": {"text": "initial", "nested": {"items": [1, {"x": "y"}]}},
        "created_by": owner.id,
    }
    data.update(values)
    note = Note(**data)
    db.add(note)
    await db.commit()
    await db.refresh(note)
    return note


@pytest.mark.asyncio
async def test_ai_collaborator_writes_are_audited_like_human_edits(collab_db, monkeypatch):
    """AI writes must share the human revision/audit chain, not bypass it."""
    db, factory = collab_db
    monkeypatch.setenv("AIDRIVE_TESTING", "1")
    owner = await _user(db)
    note = await _note(db, owner, title="AI collaborator")
    storage = CollabStorage(factory)
    await storage.set_enabled(db, note, True, document_binary(load_document(None, note.content)))

    ai_content = {"text": "AI 整理后的结论"}
    await storage.project(note.id, ai_content, changed_by=owner.id)

    async with factory() as check:
        projected = await check.get(Note, note.id)
        assert projected.content == ai_content
        assert projected.updated_by == owner.id
        revision = (await check.execute(
            select(NoteRevision).where(NoteRevision.note_id == note.id)
        )).scalar_one()
        assert revision.changed_by == owner.id
        assert revision.change_summary == "实时协作更新"
        assert revision.content_snapshot["text"] == "initial"


def test_codec_binary_roundtrip_and_revision_transaction():
    original = {"text": "before", "blocks": [{"type": "p", "text": "one"}], "n": 1}
    doc = new_document(original)
    root = content_map(doc)
    replica = load_document(document_binary(doc))
    assert derived_content(replica) == original

    revision = {"text": "restored", "blocks": [{"type": "p", "text": "two"}], "gone": None}
    delta = apply_content_transaction(doc, revision)
    replica.apply_update(delta)

    assert derived_content(doc) == revision
    assert derived_content(replica) == revision
    assert content_map(doc) is root  # revision never replaces the root map/document
    assert apply_content_transaction(doc, revision) == b""


@pytest.mark.asyncio
async def test_enable_persists_binary_and_debounced_projection(collab_db, monkeypatch):
    db, factory = collab_db
    monkeypatch.setenv("AIDRIVE_TESTING", "1")
    owner = await _user(db)
    note = await _note(db, owner)
    server = CollaborationServer(CollabStorage(factory))
    monkeypatch.setattr("app.services.note.collab_service.collab_server", server)
    monkeypatch.setattr("app.routers.note.collab.collab_server", server)
    await server.ensure_started()
    try:
        await enable_collaboration(db, note, owner)
        row = await db.get(CollabDocument, (await db.execute(
            __import__("sqlalchemy").select(CollabDocument).where(CollabDocument.note_id == note.id)
        )).scalar_one().id)
        assert row.collab_enabled is True
        assert derived_content(load_document(bytes(row.yjs_state))) == note.content

        room = await server.get_room(str(note.id))
        apply_content_transaction(room.ydoc, {"text": "changed", "items": [{"v": 2}]})
        await server._on_document_update(note.id, document_binary(room.ydoc), flush=True)
        async with factory() as check:
            projected = await check.get(Note, note.id)
            persisted = (await check.execute(
                __import__("sqlalchemy").select(CollabDocument).where(CollabDocument.note_id == note.id)
            )).scalar_one()
            assert projected.content == {"text": "changed", "items": [{"v": 2}]}
            assert projected.search_text and "changed" in projected.search_text
            assert persisted.snapshot == projected.content
            assert persisted.version >= 2
    finally:
        await server.stop()


@pytest.mark.asyncio
async def test_projection_records_actor_revision_and_block_index(collab_db, monkeypatch):
    db, factory = collab_db
    monkeypatch.setenv("AIDRIVE_TESTING", "1")
    owner = await _user(db)
    editor = await _user(db, "editor")
    target = await _note(db, owner, title="Collab target")
    source = await _note(
        db, owner, note_type="rich_text",
        content={"blocks": [{
            "id": "collab-block-1", "type": "paragraph",
            "content": [{"type": "text", "text": "before", "styles": {}}],
        }]},
    )
    db.add(NoteShare(note_id=source.id, shared_with_user_id=editor.id, permission="edit"))
    await db.commit()
    storage = CollabStorage(factory)
    await storage.set_enabled(
        db, source, True,
        document_binary(load_document(None, source.content)),
    )
    changed = {"blocks": [{
        "id": "collab-block-1", "type": "paragraph", "props": {"blockId": "collab-block-1"},
        "content": [{"type": "text", "text": "[[Collab target]] after", "styles": {}}],
    }]}
    await storage.project(source.id, changed, changed_by=editor.id)

    async with factory() as check:
        projected = await check.get(Note, source.id)
        assert projected.updated_by == editor.id
        assert projected.content == changed
        revision = (await check.execute(
            select(NoteRevision).where(NoteRevision.note_id == source.id)
        )).scalar_one()
        assert revision.changed_by == editor.id
        assert revision.change_summary == "实时协作更新"
        assert revision.content_snapshot["blocks"][0]["content"][0]["text"] == "before"
        block = (await check.execute(
            select(NoteBlock).where(NoteBlock.note_id == source.id)
        )).scalar_one()
        assert block.block_id == "collab-block-1"
        assert block.plain_text == "[[Collab target]] after"
        ref = (await check.execute(
            select(BlockRef).where(BlockRef.src_note_id == source.id)
        )).scalar_one()
        assert ref.target_note_id == target.id
        assert ref.ref_type == "wiki"
        document = (await check.execute(
            select(CollabDocument).where(CollabDocument.note_id == source.id)
        )).scalar_one()
        assert document.snapshot == changed


class WebSocketHarness:
    def __init__(self, app, path, token=None, protocol=None):
        headers = []
        if token:
            headers.append((b"sec-websocket-protocol", f"bearer.{token}".encode()))
        if protocol:
            headers.append((b"sec-websocket-protocol", protocol.encode()))
        self.incoming = asyncio.Queue()
        self.outgoing = asyncio.Queue()
        self.scope = {
            "type": "websocket", "asgi": {"version": "3.0"}, "http_version": "1.1",
            "scheme": "ws", "path": path, "raw_path": path.encode(),
            "query_string": b"", "root_path": "", "headers": headers,
            "client": ("127.0.0.1", 1234), "server": ("test", 80), "subprotocols": [],
        }
        self.app = app
        self.task = None

    async def __aenter__(self):
        await self.incoming.put({"type": "websocket.connect"})
        self.task = asyncio.create_task(self.app(self.scope, self.incoming.get, self.outgoing.put))
        return self

    async def __aexit__(self, *args):
        if self.task and not self.task.done():
            await self.incoming.put({"type": "websocket.disconnect", "code": 1000})
            await asyncio.wait_for(self.task, 2)
        if self.task and self.task.done():
            await asyncio.gather(self.task, return_exceptions=True)

    async def receive(self, timeout=1):
        return await asyncio.wait_for(self.outgoing.get(), timeout)

    async def send_bytes(self, value):
        await self.incoming.put({"type": "websocket.receive", "bytes": value})


@pytest.mark.asyncio
async def test_websocket_authentication_view_awareness_and_revocation(collab_db, monkeypatch):
    from app.main import app

    db, factory = collab_db
    async def override_db():
        yield db

    app.dependency_overrides[get_db] = override_db
    owner = await _user(db, "owner")
    viewer = await _user(db, "viewer")
    note = await _note(db, owner)
    db.add(NoteShare(note_id=note.id, shared_with_user_id=viewer.id, permission="view"))
    await db.commit()
    server = CollaborationServer(CollabStorage(factory))
    monkeypatch.setattr("app.services.note.collab_service.collab_server", server)
    monkeypatch.setattr("app.routers.note.collab.collab_server", server)
    await enable_collaboration(db, note, owner)
    await server.ensure_started()
    path = f"/api/v1/notes/{note.id}/collab"
    try:
        async with WebSocketHarness(app, path) as anonymous:
            first = await anonymous.receive()
            assert first["type"] == "websocket.http.response.start"
            assert first["status"] == 401

        async with WebSocketHarness(app, path, AuthService.create_access_token(viewer.id)[0]) as view:
            assert (await view.receive())["type"] == "websocket.accept"
            room = await server.get_room(str(note.id))
            assert room.clients
            apply_content_transaction(room.ydoc, {"text": "editor-only"})
            await asyncio.sleep(0.05)
            # No document update leaked to the view-only socket.
            assert view.outgoing.empty()
            await server.disconnect_note_user(note.id, viewer.id)
            channel = next(iter(room.clients))
            assert channel.closed is True
            closed = await view.receive(timeout=2)
            assert closed["type"] == "websocket.close"
            assert closed["code"] == 1008

        async with WebSocketHarness(app, path, AuthService.create_access_token(owner.id)[0]) as editor:
            assert (await editor.receive())["type"] == "websocket.accept"
            sync = await editor.receive()
            assert sync["type"] == "websocket.send" and sync["bytes"][0] == 0
    finally:
        await server.stop()
        app.dependency_overrides.clear()


@pytest.mark.asyncio
async def test_two_editors_propagate_yjs_updates_over_websocket(collab_db, monkeypatch):
    """A real second editor must receive the first editor's CRDT bytes."""
    import pycrdt
    from pycrdt import create_update_message

    from app.main import app

    db, factory = collab_db

    async def override_db():
        yield db

    app.dependency_overrides[get_db] = override_db
    owner = await _user(db, "owner-edit")
    editor = await _user(db, "second-editor")
    note = await _note(db, owner)
    db.add(NoteShare(note_id=note.id, shared_with_user_id=editor.id, permission="edit"))
    await db.commit()
    server = CollaborationServer(CollabStorage(factory))
    monkeypatch.setattr("app.services.note.collab_service.collab_server", server)
    monkeypatch.setattr("app.routers.note.collab.collab_server", server)
    await enable_collaboration(db, note, owner)
    await server.ensure_started()
    path = f"/api/v1/notes/{note.id}/collab"
    try:
        async with WebSocketHarness(app, path, AuthService.create_access_token(owner.id)[0]) as first, \
                WebSocketHarness(app, path, AuthService.create_access_token(editor.id)[0]) as second:
            assert (await first.receive())["type"] == "websocket.accept"
            await first.receive()  # sync step 1
            assert (await second.receive())["type"] == "websocket.accept"
            await second.receive()

            room = await server.get_room(str(note.id))
            update = apply_content_transaction(room.ydoc, {"text": "两个编辑者同步"})
            assert update
            await first.send_bytes(create_update_message(update))

            # The other editing client receives an update frame carrying our bytes.
            received = await second.receive(timeout=3)
            assert received["type"] == "websocket.send"
            assert received["bytes"][:1] == bytes([pycrdt.YMessageType.SYNC])
            # JSON projection is debounced (PROJECTION_DEBOUNCE_SECONDS).
            await asyncio.sleep(1.2)
            async with factory() as check:
                projected = await check.get(Note, note.id)
                revision = (await check.execute(
                    select(NoteRevision).where(NoteRevision.note_id == note.id)
                )).scalars().all()
            assert projected.content["text"] == "两个编辑者同步"
            assert any(item.changed_by == owner.id for item in revision)
    finally:
        await server.stop()
        app.dependency_overrides.clear()


@pytest.mark.asyncio
async def test_ai_collaborator_keepalive_and_cleanup_without_task_leak(collab_db, monkeypatch):
    from app.services.note.collab_service import apply_ai_collaboration_content

    db, factory = collab_db
    monkeypatch.setenv("AIDRIVE_TESTING", "1")
    owner = await _user(db, "ai-keepalive-owner")
    note = await _note(db, owner)
    server = CollaborationServer(CollabStorage(factory))
    monkeypatch.setattr("app.services.note.collab_service.collab_server", server)
    await server.ensure_started()
    try:
        await enable_collaboration(db, note, owner)
        room = await server.get_room(str(note.id))
        room.register_ai_collaborator({"field": "document"}, keep_alive_seconds=2)
        assert room._ai_renew_scope is not None
        await anyio.sleep(0.8)
        names = {
            (state or {}).get("user", {}).get("name")
            for state in room.awareness.states.values()
        }
        assert "AI 助手" in names

        await apply_ai_collaboration_content(
            db, note.id, {"text": "AI 保活写入"}, changed_by=owner.id,
        )
        assert room._ai_renew_scope is None or room._ai_renew_scope.cancel_called
        assert room._ai_state is None
        assert not room.awareness.get_local_state()
    finally:
        await anyio.sleep(0.1)
        await server.stop()


@pytest.mark.asyncio
async def test_ai_collaborator_appears_in_awareness_and_is_cleared(collab_db, monkeypatch):
    from app.services.note.collab_service import apply_ai_collaboration_content

    db, factory = collab_db
    monkeypatch.setenv("AIDRIVE_TESTING", "1")
    owner = await _user(db, "ai-awareness-owner")
    note = await _note(db, owner)
    server = CollaborationServer(CollabStorage(factory))
    monkeypatch.setattr("app.services.note.collab_service.collab_server", server)
    await server.ensure_started()
    try:
        await enable_collaboration(db, note, owner)
        room = await server.get_room(str(note.id))
        room.register_ai_collaborator({"field": "document"})
        assert any(
            (state or {}).get("user", {}).get("name") == "AI 助手"
            and (state or {}).get("user", {}).get("kind") == "ai"
            for state in room.awareness.states.values()
        ), room.awareness.states
        room.clear_ai_collaborator()
        assert not room.awareness.get_local_state()

        await apply_ai_collaboration_content(
            db, note.id, {"text": "AI 写入"}, changed_by=owner.id,
        )
        # The collaborator badge is transient: it must not leak after the write.
        assert not room.awareness.get_local_state()
        async with factory() as check:
            projected = await check.get(Note, note.id)
        assert projected.content["text"] == "AI 写入"
    finally:
        await server.stop()


@pytest.mark.asyncio
async def test_encrypted_and_disabled_notes_reject_handshake(collab_db, monkeypatch):
    from app.main import app

    db, factory = collab_db
    async def override_db():
        yield db

    app.dependency_overrides[get_db] = override_db
    owner = await _user(db)
    note = await _note(db, owner)
    server = CollaborationServer(CollabStorage(factory))
    monkeypatch.setattr("app.routers.note.collab.collab_server", server)
    token = AuthService.create_access_token(owner.id)[0]
    path = f"/api/v1/notes/{note.id}/collab"

    async with WebSocketHarness(app, path, token) as disabled:
        first = await disabled.receive()
        assert first["type"] == "websocket.http.response.start"
        assert first["status"] == 403

    await enable_collaboration(db, note, owner)
    note.is_encrypted = True
    await db.commit()
    async with WebSocketHarness(app, path, token) as encrypted:
        first = await encrypted.receive()
        assert first["type"] == "websocket.http.response.start"
        assert first["status"] == 403
    app.dependency_overrides.clear()


@pytest.mark.asyncio
async def test_remote_restore_reaches_open_editor_room(collab_db, monkeypatch):
    """A second writer (REST bridge) must reach the already-open room's Yjs doc."""
    from app.services.note.collab_service import apply_collaboration_content

    db, factory = collab_db
    monkeypatch.setenv("AIDRIVE_TESTING", "1")
    owner = await _user(db, "remote-restore-owner")
    note = await _note(db, owner, note_type="rich_text", content={"blocks": [{
        "id": "b1", "type": "paragraph",
        "content": [{"type": "text", "text": "协作握手正文", "styles": {}}],
    }]})
    server = CollaborationServer(CollabStorage(factory))
    monkeypatch.setattr("app.services.note.collab_service.collab_server", server)
    await server.ensure_started()
    try:
        await enable_collaboration(db, note, owner)
        room = await server.get_room(str(note.id))
        before = derived_content(room.ydoc)

        updated = {"blocks": [{
            "id": "b1", "type": "paragraph",
            "content": [{"type": "text", "text": "远端编辑后的正文", "styles": {}}],
        }]}
        projected = await apply_collaboration_content(
            db, note.id, updated, changed_by=owner.id,
        )
        # Same transaction must be visible to the open room immediately.
        assert projected["blocks"][0]["content"][0]["text"] == "远端编辑后的正文"
        assert derived_content(room.ydoc)["blocks"][0]["content"][0]["text"] == "远端编辑后的正文"
        assert derived_content(room.ydoc) != before
    finally:
        await anyio.sleep(0.1)
        await server.stop()


@pytest.mark.asyncio
async def test_management_status_and_disable(collab_db, monkeypatch):
    from app.main import app

    db, factory = collab_db
    owner = await _user(db)
    note = await _note(db, owner)
    server = CollaborationServer(CollabStorage(factory))
    monkeypatch.setattr("app.services.note.collab_service.collab_server", server)
    monkeypatch.setattr("app.routers.note.collab.collab_server", server)

    async def override_db():
        yield db

    app.dependency_overrides[get_db] = override_db
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            headers = {"Authorization": f"Bearer {AuthService.create_access_token(owner.id)[0]}"}
            base = f"/api/v1/notes/{note.id}/collab"
            assert (await client.get(base, headers=headers)).json()["enabled"] is False
            enabled = await client.post(f"{base}/enable", headers=headers)
            assert enabled.status_code == 200, enabled.text
            assert enabled.json()["enabled"] is True
            disabled = await client.post(f"{base}/disable", headers=headers)
            assert disabled.status_code == 200, disabled.text
            assert disabled.json()["enabled"] is False
    finally:
        app.dependency_overrides.clear()
