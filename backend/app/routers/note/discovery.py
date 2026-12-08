"""智能组织与知识发现接口，注册到现有笔记路由包。"""
from __future__ import annotations

import math
import uuid
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import get_current_user, require_write_scope
from app.database import get_db
from app.exceptions import BadRequestException, ForbiddenException, NotFoundException
from app.models.note.note import Note
from app.models.user import User
from app.services.note.discovery_service import DiscoveryService, DiscoveryStoreUnavailable
from app.services.note.note_lock_service import NoteLockService
from app.services.note.note_service import NoteService

# 路由由 routers/note/__init__.py 追加到现有 note_router.routes。
# 不设统一前缀，才能同时暴露 /notes/...、/related/... 和 /tags/...。
router = APIRouter(tags=["Note discovery"])


class LinkMentionBody(BaseModel):
    # 前端契约：路径 note_id 是当前笔记；入链时它是目标，出链时它是来源。
    source_note_id: uuid.UUID | None = None
    source_id: uuid.UUID | None = None  # 兼容最初的后端调用契约
    target_title: str | None = Field(default=None, min_length=2, max_length=200)
    matched_text: str | None = Field(default=None, min_length=2, max_length=200)

    @model_validator(mode="after")
    def validate_source(self) -> "LinkMentionBody":
        source_id = self.source_note_id or self.source_id
        if source_id is None:
            raise ValueError("source_note_id is required")
        self.source_note_id = source_id
        return self


class AliasesWrite(BaseModel):
    aliases: list[dict[str, Any]] = Field(default_factory=list, max_length=20)


class RelatedLiveBody(BaseModel):
    note_id: uuid.UUID | None = None
    text: str = Field(default="", max_length=20_000)
    limit: int = Field(default=5, ge=1, le=20)


class TagSynonymBody(BaseModel):
    name: str = Field(min_length=1, max_length=50)
    synonym: str = Field(min_length=1, max_length=50)


class RelatedFeedbackBody(BaseModel):
    suggestion_type: Literal[
        "related", "mention", "unlinked_mention", "folder", "tag",
        "classification", "capture",
    ] = "related"
    accepted: bool | None = None
    action: Literal["accepted", "dismissed", "ignored"] | None = None
    target_id: uuid.UUID | None = None
    score: float | None = Field(default=None, ge=0, le=1)
    metadata: dict[str, Any] | None = None
    context: dict[str, Any] | None = None

    @model_validator(mode="after")
    def normalize_decision(self) -> "RelatedFeedbackBody":
        if self.action is None:
            if self.accepted is True:
                self.action = "accepted"
            elif self.accepted is False:
                self.action = "ignored"
            else:
                raise ValueError("accepted or action is required")
        return self


def _store_unavailable(exc: DiscoveryStoreUnavailable) -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        detail={"code": "discovery_store_unavailable", "message": str(exc)},
    )


async def _owned_note(db: AsyncSession, note_id: uuid.UUID, user: User) -> Note:
    note = await NoteService.get_note(db, note_id)
    if not note:
        raise NotFoundException("Note")
    if note.created_by != user.id:
        raise ForbiddenException("Note")
    return note


async def _assert_discovery_visible(db: AsyncSession, note: Note) -> None:
    encrypted_content = isinstance(note.content, dict) and "__enc__" in note.content
    if encrypted_content or await NoteLockService.resolve_lock(db, note) is not None:
        raise ForbiddenException("加密笔记不参与知识发现")


async def _note_by_title(
    db: AsyncSession,
    user_id: uuid.UUID,
    title: str,
) -> Note | None:
    return (
        await db.execute(
            select(Note).where(
                Note.created_by == user_id,
                Note.is_deleted == False,  # noqa: E712
                Note.title == title,
            ).order_by(Note.updated_at.desc()).limit(1)
        )
    ).scalar_one_or_none()


