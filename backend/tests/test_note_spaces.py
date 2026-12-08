"""Collaboration space membership, role enforcement and audit append."""
from __future__ import annotations

import uuid

import pytest
from sqlalchemy import select

from app.auth import get_current_user
from app.exceptions import BadRequestException, ForbiddenException, NotFoundException
from app.main import app
from app.models.note.intelligence import AuditLog
from app.models.user import User
from app.services.note.space_service import SpaceService


async def _user(db, name: str) -> User:
    user = User(email=f"{name}-{uuid.uuid4().hex}@test.com", password_hash="hash", name=name)
    db.add(user)
    await db.commit()
    await db.refresh(user)
    return user


@pytest.mark.asyncio
async def test_space_owner_manages_members_and_audits_every_change(db_session):
    owner = await _user(db_session, "space-owner")
    editor = await _user(db_session, "space-editor")
    viewer = await _user(db_session, "space-viewer")

    space = await SpaceService.create_space(db_session, owner.id, name="研究空间")
    space_id = uuid.UUID(space["id"])
    assert space["role"] == "owner"

    listed = await SpaceService.list_spaces(db_session, owner.id)
    assert [item["name"] for item in listed] == ["研究空间"]
    # Non-members see nothing until invited.
    assert await SpaceService.list_spaces(db_session, viewer.id) == []

    detail = await SpaceService.invite(
        db_session, space_id, owner.id, member_id=editor.id, role="editor",
    )
    assert {m["user_id"]: m["role"] for m in detail["members"]}[str(editor.id)] == "editor"

    detail = await SpaceService.invite(
        db_session, space_id, owner.id, member_id=viewer.id, role="viewer",
    )
    assert len(detail["members"]) == 3

    # Editors may read but never manage membership.
    with pytest.raises(ForbiddenException):
        await SpaceService.invite(
            db_session, space_id, editor.id, member_id=viewer.id, role="editor",
        )
    with pytest.raises(ForbiddenException):
        await SpaceService.change_role(
            db_session, space_id, editor.id, member_id=viewer.id, role="editor",
        )
    assert await SpaceService.role_of(db_session, space_id, viewer.id) == "viewer"

    detail = await SpaceService.change_role(
        db_session, space_id, owner.id, member_id=viewer.id, role="editor",
    )
    assert {m["user_id"]: m["role"] for m in detail["members"]}[str(viewer.id)] == "editor"

    await SpaceService.remove_member(db_session, space_id, owner.id, member_id=viewer.id)
    assert await SpaceService.role_of(db_session, space_id, viewer.id) is None
    assert [item["id"] for item in await SpaceService.list_spaces(db_session, viewer.id)] == []

    actions = (await db_session.execute(
        select(AuditLog.action).where(
            AuditLog.resource_type == "space", AuditLog.resource_id == space_id,
        )
    )).scalars().all()
    assert actions.count("space.create") == 1
    assert actions.count("space.member.invite") == 2
    assert actions.count("space.member.role") == 1
    assert actions.count("space.member.remove") == 1


@pytest.mark.asyncio
async def test_space_rejects_duplicate_names_owner_removal_and_foreign_access(db_session):
    owner = await _user(db_session, "space-guard-owner")
    stranger = await _user(db_session, "space-stranger")
    space = await SpaceService.create_space(db_session, owner.id, name="唯一空间")
    space_id = uuid.UUID(space["id"])

    with pytest.raises(BadRequestException):
        await SpaceService.create_space(db_session, owner.id, name="唯一空间")
    with pytest.raises(BadRequestException):
        await SpaceService.remove_member(db_session, space_id, owner.id, member_id=owner.id)
    with pytest.raises(ForbiddenException):
        await SpaceService.get_space(db_session, space_id, stranger.id)
    with pytest.raises(ForbiddenException):
        await SpaceService.delete_space(db_session, space_id, stranger.id)
    with pytest.raises(NotFoundException):
        await SpaceService.invite(
            db_session, space_id, owner.id, member_id=uuid.uuid4(), role="viewer",
        )
    with pytest.raises(BadRequestException):
        await SpaceService.invite(
            db_session, space_id, owner.id, member_id=stranger.id, role="owner",
        )

    await SpaceService.delete_space(db_session, space_id, owner.id)
    assert await SpaceService.list_spaces(db_session, owner.id) == []


@pytest.mark.asyncio
async def test_space_http_contract(client, db_session, test_user):
    partner = await _user(db_session, "space-http-partner")

    async def current_user():
        return test_user

    app.dependency_overrides[get_current_user] = current_user
    created = await client.post("/api/v1/spaces", json={"name": "HTTP 空间", "description": "验收"})
    assert created.status_code == 201, created.text
    space_id = created.json()["id"]
    assert created.json()["role"] == "owner"

    invited = await client.post(f"/api/v1/spaces/{space_id}/members", json={
        "member_id": str(partner.id), "role": "viewer",
    })
    assert invited.status_code == 200, invited.text
    assert len(invited.json()["members"]) == 2

    patched = await client.patch(
        f"/api/v1/spaces/{space_id}/members/{partner.id}", json={"role": "editor"},
    )
    assert patched.status_code == 200, patched.text
    roles = {m["user_id"]: m["role"] for m in patched.json()["members"]}
    assert roles[str(partner.id)] == "editor"

    removed = await client.delete(f"/api/v1/spaces/{space_id}/members/{partner.id}")
    assert removed.status_code == 204
    assert (await client.get(f"/api/v1/spaces/{space_id}")).status_code == 200
    assert (await client.delete(f"/api/v1/spaces/{space_id}")).status_code == 204
    assert (await client.get("/api/v1/spaces")).json() == []
    app.dependency_overrides.clear()
