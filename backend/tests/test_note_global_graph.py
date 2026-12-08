"""全局知识图谱的可见性、过滤、上限和真实路由回归测试。"""
from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Any

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import get_current_user
from app.database import get_db
from app.models.knowledge import IngestDocument, KnowledgeCard
from app.models.note.intelligence import BlockRef
from app.models.note.note import Note, NoteFolder, NoteLink, NoteNoteTag, NoteShare, NoteTag
from app.models.user import User
from app.services.note.block_index_service import BlockIndexService


async def _user(db: AsyncSession, email: str) -> User:
    user = User(email=email, password_hash="hash", name="Graph Tester")
    db.add(user)
    await db.commit()
    await db.refresh(user)
    return user


async def _note(
    db: AsyncSession,
    owner: User,
    title: str,
    *,
    content: Any = None,
    encrypted: bool = False,
    folder_id: uuid.UUID | None = None,
    updated_at: datetime | None = None,
) -> Note:
    values: dict[str, Any] = {
        "note_no": f"NT{uuid.uuid4().hex[:12].upper()}",
        "title": title,
        "note_type": "rich_text",
        "content": content if content is not None else {"blocks": []},
        "created_by": owner.id,
        "updated_by": owner.id,
        "is_encrypted": encrypted,
        "folder_id": folder_id,
    }
    if updated_at is not None:
        values["updated_at"] = updated_at
    note = Note(**values)
    db.add(note)
    await db.commit()
    await db.refresh(note)
    return note


async def _tag(db: AsyncSession, user: User, name: str, note: Note) -> NoteTag:
    tag = NoteTag(user_id=user.id, name=name, color="#123456")
    db.add(tag)
    await db.flush()
    db.add(NoteNoteTag(note_id=note.id, tag_id=tag.id))
    await db.flush()
    return tag


async def _card(
    db: AsyncSession,
    user: User,
    note: Note,
    title: str,
    *,
    knowledge_type: str = "concept",
    status: str = "approved",
) -> KnowledgeCard:
    document = IngestDocument(
        user_id=user.id,
        source_type="note",
        external_id=f"graph-{uuid.uuid4().hex}",
        content_hash=uuid.uuid4().hex * 2,
    )
    db.add(document)
    await db.flush()
    card = KnowledgeCard(
        user_id=user.id,
        document_id=document.id,
        note_id=note.id,
        version=1,
        card_key=f"card-{uuid.uuid4().hex}",
        status=status,
        knowledge_type=knowledge_type,
        title=title,
        summary="summary",
    )
    db.add(card)
    await db.flush()
    return card


def _note_ids(graph: dict[str, Any]) -> set[str]:
    return {node["id"] for node in graph["nodes"] if node["type"] == "note"}


def _assert_closed_graph(graph: dict[str, Any]) -> None:
    node_ids = {node["id"] for node in graph["nodes"]}
    assert len(node_ids) == len(graph["nodes"])
    assert all(edge["source"] in node_ids and edge["target"] in node_ids for edge in graph["edges"])


@pytest_asyncio.fixture
async def real_app_client(db_session: AsyncSession):
    """挂载真实应用路由，只替换数据库与当前用户依赖。"""
    from app.main import app

    current_user: User | None = None

    async def override_db():
        yield db_session

    async def override_user():
        assert current_user is not None
        return current_user

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = override_user
    try:
        async with AsyncClient(
            transport=ASGITransport(app=app, raise_app_exceptions=False),
            base_url="http://test",
        ) as client:
            def use(user: User) -> AsyncClient:
                nonlocal current_user
                current_user = user
                return client

            yield use
    finally:
        app.dependency_overrides.pop(get_db, None)
        app.dependency_overrides.pop(get_current_user, None)


