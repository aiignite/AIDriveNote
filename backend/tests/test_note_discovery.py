"""智能组织发现接口：权限、加密隔离、链接、推荐、标签与反馈。"""
from __future__ import annotations

import uuid

import pytest
from sqlalchemy import select

from app.auth import get_current_user
from app.main import app
from app.models.note.intelligence import SuggestionFeedback, TagSynonym  # noqa: F401 - register tables
from app.models.note.note import NoteFolder, NoteLink, NoteRevision
from app.models.user import User
from app.services.note.note_enhance_service import NoteTagService
from app.services.note.note_service import NoteService

API = "/api/v1"


@pytest.fixture(autouse=True)
def _skip_unrelated_block_index(monkeypatch):
    """发现接口只验证 NoteLink；块索引由独立服务测试覆盖。"""
    from app.services.note.block_index_service import BlockIndexService

    async def no_op(*_args, **_kwargs):
        return None

    monkeypatch.setattr(BlockIndexService, "sync_note", no_op)


async def _create(db, user, title: str, text: str, **overrides):
    data = {
        "title": title,
        "note_type": "markdown",
        "content": {"text": text},
        "created_by": user.id,
        "updated_by": user.id,
        **overrides,
    }
    return await NoteService.create_note(db, data)


async def _other_user(db) -> User:
    user = User(email="discovery-other@test.com", password_hash="hash", name="Other")
    db.add(user)
    await db.commit()
    await db.refresh(user)
    return user


def _authenticate(client, user: User, scopes: str | None = None) -> None:
    async def current_user():
        return user

    app.dependency_overrides[get_current_user] = current_user
    if scopes is None:
        if hasattr(user, "token_scopes"):
            delattr(user, "token_scopes")
    else:
        user.token_scopes = scopes


@pytest.mark.asyncio
async def test_discovery_routes_are_registered_and_owner_is_checked(client, db_session, test_user):
    target = await _create(db_session, test_user, "权限检查笔记", "正文")
    other = await _other_user(db_session)
    foreign = await _create(db_session, other, "他人的笔记", "正文")
    _authenticate(client, test_user)

    # 根路径与笔记路径都通过 note router 包注册，不依赖 main.py 的额外注册。
    health = await client.get(f"{API}/tags/health")
    assert health.status_code == 200
    assert health.json()["items"] == []

    allowed = await client.get(f"{API}/notes/{target.id}/unlinked-mentions")
    assert allowed.status_code == 200
    denied = await client.get(f"{API}/notes/{foreign.id}/unlinked-mentions")
    assert denied.status_code == 403


@pytest.mark.asyncio
async def test_link_mention_requires_write_scope(client, db_session, test_user):
    target = await _create(db_session, test_user, "写入权限目标", "目标正文")
    source = await _create(db_session, test_user, "写入权限来源", "请参见写入权限目标")
    _authenticate(client, test_user, scopes="read")

    response = await client.post(
        f"{API}/notes/{target.id}/link-mention",
        json={"source_note_id": str(source.id), "target_title": target.title},
    )
    assert response.status_code == 403
    refreshed = await NoteService.get_note(db_session, source.id)
    assert refreshed.content["text"] == "请参见写入权限目标"


