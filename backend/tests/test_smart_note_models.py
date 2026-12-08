"""智能笔记共享数据底座的元数据、约束、状态与 SQLite 迁移测试。"""
from __future__ import annotations

import importlib.util
import uuid
from datetime import date
from pathlib import Path

import pytest
import pytest_asyncio
import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

import app.models as registered_models
from app.database import Base
from app.models.note import (
    Agent,
    AgentAction,
    AgentRun,
    AgentTrigger,
    AuditLog,
    BlockRef,
    Canvas,
    Capture,
    CollabDocument,
    Comment,
    CommentThread,
    DailyNote,
    Mention,
    Note,
    NoteAlias,
    NoteBlock,
    NoteProperty,
    Notification,
    QAScope,
    ReviewItem,
    StaleFlag,
    SuggestionFeedback,
    TagSchema,
    TagSynonym,
    TaskIndex,
)
from app.models.user import User

MODELS = (
    SuggestionFeedback,
    Agent,
    AgentTrigger,
    AgentRun,
    AgentAction,
    NoteBlock,
    BlockRef,
    NoteProperty,
    NoteAlias,
    TagSchema,
    TagSynonym,
    DailyNote,
    Capture,
    TaskIndex,
    ReviewItem,
    QAScope,
    StaleFlag,
    CommentThread,
    Comment,
    Mention,
    Notification,
    AuditLog,
    Canvas,
    CollabDocument,
)
TABLES = {model.__tablename__ for model in MODELS}
SOFT_DELETE_MODELS = (
    SuggestionFeedback,
    Agent,
    AgentTrigger,
    NoteBlock,
    BlockRef,
    NoteProperty,
    Canvas,
    NoteAlias,
    TagSchema,
    TagSynonym,
    DailyNote,
    Capture,
    TaskIndex,
    ReviewItem,
    QAScope,
    StaleFlag,
    CommentThread,
    Comment,
    Notification,
    CollabDocument,
)
IMMUTABLE_MODELS = (AgentRun, AgentAction, Mention, AuditLog)


