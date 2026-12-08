"""Property query, review, staleness, duplicate and folder intelligence tests."""
from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone

import pytest
import pytest_asyncio
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.exceptions import BadRequestException, ForbiddenException, NotFoundException
from app.models.knowledge import IngestDocument, KnowledgeCard
from app.models.note.intelligence import NoteProperty, ReviewItem, StaleFlag
from app.models.note.note import Note, NoteFolder, NoteNoteTag, NoteShare, NoteTag
from app.models.user import User
from app.services.note.intelligence_service import (
    NoteIntelligenceService,
    _property_matches,
    parse_property_query,
)


async def _user(db: AsyncSession, email: str = "intelligence@test.com") -> User:
    user = User(email=email, password_hash="hash", name="Intelligence Tester")
    db.add(user)
    await db.commit()
    await db.refresh(user)
    return user


async def _note(
    db: AsyncSession,
    user: User,
    *,
    title: str = "Decision",
    embedding: list[float] | None = None,
    folder_id: uuid.UUID | None = None,
    updated_at: datetime | None = None,
    encrypted: bool = False,
) -> Note:
    note = Note(
        note_no=f"NT{uuid.uuid4().hex[:12].upper()}",
        title=title,
        note_type="markdown",
        content={"text": title},
        content_embedding=embedding,
        folder_id=folder_id,
        created_by=user.id,
        updated_by=user.id,
        is_encrypted=encrypted,
        updated_at=updated_at or datetime.now(timezone.utc),
    )
    db.add(note)
    await db.commit()
    await db.refresh(note)
    return note


def test_property_query_parser_and_whitelisted_operators() -> None:
    terms = parse_property_query("tag:decision status:open priority:>=2 title:contains:roadmap")
    assert [(item.key, item.operator, item.value) for item in terms] == [
        ("tag", "=", "decision"),
        ("status", "=", "open"),
        ("priority", ">=", "2"),
        ("title", "contains", "roadmap"),
    ]
    assert _property_matches(2, terms[2])
    assert not _property_matches(1, terms[2])
    assert _property_matches("Project Roadmap", terms[3])
    assert _property_matches(["decision", "work"], terms[0])


@pytest.mark.parametrize("raw", [
    "status:open;DROP TABLE note_notes",
    "status:==open",
    "status:",
    "unknown key:value",
    "status:open OR 1=1",
])
def test_property_query_rejects_injection_and_malformed_input(raw: str) -> None:
    with pytest.raises(BadRequestException):
        parse_property_query(raw)


@pytest.mark.asyncio
async def test_duplicate_groups_use_cosine_threshold_and_owner_isolation(
    db_session: AsyncSession,
) -> None:
    user = await _user(db_session)
    other = await _user(db_session, "other-intelligence@test.com")
    first = await _note(db_session, user, title="A", embedding=[1.0, 0.0])
    second = await _note(db_session, user, title="B", embedding=[0.95, 0.05])
    third = await _note(db_session, user, title="C", embedding=[0.0, 1.0])
    await _note(db_session, other, title="Other user", embedding=[1.0, 0.0])
    await _note(db_session, user, title="Encrypted", embedding=[1.0, 0.0], encrypted=True)

    groups = await NoteIntelligenceService.duplicate_groups(db_session, user.id)

    assert len(groups) == 1
    assert {item["id"] for item in groups[0]["notes"]} == {str(first.id), str(second.id)}
    assert groups[0]["max_similarity"] > 0.92
    assert all(item["id"] != str(third.id) for item in groups[0]["notes"])


@pytest.mark.asyncio
async def test_duplicate_groups_exclude_encrypted_folders(db_session: AsyncSession) -> None:
    user = await _user(db_session)
    folder = NoteFolder(name="Secret", user_id=user.id, is_encrypted=True)
    db_session.add(folder)
    await db_session.flush()
    child = NoteFolder(name="Child", user_id=user.id, parent_id=folder.id)
    db_session.add(child)
    await db_session.commit()
    await db_session.refresh(folder)
    await db_session.refresh(child)
    await _note(db_session, user, title="Plain", embedding=[1.0, 0.0])
    await _note(
        db_session, user, title="Locked child", embedding=[1.0, 0.0], folder_id=child.id,
    )

    assert await NoteIntelligenceService.duplicate_groups(db_session, user.id) == []


