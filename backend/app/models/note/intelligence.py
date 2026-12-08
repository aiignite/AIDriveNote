"""智能笔记共享数据底座。

只定义持久化结构，不实现路由、任务调度或 AI 服务。所有业务数据均携带
``user_id``；跨用户查询必须同时使用归属条件，不能只依赖主键。

加密笔记不参与检索、AI 写入、评论和实时协作。涉及笔记的写入服务应在写入前
检查 ``note_notes.is_encrypted``（以及文件夹加密状态），数据库层不复制该状态。
Agent 执行记录与审计日志为不可变记录，其余可编辑业务对象使用软删除。
"""
from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, declared_attr, mapped_column, relationship

from app.database import Base

BLOCK_REF_TYPES = ("wiki", "block_ref", "embed", "related", "sources")
AGENT_WRITE_POLICIES = ("none", "reversible_auto", "confirm_all")
CAPTURE_STATUSES = ("inbox", "suggested", "filed", "dismissed")
AGENT_RUN_STATUSES = (
    "queued",
    "running",
    "awaiting_confirm",
    "succeeded",
    "failed",
    "cancelled",
    "reverted",
)
AGENT_ACTION_STATUSES = (
    "proposed",
    "awaiting_confirm",
    "executed",
    "rejected",
    "failed",
    "reverted",
)


def _values_constraint(name: str, column: str, values: tuple[str, ...]) -> CheckConstraint:
    allowed = ", ".join(repr(value) for value in values)
    return CheckConstraint(f"{column} IN ({allowed})", name=name)


class UUIDPrimaryKeyMixin:
    """项目统一的 UUID 主键；应用层生成，数据库迁移不依赖 UUID 扩展。"""

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4,
    )


class UserOwnedMixin:
    """用户隔离字段；删除用户时级联清理其私有数据。"""

    @declared_attr
    def user_id(cls) -> Mapped[uuid.UUID]:
        return mapped_column(
            UUID(as_uuid=True),
            ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
            index=True,
        )


class CreatedAtMixin:
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(),
    )


class TimestampMixin(CreatedAtMixin):
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(),
        onupdate=func.now(),
    )


class SoftDeleteMixin:
    is_deleted: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=func.false(),
    )
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class SuggestionFeedback(UUIDPrimaryKeyMixin, UserOwnedMixin, TimestampMixin, SoftDeleteMixin, Base):
    """相似推荐、未链接提及、标签/归类/属性/归档建议的统一反馈。"""

    __tablename__ = "suggestion_feedback"

    kind: Mapped[str] = mapped_column(String(40), nullable=False)
    decision: Mapped[str] = mapped_column(
        String(20), nullable=False, default="pending", server_default="pending",
    )
    score: Mapped[float | None] = mapped_column(Float)
    source_note_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("note_notes.id", ondelete="SET NULL"), index=True,
    )
    source_block_id: Mapped[str | None] = mapped_column(
        String(128), ForeignKey("note_blocks.block_id", ondelete="SET NULL"),
    )
    target_type: Mapped[str | None] = mapped_column(String(40))
    target_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))
    payload: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False, default=dict, server_default=text("'{}'"),
    )
    context: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False, default=dict, server_default=text("'{}'"),
    )
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    __table_args__ = (
        _values_constraint(
            "ck_suggestion_feedback_decision", "decision",
            ("pending", "accepted", "ignored", "dismissed"),
        ),
        Index("ix_suggestion_feedback_user_kind_created", "user_id", "kind", "created_at"),
        Index("ix_suggestion_feedback_target", "target_type", "target_id"),
    )


class NoteBlock(UUIDPrimaryKeyMixin, UserOwnedMixin, TimestampMixin, SoftDeleteMixin, Base):
    """BlockNote 块的增量索引；``block_id`` 是客户端稳定且全局唯一的块 ID。"""

    __tablename__ = "note_blocks"

    block_id: Mapped[str] = mapped_column(String(128), nullable=False)
    note_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("note_notes.id", ondelete="CASCADE"), nullable=False,
    )
    parent_block_id: Mapped[str | None] = mapped_column(
        String(128), ForeignKey("note_blocks.block_id", ondelete="SET NULL"),
    )
    type: Mapped[str] = mapped_column(String(64), nullable=False, default="paragraph")
    plain_text: Mapped[str] = mapped_column(Text, nullable=False, default="", server_default="")
    content: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    position: Mapped[float] = mapped_column(Float, nullable=False, default=0, server_default="0")

    parent: Mapped[NoteBlock | None] = relationship(
        "NoteBlock", remote_side="NoteBlock.block_id", back_populates="children",
    )
    children: Mapped[list[NoteBlock]] = relationship(
        "NoteBlock", back_populates="parent", passive_deletes=True,
    )

    __table_args__ = (
        CheckConstraint("block_id <> ''", name="ck_note_blocks_block_id_not_empty"),
        UniqueConstraint("block_id", name="uq_note_blocks_block_id"),
        Index("ix_note_blocks_note_position", "note_id", "position"),
        Index("ix_note_blocks_user_note_type", "user_id", "note_id", "type"),
        Index("ix_note_blocks_parent_block_id", "parent_block_id"),
    )