def _migration_module():
    path = Path(__file__).parents[1] / "alembic" / "versions" / "029_smart_note_foundations.py"
    spec = importlib.util.spec_from_file_location("_migration_029_smart_note_foundations", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest_asyncio.fixture
async def note_env(db_session: AsyncSession, test_user: User):
    note = Note(
        note_no="NT-SMART-MODEL-001",
        title="智能笔记模型测试",
        note_type="markdown",
        content={"type": "doc", "content": []},
        created_by=test_user.id,
    )
    db_session.add(note)
    await db_session.commit()
    await db_session.refresh(note)
    return db_session, test_user, note


def test_all_models_are_registered_with_uuid_identity_and_user_isolation():
    assert len(MODELS) == 24
    assert TABLES <= set(Base.metadata.tables)
    for model in MODELS:
        assert getattr(registered_models, model.__name__) is model
        table = model.__table__
        assert isinstance(table.c.id.type, UUID), model.__name__
        assert table.c.id.primary_key
        assert "user_id" in table.c, model.__name__
        assert table.c.user_id.nullable is False
        assert any(fk.target_fullname == "users.id" for fk in table.c.user_id.foreign_keys)
        assert any(
            index.name == f"ix_{model.__tablename__}_user_id"
            for index in table.indexes
        ), model.__name__


def test_documented_columns_jsonb_and_relationships_exist():
    required = {
        SuggestionFeedback: {"kind", "decision", "score", "payload", "decided_at"},
        Agent: {
            "instructions", "skill_ids", "tool_allowlist", "scope_id", "write_policy", "budget_json",
        },
        AgentTrigger: {"kind", "cron_expr", "tz", "debounce_s"},
        AgentRun: {"status", "tokens", "started_at", "finished_at"},
        AgentAction: {
            "seq", "tool", "args", "annotations", "note_revision_id", "reverted_at",
        },
        NoteBlock: {"block_id", "note_id", "parent_block_id", "type", "plain_text", "position"},
        BlockRef: {
            "src_note_id", "src_block_id", "target_note_id", "target_block_id", "ref_type",
        },
        NoteProperty: {"note_id", "key", "value"},
        DailyNote: {"user_id", "date", "period", "note_id", "template_id"},
        Capture: {
            "source", "raw_text", "url", "attachments", "status", "daily_date",
            "target_note_id", "ai_suggestion",
        },
        TaskIndex: {"note_id", "block_id", "text", "done", "due_at"},
        CollabDocument: {"note_id", "yjs_state", "state_vector", "collab_enabled"},
    }
    for model, columns in required.items():
        assert columns <= set(model.__table__.c.keys()), model.__name__

    json_columns = {
        SuggestionFeedback: ("payload", "context"),
        Agent: ("skill_ids", "tool_allowlist", "budget_json"),
        AgentTrigger: ("config",),
        AgentRun: ("input", "output"),
        AgentAction: ("args", "annotations", "result"),
        BlockRef: ("meta",),
        Capture: ("attachments", "ai_suggestion"),
        QAScope: ("note_ids", "folder_ids", "tag_ids"),
        Notification: ("payload",),
        AuditLog: ("before", "after", "annotations"),
    }
    for model, columns in json_columns.items():
        for column in columns:
            assert isinstance(model.__table__.c[column].type, JSONB), (model.__name__, column)

    assert "加密笔记不参与评论" in CommentThread.__doc__
    assert "加密笔记不参与实时协作" in CollabDocument.__doc__
    # 目标块不做级联外键，物理删块后仍保留 ID，供“悬空引用”渲染。
    assert not BlockRef.__table__.c.target_block_id.foreign_keys
    assert AgentAction.__table__.c.run_id.nullable is True


def test_unique_constraints_indexes_and_soft_delete_conventions():
    unique_columns = {
        NoteBlock: {"block_id"},
        BlockRef: {
            "user_id", "src_note_id", "src_block_id", "target_note_id", "target_block_id", "ref_type",
        },
        NoteProperty: {"user_id", "note_id", "key"},
        TagSynonym: {"user_id", "synonym"},
        DailyNote: {"user_id", "date", "period"},
        Agent: {"user_id", "name"},
        AgentTrigger: {"agent_id", "name"},
        AgentAction: {"run_id", "seq"},
        QAScope: {"user_id", "name"},
        CollabDocument: {"note_id"},
    }
    for model, columns in unique_columns.items():
        assert any(set(constraint.columns.keys()) == columns for constraint in model.__table__.constraints
                   if isinstance(constraint, sa.UniqueConstraint)), model.__name__

    necessary_indexes = {
        Capture: {("user_id", "status", "created_at")},
        TaskIndex: {("user_id", "done", "due_at")},
        ReviewItem: {("user_id", "status", "due_at")},
        AgentRun: {("user_id", "status", "created_at"), ("status", "created_at")},
        BlockRef: {("target_note_id", "target_block_id", "ref_type")},
        Notification: {("user_id", "status", "created_at")},
    }
    for model, expected in necessary_indexes.items():
        actual = {tuple(column.name for column in index.columns) for index in model.__table__.indexes}
        assert expected <= actual, model.__name__

    for model in SOFT_DELETE_MODELS:
        assert {"is_deleted", "deleted_at"} <= set(model.__table__.c.keys()), model.__name__
        assert model.__table__.c.is_deleted.server_default is not None
    for model in IMMUTABLE_MODELS:
        assert "is_deleted" not in model.__table__.c, model.__name__


@pytest.mark.asyncio
async def test_state_constraints_and_defaults(note_env):
    db, user, note = note_env
    capture = Capture(user_id=user.id, source="quick", raw_text="待整理")
    db.add(capture)
    await db.commit()
    await db.refresh(capture)
    assert capture.status == "inbox"
    assert capture.attachments == []
    assert capture.is_deleted is False
    assert capture.created_at is not None

    for status in ("suggested", "filed", "dismissed"):
        capture.status = status
        await db.commit()
        await db.refresh(capture)
        assert capture.status == status

    with pytest.raises(IntegrityError):
        capture.status = "archived"
        await db.commit()
    await db.rollback()
    await db.refresh(user)

    agent = Agent(user_id=user.id, name="整理助手", instructions="只生成建议")
    db.add(agent)
    await db.commit()
    await db.refresh(agent)
    assert agent.write_policy == "none"
    assert agent.skill_ids == []
    assert agent.tool_allowlist == []
    assert agent.budget_json == {}
    for policy in ("reversible_auto", "confirm_all"):
        agent.write_policy = policy
        await db.commit()
        await db.refresh(agent)
        assert agent.write_policy == policy
    with pytest.raises(IntegrityError):
        agent.write_policy = "auto"
        await db.commit()
    await db.rollback()
    await db.refresh(user)
    await db.refresh(note)

    block = NoteBlock(
        user_id=user.id, note_id=note.id, block_id="smart-block-001", type="paragraph",
        plain_text="共享底座", content={"type": "paragraph"}, position=1,
    )
    db.add(block)
    await db.commit()
    await db.refresh(block)
    for ref_type in ("wiki", "block_ref", "embed", "related", "sources"):
        db.add(BlockRef(
            user_id=user.id, src_note_id=note.id, src_block_id=block.block_id,
            target_note_id=note.id, target_block_id=block.block_id, ref_type=ref_type,
        ))
    await db.commit()
    await db.execute(sa.delete(NoteBlock).where(NoteBlock.block_id == block.block_id))
    await db.commit()
    preserved_target = (await db.execute(
        sa.select(BlockRef.target_block_id).where(BlockRef.ref_type == "wiki")
    )).scalar_one()
    assert preserved_target == "smart-block-001"

    with pytest.raises(IntegrityError):
        db.add(BlockRef(user_id=user.id, src_note_id=note.id, ref_type="backlink"))
        await db.commit()
    await db.rollback()


@pytest.mark.asyncio
async def test_agent_action_chain_and_unique_constraints(note_env):
    db, user, note = note_env
    scope = QAScope(user_id=user.id, name="工作", strict_mode=True, note_ids=[str(note.id)])
    agent = Agent(user_id=user.id, name="Agent", instructions="执行", scope_id=None)
    db.add_all([scope, agent])
    await db.commit()
    agent.scope_id = scope.id
    trigger = AgentTrigger(
        user_id=user.id, agent_id=agent.id, name="每日", kind="cron", cron_expr="0 8 * * *",
        tz="Asia/Shanghai", debounce_s=30,
    )
    db.add(trigger)
    await db.commit()
    run = AgentRun(
        user_id=user.id, agent_id=agent.id, trigger_id=trigger.id,
        input={"source": "daily"}, tokens=12,
    )
    db.add(run)
    await db.commit()
    action = AgentAction(
        user_id=user.id, run_id=run.id, seq=1, tool="note.update", note_id=note.id,
        args={"title": "新标题"}, annotations={"readOnlyHint": False, "destructiveHint": False},
    )
    db.add(action)
    await db.commit()
    await db.refresh(run, attribute_names=["actions"])
    await db.refresh(action)
    assert run.actions == [action]
    assert action.seq == 1
    assert action.annotations["destructiveHint"] is False

    external_action = AgentAction(
        user_id=user.id, seq=1, tool="mcp.write", args={"title": "MCP 写入"},
        annotations={"openWorldHint": True},
    )
    db.add(external_action)
    await db.commit()
    await db.refresh(external_action)
    assert external_action.run_id is None

    with pytest.raises(IntegrityError):
        db.add(AgentAction(user_id=user.id, run_id=run.id, seq=1, tool="note.update"))
        await db.commit()
    await db.rollback()
    await db.refresh(agent)
    await db.refresh(user)

    with pytest.raises(IntegrityError):
        db.add(AgentTrigger(user_id=user.id, agent_id=agent.id, name="每日", kind="manual"))
        await db.commit()
    await db.rollback()
    await db.refresh(agent)
    await db.refresh(user)

    with pytest.raises(IntegrityError):
        db.add(AgentRun(user_id=user.id, agent_id=agent.id, status="unknown"))
        await db.commit()
    await db.rollback()


@pytest.mark.asyncio
async def test_daily_task_property_review_and_collab_round_trip(note_env):
    db, user, note = note_env
    block = NoteBlock(user_id=user.id, note_id=note.id, block_id="task-block", plain_text="- [ ] 测试")
    db.add(block)
    await db.commit()
    db.add_all([
        DailyNote(user_id=user.id, date=date(2026, 11, 27), note_id=note.id),
        NoteProperty(user_id=user.id, note_id=note.id, key="status", value="open"),
        TagSynonym(user_id=user.id, synonym="AI", canonical="人工智能"),
        TaskIndex(user_id=user.id, note_id=note.id, block_id=block.block_id, text="测试"),
        ReviewItem(user_id=user.id, source_type="note", source_id=note.id, note_id=note.id),
        CollabDocument(
            user_id=user.id, note_id=note.id, yjs_state=b"\x00yjs", state_vector=b"\x01state",
            snapshot={"type": "doc"}, collab_enabled=True,
        ),
    ])
    await db.commit()
    daily = (await db.execute(sa.select(DailyNote))).scalar_one()
    prop = (await db.execute(sa.select(NoteProperty))).scalar_one()
    synonym = (await db.execute(sa.select(TagSynonym))).scalar_one()
    task = (await db.execute(sa.select(TaskIndex))).scalar_one()
    review = (await db.execute(sa.select(ReviewItem))).scalar_one()
    collab = (await db.execute(sa.select(CollabDocument))).scalar_one()
    assert daily.period == "daily"
    assert prop.value == "open"
    assert synonym.canonical == "人工智能"
    assert task.done is False
    assert review.status == "pending"
    assert collab.yjs_state == b"\x00yjs"
    assert collab.version == 0

    with pytest.raises(IntegrityError):
        db.add(DailyNote(user_id=user.id, date=daily.date, note_id=note.id))
        await db.commit()
    await db.rollback()


@pytest.mark.asyncio
async def test_feedback_comments_mentions_notifications_audit_and_stale_round_trip(note_env):
    db, user, note = note_env
    thread = CommentThread(user_id=user.id, note_id=note.id, created_by=user.id)
    db.add(thread)
    await db.commit()
    comment = Comment(
        user_id=user.id, thread_id=thread.id, author_id=user.id, body="@我 请复核",
    )
    db.add(comment)
    await db.commit()
    db.add_all([
        SuggestionFeedback(
            user_id=user.id, kind="unlinked_mention", source_note_id=note.id,
            payload={"target_title": "共享底座"}, decision="accepted",
        ),
        StaleFlag(user_id=user.id, note_id=note.id, rule_key="decision_review", reason="超过复核期"),
        Mention(
            user_id=user.id, actor_id=user.id, mentioned_user_id=user.id,
            note_id=note.id, comment_id=comment.id, context_text="请复核",
        ),
        Notification(
            user_id=user.id, actor_id=user.id, kind="mention", title="你被提及了",
            note_id=note.id, comment_id=comment.id, payload={"thread_id": str(thread.id)},
        ),
        AuditLog(
            user_id=user.id, actor_id=user.id, action="comment.create", note_id=note.id,
            resource_type="comment", resource_id=comment.id, after={"body": comment.body},
            annotations={"destructiveHint": False},
        ),
    ])
    await db.commit()

    feedback = (await db.execute(sa.select(SuggestionFeedback))).scalar_one()
    stale = (await db.execute(sa.select(StaleFlag))).scalar_one()
    mention = (await db.execute(sa.select(Mention))).scalar_one()
    notification = (await db.execute(sa.select(Notification))).scalar_one()
    audit = (await db.execute(sa.select(AuditLog))).scalar_one()
    assert feedback.decision == "accepted"
    assert stale.status == "active"
    assert mention.comment_id == comment.id
    assert not hasattr(mention, "updated_at")
    assert notification.status == "unread"
    assert notification.payload["thread_id"] == str(thread.id)
    assert audit.resource_id == comment.id
    assert not hasattr(audit, "updated_at")
    assert audit.after == {"body": "@我 请复核"}


def test_migration_029_upgrade_and_downgrade_on_sqlite():
    migration = _migration_module()
    assert migration.revision == "029_smart_note_foundations"
    assert migration.down_revision == "028_recording_asr_pipeline"
    engine = sa.create_engine("sqlite:///:memory:")
    try:
        with engine.begin() as conn:
            # 029 只依赖既有父表；用最小 schema 隔离验证，不运行含 PG 语法的旧迁移。
            for table in ("users", "note_notes", "note_templates", "note_revisions"):
                conn.execute(sa.text(f"CREATE TABLE {table} (id TEXT PRIMARY KEY)"))
            context = MigrationContext.configure(conn)
            with Operations.context(context):
                migration.upgrade()

            inspector = sa.inspect(conn)
            parent_tables = {"users", "note_notes", "note_templates", "note_revisions"}
            assert set(inspector.get_table_names()) - parent_tables == TABLES
            for model in MODELS:
                table_name = model.__tablename__
                migrated_columns = {column["name"] for column in inspector.get_columns(table_name)}
                assert set(model.__table__.c.keys()) == migrated_columns, model.__name__
                model_checks = {
                    constraint.name for constraint in model.__table__.constraints
                    if isinstance(constraint, sa.CheckConstraint)
                }
                migrated_checks = {
                    constraint["name"] for constraint in inspector.get_check_constraints(table_name)
                }
                assert model_checks <= migrated_checks, model.__name__
                model_indexes = {index.name for index in model.__table__.indexes}
                migrated_indexes = {index["name"] for index in inspector.get_indexes(table_name)}
                assert model_indexes <= migrated_indexes, model.__name__
                model_unique = {
                    tuple(constraint.columns.keys()) for constraint in model.__table__.constraints
                    if isinstance(constraint, sa.UniqueConstraint)
                }
                migrated_unique = {
                    tuple(constraint["column_names"])
                    for constraint in inspector.get_unique_constraints(table_name)
                }
                assert model_unique <= migrated_unique, model.__name__

            user_id = uuid.uuid4().hex
            note_id = uuid.uuid4().hex
            conn.execute(sa.text("INSERT INTO users (id) VALUES (:id)"), {"id": user_id})
            conn.execute(sa.text("INSERT INTO note_notes (id) VALUES (:id)"), {"id": note_id})
            capture_id = uuid.uuid4().hex
            conn.execute(sa.text(
                "INSERT INTO captures (id, user_id, source, raw_text) VALUES (:id, :user_id, 'test', 'text')"
            ), {"id": capture_id, "user_id": user_id})
            row = conn.execute(sa.text(
                "SELECT status, attachments FROM captures WHERE id = :id"
            ), {"id": capture_id}).one()
            assert row.status == "inbox"
            assert row.attachments == "[]"

            with pytest.raises(IntegrityError):
                conn.execute(sa.text(
                    "INSERT INTO captures (id, user_id, source, status) "
                    "VALUES (:id, :user_id, 'test', 'archived')"
                ), {"id": uuid.uuid4().hex, "user_id": user_id})

            with Operations.context(context):
                migration.downgrade()
            assert not (TABLES & set(sa.inspect(conn).get_table_names()))
            assert {"users", "note_notes", "note_templates", "note_revisions"} <= set(
                sa.inspect(conn).get_table_names()
            )
    finally:
        engine.dispose()


def test_canvas_model_is_user_isolated_jsonb_and_soft_deleted():
    import app.models.note.intelligence as intelligence

    assert "Canvas" in intelligence.__all__
    table = Canvas.__table__
    assert table.c.id.primary_key
    assert isinstance(table.c.id.type, UUID)
    assert table.c.user_id.nullable is False
    assert any(fk.target_fullname == "users.id" for fk in table.c.user_id.foreign_keys)
    assert isinstance(table.c.document.type, JSONB)
    assert table.c.document.nullable is False
    assert {"created_at", "updated_at", "is_deleted", "deleted_at"} <= set(table.c.keys())
    assert any(
        set(constraint.columns.keys()) == {"user_id", "canvas_id"}
        for constraint in table.constraints if isinstance(constraint, sa.UniqueConstraint)
    )
    assert any(index.name == "ix_note_canvases_user_id" for index in table.indexes)


def test_canvas_migration_029_round_trip_unique_and_downgrade():
    migration = _migration_module()
    engine = sa.create_engine("sqlite:///:memory:")
    try:
        with engine.begin() as conn:
            conn.execute(sa.text("CREATE TABLE users (id TEXT PRIMARY KEY)"))
            for table in ("note_notes", "note_templates", "note_revisions"):
                conn.execute(sa.text(f"CREATE TABLE {table} (id TEXT PRIMARY KEY)"))
            context = MigrationContext.configure(conn)
            with Operations.context(context):
                migration.upgrade()
            columns = {column["name"] for column in sa.inspect(conn).get_columns("note_canvases")}
            assert columns == set(Canvas.__table__.c.keys())
            user_id = uuid.uuid4().hex
            conn.execute(sa.text("INSERT INTO users (id) VALUES (:id)"), {"id": user_id})
            values = {"id": uuid.uuid4().hex, "user_id": user_id, "canvas_id": "canvas-1"}
            conn.execute(sa.text(
                "INSERT INTO note_canvases (id, user_id, canvas_id, document) "
                "VALUES (:id, :user_id, :canvas_id, '{\"nodes\":[],\"edges\":[]}')"
            ), values)
            row = conn.execute(sa.text(
                "SELECT document, is_deleted FROM note_canvases WHERE canvas_id = 'canvas-1'"
            )).one()
            assert row.document == '{"nodes":[],"edges":[]}'
            assert row.is_deleted == 0
            with pytest.raises(IntegrityError):
                conn.execute(sa.text(
                    "INSERT INTO note_canvases (id, user_id, canvas_id, document) "
                    "VALUES (:id, :user_id, 'canvas-1', '{}')"
                ), {"id": uuid.uuid4().hex, "user_id": user_id})
            with Operations.context(context):
                migration.downgrade()
            assert "note_canvases" not in sa.inspect(conn).get_table_names()
    finally:
        engine.dispose()
