"""Collaboration spaces and member roles.

A note share grants access to one note; a space grants a stable team boundary
so several people can share notes and future agent scopes. Roles are enforced
in this service (``owner`` manages, ``editor`` writes content, ``viewer`` reads)
and every membership change is appended to ``audit_logs``.
"""
from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.exceptions import BadRequestException, ForbiddenException, NotFoundException
from app.models.note.intelligence import SPACE_ROLES, AuditLog, Space, SpaceMember
from app.models.user import User

MANAGER_ROLES = {"owner"}
WRITE_ROLES = {"owner", "editor"}


class SpaceService:
    @staticmethod
    async def _space(db: AsyncSession, space_id: uuid.UUID) -> Space:
        space = await db.get(Space, space_id)
        if space is None or space.is_deleted:
            raise NotFoundException("Space", str(space_id))
        return space

    @staticmethod
    async def _membership(
        db: AsyncSession, space_id: uuid.UUID, user_id: uuid.UUID,
    ) -> SpaceMember | None:
        return (await db.execute(
            select(SpaceMember).where(
                SpaceMember.space_id == space_id,
                SpaceMember.member_id == user_id,
                SpaceMember.is_deleted == False,  # noqa: E712
            )
        )).scalar_one_or_none()

    @staticmethod
    async def role_of(
        db: AsyncSession, space_id: uuid.UUID, user_id: uuid.UUID,
    ) -> str | None:
        member = await SpaceService._membership(db, space_id, user_id)
        return member.role if member else None

    @staticmethod
    async def require_role(
        db: AsyncSession, space_id: uuid.UUID, user_id: uuid.UUID, roles: set[str],
    ) -> str:
        role = await SpaceService.role_of(db, space_id, user_id)
        if role is None:
            raise ForbiddenException("不是该空间成员")
        if role not in roles:
            raise ForbiddenException("空间角色权限不足")
        return role

    @staticmethod
    async def _audit(
        db: AsyncSession, *, user_id: uuid.UUID, action: str,
        space_id: uuid.UUID, annotations: dict[str, Any] | None = None,
    ) -> None:
        db.add(AuditLog(
            user_id=user_id,
            actor_id=user_id,
            action=action,
            resource_type="space",
            resource_id=space_id,
            annotations=annotations or {},
        ))

    @staticmethod
    def _out(space: Space, role: str | None, members: list[dict[str, Any]] | None = None) -> dict[str, Any]:
        payload = {
            "id": str(space.id),
            "name": space.name,
            "description": space.description,
            "role": role,
            "created_at": space.created_at,
            "updated_at": space.updated_at,
        }
        if members is not None:
            payload["members"] = members
        return payload

    @staticmethod
    async def list_spaces(db: AsyncSession, user_id: uuid.UUID) -> list[dict[str, Any]]:
        rows = (await db.execute(
            select(Space, SpaceMember.role)
            .join(SpaceMember, SpaceMember.space_id == Space.id)
            .where(
                SpaceMember.member_id == user_id,
                SpaceMember.is_deleted == False,  # noqa: E712
                Space.is_deleted == False,  # noqa: E712
            ).order_by(Space.created_at)
        )).all()
        return [SpaceService._out(space, role) for space, role in rows]

    @staticmethod
    async def create_space(
        db: AsyncSession, user_id: uuid.UUID, *, name: str, description: str | None = None,
    ) -> dict[str, Any]:
        clean = (name or "").strip()
        if not clean or len(clean) > 120:
            raise BadRequestException("空间名称不能为空且不能超过 120 字")
        existing = (await db.execute(
            select(Space).where(
                Space.user_id == user_id, Space.name == clean,
                Space.is_deleted == False,  # noqa: E712
            )
        )).scalar_one_or_none()
        if existing is not None:
            raise BadRequestException("已存在同名空间")
        space = Space(user_id=user_id, name=clean, description=(description or "").strip() or None)
        db.add(space)
        await db.flush()
        db.add(SpaceMember(space_id=space.id, member_id=user_id, role="owner", invited_by=user_id))
        await SpaceService._audit(
            db, user_id=user_id, action="space.create", space_id=space.id,
            annotations={"name": clean},
        )
        await db.commit()
        await db.refresh(space)
        return SpaceService._out(space, "owner")

    @staticmethod
    async def get_space(
        db: AsyncSession, space_id: uuid.UUID, user_id: uuid.UUID,
    ) -> dict[str, Any]:
        space = await SpaceService._space(db, space_id)
        role = await SpaceService.require_role(db, space_id, user_id, set(SPACE_ROLES))
        rows = (await db.execute(
            select(SpaceMember, User)
            .join(User, User.id == SpaceMember.member_id)
            .where(
                SpaceMember.space_id == space_id,
                SpaceMember.is_deleted == False,  # noqa: E712
            ).order_by(SpaceMember.created_at)
        )).all()
        members = [
            {
                "user_id": str(member.member_id),
                "name": user.name,
                "email": user.email,
                "role": member.role,
                "joined_at": member.created_at,
            }
            for member, user in rows
        ]
        return SpaceService._out(space, role, members)

    @staticmethod
    async def invite(
        db: AsyncSession, space_id: uuid.UUID, user_id: uuid.UUID,
        *, member_id: uuid.UUID, role: str,
    ) -> dict[str, Any]:
        if role not in ("editor", "viewer"):
            raise BadRequestException("只能邀请为 editor 或 viewer")
        space = await SpaceService._space(db, space_id)
        await SpaceService.require_role(db, space_id, user_id, MANAGER_ROLES)
        target = await db.get(User, member_id)
        if target is None or target.is_deleted:
            raise NotFoundException("User", str(member_id))
        if member_id == space.user_id:
            raise BadRequestException("空间负责人无需重复加入")
        member = await SpaceService._membership(db, space_id, member_id)
        if member is not None:
            member.role = role
            member.is_deleted = False
            member.deleted_at = None
        else:
            member = SpaceMember(
                space_id=space_id, member_id=member_id, role=role, invited_by=user_id,
            )
            db.add(member)
        await SpaceService._audit(
            db, user_id=user_id, action="space.member.invite", space_id=space_id,
            annotations={"member_id": str(member_id), "role": role},
        )
        await db.commit()
        return await SpaceService.get_space(db, space_id, user_id)

    @staticmethod
    async def change_role(
        db: AsyncSession, space_id: uuid.UUID, user_id: uuid.UUID,
        *, member_id: uuid.UUID, role: str,
    ) -> dict[str, Any]:
        if role not in ("editor", "viewer"):
            raise BadRequestException("负责人角色不可转授")
        await SpaceService._space(db, space_id)
        await SpaceService.require_role(db, space_id, user_id, MANAGER_ROLES)
        member = await SpaceService._membership(db, space_id, member_id)
        if member is None:
            raise NotFoundException("SpaceMember", str(member_id))
        before = member.role
        member.role = role
        await SpaceService._audit(
            db, user_id=user_id, action="space.member.role", space_id=space_id,
            annotations={"member_id": str(member_id), "before": before, "after": role},
        )
        await db.commit()
        return await SpaceService.get_space(db, space_id, user_id)

    @staticmethod
    async def remove_member(
        db: AsyncSession, space_id: uuid.UUID, user_id: uuid.UUID, *, member_id: uuid.UUID,
    ) -> dict[str, Any]:
        space = await SpaceService._space(db, space_id)
        if member_id == space.user_id:
            raise BadRequestException("不能移除空间负责人")
        await SpaceService.require_role(
            db, space_id, user_id, MANAGER_ROLES if user_id != member_id else set(SPACE_ROLES),
        )
        member = await SpaceService._membership(db, space_id, member_id)
        if member is None:
            raise NotFoundException("SpaceMember", str(member_id))
        member.is_deleted = True
        member.deleted_at = __import__("datetime").datetime.now(
            __import__("datetime").timezone.utc,
        )
        await SpaceService._audit(
            db, user_id=user_id, action="space.member.remove", space_id=space_id,
            annotations={"member_id": str(member_id)},
        )
        await db.commit()
        return await SpaceService.get_space(db, space_id, user_id)

    @staticmethod
    async def delete_space(db: AsyncSession, space_id: uuid.UUID, user_id: uuid.UUID) -> None:
        space = await SpaceService._space(db, space_id)
        await SpaceService.require_role(db, space_id, user_id, MANAGER_ROLES)
        space.is_deleted = True
        space.deleted_at = __import__("datetime").datetime.now(__import__("datetime").timezone.utc)
        await SpaceService._audit(
            db, user_id=user_id, action="space.delete", space_id=space_id,
            annotations={"name": space.name},
        )
        await db.commit()