class BlockRef(UUIDPrimaryKeyMixin, UserOwnedMixin, TimestampMixin, SoftDeleteMixin, Base):
    """块级出链/反链索引；目标缺失时保留引用，由渲染层提示悬空引用。"""

    __tablename__ = "block_refs"

    src_note_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("note_notes.id", ondelete="CASCADE"), nullable=False,
    )
    src_block_id: Mapped[str | None] = mapped_column(
        String(128), ForeignKey("note_blocks.block_id", ondelete="SET NULL"),
    )
    target_note_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("note_notes.id", ondelete="SET NULL"),
    )
    # 目标是逻辑引用而非级联外键：块被物理删除后 ID 仍保留，渲染层据此显示
    # “悬空引用”。来源块/笔记仍受外键约束，服务层负责校验目标归属与权限。
    target_block_id: Mapped[str | None] = mapped_column(String(128))
    ref_type: Mapped[str] = mapped_column(String(20), nullable=False)
    meta: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False, default=dict, server_default=text("'{}'"),
    )

    __table_args__ = (
        _values_constraint("ck_block_refs_ref_type", "ref_type", BLOCK_REF_TYPES),
        UniqueConstraint(
            "user_id", "src_note_id", "src_block_id", "target_note_id", "target_block_id", "ref_type",
            name="uq_block_refs_source_target_type",
        ),
        Index("ix_block_refs_target", "target_note_id", "target_block_id", "ref_type"),
        Index("ix_block_refs_source", "src_note_id", "src_block_id", "ref_type"),
    )


class NoteProperty(UUIDPrimaryKeyMixin, UserOwnedMixin, TimestampMixin, SoftDeleteMixin, Base):
    """笔记的结构化属性，供 AI 填充、属性模板与查询块共同使用。"""

    __tablename__ = "note_properties"

    note_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("note_notes.id", ondelete="CASCADE"), nullable=False,
    )
    key: Mapped[str] = mapped_column(String(100), nullable=False)
    value: Mapped[Any] = mapped_column(JSONB, nullable=True)
    value_type: Mapped[str] = mapped_column(
        String(30), nullable=False, default="text", server_default="text",
    )

    __table_args__ = (
        UniqueConstraint("user_id", "note_id", "key", name="uq_note_properties_note_key"),
        Index("ix_note_properties_user_key_value", "user_id", "key"),
    )


class TagSynonym(UUIDPrimaryKeyMixin, UserOwnedMixin, TimestampMixin, SoftDeleteMixin, Base):
    """用户控制的标签同义词；推荐标签时先归一到 canonical。"""

    __tablename__ = "tag_synonyms"

    synonym: Mapped[str] = mapped_column(String(100), nullable=False)
    canonical: Mapped[str] = mapped_column(String(100), nullable=False)

    __table_args__ = (
        UniqueConstraint("user_id", "synonym", name="uq_tag_synonyms_user_synonym"),
        Index("ix_tag_synonyms_user_canonical", "user_id", "canonical"),
    )


class TagSchema(UUIDPrimaryKeyMixin, UserOwnedMixin, TimestampMixin, SoftDeleteMixin, Base):
    """标签属性模板；只保存当前用户为标签声明的字段类型。"""

    __tablename__ = "tag_schemas"

    tag_name: Mapped[str] = mapped_column(String(100), nullable=False)
    property_types: Mapped[dict[str, str]] = mapped_column(
        JSONB, nullable=False, default=dict, server_default=text("'{}'"),
    )

    __table_args__ = (
        UniqueConstraint("user_id", "tag_name", name="uq_tag_schemas_user_tag"),
    )


class NoteAlias(UUIDPrimaryKeyMixin, UserOwnedMixin, TimestampMixin, SoftDeleteMixin, Base):
    """用户为笔记配置的别名，仅用于未链接提及发现。"""

    __tablename__ = "note_aliases"

    note_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("note_notes.id", ondelete="CASCADE"), nullable=False,
    )
    alias: Mapped[str] = mapped_column(String(200), nullable=False)
    is_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default=func.true())

    __table_args__ = (
        UniqueConstraint("user_id", "note_id", "alias", name="uq_note_aliases_note_alias"),
        Index("ix_note_aliases_user_note", "user_id", "note_id"),
    )


