"""块索引、反链、局部图谱与块引用解析测试。"""
from __future__ import annotations

import json
import uuid
from datetime import datetime, timezone
from typing import Any

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from fastapi import FastAPI
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import get_current_user
from app.database import get_db
from app.models.knowledge import IngestDocument, KnowledgeCard
from app.models.note.intelligence import BlockRef, Canvas, NoteBlock
from app.models.note.note import Note, NoteFolder, NoteLink, NoteNoteTag, NoteShare, NoteTag
from app.models.user import User
from app.routers.note.blocks import router as block_router
from app.services.note.block_index_service import BlockIndexService
from app.services.note.note_enhance_service import NoteLinkService


async def _user(db: AsyncSession, email: str = "blocks@test.com") -> User:
    user = User(email=email, password_hash="hash", name="Block Tester")
    db.add(user)
    await db.commit()
    await db.refresh(user)
    return user


async def _note(
    db: AsyncSession,
    owner: User,
    *,
    title: str = "Note",
    note_type: str = "rich_text",
    content: Any = None,
    encrypted: bool = False,
    folder_id: uuid.UUID | None = None,
) -> Note:
    note = Note(
        note_no=f"NT{uuid.uuid4().hex[:12].upper()}",
        title=title,
        note_type=note_type,
        content=content if content is not None else {"blocks": []},
        created_by=owner.id,
        updated_by=owner.id,
        is_encrypted=encrypted,
        folder_id=folder_id,
    )
    db.add(note)
    await db.commit()
    await db.refresh(note)
    return note


def _text(text: str) -> dict[str, Any]:
    return {"type": "text", "text": text, "styles": {}}


def _paragraph(text: str, block_id: str | None = None) -> dict[str, Any]:
    block: dict[str, Any] = {"type": "paragraph", "content": [_text(text)]}
    if block_id:
        block["id"] = block_id
    return block


async def _rows(db: AsyncSession, model: type[Any], **filters: Any) -> list[Any]:
    stmt = select(model)
    for key, value in filters.items():
        stmt = stmt.where(getattr(model, key) == value)
    return list((await db.execute(stmt)).scalars().all())


@pytest_asyncio.fixture
async def block_client(db_session: AsyncSession):
    """只装载块路由，避免无关路由的依赖影响本组后端测试。"""
    current_user: User | None = None
    app = FastAPI()
    app.include_router(block_router)

    async def override_db():
        yield db_session

    async def override_user():
        assert current_user is not None
        return current_user

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = override_user

    async with AsyncClient(
        transport=ASGITransport(app=app, raise_app_exceptions=False),
        base_url="http://test",
    ) as client:
        def use(user: User | None) -> AsyncClient:
            nonlocal current_user
            current_user = user
            return client
        yield use


@pytest.mark.asyncio
async def test_rich_text_duplicate_ids_are_regenerated_and_nested_parents_remapped(
    db_session: AsyncSession,
) -> None:
    user = await _user(db_session)
    note = await _note(db_session, user, content={"blocks": [
        {
            **_paragraph("parent", "duplicate"),
            "children": [{**_paragraph("child", "duplicate"), "children": [_paragraph("leaf", "leaf")]}],
        },
        _paragraph("copied", "duplicate"),
    ]})

    assert await BlockIndexService.sync_note(db_session, note, user.id) == (4, 0)
    await db_session.commit()
    blocks = sorted(await _rows(db_session, NoteBlock, note_id=note.id), key=lambda row: row.position)
    ids = [block.block_id for block in blocks]
    assert len(set(ids)) == 4
    assert ids[0] == "duplicate"
    assert blocks[1].parent_block_id == ids[0]
    assert blocks[2].parent_block_id == ids[1]
    assert blocks[3].parent_block_id is None
    assert [block.type for block in blocks] == ["paragraph"] * 4
    assert [block.plain_text for block in blocks] == [
        "parent", "child", "leaf", "copied",
    ]
    assert note.content["blocks"][0]["children"][0]["id"] == ids[1]
    assert note.content["blocks"][1]["id"] == ids[3]
    assert all(block.content["props"]["blockId"] == block.block_id for block in blocks)

    assert await BlockIndexService.sync_note(db_session, note, user.id) == (4, 0)
    await db_session.commit()
    assert [block.block_id for block in await _rows(db_session, NoteBlock, note_id=note.id)] == ids