@pytest.mark.asyncio
async def test_properties_round_trip_validation_and_user_isolation(db_session: AsyncSession) -> None:
    user = await _user(db_session)
    other = await _user(db_session, "property-other@test.com")
    note = await _note(db_session, user)
    values = {"status": "open", "priority": 2, "review_date": "2026-11-01"}

    rows = await NoteIntelligenceService.put_properties(db_session, note.id, user.id, values)
    assert {row["key"]: row["value"] for row in rows} == values
    assert {row["key"]: row["value_type"] for row in rows} == {
        "priority": "number", "review_date": "date", "status": "text",
    }
    assert await NoteIntelligenceService.get_properties(db_session, note.id, user.id) == rows
    with pytest.raises(ForbiddenException):
        await NoteIntelligenceService.get_properties(db_session, note.id, other.id)
    with pytest.raises(BadRequestException):
        await NoteIntelligenceService.put_properties(db_session, note.id, user.id, {"bad key": 1})

    rows = await NoteIntelligenceService.put_properties(db_session, note.id, user.id, {"status": "closed"})
    assert [row["key"] for row in rows] == ["status"]
    remaining = (await db_session.execute(
        select(NoteProperty).where(NoteProperty.note_id == note.id)
    )).scalars().all()
    assert len(remaining) == 3
    assert sum(not row.is_deleted for row in remaining) == 1


@pytest.mark.asyncio
async def test_properties_with_tag_schema_enforce_declared_types(db_session: AsyncSession) -> None:
    from app.services.note.note_enhance_service import NoteTagService

    user = await _user(db_session, "schema-property@test.com")
    note = await _note(db_session, user)
    tag = await NoteTagService.create_tag(db_session, user.id, "decision")
    await NoteTagService.add_tag_to_note(db_session, note.id, tag.id, user.id)
    await NoteIntelligenceService.put_tag_schemas(
        db_session, user.id,
        [{"tagName": "decision", "properties": {"status": "select", "priority": "number", "due": "date"}}],
    )

    rows = await NoteIntelligenceService.put_properties(db_session, note.id, user.id, {
        "status": "open", "priority": 2, "due": "2026-12-01", "free_note": "未声明字段仍允许",
    })
    assert {row["key"] for row in rows} == {"status", "priority", "due", "free_note"}

    for invalid in (
        {"priority": "high"},
        {"due": "明天"},
        {"status": ""},
    ):
        with pytest.raises(BadRequestException):
            await NoteIntelligenceService.put_properties(db_session, note.id, user.id, invalid)


@pytest.mark.asyncio
async def test_properties_respect_shared_view_and_edit_permissions(db_session: AsyncSession) -> None:
    owner = await _user(db_session, "owner@test.com")
    viewer = await _user(db_session, "viewer@test.com")
    note = await _note(db_session, owner)
    db_session.add(NoteShare(
        note_id=note.id, shared_with_user_id=viewer.id, permission="view", created_by=owner.id,
    ))
    await db_session.commit()

    await NoteIntelligenceService.put_properties(db_session, note.id, owner.id, {"status": "open"})
    # Properties are per viewer; a read-only share never mutates the owner's rows.
    assert await NoteIntelligenceService.get_properties(db_session, note.id, viewer.id) == []
    with pytest.raises(ForbiddenException):
        await NoteIntelligenceService.put_properties(db_session, note.id, viewer.id, {"status": "closed"})
    share = (await db_session.execute(
        select(NoteShare).where(
            NoteShare.note_id == note.id, NoteShare.shared_with_user_id == viewer.id,
        )
    )).scalar_one()
    share.permission = "edit"
    await db_session.commit()
    rows = await NoteIntelligenceService.put_properties(db_session, note.id, viewer.id, {"status": "closed"})
    assert rows[0]["value"] == "closed"
    owner_rows = await NoteIntelligenceService.get_properties(db_session, note.id, owner.id)
    assert owner_rows[0]["value"] == "open"