class DailyNote(UUIDPrimaryKeyMixin, UserOwnedMixin, TimestampMixin, SoftDeleteMixin, Base):
    """周期日志与普通笔记的关联；同一用户、日期和周期最多一条。"""

    __tablename__ = "daily_notes"

    date: Mapped[date] = mapped_column(Date, nullable=False)
    period: Mapped[str] = mapped_column(
        String(10), nullable=False, default="daily", server_default="daily",
    )
    note_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("note_notes.id", ondelete="CASCADE"), nullable=False,
    )
    template_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("note_templates.id", ondelete="SET NULL"),
    )

    __table_args__ = (
        _values_constraint("ck_daily_notes_period", "period", ("daily", "weekly", "monthly")),
        UniqueConstraint("user_id", "date", "period", name="uq_daily_notes_user_date_period"),
        Index("ix_daily_notes_user_period_date", "user_id", "period", "date"),
    )


class Capture(UUIDPrimaryKeyMixin, UserOwnedMixin, TimestampMixin, SoftDeleteMixin, Base):
    """统一捕获收件箱；归档建议先进入 suggested，用户确认后才变为 filed。"""

    __tablename__ = "captures"

    source: Mapped[str] = mapped_column(String(50), nullable=False)
    raw_text: Mapped[str] = mapped_column(Text, nullable=False, default="", server_default="")
    url: Mapped[str | None] = mapped_column(String(2048))
    attachments: Mapped[list[dict[str, Any]]] = mapped_column(
        JSONB, nullable=False, default=list, server_default=text("'[]'"),
    )
    status: Mapped[str] = mapped_column(
        String(20), nullable=False, default="inbox", server_default="inbox",
    )
    daily_date: Mapped[date | None] = mapped_column(Date)
    target_note_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("note_notes.id", ondelete="SET NULL"),
    )
    target_block_id: Mapped[str | None] = mapped_column(
        String(128), ForeignKey("note_blocks.block_id", ondelete="SET NULL"),
    )
    ai_suggestion: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    filed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    dismissed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    __table_args__ = (
        _values_constraint("ck_captures_status", "status", CAPTURE_STATUSES),
        Index("ix_captures_user_status_created", "user_id", "status", "created_at"),
        Index("ix_captures_user_daily_date", "user_id", "daily_date"),
        Index("ix_captures_source", "source"),
    )


class TaskIndex(UUIDPrimaryKeyMixin, UserOwnedMixin, TimestampMixin, SoftDeleteMixin, Base):
    """Markdown ``- [ ]`` 任务的派生索引；正文始终是任务状态的事实来源。"""

    __tablename__ = "task_index"

    note_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("note_notes.id", ondelete="CASCADE"), nullable=False,
    )
    block_id: Mapped[str | None] = mapped_column(
        String(128), ForeignKey("note_blocks.block_id", ondelete="SET NULL"),
    )
    text: Mapped[str] = mapped_column(Text, nullable=False)
    done: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=func.false())
    due_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    position: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")

    __table_args__ = (
        UniqueConstraint("user_id", "note_id", "block_id", name="uq_task_index_note_block"),
        Index("ix_task_index_user_done_due", "user_id", "done", "due_at"),
        Index("ix_task_index_note_position", "note_id", "position"),
    )


class ReviewItem(UUIDPrimaryKeyMixin, UserOwnedMixin, TimestampMixin, SoftDeleteMixin, Base):
    """每日回顾/间隔重复条目，可引用笔记、块或知识卡等来源。"""

    __tablename__ = "review_items"

    source_type: Mapped[str] = mapped_column(String(40), nullable=False)
    source_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    note_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("note_notes.id", ondelete="CASCADE"),
    )
    block_id: Mapped[str | None] = mapped_column(
        String(128), ForeignKey("note_blocks.block_id", ondelete="SET NULL"),
    )
    kind: Mapped[str] = mapped_column(String(30), nullable=False, default="note", server_default="note")
    prompt: Mapped[str | None] = mapped_column(Text)
    answer: Mapped[str | None] = mapped_column(Text)
    status: Mapped[str] = mapped_column(
        String(20), nullable=False, default="pending", server_default="pending",
    )
    due_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(),
    )
    last_reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    review_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    interval_days: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    ease_factor: Mapped[float] = mapped_column(Float, nullable=False, default=2.5, server_default="2.5")
    payload: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False, default=dict, server_default=text("'{}'"),
    )

    __table_args__ = (
        _values_constraint(
            "ck_review_items_status", "status", ("pending", "completed", "snoozed", "dismissed"),
        ),
        CheckConstraint("review_count >= 0", name="ck_review_items_review_count_nonnegative"),
        CheckConstraint("interval_days >= 0", name="ck_review_items_interval_nonnegative"),
        UniqueConstraint(
            "user_id", "source_type", "source_id", "kind", name="uq_review_items_source_kind",
        ),
        Index("ix_review_items_user_status_due", "user_id", "status", "due_at"),
    )