@pytest.mark.asyncio
async def test_global_graph_isolates_users_and_excludes_all_locked_or_deleted_notes(
    db_session: AsyncSession,
) -> None:
    owner = await _user(db_session, "visible-owner@test.com")
    viewer = await _user(db_session, "visible-viewer@test.com")
    stranger = await _user(db_session, "visible-stranger@test.com")

    own = await _note(db_session, owner, "Visible own")
    shared_view = await _note(db_session, stranger, "Visible shared view")
    shared_edit = await _note(db_session, stranger, "Visible shared edit")
    viewer_own = await _note(db_session, viewer, "Viewer own")
    private = await _note(db_session, stranger, "Stranger private")
    ownerless = await _note(db_session, owner, "Ownerless private")
    ownerless.created_by = None

    encrypted_flag = await _note(db_session, owner, "Encrypted flag secret", encrypted=True)
    encrypted_body = await _note(db_session, owner, "Encrypted body secret", content={"__enc__": "ciphertext"})
    deleted = await _note(db_session, owner, "Soft deleted secret")
    deleted.is_deleted = True
    shared_encrypted = await _note(db_session, stranger, "Shared encrypted secret", encrypted=True)

    locked_folder = NoteFolder(user_id=owner.id, name="Locked", is_encrypted=True)
    db_session.add(locked_folder)
    await db_session.flush()
    locked_child = NoteFolder(user_id=owner.id, name="Locked child", parent_id=locked_folder.id)
    db_session.add(locked_child)
    await db_session.flush()
    locked_note = await _note(db_session, owner, "Locked folder secret", folder_id=locked_child.id)

    deleted_folder = NoteFolder(user_id=owner.id, name="Deleted folder", is_deleted=True)
    db_session.add(deleted_folder)
    await db_session.flush()
    deleted_folder_note = await _note(
        db_session, owner, "Deleted folder secret", folder_id=deleted_folder.id,
    )

    db_session.add_all([
        NoteShare(
            note_id=shared_view.id, shared_with_user_id=owner.id,
            permission="view", created_by=stranger.id,
        ),
        NoteShare(
            note_id=shared_edit.id, shared_with_user_id=owner.id,
            permission="edit", created_by=stranger.id,
        ),
        NoteShare(
            note_id=shared_encrypted.id, shared_with_user_id=owner.id,
            permission="view", created_by=stranger.id,
        ),
    ])
    hidden = [
        private, ownerless, encrypted_flag, encrypted_body, deleted,
        shared_encrypted, locked_note, deleted_folder_note,
    ]
    # 即使索引中残留隐藏笔记的标签、知识卡和入边，也不能把它们带回图谱。
    for index, note in enumerate(hidden):
        await _tag(db_session, owner, f"hidden-tag-{index}", note)
        await _card(db_session, owner, note, f"Hidden entity {index}")
        db_session.add(NoteLink(source_id=own.id, target_id=note.id, link_text=note.title))
        db_session.add(BlockRef(
            user_id=owner.id, src_note_id=own.id, target_note_id=note.id, ref_type="wiki",
        ))
    await _tag(db_session, owner, "visible-tag", shared_view)
    await _card(db_session, owner, shared_view, "Visible shared concept")
    await _tag(db_session, stranger, "stranger-tag", shared_view)
    await _card(db_session, stranger, shared_view, "Stranger entity")
    deleted_tag = await _tag(db_session, owner, "deleted-tag", own)
    deleted_tag.is_deleted = True
    await _card(db_session, owner, own, "Pending entity", status="pending_review")
    await db_session.commit()

    graph = await BlockIndexService.get_global_graph(db_session, owner.id)
    assert graph["scope"] == "global" and graph["depth"] is None
    assert graph["truncated"] is False
    assert _note_ids(graph) == {str(own.id), str(shared_view.id), str(shared_edit.id)}
    assert {node["label"] for node in graph["nodes"]} == {
        "Visible own", "Visible shared view", "Visible shared edit",
        "visible-tag", "Visible shared concept",
    }
    assert all(edge["type"] != "wiki" for edge in graph["edges"])
    _assert_closed_graph(graph)

    viewer_graph = await BlockIndexService.get_global_graph(db_session, viewer.id)
    assert _note_ids(viewer_graph) == {str(viewer_own.id)}
    stranger_graph = await BlockIndexService.get_global_graph(db_session, stranger.id)
    assert _note_ids(stranger_graph) == {
        str(private.id), str(shared_view.id), str(shared_edit.id),
    }


