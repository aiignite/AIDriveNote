"""智能笔记共享数据底座：建议、Agent、块引用、日常流程与协作。

Revision ID: 029_smart_note_foundations
Revises: 028_recording_asr_pipeline

只新增表，不修改现有笔记/路由。JSONB 默认值使用无类型转换的字面量，以便
PostgreSQL 与注册了 JSONB SQLite compiler 的测试库均可执行；CHECK 约束直接
写在 CREATE TABLE 中，避免 SQLite 不支持 ALTER TABLE ADD CONSTRAINT 的问题。
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "029_smart_note_foundations"
down_revision = "028_recording_asr_pipeline"
branch_labels = None
depends_on = None


def _id():
    return sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True)


def _user_id():
    return sa.Column(
        "user_id", postgresql.UUID(as_uuid=True),
        sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False,
    )


def _uuid_fk(column, table, *, ondelete="SET NULL", nullable=True):
    return sa.Column(
        column, postgresql.UUID(as_uuid=True),
        sa.ForeignKey(f"{table}.id", ondelete=ondelete), nullable=nullable,
    )


def _block_fk(column, *, nullable=True):
    return sa.Column(
        column, sa.String(128),
        sa.ForeignKey("note_blocks.block_id", ondelete="SET NULL"), nullable=nullable,
    )


def _json(column, *, default="'{}'", nullable=False):
    return sa.Column(
        column, postgresql.JSONB(), nullable=nullable,
        server_default=sa.text(default) if default is not None else None,
    )


def _timestamps(*, updated=True):
    columns = [
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    ]
    if updated:
        columns.append(sa.Column(
            "updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now(),
        ))
    return columns


def _soft_delete():
    return [
        sa.Column("is_deleted", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
    ]


def _index(name, table, *columns, unique=False):
    op.create_index(name, table, list(columns), unique=unique)


def upgrade() -> None:
    # 块表必须先于建议、捕获、评论等引用块 ID 的表。
    op.create_table(
        "note_blocks",
        _id(),
        _user_id(),
        sa.Column("block_id", sa.String(128), nullable=False),
        _uuid_fk("note_id", "note_notes", ondelete="CASCADE", nullable=False),
        _block_fk("parent_block_id"),
        sa.Column("type", sa.String(64), nullable=False, server_default="paragraph"),
        sa.Column("plain_text", sa.Text(), nullable=False, server_default=""),
        _json("content", default=None, nullable=True),
        sa.Column("position", sa.Float(), nullable=False, server_default="0"),
        *_timestamps(),
        *_soft_delete(),
        sa.UniqueConstraint("block_id", name="uq_note_blocks_block_id"),
        sa.CheckConstraint("block_id <> ''", name="ck_note_blocks_block_id_not_empty"),
    )
    _index("ix_note_blocks_user_id", "note_blocks", "user_id")
    _index("ix_note_blocks_note_position", "note_blocks", "note_id", "position")
    _index("ix_note_blocks_user_note_type", "note_blocks", "user_id", "note_id", "type")
    _index("ix_note_blocks_parent_block_id", "note_blocks", "parent_block_id")

    op.create_table(
        "suggestion_feedback",
        _id(),
        _user_id(),
        sa.Column("kind", sa.String(40), nullable=False),
        sa.Column("decision", sa.String(20), nullable=False, server_default="pending"),
        sa.Column("score", sa.Float(), nullable=True),
        _uuid_fk("source_note_id", "note_notes"),
        _block_fk("source_block_id"),
        sa.Column("target_type", sa.String(40), nullable=True),
        sa.Column("target_id", postgresql.UUID(as_uuid=True), nullable=True),
        _json("payload"),
        _json("context"),
        sa.Column("decided_at", sa.DateTime(timezone=True), nullable=True),
        *_timestamps(),
        *_soft_delete(),
        sa.CheckConstraint(
            "decision IN ('pending', 'accepted', 'ignored', 'dismissed')",
            name="ck_suggestion_feedback_decision",
        ),
    )
    _index("ix_suggestion_feedback_user_id", "suggestion_feedback", "user_id")
    _index("ix_suggestion_feedback_source_note_id", "suggestion_feedback", "source_note_id")
    _index(
        "ix_suggestion_feedback_user_kind_created", "suggestion_feedback",
        "user_id", "kind", "created_at",
    )
    _index("ix_suggestion_feedback_target", "suggestion_feedback", "target_type", "target_id")

    op.create_table(
        "block_refs",
        _id(),
        _user_id(),
        _uuid_fk("src_note_id", "note_notes", ondelete="CASCADE", nullable=False),
        _block_fk("src_block_id"),
        _uuid_fk("target_note_id", "note_notes"),
        # 目标块是逻辑引用，物理删块后保留 ID 以支持悬空引用渲染。
        sa.Column("target_block_id", sa.String(128), nullable=True),
        sa.Column("ref_type", sa.String(20), nullable=False),
        _json("meta"),
        *_timestamps(),
        *_soft_delete(),
        sa.CheckConstraint(
            "ref_type IN ('wiki', 'block_ref', 'embed', 'related', 'sources')",
            name="ck_block_refs_ref_type",
        ),
        sa.UniqueConstraint(
            "user_id", "src_note_id", "src_block_id", "target_note_id", "target_block_id", "ref_type",
            name="uq_block_refs_source_target_type",
        ),
    )
    _index("ix_block_refs_user_id", "block_refs", "user_id")
    _index("ix_block_refs_target", "block_refs", "target_note_id", "target_block_id", "ref_type")
    _index("ix_block_refs_source", "block_refs", "src_note_id", "src_block_id", "ref_type")

    op.create_table(
        "note_properties",
        _id(),
        _user_id(),
        _uuid_fk("note_id", "note_notes", ondelete="CASCADE", nullable=False),
        sa.Column("key", sa.String(100), nullable=False),
        _json("value", default=None, nullable=True),
        sa.Column("value_type", sa.String(30), nullable=False, server_default="text"),
        *_timestamps(),
        *_soft_delete(),
        sa.UniqueConstraint("user_id", "note_id", "key", name="uq_note_properties_note_key"),
    )
    _index("ix_note_properties_user_id", "note_properties", "user_id")
    _index("ix_note_properties_user_key_value", "note_properties", "user_id", "key")

    op.create_table(
        "tag_synonyms",
        _id(),
        _user_id(),
        sa.Column("synonym", sa.String(100), nullable=False),
        sa.Column("canonical", sa.String(100), nullable=False),
        *_timestamps(),
        *_soft_delete(),
        sa.UniqueConstraint("user_id", "synonym", name="uq_tag_synonyms_user_synonym"),
    )
    _index("ix_tag_synonyms_user_id", "tag_synonyms", "user_id")
    _index("ix_tag_synonyms_user_canonical", "tag_synonyms", "user_id", "canonical")

    op.create_table(
        "tag_schemas",
        _id(),
        _user_id(),
        sa.Column("tag_name", sa.String(100), nullable=False),
        _json("property_types"),
        *_timestamps(),
        *_soft_delete(),
        sa.UniqueConstraint("user_id", "tag_name", name="uq_tag_schemas_user_tag"),
    )
    op.create_table(
        "note_aliases",
        _id(),
        _user_id(),
        _uuid_fk("note_id", "note_notes", ondelete="CASCADE", nullable=False),
        sa.Column("alias", sa.String(200), nullable=False),
        sa.Column("is_enabled", sa.Boolean(), nullable=False, server_default=sa.true()),
        *_timestamps(),
        *_soft_delete(),
        sa.UniqueConstraint("user_id", "note_id", "alias", name="uq_note_aliases_note_alias"),
    )
    _index("ix_note_aliases_user_note", "note_aliases", "user_id", "note_id")
    _index("ix_tag_schemas_user_id", "tag_schemas", "user_id")
    _index("ix_note_aliases_user_id", "note_aliases", "user_id")

    op.create_table(
        "daily_notes",
        _id(),
        _user_id(),
        sa.Column("date", sa.Date(), nullable=False),
        sa.Column("period", sa.String(10), nullable=False, server_default="daily"),
        _uuid_fk("note_id", "note_notes", ondelete="CASCADE", nullable=False),
        _uuid_fk("template_id", "note_templates"),
        *_timestamps(),
        *_soft_delete(),
        sa.CheckConstraint("period IN ('daily', 'weekly', 'monthly')", name="ck_daily_notes_period"),
        sa.UniqueConstraint("user_id", "date", "period", name="uq_daily_notes_user_date_period"),
    )
    _index("ix_daily_notes_user_id", "daily_notes", "user_id")
    _index("ix_daily_notes_user_period_date", "daily_notes", "user_id", "period", "date")

    op.create_table(
        "captures",
        _id(),
        _user_id(),
        sa.Column("source", sa.String(50), nullable=False),
        sa.Column("raw_text", sa.Text(), nullable=False, server_default=""),
        sa.Column("url", sa.String(2048), nullable=True),
        _json("attachments", default="'[]'"),
        sa.Column("status", sa.String(20), nullable=False, server_default="inbox"),
        sa.Column("daily_date", sa.Date(), nullable=True),
        _uuid_fk("target_note_id", "note_notes"),
        _block_fk("target_block_id"),
        _json("ai_suggestion", default=None, nullable=True),
        sa.Column("filed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("dismissed_at", sa.DateTime(timezone=True), nullable=True),
        *_timestamps(),
        *_soft_delete(),
        sa.CheckConstraint(
            "status IN ('inbox', 'suggested', 'filed', 'dismissed')", name="ck_captures_status",
        ),
    )
    _index("ix_captures_user_id", "captures", "user_id")
    _index("ix_captures_user_status_created", "captures", "user_id", "status", "created_at")
    _index("ix_captures_user_daily_date", "captures", "user_id", "daily_date")
    _index("ix_captures_source", "captures", "source")

    op.create_table(
        "task_index",
        _id(),
        _user_id(),
        _uuid_fk("note_id", "note_notes", ondelete="CASCADE", nullable=False),
        _block_fk("block_id"),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column("done", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("due_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("position", sa.Integer(), nullable=False, server_default="0"),
        *_timestamps(),
        *_soft_delete(),
        sa.UniqueConstraint("user_id", "note_id", "block_id", name="uq_task_index_note_block"),
    )
    _index("ix_task_index_user_id", "task_index", "user_id")
    _index("ix_task_index_user_done_due", "task_index", "user_id", "done", "due_at")
    _index("ix_task_index_note_position", "task_index", "note_id", "position")

    op.create_table(
        "review_items",
        _id(),
        _user_id(),
        sa.Column("source_type", sa.String(40), nullable=False),
        sa.Column("source_id", postgresql.UUID(as_uuid=True), nullable=False),
        _uuid_fk("note_id", "note_notes", ondelete="CASCADE"),
        _block_fk("block_id"),
        sa.Column("kind", sa.String(30), nullable=False, server_default="note"),
        sa.Column("prompt", sa.Text(), nullable=True),
        sa.Column("answer", sa.Text(), nullable=True),
        sa.Column("status", sa.String(20), nullable=False, server_default="pending"),
        sa.Column("due_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("last_reviewed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("review_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("interval_days", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("ease_factor", sa.Float(), nullable=False, server_default="2.5"),
        _json("payload"),
        *_timestamps(),
        *_soft_delete(),
        sa.CheckConstraint(
            "status IN ('pending', 'completed', 'snoozed', 'dismissed')",
            name="ck_review_items_status",
        ),
        sa.CheckConstraint("review_count >= 0", name="ck_review_items_review_count_nonnegative"),
        sa.CheckConstraint("interval_days >= 0", name="ck_review_items_interval_nonnegative"),
        sa.UniqueConstraint(
            "user_id", "source_type", "source_id", "kind", name="uq_review_items_source_kind",
        ),
    )
    _index("ix_review_items_user_id", "review_items", "user_id")
    _index("ix_review_items_user_status_due", "review_items", "user_id", "status", "due_at")

    op.create_table(
        "qa_scopes",
        _id(),
        _user_id(),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        _json("note_ids", default="'[]'"),
        _json("folder_ids", default="'[]'"),
        _json("tag_ids", default="'[]'"),
        sa.Column("strict_mode", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("min_score", sa.Float(), nullable=False, server_default="0.2"),
        sa.Column("instructions", sa.Text(), nullable=True),
        sa.Column("is_default", sa.Boolean(), nullable=False, server_default=sa.false()),
        *_timestamps(),
        *_soft_delete(),
        sa.UniqueConstraint("user_id", "name", name="uq_qa_scopes_user_name"),
        sa.CheckConstraint("min_score >= 0 AND min_score <= 1", name="ck_qa_scopes_min_score_range"),
    )
    _index("ix_qa_scopes_user_id", "qa_scopes", "user_id")

    op.create_table(
        "agents",
        _id(),
        _user_id(),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("instructions", sa.Text(), nullable=False),
        sa.Column("model_id", sa.String(200), nullable=True),
        _json("skill_ids", default="'[]'"),
        _json("tool_allowlist", default="'[]'"),
        _uuid_fk("scope_id", "qa_scopes"),
        sa.Column("write_policy", sa.String(20), nullable=False, server_default="none"),
        _json("budget_json"),
        sa.Column("status", sa.String(20), nullable=False, server_default="active"),
        sa.Column("consecutive_failures", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("last_run_at", sa.DateTime(timezone=True), nullable=True),
        *_timestamps(),
        *_soft_delete(),
        sa.CheckConstraint(
            "write_policy IN ('none', 'reversible_auto', 'confirm_all')", name="ck_agents_write_policy",
        ),
        sa.CheckConstraint("status IN ('active', 'paused', 'disabled')", name="ck_agents_status"),
        sa.CheckConstraint("consecutive_failures >= 0", name="ck_agents_failures_nonnegative"),
        sa.UniqueConstraint("user_id", "name", name="uq_agents_user_name"),
    )
    _index("ix_agents_user_id", "agents", "user_id")
    _index("ix_agents_user_status", "agents", "user_id", "status")

    op.create_table(
        "agent_triggers",
        _id(),
        _user_id(),
        _uuid_fk("agent_id", "agents", ondelete="CASCADE", nullable=False),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("kind", sa.String(40), nullable=False),
        sa.Column("cron_expr", sa.String(128), nullable=True),
        sa.Column("tz", sa.String(64), nullable=False, server_default="UTC"),
        sa.Column("debounce_s", sa.Integer(), nullable=False, server_default="0"),
        _json("config"),
        sa.Column("is_enabled", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("next_run_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_run_at", sa.DateTime(timezone=True), nullable=True),
        *_timestamps(),
        *_soft_delete(),
        sa.CheckConstraint("debounce_s >= 0", name="ck_agent_triggers_debounce_nonnegative"),
        sa.CheckConstraint(
            "kind <> 'cron' OR (cron_expr IS NOT NULL AND cron_expr <> '')",
            name="ck_agent_triggers_cron_expression",
        ),
        sa.UniqueConstraint("agent_id", "name", name="uq_agent_triggers_agent_name"),
    )
    _index("ix_agent_triggers_user_id", "agent_triggers", "user_id")
    _index("ix_agent_triggers_enabled_next_run", "agent_triggers", "is_enabled", "next_run_at")

    op.create_table(
        "agent_runs",
        _id(),
        _user_id(),
        _uuid_fk("agent_id", "agents", ondelete="CASCADE", nullable=False),
        _uuid_fk("trigger_id", "agent_triggers"),
        sa.Column("status", sa.String(30), nullable=False, server_default="queued"),
        _json("input"),
        _json("output", default=None, nullable=True),
        sa.Column("error_message", sa.Text(), nullable=True),
        sa.Column("tokens", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("prompt_tokens", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("completion_tokens", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("cost", sa.Numeric(12, 6), nullable=False, server_default="0"),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
        *_timestamps(),
        sa.CheckConstraint(
            "status IN ('queued', 'running', 'awaiting_confirm', 'succeeded', 'failed', 'cancelled', 'reverted')",
            name="ck_agent_runs_status",
        ),
        sa.CheckConstraint("tokens >= 0", name="ck_agent_runs_tokens_nonnegative"),
        sa.CheckConstraint("cost >= 0", name="ck_agent_runs_cost_nonnegative"),
    )
    _index("ix_agent_runs_user_id", "agent_runs", "user_id")
    _index("ix_agent_runs_user_status_created", "agent_runs", "user_id", "status", "created_at")
    _index("ix_agent_runs_status_created", "agent_runs", "status", "created_at")
    _index("ix_agent_runs_agent_created", "agent_runs", "agent_id", "created_at")

    op.create_table(
        "agent_actions",
        _id(),
        _user_id(),
        _uuid_fk("run_id", "agent_runs", ondelete="SET NULL"),
        sa.Column("seq", sa.Integer(), nullable=False),
        sa.Column("tool", sa.String(100), nullable=False),
        _json("args"),
        _json("annotations"),
        sa.Column("status", sa.String(30), nullable=False, server_default="proposed"),
        _uuid_fk("note_id", "note_notes"),
        _block_fk("block_id"),
        _uuid_fk("note_revision_id", "note_revisions"),
        _json("result", default=None, nullable=True),
        sa.Column("error_message", sa.Text(), nullable=True),
        sa.Column("reverted_at", sa.DateTime(timezone=True), nullable=True),
        _uuid_fk("reverted_by", "users"),
        *_timestamps(),
        sa.CheckConstraint(
            "status IN ('proposed', 'awaiting_confirm', 'executed', 'rejected', 'failed', 'reverted')",
            name="ck_agent_actions_status",
        ),
        sa.CheckConstraint("seq >= 1", name="ck_agent_actions_seq_positive"),
        sa.UniqueConstraint("run_id", "seq", name="uq_agent_actions_run_seq"),
    )
    _index("ix_agent_actions_user_id", "agent_actions", "user_id")
    _index("ix_agent_actions_note_created", "agent_actions", "note_id", "created_at")

    op.create_table(
        "stale_flags",
        _id(),
        _user_id(),
        _uuid_fk("note_id", "note_notes", ondelete="CASCADE", nullable=False),
        _block_fk("block_id"),
        sa.Column("rule_key", sa.String(100), nullable=False),
        sa.Column("reason", sa.Text(), nullable=False),
        sa.Column("status", sa.String(20), nullable=False, server_default="active"),
        sa.Column("confidence", sa.Float(), nullable=True),
        sa.Column("review_due_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("suggested_action", sa.Text(), nullable=True),
        sa.Column("resolved_at", sa.DateTime(timezone=True), nullable=True),
        _uuid_fk("resolved_by", "users"),
        *_timestamps(),
        *_soft_delete(),
        sa.CheckConstraint("status IN ('active', 'dismissed', 'resolved')", name="ck_stale_flags_status"),
        sa.UniqueConstraint(
            "user_id", "note_id", "block_id", "rule_key", name="uq_stale_flags_note_block_rule",
        ),
    )
    _index("ix_stale_flags_user_id", "stale_flags", "user_id")
    _index("ix_stale_flags_user_status_due", "stale_flags", "user_id", "status", "review_due_at")

    op.create_table(
        "comment_threads",
        _id(),
        _user_id(),
        _uuid_fk("note_id", "note_notes", ondelete="CASCADE", nullable=False),
        _block_fk("block_id"),
        _uuid_fk("created_by", "users"),
        sa.Column("status", sa.String(20), nullable=False, server_default="open"),
        _json("anchor"),
        _uuid_fk("resolved_by", "users"),
        sa.Column("resolved_at", sa.DateTime(timezone=True), nullable=True),
        *_timestamps(),
        *_soft_delete(),
        sa.CheckConstraint("status IN ('open', 'resolved')", name="ck_comment_threads_status"),
    )
    _index("ix_comment_threads_user_id", "comment_threads", "user_id")
    _index("ix_comment_threads_note_status", "comment_threads", "note_id", "status", "updated_at")

    op.create_table(
        "comments",
        _id(),
        _user_id(),
        _uuid_fk("thread_id", "comment_threads", ondelete="CASCADE", nullable=False),
        _uuid_fk("author_id", "users"),
        sa.Column("body", sa.Text(), nullable=False),
        _uuid_fk("parent_comment_id", "comments"),
        sa.Column("edited_at", sa.DateTime(timezone=True), nullable=True),
        *_timestamps(),
        *_soft_delete(),
    )
    _index("ix_comments_user_id", "comments", "user_id")
    _index("ix_comments_thread_created", "comments", "thread_id", "created_at")
    _index("ix_comments_author_created", "comments", "author_id", "created_at")

    op.create_table(
        "mentions",
        _id(),
        _user_id(),
        _uuid_fk("actor_id", "users", ondelete="CASCADE", nullable=False),
        _uuid_fk("mentioned_user_id", "users", ondelete="CASCADE", nullable=False),
        _uuid_fk("note_id", "note_notes", ondelete="CASCADE", nullable=False),
        _uuid_fk("comment_id", "comments", ondelete="CASCADE"),
        _block_fk("block_id"),
        sa.Column("context_text", sa.Text(), nullable=True),
        sa.Column("read_at", sa.DateTime(timezone=True), nullable=True),
        *_timestamps(updated=False),
    )
    _index("ix_mentions_user_id", "mentions", "user_id")
    _index("ix_mentions_recipient_read_created", "mentions", "mentioned_user_id", "read_at", "created_at")
    _index("ix_mentions_note_recipient", "mentions", "note_id", "mentioned_user_id")

    op.create_table(
        "notifications",
        _id(),
        _user_id(),
        _uuid_fk("actor_id", "users"),
        sa.Column("kind", sa.String(50), nullable=False),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("body", sa.Text(), nullable=True),
        _json("payload"),
        _uuid_fk("note_id", "note_notes"),
        _uuid_fk("comment_id", "comments"),
        sa.Column("action_url", sa.String(1024), nullable=True),
        sa.Column("status", sa.String(20), nullable=False, server_default="unread"),
        sa.Column("read_at", sa.DateTime(timezone=True), nullable=True),
        *_timestamps(),
        *_soft_delete(),
        sa.CheckConstraint("status IN ('unread', 'read', 'archived')", name="ck_notifications_status"),
    )
    _index("ix_notifications_user_id", "notifications", "user_id")
    _index("ix_notifications_user_status_created", "notifications", "user_id", "status", "created_at")

    op.create_table(
        "audit_logs",
        _id(),
        _user_id(),
        _uuid_fk("actor_id", "users"),
        sa.Column("actor_type", sa.String(30), nullable=False, server_default="user"),
        _uuid_fk("agent_id", "agents"),
        _uuid_fk("run_id", "agent_runs"),
        _uuid_fk("action_id", "agent_actions"),
        _uuid_fk("note_id", "note_notes"),
        _block_fk("block_id"),
        sa.Column("action", sa.String(100), nullable=False),
        sa.Column("resource_type", sa.String(50), nullable=True),
        sa.Column("resource_id", postgresql.UUID(as_uuid=True), nullable=True),
        _json("before", default=None, nullable=True),
        _json("after", default=None, nullable=True),
        _json("annotations"),
        sa.Column("request_id", sa.String(100), nullable=True),
        sa.Column("ip_address", sa.String(64), nullable=True),
        sa.Column("user_agent", sa.String(512), nullable=True),
        *_timestamps(updated=False),
    )
    _index("ix_audit_logs_user_id", "audit_logs", "user_id")
    _index("ix_audit_logs_user_created", "audit_logs", "user_id", "created_at")
    _index("ix_audit_logs_note_created", "audit_logs", "note_id", "created_at")
    _index("ix_audit_logs_actor_created", "audit_logs", "actor_id", "created_at")
    _index("ix_audit_logs_request_id", "audit_logs", "request_id")

    op.create_table(
        "collab_documents",
        _id(),
        _user_id(),
        sa.Column(
            "note_id", postgresql.UUID(as_uuid=True),
            sa.ForeignKey("note_notes.id", ondelete="CASCADE"), nullable=False,
        ),
        sa.Column("yjs_state", sa.LargeBinary(), nullable=True),
        sa.Column("state_vector", sa.LargeBinary(), nullable=True),
        _json("snapshot", default=None, nullable=True),
        sa.Column("version", sa.BigInteger(), nullable=False, server_default="0"),
        sa.Column("collab_enabled", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("last_write_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_client_id", sa.String(128), nullable=True),
        *_timestamps(),
        *_soft_delete(),
        sa.UniqueConstraint("note_id", name="uq_collab_documents_note_id"),
        sa.CheckConstraint("version >= 0", name="ck_collab_documents_version_nonnegative"),
    )
    _index("ix_collab_documents_user_id", "collab_documents", "user_id")
    _index("ix_collab_documents_user_enabled", "collab_documents", "user_id", "collab_enabled")

    op.create_table(
        "note_canvases",
        _id(),
        _user_id(),
        sa.Column("canvas_id", sa.String(128), nullable=False),
        _json("document"),
        *_timestamps(),
        *_soft_delete(),
        sa.UniqueConstraint("user_id", "canvas_id", name="uq_note_canvases_user_canvas"),
        sa.CheckConstraint("canvas_id <> ''", name="ck_note_canvases_canvas_id_not_empty"),
    )
    _index("ix_note_canvases_user_id", "note_canvases", "user_id")


def downgrade() -> None:
    # drop_table 同时删除其索引/约束；顺序必须与外键依赖相反。
    for table in (
        "note_canvases",
        "collab_documents",
        "audit_logs",
        "notifications",
        "mentions",
        "comments",
        "comment_threads",
        "stale_flags",
        "agent_actions",
        "agent_runs",
        "agent_triggers",
        "agents",
        "qa_scopes",
        "review_items",
        "task_index",
        "captures",
        "daily_notes",
        "tag_synonyms",
        "tag_schemas",
        "note_aliases",
        "note_properties",
        "block_refs",
        "suggestion_feedback",
        "note_blocks",
    ):
        op.drop_table(table)