class QAScope(UUIDPrimaryKeyMixin, UserOwnedMixin, TimestampMixin, SoftDeleteMixin, Base):
    """可保存的受限问答范围；严格模式禁止联网和模型通用知识兜底。"""

    __tablename__ = "qa_scopes"

    name: Mapped[str] = mapped_column(String(200), nullable=False)
    description: Mapped[str | None] = mapped_column(Text)
    note_ids: Mapped[list[str]] = mapped_column(
        JSONB, nullable=False, default=list, server_default=text("'[]'"),
    )
    folder_ids: Mapped[list[str]] = mapped_column(
        JSONB, nullable=False, default=list, server_default=text("'[]'"),
    )
    tag_ids: Mapped[list[str]] = mapped_column(
        JSONB, nullable=False, default=list, server_default=text("'[]'"),
    )
    strict_mode: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=func.true(),
    )
    min_score: Mapped[float] = mapped_column(Float, nullable=False, default=0.2, server_default="0.2")
    instructions: Mapped[str | None] = mapped_column(Text)
    is_default: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=func.false())

    __table_args__ = (
        UniqueConstraint("user_id", "name", name="uq_qa_scopes_user_name"),
        CheckConstraint("min_score >= 0 AND min_score <= 1", name="ck_qa_scopes_min_score_range"),
    )


class Agent(UUIDPrimaryKeyMixin, UserOwnedMixin, TimestampMixin, SoftDeleteMixin, Base):
    """后台 Agent 定义；写入权限独立于触发器和用户本人。"""

    __tablename__ = "agents"

    name: Mapped[str] = mapped_column(String(200), nullable=False)
    description: Mapped[str | None] = mapped_column(Text)
    instructions: Mapped[str] = mapped_column(Text, nullable=False)
    model_id: Mapped[str | None] = mapped_column(String(200))
    skill_ids: Mapped[list[str]] = mapped_column(
        JSONB, nullable=False, default=list, server_default=text("'[]'"),
    )
    tool_allowlist: Mapped[list[str]] = mapped_column(
        JSONB, nullable=False, default=list, server_default=text("'[]'"),
    )
    scope_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("qa_scopes.id", ondelete="SET NULL"),
    )
    write_policy: Mapped[str] = mapped_column(
        String(20), nullable=False, default="none", server_default="none",
    )
    budget_json: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False, default=dict, server_default=text("'{}'"),
    )
    status: Mapped[str] = mapped_column(
        String(20), nullable=False, default="active", server_default="active",
    )
    consecutive_failures: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default="0",
    )
    last_run_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    @property
    def model(self) -> str | None:
        return self.model_id

    @model.setter
    def model(self, value: str | None) -> None:
        self.model_id = value

    @property
    def scope(self) -> dict[str, Any]:
        return getattr(self, "_scope_spec", {"type": "all"})

    @property
    def budget(self) -> dict[str, Any]:
        return self.budget_json

    @budget.setter
    def budget(self, value: dict[str, Any]) -> None:
        self.budget_json = value

    @property
    def enabled(self) -> bool:
        return self.status != "disabled"

    @enabled.setter
    def enabled(self, value: bool) -> None:
        self.status = "active" if value else "disabled"

    triggers: Mapped[list[AgentTrigger]] = relationship(
        "AgentTrigger", back_populates="agent", cascade="all, delete-orphan", passive_deletes=True,
    )
    runs: Mapped[list[AgentRun]] = relationship(
        "AgentRun", back_populates="agent", cascade="all, delete-orphan", passive_deletes=True,
    )

    __table_args__ = (
        _values_constraint("ck_agents_write_policy", "write_policy", AGENT_WRITE_POLICIES),
        _values_constraint("ck_agents_status", "status", ("active", "paused", "disabled")),
        CheckConstraint("consecutive_failures >= 0", name="ck_agents_failures_nonnegative"),
        UniqueConstraint("user_id", "name", name="uq_agents_user_name"),
        Index("ix_agents_user_status", "user_id", "status"),
    )


def _as_utc_dt(value: datetime) -> datetime:
    from datetime import timezone as _tz
    return value.replace(tzinfo=_tz.utc) if value.tzinfo is None else value.astimezone(_tz.utc)