@pytest.mark.asyncio
async def test_unlinked_mentions_excludes_encrypted_deleted_and_linked_notes(
    client, db_session, test_user,
):
    target = await _create(db_session, test_user, "项目评审记录", "正文")
    plain = await _create(db_session, test_user, "普通来源", "今天讨论项目评审记录和下一步")
    encrypted = await _create(
        db_session, test_user, "加密来源", "项目评审记录",
        is_encrypted=True,
    )
    deleted = await _create(db_session, test_user, "删除来源", "项目评审记录")
    deleted.is_deleted = True
    linked = await _create(db_session, test_user, "已链接来源", "项目评审记录")
    db_session.add(NoteLink(source_id=linked.id, target_id=target.id, link_text=target.title))

    encrypted_folder = NoteFolder(name="加密目录", user_id=test_user.id, is_encrypted=True)
    db_session.add(encrypted_folder)
    await db_session.commit()
    folder_locked = await _create(
        db_session, test_user, "目录加密来源", "项目评审记录",
        folder_id=encrypted_folder.id,
    )
    other = await _other_user(db_session)
    await _create(db_session, other, "其他用户来源", "项目评审记录")
    await db_session.commit()
    _authenticate(client, test_user)

    response = await client.get(f"{API}/notes/{target.id}/unlinked-mentions")
    assert response.status_code == 200
    items = response.json()["items"]
    ids = {item["sourceNoteId"] for item in items}
    assert ids == {str(plain.id)}
    assert "项目评审记录" in items[0]["context"]
    assert items[0]["targetTitle"] == target.title
    for excluded in (encrypted, deleted, linked, folder_locked):
        assert str(excluded.id) not in ids


@pytest.mark.asyncio
async def test_chinese_short_titles_are_downweighted_and_alias_is_matched(
    client, db_session, test_user, monkeypatch,
):
    short = await _create(db_session, test_user, "方案", "讨论方案")
    long = await _create(db_session, test_user, "季度经营复盘方案", "讨论季度经营复盘方案")
    alias_target = await _create(db_session, test_user, "规范目标标题", "正文")
    source = await _create(
        db_session, test_user, "匹配来源",
        "方案需要完善；季度经营复盘方案已完成；这里使用小目标作为别名",
    )
    from app.services.note import discovery_service

    async def aliases(_db, _user_id, note_ids):
        return {str(alias_target.id): ["小目标"]} if alias_target.id in note_ids else {}

    monkeypatch.setattr(discovery_service, "_load_aliases", aliases)
    _authenticate(client, test_user)

    short_response = await client.get(f"{API}/notes/{short.id}/unlinked-mentions")
    long_response = await client.get(f"{API}/notes/{long.id}/unlinked-mentions")
    alias_response = await client.get(f"{API}/notes/{alias_target.id}/unlinked-mentions")
    assert short_response.status_code == long_response.status_code == alias_response.status_code == 200
    short_item = next(item for item in short_response.json()["items"] if item["sourceNoteId"] == str(source.id))
    long_item = next(item for item in long_response.json()["items"] if item["sourceNoteId"] == str(source.id))
    alias_item = next(item for item in alias_response.json()["items"] if item["sourceNoteId"] == str(source.id))
    assert short_item["score"] < long_item["score"]
    assert alias_item["isAlias"] is True
    assert alias_item["matchedText"] == "小目标"


@pytest.mark.asyncio
async def test_stopwords_and_existing_wiki_links_are_not_reported(
    client, db_session, test_user,
):
    target = await _create(db_session, test_user, "问题", "正文")
    source = await _create(
        db_session, test_user, "过滤来源",
        "问题很多；[[目标标题]]已经链接",
    )
    second_target = await _create(db_session, test_user, "目标标题", "正文")
    _authenticate(client, test_user)

    stopword = await client.get(f"{API}/notes/{target.id}/unlinked-mentions")
    existing = await client.get(f"{API}/notes/{second_target.id}/unlinked-mentions")
    assert stopword.status_code == existing.status_code == 200
    assert stopword.json()["items"] == []
    assert all(item["sourceNoteId"] != str(source.id) for item in existing.json()["items"])