@pytest.mark.asyncio
async def test_duplicate_ids_across_notes_and_markdown_content_are_stable(
    db_session: AsyncSession,
) -> None:
    user = await _user(db_session)
    rich = await _note(db_session, user, title="Rich", content={"blocks": [_paragraph("same", "shared-id")]})
    copied = await _note(db_session, user, title="Copy", content={"blocks": [_paragraph("same", "shared-id")]})
    await BlockIndexService.sync_note(db_session, rich, user.id)
    await BlockIndexService.sync_note(db_session, copied, user.id)
    rich_id = (await _rows(db_session, NoteBlock, note_id=rich.id))[0].block_id
    copied_id = (await _rows(db_session, NoteBlock, note_id=copied.id))[0].block_id
    assert rich_id == "shared-id"
    assert copied_id != rich_id
    assert copied.content["blocks"][0]["id"] == copied_id

    first = await _note(db_session, user, title="MD1", note_type="markdown", content={"text": "# Same\n\nBody"})
    second = await _note(db_session, user, title="MD2", note_type="markdown", content={"text": "# Same\n\nBody"})
    await BlockIndexService.sync_note(db_session, first, user.id)
    await BlockIndexService.sync_note(db_session, second, user.id)
    first_ids = [row.block_id for row in await _rows(db_session, NoteBlock, note_id=first.id)]
    second_ids = [row.block_id for row in await _rows(db_session, NoteBlock, note_id=second.id)]
    assert len(first_ids) == 2
    assert set(first_ids).isdisjoint(second_ids)
    await BlockIndexService.sync_note(db_session, first, user.id)
    assert [row.block_id for row in await _rows(db_session, NoteBlock, note_id=first.id)] == first_ids


@pytest.mark.asyncio
async def test_wiki_block_embed_and_unresolved_refs_remain_compatible_with_note_links(
    db_session: AsyncSession,
) -> None:
    user = await _user(db_session)
    target = await _note(db_session, user, title="Target", content={"blocks": [
        _paragraph("alpha", "alpha"), _paragraph("beta", "beta"),
    ]})
    source = await _note(db_session, user, title="Source", content={"blocks": [{
        "type": "paragraph",
        "content": [{"type": "link", "href": "/notes/target", "content": [_text("[[Target]] ")]}],
    }, _paragraph("((alpha)) !((beta)) ((missing-block))", "source-ref")]})
    await BlockIndexService.sync_note(db_session, target, user.id)
    await BlockIndexService.sync_note(db_session, source, user.id)
    await NoteLinkService.sync_links(db_session, source, user.id, sync_blocks=False)

    refs = await _rows(db_session, BlockRef, src_note_id=source.id)
    assert {(row.ref_type, row.target_block_id) for row in refs} == {
        ("wiki", None), ("block_ref", "alpha"), ("embed", "beta"), ("block_ref", None),
    }
    wiki = next(row for row in refs if row.ref_type == "wiki")
    assert wiki.target_note_id == target.id
    missing = next(row for row in refs if row.target_block_id is None and row.ref_type == "block_ref")
    assert missing.meta["target_text"] == "missing-block"
    assert len(await _rows(db_session, NoteLink, source_id=source.id)) == 1
    backlinks = await BlockIndexService.get_backlinks(db_session, user.id, target.id)
    assert {item["refType"] for item in backlinks} == {"wiki", "block_ref", "embed"}
    assert sum(item["refType"] == "wiki" for item in backlinks) == 1
    alpha_backlinks = await BlockIndexService.get_backlinks(db_session, user.id, target.id, "alpha")
    assert len(alpha_backlinks) == 1
    assert alpha_backlinks[0]["sourceBlockText"] == "((alpha)) !((beta)) ((missing-block))"


@pytest.mark.asyncio
async def test_deleted_target_stays_dangling_and_readded_ref_restores_same_row(
    db_session: AsyncSession,
) -> None:
    user = await _user(db_session)
    target = await _note(db_session, user, title="Target", content={"blocks": [_paragraph("alpha", "alpha")]})
    source = await _note(db_session, user, title="Source", content={"blocks": [_paragraph("((alpha))", "source")]})
    await BlockIndexService.sync_note(db_session, target, user.id)
    await BlockIndexService.sync_note(db_session, source, user.id)
    ref = (await _rows(db_session, BlockRef, src_note_id=source.id))[0]
    ref_id = ref.id
    target_block = (await _rows(db_session, NoteBlock, note_id=target.id))[0]
    target_block.is_deleted = True
    target_block.deleted_at = datetime.now(timezone.utc)
    await db_session.commit()

    await BlockIndexService.sync_note(db_session, source, user.id)
    await db_session.commit()
    ref = (await _rows(db_session, BlockRef, src_note_id=source.id))[0]
    assert ref.target_note_id == target.id
    assert ref.target_block_id == "alpha"
    backlinks = await BlockIndexService.get_backlinks(db_session, user.id, target.id, "alpha")
    assert len(backlinks) == 1 and backlinks[0]["dangling"] is True
    assert (await BlockIndexService.get_graph(db_session, user.id, source.id, 1))["edges"] == []

    source.content = {"blocks": [_paragraph("no reference", "source")]}
    await BlockIndexService.sync_note(db_session, source, user.id)
    await db_session.commit()
    assert (await _rows(db_session, BlockRef, src_note_id=source.id))[0].is_deleted is True
    source.content = {"blocks": [_paragraph("((alpha))", "source")]}
    await BlockIndexService.sync_note(db_session, source, user.id)
    await db_session.commit()
    restored = (await _rows(db_session, BlockRef, src_note_id=source.id))[0]
    assert restored.id == ref_id and restored.is_deleted is False