class AgentTrigger(UUIDPrimaryKeyMixin, UserOwnedMixin, TimestampMixin, SoftDeleteMixin, Base):
    """Agent 的 cron/事件触发器；debounce 与事件负载均为用户可配置。"""

    __tablename__ = "agent_triggers"

    agent_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("agents.id", ondelete="CASCADE"), nullable=False,
    )
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    kind: Mapped[str] = mapped_column(String(40), nullable=False)
    cron_expr: Mapped[str | None] = mapped_column(String(128))
    tz: Mapped[str] = mapped_column(String(64), nullable=False, default="UTC", server_default="UTC")
    debounce_s: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    config: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False, default=dict, server_default=text("'{}'"),
    )
    is_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default=func.true())
    next_run_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_run_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    @property
    def enabled(self) -> bool:
        return self.is_enabled

    @enabled.setter
    def enabled(self, value: bool) -> None:
        self.is_enabled = value

    @property
    def cursor_at(self) -> datetime:
        value = self.config.get("cursor_at") if isinstance(self.config, dict) else None
        if value:
            return _as_utc_dt(datetime.fromisoformat(str(value).replace("Z", "+00:00")))
        return _as_utc_dt(self.created_at)

    @cursor_at.setter
    def cursor_at(self, value: datetime) -> None:
        self.config = {**(self.config or {}), "cursor_at": value.isoformat()}

    agent: Mapped[Agent] = relationship("Agent", back_populates="triggers")
    runs: Mapped[list[AgentRun]] = relationship("AgentRun", back_populates="trigger")

    __table_args__ = (
        CheckConstraint("debounce_s >= 0", name="ck_agent_triggers_debounce_nonnegative"),
        CheckConstraint(
            "kind <> 'cron' OR (cron_expr IS NOT NULL AND cron_expr <> '')",
            name="ck_agent_triggers_cron_expression",
        ),
        UniqueConstraint("agent_id", "name", name="uq_agent_triggers_agent_name"),
        Index("ix_agent_triggers_enabled_next_run", "is_enabled", "next_run_at"),
    )


class AgentRun(UUIDPrimaryKeyMixin, UserOwnedMixin, TimestampMixin, Base):
    """一次 Agent 执行。运行/动作/审计记录不做软删除，保证执行链完整。"""

    __tablename__ = "agent_runs"

    agent_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("agents.id", ondelete="CASCADE"), nullable=False,
    )
    trigger_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("agent_triggers.id", ondelete="SET NULL"),
    )
    status: Mapped[str] = mapped_column(
        String(30), nullable=False, default="queued", server_default="queued",
    )
    input: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False, default=dict, server_default=text("'{}'"),
    )
    output: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    error_message: Mapped[str | None] = mapped_column(Text)
    tokens: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    prompt_tokens: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    completion_tokens: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    cost: Mapped[Decimal] = mapped_column(Numeric(12, 6), nullable=False, default=0, server_default="0")
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    def _input_dict(self) -> dict[str, Any]:
        return self.input if isinstance(self.input, dict) else {}

    def _set_input_key(self, key: str, value: Any) -> None:
        payload = dict(self._input_dict())
        payload[key] = value
        self.input = payload

    @property
    def kind(self) -> str:
        return str(self._input_dict().get("kind", "manual"))

    @property
    def note_id(self) -> uuid.UUID | None:
        raw = self._input_dict().get("note_id")
        return uuid.UUID(str(raw)) if raw else None

    @property
    def source(self) -> dict[str, Any]:
        return self._input_dict().get("source") or {}

    @property
    def dedupe_key(self) -> Any:
        return self._input_dict().get("dedupe_key")

    @property
    def scheduled_at(self) -> datetime:
        value = self._input_dict().get("scheduled_at")
        if value:
            return _as_utc_dt(datetime.fromisoformat(str(value).replace("Z", "+00:00")))
        return _as_utc_dt(self.created_at)

    @scheduled_at.setter
    def scheduled_at(self, value: datetime) -> None:
        self._set_input_key("scheduled_at", value.isoformat())

    @property
    def attempts(self) -> int:
        return int(self._input_dict().get("attempts") or 0)

    @attempts.setter
    def attempts(self, value: int) -> None:
        self._set_input_key("attempts", value)

    @property
    def tool_calls(self) -> int:
        return int(self._input_dict().get("tool_calls") or 0)

    @tool_calls.setter
    def tool_calls(self, value: int) -> None:
        self._set_input_key("tool_calls", value)

    @property
    def error(self) -> str | None:
        return self.error_message

    @error.setter
    def error(self, value: str | None) -> None:
        self.error_message = value

    agent: Mapped[Agent] = relationship("Agent", back_populates="runs")
    trigger: Mapped[AgentTrigger | None] = relationship("AgentTrigger", back_populates="runs")
    actions: Mapped[list[AgentAction]] = relationship(
        "AgentAction", back_populates="run", passive_deletes=True,
    )

    __table_args__ = (
        _values_constraint("ck_agent_runs_status", "status", AGENT_RUN_STATUSES),
        CheckConstraint("tokens >= 0", name="ck_agent_runs_tokens_nonnegative"),
        CheckConstraint("cost >= 0", name="ck_agent_runs_cost_nonnegative"),
        Index("ix_agent_runs_user_status_created", "user_id", "status", "created_at"),
        Index("ix_agent_runs_status_created", "status", "created_at"),
        Index("ix_agent_runs_agent_created", "agent_id", "created_at"),
    )