@pytest.mark.asyncio
async def test_property_query_filters_tags_properties_and_board_view(db_session: AsyncSession) -> None:
    user = await _user(db_session)
    other = await _user(db_session, "query-other@test.com")
    decision = await _note(db_session, user, title="Choose database")
    open_note = await _note(db_session, user, title="Open decision")
    closed = await _note(db_session, user, title="Closed decision")
    await _note(db_session, other, title="Other user decision")
    tag = NoteTag(user_id=user.id, name="decision", color="#000000")
    db_session.add(tag)
    await db_session.flush()
    db_session.add_all([
        NoteNoteTag(note_id=decision.id, tag_id=tag.id),
        NoteNoteTag(note_id=open_note.id, tag_id=tag.id),
        NoteNoteTag(note_id=closed.id, tag_id=tag.id),
    ])
    await db_session.commit()
    await NoteIntelligenceService.put_properties(db_session, decision.id, user.id, {"status": "open", "priority": 2})
    await NoteIntelligenceService.put_properties(db_session, open_note.id, user.id, {"status": "open", "priority": 1})
    await NoteIntelligenceService.put_properties(db_session, closed.id, user.id, {"status": "closed", "priority": 3})

    all_items = await NoteIntelligenceService.query_properties(db_session, user.id, [], "table")
    assert all_items["total"] == 3
    assert all(item["tags"] == ["decision"] for item in all_items["items"])

    terms = parse_property_query("tag:decision status:open priority:>=2")
    result = await NoteIntelligenceService.query_properties(db_session, user.id, terms, "table")
    assert result["total"] == 1
    assert result["items"][0]["id"] == str(decision.id)
    assert result["items"][0]["tags"] == ["decision"]

    board = await NoteIntelligenceService.query_properties(
        db_session, user.id, parse_property_query("tag:decision"), "board",
    )
    assert {group["key"] for group in board["groups"]} == {"open", "closed"}
    assert sum(len(group["items"]) for group in board["groups"]) == 3


@pytest.mark.asyncio
async def test_review_weight_decays_and_feedback_advances_interval(db_session: AsyncSession) -> None:
    user = await _user(db_session)
    other = await _user(db_session, "review-other@test.com")
    note = await _note(db_session, user)
    items = await NoteIntelligenceService.list_review_items(db_session, user.id)
    assert len(items) == 1
    item_id = uuid.UUID(items[0]["id"])
    row = (await db_session.execute(
        select(ReviewItem).where(ReviewItem.id == item_id)
    )).scalar_one()
    row.created_at = datetime.now(timezone.utc) - timedelta(days=60)
    await db_session.commit()
    decayed = await NoteIntelligenceService.list_review_items(db_session, user.id)
    assert decayed[0]["weight"] < items[0]["weight"] / 3

    first = await NoteIntelligenceService.review_feedback(db_session, item_id, user.id, 5)
    assert first["interval_days"] == 1
    second = await NoteIntelligenceService.review_feedback(db_session, item_id, user.id, 5)
    assert second["interval_days"] == 6
    third = await NoteIntelligenceService.review_feedback(db_session, item_id, user.id, 4)
    assert third["interval_days"] > 6
    assert third["review_count"] == 3
    assert third["due_at"] > third["last_reviewed_at"]
    with pytest.raises(NotFoundException):
        await NoteIntelligenceService.review_feedback(db_session, item_id, other.id, 5)