@pytest.mark.asyncio
async def test_local_graph_depth_shared_notes_tags_entities_and_visibility(
    db_session: AsyncSession,
) -> None:
    user = await _user(db_session)
    other = await _user(db_session, "graph-other@test.com")
    a = await _note(db_session, user, title="A", content={"blocks": [_paragraph("[[B]]", "a")]})
    b = await _note(db_session, user, title="B", content={"blocks": [_paragraph("((c))", "b")]})
    c = await _note(db_session, user, title="C", content={"blocks": [_paragraph("c", "c")]})
    shared = await _note(db_session, other, title="Shared")
    db_session.add(NoteShare(note_id=shared.id, shared_with_user_id=user.id, permission="view", created_by=other.id))
    db_session.add(NoteLink(source_id=a.id, target_id=shared.id, link_text="Shared"))
    # 同一 wiki 关系的旧索引不应重复成边。
    db_session.add(NoteLink(source_id=a.id, target_id=b.id, link_text="B"))
    for note in (c, b, a):
        await BlockIndexService.sync_note(db_session, note, note.created_by)
    await db_session.commit()

    tag = NoteTag(user_id=user.id, name="graph", color="#123456")
    db_session.add(tag)
    await db_session.flush()
    db_session.add(NoteNoteTag(note_id=a.id, tag_id=tag.id))
    document = IngestDocument(
        user_id=user.id, source_type="note", external_id="graph-doc", content_hash="b" * 64,
    )
    db_session.add(document)
    await db_session.flush()
    db_session.add(KnowledgeCard(
        user_id=user.id, document_id=document.id, note_id=a.id, version=1, card_key="graph-card",
        status="approved", knowledge_type="concept", title="Graph Entity", summary="summary",
    ))
    await db_session.commit()

    encrypted = await _note(db_session, user, title="Encrypted", encrypted=True)
    deleted = await _note(db_session, user, title="Deleted")
    deleted.is_deleted = True
    folder = NoteFolder(user_id=user.id, name="Locked", is_encrypted=True)
    db_session.add(folder)
    await db_session.flush()
    child = NoteFolder(user_id=user.id, name="Child", parent_id=folder.id)
    db_session.add(child)
    await db_session.flush()
    locked = await _note(db_session, user, title="Locked child", folder_id=child.id)
    private = await _note(db_session, other, title="Private")
    db_session.add_all([
        NoteLink(source_id=b.id, target_id=encrypted.id, link_text="Encrypted"),
        NoteLink(source_id=b.id, target_id=deleted.id, link_text="Deleted"),
        NoteLink(source_id=b.id, target_id=locked.id, link_text="Locked child"),
        NoteLink(source_id=b.id, target_id=private.id, link_text="Private"),
    ])
    await db_session.commit()

    depth1 = await BlockIndexService.get_graph(db_session, user.id, a.id, 1)
    assert {node["id"] for node in depth1["nodes"] if node["type"] == "note"} == {
        str(a.id), str(b.id), str(shared.id),
    }
    depth2 = await BlockIndexService.get_graph(db_session, user.id, a.id, 2)
    note_ids = {node["id"] for node in depth2["nodes"] if node["type"] == "note"}
    assert note_ids == {str(a.id), str(b.id), str(c.id), str(shared.id)}
    assert str(encrypted.id) not in note_ids and str(locked.id) not in note_ids
    assert str(deleted.id) not in note_ids and str(private.id) not in note_ids
    assert sum(edge["source"] == str(a.id) and edge["target"] == str(b.id) for edge in depth2["edges"]) == 1
    assert any(node["type"] == "tag" and node["label"] == "graph" for node in depth2["nodes"])
    assert any(node["type"] == "concept" and node["label"] == "Graph Entity" for node in depth2["nodes"])
    assert any(edge["type"] == "knowledge" for edge in depth2["edges"])


