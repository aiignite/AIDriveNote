"""Collaboration spaces: create, invite, change roles and remove members."""
from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Response, status
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import get_current_user, require_write_scope
from app.database import get_db
from app.models.user import User
from app.services.note.space_service import SpaceService

router = APIRouter(prefix="/spaces", tags=["Spaces"])


class SpaceCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=2000)


class SpaceMemberWrite(BaseModel):
    member_id: uuid.UUID
    role: str = Field(pattern="^(editor|viewer)$")


class SpaceRoleWrite(BaseModel):
    role: str = Field(pattern="^(editor|viewer)$")


@router.get("")
async def list_spaces(
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    return await SpaceService.list_spaces(db, user.id)


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_space(
    body: SpaceCreate,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    return await SpaceService.create_space(
        db, user.id, name=body.name, description=body.description,
    )


@router.get("/{space_id}")
async def get_space(
    space_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    return await SpaceService.get_space(db, space_id, user.id)


@router.post("/{space_id}/members")
async def invite_member(
    space_id: uuid.UUID,
    body: SpaceMemberWrite,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    return await SpaceService.invite(
        db, space_id, user.id, member_id=body.member_id, role=body.role,
    )


@router.patch("/{space_id}/members/{member_id}")
async def change_member_role(
    space_id: uuid.UUID,
    member_id: uuid.UUID,
    body: SpaceRoleWrite,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    return await SpaceService.change_role(
        db, space_id, user.id, member_id=member_id, role=body.role,
    )


@router.delete("/{space_id}/members/{member_id}", status_code=status.HTTP_204_NO_CONTENT)
async def remove_member(
    space_id: uuid.UUID,
    member_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    await SpaceService.remove_member(db, space_id, user.id, member_id=member_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete("/{space_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_space(
    space_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    await SpaceService.delete_space(db, space_id, user.id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