@pytest.mark.asyncio
async def test_review_items_include_only_approved_knowledge_cards(db_session: AsyncSession) -> None:
    user = await _user(db_session)
    document = IngestDocument(
        user_id=user.id, source_type="note", external_id="review-doc",
        content_hash="a" * 64, raw_text="source",
    )
    db_session.add(document)
    await db_session.flush()
    db_session.add_all([
        KnowledgeCard(
            user_id=user.id, document_id=document.id, version=1, card_key="approved",
            status="approved", title="Approved", summary="Reviewed knowledge", confidence="high",
        ),
        KnowledgeCard(
            user_id=user.id, document_id=document.id, version=1, card_key="pending",
            status="pending_review", title="Pending", summary="Not reviewed",
        ),
    ])
    await db_session.commit()

    items = await NoteIntelligenceService.list_review_items(db_session, user.id)
    assert [(item["source_type"], item["title"]) for item in items] == [
        ("knowledge_card", "Approved"),
    ]
    approved = (await db_session.execute(
        select(KnowledgeCard).where(KnowledgeCard.card_key == "approved")
    )).scalar_one()
    approved.status = "ignored"
    await db_session.commit()
    assert await NoteIntelligenceService.list_review_items(db_session, user.id) == []


@pytest.mark.asyncio
async def test_stale_decision_rule_dismiss_and_reactivate_after_edit(db_session: AsyncSession) -> None:
    user = await _user(db_session)
    note = await _note(db_session, user, title="Architecture decision")
    tag = NoteTag(user_id=user.id, name="decision", color="#000000")
    db_session.add(tag)
    await db_session.flush()
    db_session.add(NoteNoteTag(note_id=note.id, tag_id=tag.id))
    await db_session.commit()
    await NoteIntelligenceService.put_properties(
        db_session, note.id, user.id, {"review_date": "2020-01-01"},
    )

    flags = await NoteIntelligenceService.stale_flags(db_session, note.id, user.id)
    assert len(flags) == 1
    assert flags[0]["rule_key"] == "decision_review_due"
    flag_id = uuid.UUID(flags[0]["id"])
    dismissed = await NoteIntelligenceService.dismiss_stale_flag(db_session, flag_id, user.id)
    assert dismissed["status"] == "dismissed"
    assert await NoteIntelligenceService.stale_flags(db_session, note.id, user.id) == []

    note.updated_at = datetime.now(timezone.utc) + timedelta(seconds=1)
    await db_session.commit()
    flags = await NoteIntelligenceService.stale_flags(db_session, note.id, user.id)
    assert flags[0]["id"] == str(flag_id)
    assert flags[0]["status"] == "active"

    await NoteIntelligenceService.put_properties(
        db_session, note.id, user.id, {"review_date": "2999-01-01"},
    )
    assert await NoteIntelligenceService.stale_flags(db_session, note.id, user.id) == []
    resolved = (await db_session.execute(
        select(StaleFlag).where(StaleFlag.id == flag_id)
    )).scalar_one()
    assert resolved.status == "resolved"


@pytest.mark.asyncio
async def test_stale_age_rule_and_flag_owner_isolation(db_session: AsyncSession) -> None:
    user = await _user(db_session)
    other = await _user(db_session, "stale-other@test.com")
    old = datetime.now(timezone.utc) - timedelta(days=400)
    note = await _note(db_session, user, updated_at=old)
    flags = await NoteIntelligenceService.stale_flags(db_session, note.id, user.id)
    assert flags[0]["rule_key"] == "content_age"
    with pytest.raises(NotFoundException):
        await NoteIntelligenceService.dismiss_stale_flag(db_session, uuid.UUID(flags[0]["id"]), other.id)
    with pytest.raises(ForbiddenException):
        await NoteIntelligenceService.stale_flags(db_session, note.id, other.id)