@router.get("/notes/{note_id}/aliases")
async def list_note_aliases(
    note_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> list[dict[str, Any]]:
    note = await _owned_note(db, note_id, user)
    await _assert_discovery_visible(db, note)
    return await DiscoveryService.list_aliases(db, user.id, note.id)


@router.put("/notes/{note_id}/aliases")
async def replace_note_aliases(
    note_id: uuid.UUID,
    body: AliasesWrite,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
) -> list[dict[str, Any]]:
    note = await _owned_note(db, note_id, user)
    await _assert_discovery_visible(db, note)
    return await DiscoveryService.replace_aliases(db, user.id, note.id, body.aliases)


@router.get("/notes/{note_id}/unlinked-mentions")
async def unlinked_mentions(
    note_id: uuid.UUID,
    limit: int = Query(20, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """入链：同用户正文中提到当前笔记标题/别名，但尚未建立 NoteLink。"""
    target = await _owned_note(db, note_id, user)
    await _assert_discovery_visible(db, target)
    return {
        "items": await DiscoveryService.unlinked_incoming(db, user.id, target, limit=limit),
        "targetId": str(target.id),
    }


@router.get("/notes/{note_id}/unlinked-outgoing")
async def unlinked_outgoing(
    note_id: uuid.UUID,
    limit: int = Query(20, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """出链：当前正文中提到其他同用户笔记，但尚未建立 NoteLink。"""
    source = await _owned_note(db, note_id, user)
    await _assert_discovery_visible(db, source)
    return {
        "items": await DiscoveryService.unlinked_outgoing(db, user.id, source, limit=limit),
        "sourceId": str(source.id),
    }


@router.post("/notes/{note_id}/link-mention")
async def link_mention(
    note_id: uuid.UUID,
    body: LinkMentionBody,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    """把指定来源中的标题/别名替换为 ``[[标题]]``，走现有修订与索引链。"""
    current = await _owned_note(db, note_id, user)
    source_id = body.source_note_id
    assert source_id is not None
    source = await _owned_note(db, source_id, user)
    await _assert_discovery_visible(db, current)
    await _assert_discovery_visible(db, source)

    if source.id == current.id:
        # 出链：路径与 source 都是当前来源，正文 target_title 才是目标笔记。
        if not body.target_title:
            raise BadRequestException("出链需要 target_title")
        target = await _note_by_title(db, user.id, body.target_title)
        if not target:
            raise NotFoundException("Note")
    else:
        # 入链：路径 note_id 是目标，source_note_id 才是待修改正文。
        target = current
        if body.target_title and body.target_title != target.title:
            raise BadRequestException("target_title 与路径目标笔记不一致")

    await _assert_discovery_visible(db, target)
    updated, replacements = await DiscoveryService.link_mention(
        db,
        user.id,
        target,
        source_id=source.id,
        matched_text=body.matched_text,
    )
    return {
        "success": True,
        "sourceNoteId": str(updated.id),
        "sourceId": str(updated.id),
        "targetId": str(target.id),
        "targetTitle": target.title,
        "replacements": replacements,
        "revisionSaved": True,
    }


@router.post("/related/live")
async def related_live(
    body: RelatedLiveBody,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    if body.note_id:
        note = await _owned_note(db, body.note_id, user)
        await _assert_discovery_visible(db, note)
    return await DiscoveryService.related_live(
        db,
        user.id,
        text=body.text,
        note_id=body.note_id,
        limit=body.limit,
    )


@router.get("/tags/health")
async def tags_health(
    low_frequency_max: int = Query(1, ge=0, le=10),
    limit: int = Query(50, ge=1, le=200),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    return await DiscoveryService.tags_health(
        db,
        user.id,
        low_frequency_max=low_frequency_max,
        limit=limit,
    )


@router.post("/tags/synonyms", status_code=status.HTTP_201_CREATED)
async def add_tag_synonym(
    body: TagSynonymBody,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    try:
        return await DiscoveryService.add_tag_synonym(
            db,
            user.id,
            canonical_name=body.name,
            synonym_name=body.synonym,
        )
    except DiscoveryStoreUnavailable as exc:
        raise _store_unavailable(exc) from exc


@router.delete("/tags/synonyms/{synonym_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_tag_synonym(
    synonym_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    try:
        deleted = await DiscoveryService.delete_tag_synonym(db, user.id, synonym_id)
    except DiscoveryStoreUnavailable as exc:
        raise _store_unavailable(exc) from exc
    if not deleted:
        raise NotFoundException("TagSynonym", str(synonym_id))
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/related/feedback", status_code=status.HTTP_201_CREATED)
async def related_feedback(
    body: RelatedFeedbackBody,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    # target_id 也可能是 chunk UUID；反馈只归属当前用户，不强制它是一篇笔记。
    score = body.score
    if score is None and body.metadata:
        candidate = body.metadata.get("score")
        if isinstance(candidate, (int, float)) and math.isfinite(candidate) and 0 <= candidate <= 1:
            score = float(candidate)
    context = {**(body.metadata or {}), **(body.context or {})}
    try:
        result = await DiscoveryService.save_feedback(
            db,
            user.id,
            suggestion_type=body.suggestion_type,
            action=body.action or "ignored",
            target_id=body.target_id,
            score=score,
            context=context,
        )
    except DiscoveryStoreUnavailable as exc:
        raise _store_unavailable(exc) from exc
    return {"ok": True, **result}