@pytest.mark.asyncio
async def test_incoming_link_saves_revision_and_note_link(client, db_session, test_user):
    target = await _create(db_session, test_user, "规范标题", "正文")
    source = await _create(db_session, test_user, "待修改来源", "开头是规范标题，结尾仍是规范标题")
    _authenticate(client, test_user)

    response = await client.post(
        f"{API}/notes/{target.id}/link-mention",
        json={"source_note_id": str(source.id), "target_title": target.title},
    )
    assert response.status_code == 200
    assert response.json()["replacements"] == 2
    refreshed = await NoteService.get_note(db_session, source.id)
    assert refreshed.content["text"] == "开头是[[规范标题]]，结尾仍是[[规范标题]]"
    revision = (
        await db_session.execute(
            select(NoteRevision).where(NoteRevision.note_id == source.id)
        )
    ).scalar_one()
    assert revision.content_snapshot["text"] == "开头是规范标题，结尾仍是规范标题"
    link = (
        await db_session.execute(
            select(NoteLink).where(NoteLink.source_id == source.id, NoteLink.target_id == target.id)
        )
    ).scalar_one()
    assert link.link_text == target.title


@pytest.mark.asyncio
async def test_outgoing_direction_resolves_target_title(client, db_session, test_user):
    source = await _create(db_session, test_user, "当前来源", "参考另一篇目标标题")
    target = await _create(db_session, test_user, "另一篇目标标题", "正文")
    _authenticate(client, test_user)

    response = await client.post(
        f"{API}/notes/{source.id}/link-mention",
        json={"source_note_id": str(source.id), "target_title": target.title},
    )
    assert response.status_code == 200
    assert response.json()["targetId"] == str(target.id)
    link = (
        await db_session.execute(
            select(NoteLink).where(NoteLink.source_id == source.id, NoteLink.target_id == target.id)
        )
    ).scalar_one_or_none()
    assert link is not None


@pytest.mark.asyncio
async def test_related_live_aggregates_real_scores_and_excludes_self_and_linked(
    client, db_session, test_user, monkeypatch,
):
    from app.services.ai import embedding_service, rag_v2_schema, rag_v2_service

    source = await _create(db_session, test_user, "推荐来源", "用于实时推荐的正文")
    target = await _create(db_session, test_user, "相关目标", "相关正文")
    linked = await _create(db_session, test_user, "已链接目标", "相关正文")
    db_session.add(NoteLink(source_id=source.id, target_id=linked.id, link_text=linked.title))
    await db_session.commit()

    async def rag_ready(_db):
        return True

    async def model_name():
        return "test-embedding"

    async def search_chunks(_db, _user_id, _query, top_k=20):
        assert top_k >= 20
        return [
            {"id": str(uuid.uuid4()), "note_id": str(source.id), "content": "自身", "score": 0.2},
            {"id": str(uuid.uuid4()), "note_id": str(linked.id), "content": "已链接", "score": 0.2},
            {"id": str(uuid.uuid4()), "note_id": str(target.id), "content": "第一段相关正文", "score": 0.08},
            {"id": str(uuid.uuid4()), "note_id": str(target.id), "content": "第二段相关正文", "score": 0.12},
        ]

    monkeypatch.setattr(rag_v2_schema, "rag_v2_available", rag_ready)
    monkeypatch.setattr(embedding_service.EmbeddingService, "effective_model_name", model_name)
    monkeypatch.setattr(rag_v2_service.RagV2Service, "search_chunks", search_chunks)
    _authenticate(client, test_user)

    response = await client.post(
        f"{API}/related/live",
        json={"note_id": str(source.id), "text": "实时推荐", "limit": 5},
    )
    assert response.status_code == 200
    payload = response.json()
    assert payload["degraded"] is False
    assert payload["scoreKind"] == "rrf"
    assert len(payload["items"]) == 1
    item = payload["items"][0]
    assert item["noteId"] == str(target.id)
    assert item["score"] == 0.12
    assert item["linked"] is False
    assert len(item["chunks"]) == 2
    assert item["chunkText"] == "第二段相关正文"
    assert item["chunkId"] == item["chunks"][0]["chunkId"]