class AgentAction(UUIDPrimaryKeyMixin, UserOwnedMixin, TimestampMixin, Base):
    """Agent/编辑器/MCP/AI 协作者共用的可审计、可撤销写入动作。"""

    __tablename__ = "agent_actions"

    # 后台 Agent 写入关联 run；编辑器 AI、MCP 和协作 AI 写入可没有 run。
    run_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("agent_runs.id", ondelete="SET NULL"),
    )
    seq: Mapped[int] = mapped_column(Integer, nullable=False)
    tool: Mapped[str] = mapped_column(String(100), nullable=False)
    args: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False, default=dict, server_default=text("'{}'"),
    )
    annotations: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False, default=dict, server_default=text("'{}'"),
    )
    status: Mapped[str] = mapped_column(
        String(30), nullable=False, default="proposed", server_default="proposed",
    )
    note_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("note_notes.id", ondelete="SET NULL"),
    )
    block_id: Mapped[str | None] = mapped_column(
        String(128), ForeignKey("note_blocks.block_id", ondelete="SET NULL"),
    )
    note_revision_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("note_revisions.id", ondelete="SET NULL"),
    )
    result: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    error_message: Mapped[str | None] = mapped_column(Text)
    reverted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    reverted_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"),
    )

    def _set_agent_meta(self, key: str, value: Any) -> None:
        base = self.result or {}
        self.result = {**base, "_agent": {**(base.get("_agent") or {}), key: value}}

    @property
    def tool_name(self) -> str:
        return self.tool

    @property
    def arguments(self) -> dict[str, Any]:
        return self.args

    @property
    def error(self) -> str | None:
        return self.error_message

    @error.setter
    def error(self, value: str | None) -> None:
        self.error_message = value

    @property
    def undo_kind(self) -> Any:
        return ((self.result or {}).get("_agent") or {}).get("undo_kind")

    @undo_kind.setter
    def undo_kind(self, value: Any) -> None:
        self._set_agent_meta("undo_kind", value)

    @property
    def before_state(self) -> Any:
        return ((self.result or {}).get("_agent") or {}).get("before_state")

    @before_state.setter
    def before_state(self, value: Any) -> None:
        self._set_agent_meta("before_state", value)

    run: Mapped[AgentRun | None] = relationship("AgentRun", back_populates="actions")

    __table_args__ = (
        _values_constraint("ck_agent_actions_status", "status", AGENT_ACTION_STATUSES),
        CheckConstraint("seq >= 1", name="ck_agent_actions_seq_positive"),
        UniqueConstraint("run_id", "seq", name="uq_agent_actions_run_seq"),
        Index("ix_agent_actions_note_created", "note_id", "created_at"),
    )


class StaleFlag(UUIDPrimaryKeyMixin, UserOwnedMixin, TimestampMixin, SoftDeleteMixin, Base):
    """规则/LLM 生成的过期提示；decision 类笔记可设置复核时间。"""

    __tablename__ = "stale_flags"

    note_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("note_notes.id", ondelete="CASCADE"), nullable=False,
    )
    block_id: Mapped[str | None] = mapped_column(
        String(128), ForeignKey("note_blocks.block_id", ondelete="SET NULL"),
    )
    rule_key: Mapped[str] = mapped_column(String(100), nullable=False)
    reason: Mapped[str] = mapped_column(Text, nullable=False)
    status: Mapped[str] = mapped_column(
        String(20), nullable=False, default="active", server_default="active",
    )
    confidence: Mapped[float | None] = mapped_column(Float)
    review_due_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    suggested_action: Mapped[str | None] = mapped_column(Text)
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    resolved_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"),
    )

    __table_args__ = (
        _values_constraint("ck_stale_flags_status", "status", ("active", "dismissed", "resolved")),
        UniqueConstraint(
            "user_id", "note_id", "block_id", "rule_key", name="uq_stale_flags_note_block_rule",
        ),
        Index("ix_stale_flags_user_status_due", "user_id", "status", "review_due_at"),
    )