@pytest.mark.asyncio
async def test_folder_suggestions_combine_embedding_and_approved_topic(db_session: AsyncSession) -> None:
    user = await _user(db_session)
    target = NoteFolder(name="Finance", user_id=user.id)
    current = NoteFolder(name="Inbox", user_id=user.id)
    other = NoteFolder(name="Other", user_id=user.id)
    db_session.add_all([target, current, other])
    await db_session.flush()
    source = await _note(
        db_session, user, title="Billing decision", embedding=[1.0, 0.0], folder_id=current.id,
    )
    await _note(
        db_session, user, title="Billing ledger", embedding=[0.9, 0.1], folder_id=target.id,
    )
    await _note(
        db_session, user, title="Unrelated", embedding=[0.0, 1.0], folder_id=other.id,
    )
    document = IngestDocument(
        user_id=user.id, source_type="note", external_id="folder-suggestion-doc",
        content_hash="b" * 64, raw_text="source",
    )
    db_session.add(document)
    await db_session.flush()
    db_session.add(KnowledgeCard(
        user_id=user.id, document_id=document.id, version=1, card_key="topic",
        status="approved", title="Billing", summary="Reviewed billing topic",
        payload={"topic": "billing"},
    ))
    await db_session.commit()

    suggestions = await NoteIntelligenceService.folder_suggestions(db_session, source.id, user.id)
    assert len(suggestions) == 1
    assert suggestions[0]["folder_id"] == str(target.id)
    assert suggestions[0]["matched_topics"] == ["billing"]
    assert suggestions[0]["score"] > 0.9


@pytest.mark.asyncio
async def test_properties_reject_notes_under_encrypted_folder(db_session: AsyncSession) -> None:
    user = await _user(db_session)
    folder = NoteFolder(name="Private", user_id=user.id, is_encrypted=True)
    db_session.add(folder)
    await db_session.flush()
    note = await _note(db_session, user, folder_id=folder.id)
    with pytest.raises(ForbiddenException):
        await NoteIntelligenceService.get_properties(db_session, note.id, user.id)
    with pytest.raises(ForbiddenException):
        await NoteIntelligenceService.put_properties(db_session, note.id, user.id, {"status": "open"})


@pytest.mark.asyncio
async def test_intelligence_http_routes_and_missing_tag_schema(client, db_session: AsyncSession) -> None:
    from app.auth import get_current_user
    from app.main import app

    user = await _user(db_session, "http-intelligence@test.com")
    note = await _note(db_session, user, embedding=[1.0, 0.0])
    app.dependency_overrides[get_current_user] = lambda: user
    base = f"/api/v1/notes/{note.id}"

    response = await client.get(f"{base}/properties")
    assert response.status_code == 200 and response.json() == {"properties": {}}
    response = await client.put(f"{base}/properties", json={"properties": {"status": "open"}})
    assert response.status_code == 200
    assert response.json()["properties"]["status"] == "open"

    response = await client.get("/api/v1/properties/query", params={"filter": "status:open", "view": "board"})
    assert response.status_code == 200
    assert response.json()["total"] == 1
    assert response.json()["view"] == "board"
    response = await client.get("/api/v1/properties/query", params={"filter": "status:open OR 1=1"})
    assert response.status_code == 400

    response = await client.get("/api/v1/duplicates")
    assert response.status_code == 200 and response.json() == []
    response = await client.post(f"{base}/folder-suggestions")
    assert response.status_code == 200

    response = await client.get("/api/v1/review/items")
    assert response.status_code == 200 and len(response.json()) == 1
    item_id = response.json()[0]["id"]
    response = await client.post(f"/api/v1/review/items/{item_id}/feedback", json={"rating": 5})
    assert response.status_code == 200 and response.json()["interval_days"] == 1

    await client.put(f"{base}/properties", json={"properties": {"status": "open", "review_date": "2020-01-01"}})
    response = await client.get(f"{base}/stale")
    assert response.status_code == 200
    # A decision tag is required for review_date; this ordinary note uses no rule yet.
    assert response.json() == []
    response = await client.get("/api/v1/tag-schemas")
    assert response.status_code == 200 and response.json() == []
    response = await client.put("/api/v1/tag-schemas", json={"schemas": [
        {"tagName": "decision", "properties": {"status": "select"}},
    ]})
    assert response.status_code == 200
    assert response.json() == [{"tagName": "decision", "properties": {"status": "select"}}]
    response = await client.get("/api/v1/tag-schemas")
    assert response.json() == [{"tagName": "decision", "properties": {"status": "select"}}]