@pytest.mark.asyncio
async def test_global_graph_type_tag_degree_and_hide_isolated_filters(
    db_session: AsyncSession,
) -> None:
    owner = await _user(db_session, "filter-owner@test.com")
    hub = await _note(db_session, owner, "Filter hub")
    leaf = await _note(db_session, owner, "Filter leaf")
    orphan = await _note(db_session, owner, "Filter orphan")
    db_session.add(NoteLink(source_id=hub.id, target_id=leaf.id, link_text="Filter leaf"))
    selected_tag = await _tag(db_session, owner, "selected", leaf)
    await _tag(db_session, owner, "other", hub)
    await _card(db_session, owner, leaf, "Filter concept")
    await db_session.commit()

    graph = await BlockIndexService.get_global_graph(db_session, owner.id)
    assert _note_ids(graph) == {str(hub.id), str(leaf.id), str(orphan.id)}
    assert graph["truncated"] is False

    connected = await BlockIndexService.get_global_graph(db_session, owner.id, min_degree=1)
    assert _note_ids(connected) == {str(hub.id), str(leaf.id)}
    assert str(orphan.id) not in {node["id"] for node in connected["nodes"]}
    hidden = await BlockIndexService.get_global_graph(db_session, owner.id, hide_isolated=True)
    assert {node["id"] for node in hidden["nodes"]} == {node["id"] for node in connected["nodes"]}

    degree_two = await BlockIndexService.get_global_graph(db_session, owner.id, min_degree=2)
    assert _note_ids(degree_two) == {str(hub.id), str(leaf.id)}
    degree_three = await BlockIndexService.get_global_graph(db_session, owner.id, min_degree=3)
    assert {node["id"] for node in degree_three["nodes"]} == {str(leaf.id)}
    assert degree_three["edges"] == []

    notes_only = await BlockIndexService.get_global_graph(
        db_session, owner.id, node_type="note", min_degree=1,
    )
    assert _note_ids(notes_only) == {str(hub.id), str(leaf.id)}
    assert [edge["type"] for edge in notes_only["edges"]] == ["wiki"]
    concepts = await BlockIndexService.get_global_graph(db_session, owner.id, node_type="concept")
    assert [node["label"] for node in concepts["nodes"]] == ["Filter concept"]
    assert concepts["edges"] == []
    tags = await BlockIndexService.get_global_graph(db_session, owner.id, node_type="tag")
    assert {node["label"] for node in tags["nodes"]} == {"selected", "other"}
    assert tags["edges"] == []

    tagged = await BlockIndexService.get_global_graph(db_session, owner.id, tag="selected")
    assert _note_ids(tagged) == {str(leaf.id)}
    assert {node["label"] for node in tagged["nodes"]} == {"Filter leaf", "selected", "Filter concept"}
    assert {edge["type"] for edge in tagged["edges"]} == {"tag", "knowledge"}
    assert all(node["id"] != f"tag:{selected_tag.id}" or node["type"] == "tag" for node in tagged["nodes"])
    _assert_closed_graph(tagged)
    missing = await BlockIndexService.get_global_graph(db_session, owner.id, tag="missing")
    assert missing == {
        "nodes": [], "edges": [], "scope": "global", "depth": None, "truncated": False,
    }


@pytest.mark.asyncio
@pytest.mark.parametrize("count", [200, 201])
async def test_global_graph_note_limit_boundary_and_truncated(
    db_session: AsyncSession, count: int,
) -> None:
    owner = await _user(db_session, f"note-limit-{count}@test.com")
    base = datetime(2020, 1, 1, tzinfo=timezone.utc)
    db_session.add_all([
        Note(
            note_no=f"NT-NOTE-LIMIT-{count}-{index:04d}",
            title=f"Note limit {index:04d}",
            note_type="markdown",
            content={"text": "body"},
            created_by=owner.id,
            updated_by=owner.id,
            updated_at=base,
        )
        for index in range(count)
    ])
    await db_session.commit()

    graph = await BlockIndexService.get_global_graph(db_session, owner.id)
    assert len(_note_ids(graph)) == 200
    assert len(graph["nodes"]) == 200
    assert graph["edges"] == []
    assert graph["truncated"] is (count > 200)