class CommentThread(UUIDPrimaryKeyMixin, UserOwnedMixin, TimestampMixin, SoftDeleteMixin, Base):
    """块级评论线程。

    加密笔记不参与评论：服务层必须在创建线程前拒绝加密笔记/文件夹。``anchor``
    只保存 BlockNote 的定位元数据，正文不从加密笔记复制到此表。
    """

    __tablename__ = "comment_threads"

    note_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("note_notes.id", ondelete="CASCADE"), nullable=False,
    )
    block_id: Mapped[str | None] = mapped_column(
        String(128), ForeignKey("note_blocks.block_id", ondelete="SET NULL"),
    )
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"),
    )
    status: Mapped[str] = mapped_column(
        String(20), nullable=False, default="open", server_default="open",
    )
    anchor: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False, default=dict, server_default=text("'{}'"),
    )
    resolved_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"),
    )
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    comments: Mapped[list[Comment]] = relationship(
        "Comment", back_populates="thread", cascade="all, delete-orphan", passive_deletes=True,
    )

    __table_args__ = (
        _values_constraint("ck_comment_threads_status", "status", ("open", "resolved")),
        Index("ix_comment_threads_note_status", "note_id", "status", "updated_at"),
    )


class Comment(UUIDPrimaryKeyMixin, UserOwnedMixin, TimestampMixin, SoftDeleteMixin, Base):
    """评论正文；加密笔记不参与评论，且 @ 用户补全必须校验笔记权限。"""

    __tablename__ = "comments"

    thread_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("comment_threads.id", ondelete="CASCADE"), nullable=False,
    )
    author_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"),
    )
    body: Mapped[str] = mapped_column(Text, nullable=False)
    parent_comment_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("comments.id", ondelete="SET NULL"),
    )
    edited_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    thread: Mapped[CommentThread] = relationship("CommentThread", back_populates="comments")

    __table_args__ = (
        Index("ix_comments_thread_created", "thread_id", "created_at"),
        Index("ix_comments_author_created", "author_id", "created_at"),
    )


class Mention(UUIDPrimaryKeyMixin, UserOwnedMixin, CreatedAtMixin, Base):
    """一条 @ 提及；被提及人即使尚无权限也会记录，由服务层提示分享。"""

    __tablename__ = "mentions"

    actor_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False,
    )
    mentioned_user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False,
    )
    note_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("note_notes.id", ondelete="CASCADE"), nullable=False,
    )
    comment_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("comments.id", ondelete="CASCADE"),
    )
    block_id: Mapped[str | None] = mapped_column(
        String(128), ForeignKey("note_blocks.block_id", ondelete="SET NULL"),
    )
    context_text: Mapped[str | None] = mapped_column(Text)
    read_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    __table_args__ = (
        Index("ix_mentions_recipient_read_created", "mentioned_user_id", "read_at", "created_at"),
        Index("ix_mentions_note_recipient", "note_id", "mentioned_user_id"),
    )


class Notification(UUIDPrimaryKeyMixin, UserOwnedMixin, TimestampMixin, SoftDeleteMixin, Base):
    """站内通知；可通过 SSE 推送，已读/归档状态独立于软删除。"""

    __tablename__ = "notifications"

    actor_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"),
    )
    kind: Mapped[str] = mapped_column(String(50), nullable=False)
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    body: Mapped[str | None] = mapped_column(Text)
    payload: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False, default=dict, server_default=text("'{}'"),
    )
    note_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("note_notes.id", ondelete="SET NULL"),
    )
    comment_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("comments.id", ondelete="SET NULL"),
    )
    action_url: Mapped[str | None] = mapped_column(String(1024))
    status: Mapped[str] = mapped_column(
        String(20), nullable=False, default="unread", server_default="unread",
    )
    read_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    __table_args__ = (
        _values_constraint("ck_notifications_status", "status", ("unread", "read", "archived")),
        Index("ix_notifications_user_status_created", "user_id", "status", "created_at"),
    )


class AuditLog(UUIDPrimaryKeyMixin, UserOwnedMixin, CreatedAtMixin, Base):
    """追加式审计日志。记录外部 Agent/MCP 写入、确认和撤销，不提供软删除。"""

    __tablename__ = "audit_logs"

    actor_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"),
    )
    actor_type: Mapped[str] = mapped_column(
        String(30), nullable=False, default="user", server_default="user",
    )
    agent_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("agents.id", ondelete="SET NULL"),
    )
    run_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("agent_runs.id", ondelete="SET NULL"),
    )
    action_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("agent_actions.id", ondelete="SET NULL"),
    )
    note_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("note_notes.id", ondelete="SET NULL"),
    )
    block_id: Mapped[str | None] = mapped_column(
        String(128), ForeignKey("note_blocks.block_id", ondelete="SET NULL"),
    )
    action: Mapped[str] = mapped_column(String(100), nullable=False)
    resource_type: Mapped[str | None] = mapped_column(String(50))
    resource_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))
    before: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    after: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    annotations: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False, default=dict, server_default=text("'{}'"),
    )
    request_id: Mapped[str | None] = mapped_column(String(100))
    ip_address: Mapped[str | None] = mapped_column(String(64))
    user_agent: Mapped[str | None] = mapped_column(String(512))

    __table_args__ = (
        Index("ix_audit_logs_user_created", "user_id", "created_at"),
        Index("ix_audit_logs_note_created", "note_id", "created_at"),
        Index("ix_audit_logs_actor_created", "actor_id", "created_at"),
        Index("ix_audit_logs_request_id", "request_id"),
    )