@pytest.mark.asyncio
async def test_related_live_reports_explicit_degradation_without_fake_scores(
    client, db_session, test_user, monkeypatch,
):
    from app.services.ai import rag_v2_schema, rag_v2_service

    async def rag_ready(_db):
        return False

    async def unavailable(*_args, **_kwargs):
        return None

    monkeypatch.setattr(rag_v2_schema, "rag_v2_available", rag_ready)
    monkeypatch.setattr(rag_v2_service.RagV2Service, "search_chunks", unavailable)
    _authenticate(client, test_user)

    response = await client.post(f"{API}/related/live", json={"text": "没有向量能力", "limit": 3})
    assert response.status_code == 200
    payload = response.json()
    assert payload["items"] == []
    assert payload["degraded"] is True
    assert payload["degradedReason"] == "rag_unavailable"
    assert payload["scoreKind"] is None


@pytest.mark.asyncio
async def test_tag_health_and_synonyms_are_user_isolated(client, db_session, test_user):
    canonical = await NoteTagService.create_tag(db_session, test_user.id, "人工智能")
    note = await _create(db_session, test_user, "标签来源", "正文")
    await NoteTagService.add_tag_to_note(db_session, note.id, canonical.id, test_user.id)
    note.is_deleted = True
    await db_session.commit()
    _authenticate(client, test_user)

    health = await client.get(f"{API}/tags/health")
    assert health.status_code == 200
    item = next(value for value in health.json()["items"] if value["id"] == str(canonical.id))
    assert item["count"] == 0  # 已删除笔记的标签关联不计入使用次数
    assert item["lowFrequency"] is True

    created = await client.post(
        f"{API}/tags/synonyms",
        json={"name": canonical.name, "synonym": "AI"},
    )
    assert created.status_code == 201
    synonym_id = created.json()["id"]
    row = (
        await db_session.execute(select(TagSynonym).where(TagSynonym.id == uuid.UUID(synonym_id)))
    ).scalar_one()
    assert row.user_id == test_user.id
    assert row.canonical == canonical.name and row.synonym == "AI"

    other = await _other_user(db_session)
    _authenticate(client, other)
    denied = await client.delete(f"{API}/tags/synonyms/{synonym_id}")
    assert denied.status_code == 404
    still_exists = await db_session.get(TagSynonym, uuid.UUID(synonym_id))
    assert still_exists is not None

    _authenticate(client, test_user)
    removed = await client.delete(f"{API}/tags/synonyms/{synonym_id}")
    assert removed.status_code == 204


@pytest.mark.asyncio
async def test_feedback_accepts_frontend_contract_and_persists_user_context(
    client, db_session, test_user,
):
    target_chunk_id = uuid.uuid4()
    _authenticate(client, test_user)
    response = await client.post(
        f"{API}/related/feedback",
        json={
            "suggestion_type": "related",
            "target_id": str(target_chunk_id),
            "accepted": True,
            "metadata": {"score": 0.12, "origin": "live-related"},
        },
    )
    assert response.status_code == 201
    assert response.json()["ok"] is True
    feedback = (
        await db_session.execute(
            select(SuggestionFeedback).where(SuggestionFeedback.user_id == test_user.id)
        )
    ).scalar_one()
    assert feedback.kind == "related"
    assert feedback.decision == "accepted"
    assert feedback.target_id == target_chunk_id
    assert feedback.score == pytest.approx(0.12)
    assert feedback.context == {"score": 0.12, "origin": "live-related"}


@pytest.mark.asyncio
async def test_feedback_ignored_and_read_only_permission(client, db_session, test_user):
    _authenticate(client, test_user)
    ignored = await client.post(
        f"{API}/related/feedback",
        json={"suggestion_type": "unlinked_mention", "target_id": str(uuid.uuid4()), "accepted": False},
    )
    assert ignored.status_code == 201
    feedback = (
        await db_session.execute(select(SuggestionFeedback))
    ).scalar_one()
    assert feedback.decision == "ignored"

    _authenticate(client, test_user, scopes="read")
    denied = await client.post(
        f"{API}/related/feedback",
        json={"suggestion_type": "tag", "target_id": str(uuid.uuid4()), "accepted": True},
    )
    assert denied.status_code == 403
    assert len((await db_session.execute(select(SuggestionFeedback))).scalars().all()) == 1