@pytest.mark.asyncio
async def test_encrypted_notes_are_not_indexed_or_resolved(
    db_session: AsyncSession,
) -> None:
    user = await _user(db_session)
    encrypted = await _note(
        db_session, user, title="Secret", content={"blocks": [_paragraph("secret", "secret")]}, encrypted=True,
    )
    ciphertext = await _note(
        db_session, user, title="Ciphertext", content={"__enc__": "token"},
    )
    folder = NoteFolder(user_id=user.id, name="Locked", is_encrypted=True)
    db_session.add(folder)
    await db_session.flush()
    child = NoteFolder(user_id=user.id, name="Child", parent_id=folder.id)
    db_session.add(child)
    await db_session.flush()
    locked = await _note(db_session, user, title="Locked", folder_id=child.id)
    source = await _note(db_session, user, content={"blocks": [
        _paragraph("[[Secret]] [[Ciphertext]] [[Locked]]", "source"),
    ]})
    for note in (encrypted, ciphertext, locked):
        assert await BlockIndexService.sync_note(db_session, note, user.id) == (0, 0)
    await BlockIndexService.sync_note(db_session, source, user.id)
    await db_session.commit()
    refs = await _rows(db_session, BlockRef, src_note_id=source.id)
    assert len(refs) == 3 and all(row.target_note_id is None for row in refs)
    assert await _rows(db_session, NoteBlock, note_id=encrypted.id) == []
    assert await BlockIndexService.get_backlinks(db_session, user.id, encrypted.id) == []


@pytest.mark.asyncio
async def test_block_api_permissions_resolve_and_reindex(
    db_session: AsyncSession,
    block_client,
) -> None:
    owner = await _user(db_session, "api-owner@test.com")
    viewer = await _user(db_session, "api-viewer@test.com")
    other = await _user(db_session, "api-other@test.com")
    note = await _note(db_session, owner, title="Target", content={"blocks": [_paragraph("hello", "hello")]})
    await BlockIndexService.sync_note(db_session, note, owner.id)
    db_session.add(NoteShare(note_id=note.id, shared_with_user_id=viewer.id, permission="view", created_by=owner.id))
    await db_session.commit()
    client = block_client(owner)
    assert (await client.post("/blocks/hello/resolve")).json()["plainText"] == "hello"
    assert (await client.get(f"/notes/{note.id}/blocks")).status_code == 200
    assert (await client.post(f"/notes/{note.id}/blocks/reindex")).json()["blocks"] == 1

    client = block_client(viewer)
    assert (await client.get(f"/notes/{note.id}/blocks")).status_code == 200
    assert (await client.post("/blocks/hello/resolve")).status_code == 200
    assert (await client.post(f"/notes/{note.id}/blocks/reindex")).status_code == 403
    viewer.token_scopes = "read"
    assert (await client.post(f"/notes/{note.id}/blocks/reindex")).status_code == 403
    viewer.token_scopes = "write"
    assert (await client.post(f"/notes/{note.id}/blocks/reindex")).status_code == 403

    client = block_client(other)
    assert (await client.get(f"/notes/{note.id}/blocks")).status_code == 403
    assert (await client.post("/blocks/hello/resolve")).status_code == 403
    assert (await client.post(f"/notes/{note.id}/blocks/reindex")).status_code == 403

    client = block_client(owner)
    block = (await _rows(db_session, NoteBlock, note_id=note.id))[0]
    block.is_deleted = True
    await db_session.commit()
    resolved = (await client.post("/blocks/hello/resolve")).json()
    assert resolved["dangling"] is True and resolved["reason"] == "block_deleted"
    missing = (await client.post("/blocks/not-there/resolve")).json()
    assert missing["blockId"] == "not-there"
    assert missing["dangling"] is True and missing["reason"] == "not_found"
    assert missing["noteId"] is None
    assert (await client.post("/blocks/" + "x" * 129 + "/resolve")).status_code == 422


@pytest.mark.asyncio
async def test_block_api_rejects_encryption_ownerless_and_unsupported_reindex(
    db_session: AsyncSession,
    block_client,
) -> None:
    user = await _user(db_session, "api-lock@test.com")
    client = block_client(user)
    encrypted = await _note(db_session, user, title="Secret", encrypted=True)
    db_session.add(NoteBlock(
        user_id=user.id, note_id=encrypted.id, block_id="secret-block", type="paragraph",
        plain_text="must not leak", content=_paragraph("must not leak"), position=0,
    ))
    folder = NoteFolder(user_id=user.id, name="Locked", is_encrypted=True)
    db_session.add(folder)
    await db_session.flush()
    locked = await _note(db_session, user, title="Locked", folder_id=folder.id)
    ownerless = await _note(db_session, user, title="Ownerless")
    ownerless.created_by = None
    unsupported = await _note(db_session, user, title="HTML", note_type="html")
    await db_session.commit()
    for note in (encrypted, locked, ownerless):
        assert (await client.get(f"/notes/{note.id}/blocks")).status_code == 403
        assert (await client.get(f"/notes/{note.id}/graph")).status_code == 403
        assert (await client.post(f"/notes/{note.id}/blocks/reindex")).status_code == 403
    secret = (await client.post("/blocks/secret-block/resolve"))
    assert secret.status_code == 403 and "must not leak" not in secret.text and "Secret" not in secret.text
    assert (await client.post(f"/notes/{unsupported.id}/blocks/reindex")).status_code == 403