@pytest.mark.asyncio
@pytest.mark.parametrize("tag_count", [400, 401])
async def test_global_graph_node_limit_boundary_and_truncated(
    db_session: AsyncSession, tag_count: int,
) -> None:
    owner = await _user(db_session, f"node-limit-{tag_count}@test.com")
    notes = [await _note(db_session, owner, f"Node limit {index:03d}") for index in range(200)]
    tags = [NoteTag(user_id=owner.id, name=f"tag-{index:03d}") for index in range(tag_count)]
    db_session.add_all(tags)
    await db_session.flush()
    db_session.add_all([
        NoteNoteTag(note_id=notes[index % len(notes)].id, tag_id=tag.id)
        for index, tag in enumerate(tags)
    ])
    await db_session.commit()

    graph = await BlockIndexService.get_global_graph(db_session, owner.id)
    assert len(_note_ids(graph)) == 200
    assert len(graph["nodes"]) == 600
    assert len(graph["edges"]) == min(tag_count, 400)
    assert graph["truncated"] is (tag_count > 400)
    _assert_closed_graph(graph)


@pytest.mark.asyncio
@pytest.mark.parametrize("relation_kind", ["legacy", "block_ref"])
@pytest.mark.parametrize("edge_count", [1000, 1001])
async def test_global_graph_edge_limit_boundary_and_truncated(
    db_session: AsyncSession, relation_kind: str, edge_count: int,
) -> None:
    owner = await _user(db_session, f"edge-limit-{relation_kind}-{edge_count}@test.com")
    notes = [await _note(db_session, owner, f"Edge limit {index:02d}") for index in range(46)]
    pairs = [
        (notes[source].id, notes[target].id)
        for source in range(len(notes))
        for target in range(source + 1, len(notes))
    ][:edge_count]
    if relation_kind == "legacy":
        db_session.add_all([
            NoteLink(source_id=source, target_id=target, link_text=f"link-{index}")
            for index, (source, target) in enumerate(pairs)
        ])
    else:
        db_session.add_all([
            BlockRef(
                user_id=owner.id,
                src_note_id=source,
                target_note_id=target,
                ref_type="wiki",
                meta={"link_text": f"link-{index}"},
            )
            for index, (source, target) in enumerate(pairs)
        ])
    await db_session.commit()

    graph = await BlockIndexService.get_global_graph(db_session, owner.id)
    assert len(graph["nodes"]) == len(notes)
    assert len(graph["edges"]) == 1000
    assert graph["truncated"] is (edge_count > 1000)
    _assert_closed_graph(graph)


@pytest.mark.asyncio
async def test_global_graph_static_route_wins_on_real_app_and_validates_filters(
    db_session: AsyncSession, real_app_client,
) -> None:
    from app.main import app

    owner = await _user(db_session, "route-owner@test.com")
    source = await _note(db_session, owner, "Route source")
    target = await _note(db_session, owner, "Route target")
    db_session.add(NoteLink(source_id=source.id, target_id=target.id, link_text="Route target"))
    await db_session.commit()

    paths = [route.path for route in app.routes]
    assert paths.index("/api/v1/notes/graph") < paths.index("/api/v1/notes/{note_id}")
    client = real_app_client(owner)
    response = await client.get("/api/v1/notes/graph?type=note&min_degree=1&hide_isolated=true")
    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["scope"] == "global" and payload["depth"] is None
    assert _note_ids(payload) == {str(source.id), str(target.id)}
    assert [edge["type"] for edge in payload["edges"]] == ["wiki"]

    for query in ("min_degree=-1", "min_degree=1001", "hide_isolated=not-a-bool", "type=" + "x" * 41):
        invalid = await client.get(f"/api/v1/notes/graph?{query}")
        assert invalid.status_code == 422, invalid.text
