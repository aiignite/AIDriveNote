"""Owner-scoped background Agent management and audit APIs."""
from __future__ import annotations

import uuid
from datetime import datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query, status
from pydantic import AliasChoices, BaseModel, ConfigDict, Field, field_validator
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import get_current_user, require_write_scope
from app.database import get_db
from app.exceptions import BadRequestException, ConflictException
from app.models.note.intelligence import Agent, AgentAction, AgentRun, AgentTrigger
from app.models.user import User
from app.services.ai.agent_service import AgentService, utcnow

router = APIRouter(prefix="/ai", tags=["AI Agents"])


class AgentCreate(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    name: str = Field(min_length=1, max_length=100)
    description: str | None = Field(None, max_length=2000)
    instructions: str = Field(min_length=1, max_length=20000)
    model: str | None = Field(None, max_length=200)
    triggers: list[dict[str, Any]] = Field(default_factory=list, max_length=20)
    skill_ids: list[uuid.UUID] = Field(default_factory=list, max_length=20)
    tool_allowlist: list[str] = Field(default_factory=list, max_length=50)
    scope: dict[str, Any] = Field(default_factory=dict)
    scope_id: Annotated[uuid.UUID | None, Field(alias="scopeId")] = None
    write_policy: Annotated[str, Field(alias="writePolicy")] = "none"
    budget: dict[str, int] = Field(default_factory=dict)
    enabled: bool = True


class AgentUpdate(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    name: str | None = Field(None, min_length=1, max_length=100)
    description: str | None = Field(None, max_length=2000)
    instructions: str | None = Field(None, min_length=1, max_length=20000)
    model: str | None = Field(None, max_length=200)
    triggers: list[dict[str, Any]] | None = Field(None, max_length=20)
    skill_ids: list[uuid.UUID] | None = Field(None, max_length=20)
    tool_allowlist: list[str] | None = Field(None, max_length=50)
    scope: dict[str, Any] | None = None
    scope_id: Annotated[uuid.UUID | None, Field(alias="scopeId")] = None
    write_policy: Annotated[str | None, Field(alias="writePolicy")] = None
    budget: dict[str, int] | None = None
    enabled: bool | None = None


class AgentOut(BaseModel):
    model_config = ConfigDict(from_attributes=True, populate_by_name=True)
    id: uuid.UUID
    name: str
    description: str | None
    instructions: str
    model: str | None
    skill_ids: list  = Field(alias="skillIds")
    tool_allowlist: list  = Field(alias="toolAllowlist")
    scope: dict
    scope_id: uuid.UUID | None  = Field(alias="scopeId")
    write_policy: str  = Field(alias="writePolicy")
    budget: dict
    enabled: bool
    status: str
    consecutive_failures: int  = Field(alias="consecutiveFailures")
    created_at: datetime  = Field(alias="createdAt")
    updated_at: datetime  = Field(alias="updatedAt")

    @field_validator("budget", mode="before")
    @classmethod
    def camel_budget(cls, value: dict[str, Any]) -> dict[str, Any]:
        names = {"max_tokens": "maxTokens", "max_tool_calls": "maxToolCalls", "max_llm_calls": "maxLlmCalls", "failure_pause_after": "failurePauseAfter"}
        return {names.get(key, key): item for key, item in (value or {}).items()}


class TriggerCreate(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    name: str | None = Field(None, min_length=1, max_length=200)
    kind: str
    cron_expr: Annotated[
        str | None,
        Field(max_length=100, validation_alias=AliasChoices("cronExpr", "cron_expr")),
    ] = None
    tz: Annotated[
        str,
        Field(max_length=64, validation_alias=AliasChoices("timezone", "tz")),
    ] = "Asia/Shanghai"
    debounce_s: Annotated[
        int,
        Field(ge=0, le=86400, validation_alias=AliasChoices("debounceSeconds", "debounce_s")),
    ] = 0
    config: dict[str, Any] = Field(default_factory=dict)
    enabled: bool = True


class TriggerUpdate(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    name: str | None = Field(None, min_length=1, max_length=200)
    kind: str | None = None
    cron_expr: Annotated[
        str | None,
        Field(max_length=100, validation_alias=AliasChoices("cronExpr", "cron_expr")),
    ] = None
    tz: Annotated[
        str | None,
        Field(max_length=64, validation_alias=AliasChoices("timezone", "tz")),
    ] = None
    debounce_s: Annotated[
        int | None,
        Field(ge=0, le=86400, validation_alias=AliasChoices("debounceSeconds", "debounce_s")),
    ] = None
    config: Annotated[dict[str, Any] | None, Field(alias="config")] = None
    enabled: bool | None = None


class TriggerOut(BaseModel):
    model_config = ConfigDict(from_attributes=True, populate_by_name=True)
    id: uuid.UUID
    agent_id: uuid.UUID  = Field(alias="agentId")
    name: str
    kind: str
    cron_expr: str | None  = Field(alias="cronExpr")
    timezone: Annotated[str, Field(validation_alias=AliasChoices("timezone", "tz"))]
    debounce_s: int  = Field(alias="debounceS")
    config: dict  = Field(alias="config")
    enabled: bool
    next_run_at: datetime | None  = Field(alias="nextRunAt")
    created_at: datetime  = Field(alias="createdAt")
    updated_at: datetime  = Field(alias="updatedAt")


class ManualRunCreate(BaseModel):
    input: dict[str, Any] | str = Field(default_factory=dict)


class RunOut(BaseModel):
    model_config = ConfigDict(from_attributes=True, populate_by_name=True)
    id: uuid.UUID
    agent_id: uuid.UUID  = Field(alias="agentId")
    trigger_id: uuid.UUID | None = Field(None, alias="triggerId")
    kind: str
    status: str
    note_id: uuid.UUID | None  = Field(alias="noteId")
    source: dict
    attempts: int
    scheduled_at: datetime  = Field(alias="scheduledAt")
    started_at: datetime | None  = Field(alias="startedAt")
    finished_at: datetime | None  = Field(alias="finishedAt")
    tokens: int
    tool_calls: int  = Field(alias="toolCalls")
    error: str | None
    created_at: datetime  = Field(alias="createdAt")


class ActionOut(BaseModel):
    model_config = ConfigDict(from_attributes=True, populate_by_name=True)
    id: uuid.UUID
    run_id: uuid.UUID | None  = Field(alias="runId")
    seq: int
    tool_name: str  = Field(alias="toolName")
    arguments: dict
    annotations: dict
    status: str
    note_id: uuid.UUID | None  = Field(alias="noteId")
    note_revision_id: uuid.UUID | None  = Field(alias="noteRevisionId")
    result: dict | None
    error: str | None
    reverted_at: datetime | None  = Field(alias="revertedAt")
    created_at: datetime  = Field(alias="createdAt")


class ConfirmationCreate(BaseModel):
    confirmed: bool


@router.get("/agents", response_model=list[AgentOut])
async def list_agents(
    db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user),
):
    from sqlalchemy import desc, select

    items = list((await db.execute(select(Agent).where(
        Agent.user_id == user.id, Agent.is_deleted == False,  # noqa: E712
    ).order_by(desc(Agent.updated_at)))).scalars().all())
    for item in items:
        await AgentService._attach_scope(db, item)
    return items


@router.post("/agents", response_model=AgentOut, status_code=status.HTTP_201_CREATED)
async def create_agent(
    body: AgentCreate, db: AsyncSession = Depends(get_db), user: User = Depends(require_write_scope),
):
    return await AgentService.create_agent(db, user.id, body.model_dump())


@router.get("/agents/runs", response_model=list[RunOut])
async def list_all_runs(
    agent_id: uuid.UUID | None = None, limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0), db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user),
):
    if agent_id is not None:
        await AgentService._owned_agent(db, user.id, agent_id)
    items, _ = await AgentService.list_runs(db, user.id, agent_id=agent_id, limit=limit, offset=offset)
    return items


@router.get("/agents/{agent_id}", response_model=AgentOut)
async def get_agent(
    agent_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)
):
    return await AgentService._owned_agent(db, user.id, agent_id)