@pytest.mark.asyncio
async def test_normal_note_save_chain_syncs_blocks_and_preserves_ids_on_append(
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.services.note.note_service import NoteService

    async def no_search(_db, _note):
        return None

    monkeypatch.setattr("app.services.note.note_enhance_service.NoteSearchService.update_search_fields", no_search)
    monkeypatch.setattr("app.services.ai.embedding_service.schedule_note_embedding", lambda _note_id: None)
    user = await _user(db_session, "save-chain@test.com")
    created = await NoteService.create_note(db_session, {
        "title": "Save chain", "note_type": "rich_text", "created_by": user.id,
        "content": {"blocks": [_paragraph("first", "stable-first")]},
    })
    assert [row.block_id for row in await _rows(db_session, NoteBlock, note_id=created.id)] == ["stable-first"]
    updated = await NoteService.update_note(db_session, created.id, {
        "content": {"blocks": [_paragraph("changed", "stable-first"), _paragraph("second", "stable-second")]},
        "updated_by": user.id,
    }, save_revision=False)
    assert {row.block_id for row in await _rows(db_session, NoteBlock, note_id=created.id)} == {
        "stable-first", "stable-second",
    }
    appended, error = await NoteService.append_text(db_session, updated.id, user.id, "third")
    assert error is None
    ids = [block["props"]["blockId"] for block in appended.content["blocks"]]
    assert ids[:2] == ["stable-first", "stable-second"] and len(set(ids)) == 3
    assert {row.block_id for row in await _rows(db_session, NoteBlock, note_id=created.id)} == set(ids)


@pytest.mark.asyncio
async def test_canvas_api_owner_only_validation_and_idempotent_upsert(db_session, block_client):
    owner = await _user(db_session, "canvas-owner@test.com")
    other = await _user(db_session, "canvas-other@test.com")
    document = {
        "nodes": [
            {"id": "text-1", "type": "text", "x": 0, "y": 1.5, "width": 280, "height": 170, "text": ""},
            {"id": "file-1", "type": "file", "x": 10, "y": 20, "width": 200, "height": 120, "file": "note-id"},
        ],
        "edges": [{"id": "edge-1", "fromNode": "text-1", "toNode": "file-1", "toEnd": "arrow"}],
    }
    client = block_client(owner)
    assert (await client.get("/canvases/canvas-1")).status_code == 404
    assert await _rows(db_session, Canvas) == []
    assert (await client.get("/canvases/" + "x" * 129)).status_code == 422
    assert (await client.get("/canvases/bad%20id")).status_code == 422

    first = await client.put("/canvases/canvas-1", json=document)
    assert first.status_code == 200
    assert first.json()["canvasId"] == "canvas-1"
    assert first.json()["document"] == document
    second = await client.put("/canvases/canvas-1", json=document)
    assert second.status_code == 200
    assert second.json()["createdAt"] == first.json()["createdAt"]
    assert len(await _rows(db_session, Canvas)) == 1
    assert (await client.get("/canvases/canvas-1")).json()["document"] == document

    # api 客户端会递归转换字段；服务端同时接受标准 camelCase 与 snake_case。
    snake = await client.put("/canvases/canvas-1", json={
        "nodes": [document["nodes"][0]],
        "edges": [{"id": "edge-1", "from_node": "text-1", "to_node": "text-1", "from_side": "right"}],
    })
    assert snake.status_code == 200
    assert snake.json()["document"]["edges"][0]["fromNode"] == "text-1"

    invalid_documents = [
        {"nodes": [document["nodes"][0], document["nodes"][0]], "edges": []},
        {"nodes": [document["nodes"][0]], "edges": [document["edges"][0], document["edges"][0]]},
        {"nodes": [document["nodes"][0]], "edges": [{"id": "bad", "fromNode": "text-1", "toNode": "missing"}]},
        {"nodes": [{**document["nodes"][0], "type": "unsupported"}], "edges": []},
        {"nodes": [{**document["nodes"][0], "width": 0}], "edges": []},
        {"nodes": [{**document["nodes"][0], "x": True}], "edges": []},
        {"nodes": [], "edges": [] , "extra": float("nan")},
    ]
    for invalid in invalid_documents:
        response = await client.put(
            "/canvases/canvas-1", content=json.dumps(invalid), headers={"Content-Type": "application/json"},
        )
        assert response.status_code == 400, response.text
    oversized = {"nodes": [{**document["nodes"][0], "text": "x" * (1024 * 1024)}], "edges": []}
    assert (await client.put("/canvases/canvas-1", json=oversized)).status_code == 413
    assert (await client.get("/canvases/canvas-1")).json()["document"] == snake.json()["document"]

    client = block_client(other)
    assert (await client.get("/canvases/canvas-1")).status_code == 404
    own = await client.put("/canvases/canvas-1", json={"nodes": [], "edges": []})
    assert own.status_code == 200
    assert (await block_client(owner).get("/canvases/canvas-1")).json()["document"] == snake.json()["document"]
    assert len(await _rows(db_session, Canvas)) == 2

    owner.token_scopes = "read"
    assert (await block_client(owner).put("/canvases/canvas-1", json=document)).status_code == 403
    owner.token_scopes = "write"
    owner_canvas = (await _rows(db_session, Canvas, user_id=owner.id))[0]
    owner_canvas.is_deleted = True
    await db_session.commit()
    assert (await block_client(owner).get("/canvases/canvas-1")).status_code == 404
    restored = await block_client(owner).put("/canvases/canvas-1", json=document)
    assert restored.status_code == 200
    assert len(await _rows(db_session, Canvas, user_id=owner.id)) == 1


@pytest.mark.asyncio
async def test_canvas_api_list_is_user_isolated_sorted_and_limited(db_session, block_client):
    owner = await _user(db_session, "canvas-list-owner@test.com")
    other = await _user(db_session, "canvas-list-other@test.com")
    document = {
        "nodes": [
            {"id": "a", "type": "text", "x": 0, "y": 0, "width": 100, "height": 100, "text": "a"},
            {"id": "b", "type": "text", "x": 120, "y": 0, "width": 100, "height": 100, "text": "b"},
        ],
        "edges": [{"id": "ab", "fromNode": "a", "toNode": "b"}],
    }
    older = Canvas(
        user_id=owner.id, canvas_id="older", name="Older", document={"nodes": [], "edges": []},
        updated_at=datetime(2024, 1, 1, tzinfo=timezone.utc),
    )
    newer = Canvas(
        user_id=owner.id, canvas_id="newer", name="Newer", document=document,
        updated_at=datetime(2024, 1, 2, tzinfo=timezone.utc),
    )
    private = Canvas(
        user_id=other.id, canvas_id="newer", name="Private", document={"nodes": [], "edges": []},
        updated_at=datetime(2025, 1, 1, tzinfo=timezone.utc),
    )
    db_session.add_all([older, newer, private])
    await db_session.commit()

    response = await block_client(owner).get("/canvases")
    assert response.status_code == 200
    items = response.json()
    assert [item["canvasId"] for item in items] == ["newer", "older"]
    assert [item["name"] for item in items] == ["Newer", "Older"]
    assert items[0]["document"] == {"nodeCount": 2, "edgeCount": 1}
    assert items[1]["document"] == {"nodeCount": 0, "edgeCount": 0}
    assert all(set(item) == {"canvasId", "name", "document", "createdAt", "updatedAt"} for item in items)
    assert (await block_client(owner).get("/canvases?limit=1")).json()[0]["canvasId"] == "newer"
    assert len((await block_client(owner).get("/canvases?limit=200")).json()) == 2
    assert (await block_client(owner).get("/canvases?limit=0")).status_code == 422
    assert (await block_client(owner).get("/canvases?limit=201")).status_code == 422
    assert [item["canvasId"] for item in (await block_client(other).get("/canvases")).json()] == ["newer"]

    older.is_deleted = True
    older.deleted_at = datetime.now(timezone.utc)
    await db_session.commit()
    assert [item["canvasId"] for item in (await block_client(owner).get("/canvases")).json()] == ["newer"]


@pytest.mark.asyncio
async def test_canvas_api_rename_validation_and_put_preserves_name(db_session, block_client):
    owner = await _user(db_session, "canvas-name-owner@test.com")
    document = {
        "nodes": [{"id": "a", "type": "text", "x": 0, "y": 0, "width": 100, "height": 100, "text": "a"}],
        "edges": [],
    }
    client = block_client(owner)
    created = await client.put("/canvases/named", json=document)
    assert created.status_code == 200 and created.json()["name"] is None

    renamed = await client.patch("/canvases/named", json={"name": "  Project board  "})
    assert renamed.status_code == 200
    assert renamed.json()["name"] == "Project board"
    assert renamed.json()["document"] == document
    assert renamed.json()["createdAt"] == created.json()["createdAt"]
    assert (await client.get("/canvases/named")).json()["name"] == "Project board"

    max_name = "画" * 120
    assert (await client.patch("/canvases/named", json={"name": max_name})).status_code == 200
    too_long = await client.patch("/canvases/named", json={"name": "x" * 121})
    assert too_long.status_code == 400
    assert (await client.get("/canvases/named")).json()["name"] == max_name
    assert (await client.patch("/canvases/named", json={"name": "   "})).json()["name"] is None
    assert (await client.patch("/canvases/named", json={"name": ""})).json()["name"] is None
    assert (await client.patch("/canvases/named", json={"name": None})).json()["name"] is None
    assert (await client.patch("/canvases/named", json={})).status_code == 422

    await client.patch("/canvases/named", json={"name": "Keep this name"})
    updated_document = {"nodes": [], "edges": []}
    updated = await client.put("/canvases/named", json=updated_document)
    assert updated.status_code == 200
    assert updated.json()["name"] == "Keep this name"
    assert updated.json()["document"] == updated_document
    assert updated.json()["createdAt"] == created.json()["createdAt"]
    assert len(await _rows(db_session, Canvas, user_id=owner.id)) == 1


@pytest.mark.asyncio
async def test_canvas_api_soft_delete_is_idempotent_and_owner_scoped(db_session, block_client):
    owner = await _user(db_session, "canvas-delete-owner@test.com")
    other = await _user(db_session, "canvas-delete-other@test.com")
    document = {"nodes": [], "edges": []}
    await block_client(owner).put("/canvases/shared-id", json=document)
    await block_client(owner).patch("/canvases/shared-id", json={"name": "Owner canvas"})

    assert (await block_client(other).get("/canvases/shared-id")).status_code == 404
    assert (await block_client(other).patch("/canvases/shared-id", json={"name": "Stolen"})).status_code == 404
    assert (await block_client(other).delete("/canvases/shared-id")).status_code == 204
    owner_canvas = (await _rows(db_session, Canvas, user_id=owner.id))[0]
    assert owner_canvas.is_deleted is False and owner_canvas.name == "Owner canvas"

    await block_client(other).put("/canvases/shared-id", json=document)
    assert (await block_client(other).get("/canvases/shared-id")).status_code == 200

    owner.token_scopes = "read"
    assert (await block_client(owner).patch("/canvases/shared-id", json={"name": "Read only"})).status_code == 403
    assert (await block_client(owner).delete("/canvases/shared-id")).status_code == 403
    assert owner_canvas.is_deleted is False
    owner.token_scopes = "write"

    first_delete = await block_client(owner).delete("/canvases/shared-id")
    second_delete = await block_client(owner).delete("/canvases/shared-id")
    assert first_delete.status_code == second_delete.status_code == 204
    assert first_delete.content == second_delete.content == b""
    await db_session.refresh(owner_canvas)
    assert owner_canvas.is_deleted is True and owner_canvas.deleted_at is not None
    assert (await block_client(owner).get("/canvases/shared-id")).status_code == 404
    assert (await block_client(owner).get("/canvases")).json() == []
    assert (await block_client(other).get("/canvases/shared-id")).status_code == 200

    restored = await block_client(owner).put("/canvases/shared-id", json=document)
    assert restored.status_code == 200 and restored.json()["name"] == "Owner canvas"
    await db_session.refresh(owner_canvas)
    assert owner_canvas.is_deleted is False and owner_canvas.deleted_at is None
    assert len(await _rows(db_session, Canvas, user_id=owner.id)) == 1


@pytest.mark.asyncio
async def test_global_graph_api_visibility_relations_filters_and_route_order(db_session, block_client):
    owner = await _user(db_session, "global-owner@test.com")
    other = await _user(db_session, "global-other@test.com")
    a = await _note(db_session, owner, title="Global A", content={"blocks": [_paragraph("[[B]]", "a")]})
    b = await _note(db_session, owner, title="Global B", content={"blocks": [_paragraph("b", "b")]})
    c = await _note(db_session, owner, title="Global C")
    isolated = await _note(db_session, owner, title="Global isolated")
    orphan = await _note(db_session, owner, title="Global orphan")
    shared = await _note(db_session, other, title="Global shared")
    private = await _note(db_session, other, title="Other private")
    encrypted = await _note(db_session, owner, title="Other secret", encrypted=True)
    deleted = await _note(db_session, owner, title="Other deleted")
    deleted.is_deleted = True
    db_session.add(NoteShare(note_id=shared.id, shared_with_user_id=owner.id, permission="view", created_by=other.id))
    db_session.add_all([
        NoteLink(source_id=a.id, target_id=b.id, link_text="B"),
        NoteLink(source_id=b.id, target_id=c.id, link_text="C"),
        NoteLink(source_id=a.id, target_id=shared.id, link_text="Shared"),
        NoteLink(source_id=b.id, target_id=private.id, link_text="Other private"),
        NoteLink(source_id=b.id, target_id=encrypted.id, link_text="Other secret"),
        NoteLink(source_id=b.id, target_id=deleted.id, link_text="Other deleted"),
        BlockRef(
            user_id=owner.id, src_note_id=isolated.id, src_block_id=None, target_note_id=b.id,
            target_block_id="b", ref_type="block_ref",
        ),
    ])
    await BlockIndexService.sync_note(db_session, a, owner.id)
    await BlockIndexService.sync_note(db_session, b, owner.id)
    tag = NoteTag(user_id=owner.id, name="global-tag", color="#123456")
    db_session.add(tag)
    await db_session.flush()
    db_session.add(NoteNoteTag(note_id=a.id, tag_id=tag.id))
    ingest = IngestDocument(
        user_id=owner.id, source_type="note", external_id="global-doc", content_hash="c" * 64,
    )
    db_session.add(ingest)
    await db_session.flush()
    db_session.add(KnowledgeCard(
        user_id=owner.id, document_id=ingest.id, note_id=a.id, version=1, card_key="global-card",
        status="approved", knowledge_type="concept", title="Global concept", summary="summary",
    ))
    await db_session.commit()

    paths = [route.path for route in block_router.routes]
    assert paths.index("/notes/graph") < paths.index("/notes/{note_id}/graph")
    response = await block_client(owner).get("/notes/graph")
    assert response.status_code == 200
    payload = response.json()
    assert payload["scope"] == "global" and payload["depth"] is None
    note_ids = {node["id"] for node in payload["nodes"] if node["type"] == "note"}
    assert note_ids == {str(a.id), str(b.id), str(c.id), str(isolated.id), str(orphan.id), str(shared.id)}
    assert "Other private" not in response.text and "Other secret" not in response.text
    assert sum(edge["source"] == str(a.id) and edge["target"] == str(b.id) and edge["type"] == "wiki" for edge in payload["edges"]) == 1
    assert any(edge["type"] == "block_ref" for edge in payload["edges"])
    assert any(node["type"] == "tag" and node["label"] == "global-tag" for node in payload["nodes"])
    assert any(node["type"] == "concept" and node["label"] == "Global concept" for node in payload["nodes"])

    filtered = (await block_client(owner).get("/notes/graph?tag=global-tag&min_degree=1")).json()
    assert {node["id"] for node in filtered["nodes"] if node["type"] == "note"} == {str(a.id)}
    typed = (await block_client(owner).get("/notes/graph?type=tag")).json()
    assert typed["nodes"] and all(node["type"] == "tag" for node in typed["nodes"])
    connected = (await block_client(owner).get("/notes/graph?hide_isolated=true")).json()
    assert str(orphan.id) not in {node["id"] for node in connected["nodes"]}

    other_payload = (await block_client(other).get("/notes/graph")).json()
    other_note_ids = {node["id"] for node in other_payload["nodes"] if node["type"] == "note"}
    assert other_note_ids == {str(private.id), str(shared.id)}
    assert str(a.id) not in other_note_ids


@pytest.mark.asyncio
async def test_global_graph_limits_notes_nodes_and_edges(db_session):
    owner = await _user(db_session, "global-limit@test.com")
    old_tagged = Note(
        note_no="NT-LIMIT-OLD", title="Old tagged", note_type="markdown", content={"text": "body"},
        created_by=owner.id, updated_by=owner.id, updated_at=datetime(2020, 1, 1, tzinfo=timezone.utc),
    )
    db_session.add(old_tagged)
    await db_session.flush()
    old_tag = NoteTag(user_id=owner.id, name="old-tag")
    db_session.add(old_tag)
    await db_session.flush()
    db_session.add(NoteNoteTag(note_id=old_tagged.id, tag_id=old_tag.id))
    db_session.add_all([
        Note(
            note_no=f"NT-LIMIT-{index:04d}", title=f"Limit {index:04d}", note_type="markdown",
            content={"text": "body"}, created_by=owner.id, updated_by=owner.id,
        )
        for index in range(201)
    ])
    await db_session.commit()
    graph = await BlockIndexService.get_global_graph(db_session, owner.id)
    assert len([node for node in graph["nodes"] if node["type"] == "note"]) == 200
    assert len(graph["nodes"]) <= 600
    assert len(graph["edges"]) <= 1000
    assert graph["truncated"] is True
    tagged = await BlockIndexService.get_global_graph(db_session, owner.id, tag="old-tag")
    assert {node["id"] for node in tagged["nodes"] if node["type"] == "note"} == {str(old_tagged.id)}


def test_canvas_and_global_graph_routes_are_registered_on_real_app():
    from app.main import app

    routes = [(route.path, sorted(getattr(route, "methods", None) or [])) for route in app.routes]
    paths = [path for path, _methods in routes]
    assert paths.index("/api/v1/notes/graph") < paths.index("/api/v1/notes/{note_id}")
    assert any(path == "/api/v1/canvases" and "GET" in methods for path, methods in routes)
    assert any(path == "/api/v1/canvases/{canvas_id}" and "GET" in methods for path, methods in routes)
    assert any(path == "/api/v1/canvases/{canvas_id}" and "PATCH" in methods for path, methods in routes)
    assert any(path == "/api/v1/canvases/{canvas_id}" and "PUT" in methods for path, methods in routes)
    assert any(path == "/api/v1/canvases/{canvas_id}" and "DELETE" in methods for path, methods in routes)
