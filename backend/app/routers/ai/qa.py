"""Saved notebook scopes and source-grounded QA REST API."""
from __future__ import annotations

import uuid
from typing import Any, ClassVar, Literal

from fastapi import APIRouter, Depends, status
from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import get_current_user, require_write_scope
from app.database import get_db
from app.exceptions import BadRequestException
from app.models.user import User
from app.services.ai.qa_scope_service import (
    STRICT_MIN_RRF_SCORE,
    QAScopeService,
    scope_to_out,
)

router = APIRouter(prefix="/ai", tags=["AI"])


class _QABody(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    _aliases: ClassVar[dict[str, str]] = {}

    @model_validator(mode="before")
    @classmethod
    def normalize_aliases(cls, value: Any) -> Any:
        # Normalizing at the body boundary supports snake_case and camelCase
        # without FastAPI rebuilding aliased fields through Pydantic TypeAdapter.
        if not isinstance(value, dict):
            return value
        normalized = dict(value)
        for field_name, alias in cls._aliases.items():
            if alias not in value:
                continue
            if field_name in value and value[field_name] != value[alias]:
                raise ValueError(f"{field_name} 与 {alias} 不能同时提供不同值")
            normalized[field_name] = value[alias]
            normalized.pop(alias, None)
        return normalized


class QAScopeCreate(_QABody):
    _aliases = {
        "scope_json": "scopeJson", "strict_mode": "strictMode",
        "min_score": "minScore", "is_default": "isDefault",
    }

    name: str = Field(min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=2000)
    scope_json: dict[str, Any]
    strict_mode: bool = True
    min_score: float = Field(default=STRICT_MIN_RRF_SCORE, ge=0, le=1)
    instructions: str | None = Field(default=None, max_length=4000)
    is_default: bool = False


class QAScopeUpdate(_QABody):
    _aliases = {
        "scope_json": "scopeJson", "strict_mode": "strictMode",
        "min_score": "minScore", "is_default": "isDefault",
    }

    name: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=2000)
    scope_json: dict[str, Any] | None = None
    strict_mode: bool | None = None
    min_score: float | None = Field(default=None, ge=0, le=1)
    instructions: str | None = Field(default=None, max_length=4000)
    is_default: bool | None = None


class QAScopeAsk(_QABody):
    _aliases = {"model_id": "modelId"}

    question: str = Field(min_length=1, max_length=4000)
    strict: bool | None = None
    model_id: str | None = None


class QAScopeDiagram(_QABody):
    _aliases = {"diagram_type": "diagramType", "model_id": "modelId"}

    question: str = Field(default="请梳理笔记本内容的核心主题、关键结论和关系。", max_length=4000)
    diagram_type: Literal["mindmap", "flowchart"] = "mindmap"
    model_id: str | None = None

    @model_validator(mode="before")
    @classmethod
    def normalize_type_alias(cls, value: Any) -> Any:
        if not isinstance(value, dict) or "type" not in value:
            return value
        normalized = dict(value)
        type_value = normalized.pop("type")
        if "diagram_type" in normalized and normalized["diagram_type"] != type_value:
            raise ValueError("diagram_type 与 type 不能同时提供不同值")
        if "diagramType" in normalized and normalized["diagramType"] != type_value:
            raise ValueError("diagramType 与 type 不能同时提供不同值")
        normalized.setdefault("diagram_type", type_value)
        return normalized


@router.get("/qa-scopes")
async def list_qa_scopes(
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    return await QAScopeService.list_scopes(db, user.id)


@router.post("/qa-scopes", status_code=status.HTTP_201_CREATED)
async def create_qa_scope(
    body: QAScopeCreate,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    return await QAScopeService.create_scope(
        db, user.id, name=body.name, description=body.description, scope_json=body.scope_json,
        strict_mode=body.strict_mode, min_score=body.min_score,
        instructions=body.instructions, is_default=body.is_default,
    )


@router.get("/qa-scopes/{scope_id}")
async def get_qa_scope(
    scope_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    scope = await QAScopeService._owned_scope(db, user.id, scope_id)
    return scope_to_out(scope)


@router.patch("/qa-scopes/{scope_id}")
async def update_qa_scope(
    scope_id: uuid.UUID,
    body: QAScopeUpdate,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    return await QAScopeService.update_scope(
        db, user.id, scope_id,
        name=body.name,
        description=body.description,
        scope_json=body.scope_json,
        strict_mode=body.strict_mode,
        min_score=body.min_score,
        instructions=body.instructions,
        is_default=body.is_default,
    )


@router.delete("/qa-scopes/{scope_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_qa_scope(
    scope_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    await QAScopeService.delete_scope(db, user.id, scope_id)


@router.post("/qa-scopes/{scope_id}/ask")
async def ask_qa_scope(
    scope_id: uuid.UUID,
    body: QAScopeAsk,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    return await QAScopeService.ask(
        db, user.id, scope_id,
        question=body.question,
        strict=body.strict,
        model_id=body.model_id,
        is_guest=bool(getattr(user, "is_guest", False)),
    )


@router.post("/qa-scopes/{scope_id}/diagram")
async def create_qa_scope_diagram(
    scope_id: uuid.UUID,
    body: QAScopeDiagram,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    if not body.question.strip():
        raise BadRequestException("图表问题不能为空")
    return await QAScopeService.diagram(
        db, user.id, scope_id,
        diagram_type=body.diagram_type,
        question=body.question,
        model_id=body.model_id,
        is_guest=bool(getattr(user, "is_guest", False)),
    )