@router.patch("/agents/{agent_id}", response_model=AgentOut)
async def update_agent(
    agent_id: uuid.UUID, body: AgentUpdate, db: AsyncSession = Depends(get_db), user: User = Depends(require_write_scope)
):
    return await AgentService.update_agent(db, user.id, agent_id, body.model_dump(exclude_unset=True))


@router.delete("/agents/{agent_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_agent(
    agent_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(require_write_scope)
):
    await AgentService.delete_agent(db, user.id, agent_id)


@router.get("/agents/{agent_id}/triggers", response_model=list[TriggerOut])
async def list_triggers(
    agent_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)
):
    from sqlalchemy import select

    await AgentService._owned_agent(db, user.id, agent_id)
    items = (await db.execute(select(AgentTrigger).where(
        AgentTrigger.agent_id == agent_id, AgentTrigger.user_id == user.id,
        AgentTrigger.is_deleted == False,  # noqa: E712
    ).order_by(AgentTrigger.created_at))).scalars().all()
    return list(items)


@router.post("/agents/{agent_id}/triggers", response_model=TriggerOut, status_code=status.HTTP_201_CREATED)
async def create_trigger(
    agent_id: uuid.UUID, body: TriggerCreate, db: AsyncSession = Depends(get_db), user: User = Depends(require_write_scope)
):
    return await AgentService.create_trigger(db, user.id, agent_id, body.model_dump())