class CollabDocument(UUIDPrimaryKeyMixin, UserOwnedMixin, TimestampMixin, SoftDeleteMixin, Base):
    """启用 Yjs 协作的笔记文档；Yjs 二进制为唯一事实来源，JSON 仅为派生快照。

    加密笔记不参与实时协作。关闭协作文档时应保留快照和修订链，等待所有客户端
    确认完成后再物理清理二进制。
    """

    __tablename__ = "collab_documents"

    note_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("note_notes.id", ondelete="CASCADE"), nullable=False,
    )
    yjs_state: Mapped[bytes | None] = mapped_column(LargeBinary)
    state_vector: Mapped[bytes | None] = mapped_column(LargeBinary)
    snapshot: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    version: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0, server_default="0")
    collab_enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=func.false(),
    )
    last_write_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_client_id: Mapped[str | None] = mapped_column(String(128))

    __table_args__ = (
        CheckConstraint("version >= 0", name="ck_collab_documents_version_nonnegative"),
        UniqueConstraint("note_id", name="uq_collab_documents_note_id"),
        Index("ix_collab_documents_user_enabled", "user_id", "collab_enabled"),
    )


class Canvas(UUIDPrimaryKeyMixin, UserOwnedMixin, TimestampMixin, SoftDeleteMixin, Base):
    """用户私有的 JSON Canvas 1.0 文档；同一用户下 ``canvas_id`` 唯一。"""

    __tablename__ = "note_canvases"

    canvas_id: Mapped[str] = mapped_column(String(128), nullable=False)
    name: Mapped[str | None] = mapped_column(String(120))
    document: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False, default=dict, server_default=text("'{}'"),
    )

    __table_args__ = (
        CheckConstraint("canvas_id <> ''", name="ck_note_canvases_canvas_id_not_empty"),
        UniqueConstraint("user_id", "canvas_id", name="uq_note_canvases_user_canvas"),
    )


SPACE_ROLES = ("owner", "editor", "viewer")


class Space(UUIDPrimaryKeyMixin, UserOwnedMixin, TimestampMixin, SoftDeleteMixin, Base):
    """协作空间：成员共享一组笔记；负责人由成员角色 owner 表达。"""

    __tablename__ = "spaces"

    name: Mapped[str] = mapped_column(String(120), nullable=False)
    description: Mapped[str | None] = mapped_column(Text)

    __table_args__ = (
        CheckConstraint("name <> ''", name="ck_spaces_name_not_empty"),
        UniqueConstraint("user_id", "name", name="uq_spaces_user_name"),
    )


class SpaceMember(UUIDPrimaryKeyMixin, TimestampMixin, SoftDeleteMixin, Base):
    """空间成员与角色。``space_id`` 指向空间，``member_id`` 指向用户账号。"""

    __tablename__ = "space_members"

    space_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("spaces.id", ondelete="CASCADE"), nullable=False,
    )
    member_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False,
    )
    role: Mapped[str] = mapped_column(
        String(20), nullable=False, default="viewer", server_default="viewer",
    )
    invited_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"),
    )

    __table_args__ = (
        _values_constraint("ck_space_members_role", "role", SPACE_ROLES),
        UniqueConstraint("space_id", "member_id", name="uq_space_members_space_member"),
        Index("ix_space_members_member_space", "member_id", "space_id"),
    )


__all__ = [
    "AGENT_ACTION_STATUSES",
    "AGENT_RUN_STATUSES",
    "AGENT_WRITE_POLICIES",
    "BLOCK_REF_TYPES",
    "CAPTURE_STATUSES",
    "Agent",
    "AgentAction",
    "AgentRun",
    "AgentTrigger",
    "AuditLog",
    "BlockRef",
    "Canvas",
    "Capture",
    "CollabDocument",
    "Comment",
    "CommentThread",
    "DailyNote",
    "Mention",
    "NoteAlias",
    "NoteBlock",
    "NoteProperty",
    "Notification",
    "QAScope",
    "ReviewItem",
    "SPACE_ROLES",
    "Space",
    "SpaceMember",
    "StaleFlag",
    "SuggestionFeedback",
    "TagSchema",
    "TagSynonym",
    "TaskIndex",
]
