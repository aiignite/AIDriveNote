"""Structured properties and proactive note intelligence APIs."""
from __future__ import annotations

import uuid
from typing import Any, Literal

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import get_current_user, require_write_scope
from app.database import get_db
from app.models.user import User
from app.services.note.intelligence_service import (
    NoteIntelligenceService,
    parse_property_query,
)

router = APIRouter(tags=["Note Intelligence"])


class PropertyValuesWrite(BaseModel):
    properties: dict[str, Any] = Field(default_factory=dict)


class TagSchemasWrite(BaseModel):
    schemas: list[dict[str, Any]] = Field(default_factory=list)


class ReviewFeedback(BaseModel):
    rating: int = Field(ge=1, le=5)


def _property_values(rows: list[dict[str, Any]]) -> dict[str, Any]:
    return {"properties": {row["key"]: row["value"] for row in rows}}


@router.get("/notes/{note_id}/properties")
async def get_note_properties(
    note_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    rows = await NoteIntelligenceService.get_properties(db, note_id, user.id)
    return _property_values(rows)


@router.put("/notes/{note_id}/properties")
async def put_note_properties(
    note_id: uuid.UUID,
    body: PropertyValuesWrite,
    user: User = Depends(require_write_scope),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    rows = await NoteIntelligenceService.put_properties(db, note_id, user.id, body.properties)
    return _property_values(rows)


@router.get("/properties/query")
async def query_note_properties(
    filter_query: str = Query(default="", alias="filter"),
    view: Literal["table", "board"] = "table",
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    terms = parse_property_query(filter_query)
    return await NoteIntelligenceService.query_properties(db, user.id, terms, view)


@router.get("/tag-schemas")
async def get_tag_schemas(
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> list[dict[str, Any]]:
    return await NoteIntelligenceService.get_tag_schemas(db, user.id)


@router.put("/tag-schemas")
async def put_tag_schemas(
    body: TagSchemasWrite,
    user: User = Depends(require_write_scope),
    db: AsyncSession = Depends(get_db),
) -> list[dict[str, Any]]:
    return await NoteIntelligenceService.put_tag_schemas(db, user.id, body.schemas)


@router.get("/review/items")
async def list_review_items(
    limit: int = Query(default=20, ge=1, le=100),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> list[dict[str, Any]]:
    return await NoteIntelligenceService.list_review_items(db, user.id, limit=limit)


@router.post("/review/items/{item_id}/feedback")
async def review_item_feedback(
    item_id: uuid.UUID,
    body: ReviewFeedback,
    user: User = Depends(require_write_scope),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    return await NoteIntelligenceService.review_feedback(db, item_id, user.id, body.rating)


@router.get("/notes/{note_id}/stale")
async def get_note_stale_flags(
    note_id: uuid.UUID,
    user: User = Depends(require_write_scope),
    db: AsyncSession = Depends(get_db),
) -> list[dict[str, Any]]:
    return await NoteIntelligenceService.stale_flags(db, note_id, user.id)


@router.post("/stale/{flag_id}/dismiss")
async def dismiss_note_stale_flag(
    flag_id: uuid.UUID,
    user: User = Depends(require_write_scope),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    return await NoteIntelligenceService.dismiss_stale_flag(db, flag_id, user.id)


@router.get("/duplicates")
async def list_duplicate_groups(
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> list[dict[str, Any]]:
    return await NoteIntelligenceService.duplicate_groups(db, user.id)


@router.post("/notes/{note_id}/folder-suggestions")
async def suggest_folders(
    note_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> list[dict[str, Any]]:
    return await NoteIntelligenceService.folder_suggestions(db, note_id, user.id)