@router.patch("/agents/triggers/{trigger_id}", response_model=TriggerOut)
async def update_trigger(
    trigger_id: uuid.UUID, body: TriggerUpdate, db: AsyncSession = Depends(get_db), user: User = Depends(require_write_scope)
):
    return await AgentService.update_trigger(db, user.id, trigger_id, body.model_dump(exclude_unset=True))


@router.delete("/agents/triggers/{trigger_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_trigger(
    trigger_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(require_write_scope)
):
    await AgentService.delete_trigger(db, user.id, trigger_id)


@router.post("/agents/{agent_id}/runs", response_model=RunOut, status_code=status.HTTP_202_ACCEPTED)
async def manual_run(
    agent_id: uuid.UUID, body: ManualRunCreate, db: AsyncSession = Depends(get_db), user: User = Depends(require_write_scope)
):
    return await AgentService.enqueue_run(db, user.id, agent_id, source={"input": body.input})


@router.get("/agents/{agent_id}/runs", response_model=list[RunOut])
async def list_agent_runs(
    agent_id: uuid.UUID, limit: int = Query(50, ge=1, le=200), offset: int = Query(0, ge=0),
    db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user),
):
    await AgentService._owned_agent(db, user.id, agent_id)
    items, _ = await AgentService.list_runs(db, user.id, agent_id=agent_id, limit=limit, offset=offset)
    return items


@router.get("/agents/runs/{run_id}", response_model=RunOut)
async def get_run(
    run_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)
):
    return await AgentService._owned_run(db, user.id, run_id)


@router.post("/agents/runs/{run_id}/cancel", response_model=RunOut)
async def cancel_run(
    run_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(require_write_scope)
):
    run = await AgentService._owned_run(db, user.id, run_id)
    if run.status != "queued":
        raise ConflictException("只能取消待运行任务")
    run.status = "cancelled"
    run.finished_at = utcnow()
    await db.commit()
    await db.refresh(run)
    return run


@router.get("/agents/runs/{run_id}/actions", response_model=list[ActionOut])
async def list_run_actions(
    run_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)
):
    return await AgentService.list_actions(db, user.id, run_id)


@router.post("/agents/runs/{run_id}/actions/{action_id}/confirm", response_model=ActionOut)
async def confirm_action(
    run_id: uuid.UUID, action_id: uuid.UUID, body: ConfirmationCreate,
    db: AsyncSession = Depends(get_db), user: User = Depends(require_write_scope),
):
    return await AgentService.confirm_action(db, user.id, run_id, action_id, confirmed=body.confirmed)


@router.post("/agents/actions/{action_id}/revert", response_model=ActionOut)
async def revert_action(
    action_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(require_write_scope)
):
    return await AgentService.revert_action(db, user.id, action_id)


@router.post("/agents/runs/{run_id}/revert", response_model=list[ActionOut])
async def revert_run(
    run_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(require_write_scope)
):
    return await AgentService.revert_run(db, user.id, run_id)
