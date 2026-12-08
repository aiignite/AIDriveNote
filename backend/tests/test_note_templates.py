"""Built-in note template seeding and creation tests."""
from __future__ import annotations

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.note.note import NoteTemplate
from app.models.user import User
from app.services.note.note_service import NoteTemplateService


@pytest.mark.asyncio
async def test_builtin_templates_are_visible_markdown_and_idempotent(db_session: AsyncSession) -> None:
    assert await NoteTemplateService.ensure_builtin_templates(db_session) == 4
    first_ids = {item.name: item.id for item in await NoteTemplateService.list_templates(db_session)}

    assert await NoteTemplateService.ensure_builtin_templates(db_session) == 0
    templates = await NoteTemplateService.list_templates(db_session)

    assert {item.name for item in templates} == {"会议纪要", "项目决策", "阅读笔记", "每周回顾"}
    assert {item.name: item.id for item in templates} == first_ids
    assert all(item.is_builtin and item.user_id is None and not item.is_deleted for item in templates)
    assert all(item.note_type == "markdown" for item in templates)

    content = {item.name: item.content["text"] for item in templates}
    for heading in ("## 结论", "## 行动项", "负责人", "期限"):
        assert heading in content["会议纪要"]
    for heading in ("## 背景", "## 选项", "## 决定", "## 后续"):
        assert heading in content["项目决策"]
    for heading in ("## 来源", "## 核心观点", "## 自己的思考", "## 行动"):
        assert heading in content["阅读笔记"]


@pytest.mark.asyncio
async def test_seed_never_overwrites_same_name_or_other_custom_templates(
    db_session: AsyncSession,
    test_user: User,
) -> None:
    same_name = NoteTemplate(
        name="会议纪要",
        note_type="markdown",
        content={"text": "# 我的会议格式"},
        user_id=test_user.id,
        created_by=test_user.id,
    )
    custom = NoteTemplate(
        name="我的周报",
        note_type="markdown",
        content={"text": "# 每周复盘"},
        user_id=test_user.id,
        created_by=test_user.id,
    )
    db_session.add_all([same_name, custom])
    await db_session.commit()
    await db_session.refresh(same_name)
    await db_session.refresh(custom)
    snapshots = {
        same_name.id: (same_name.content, same_name.user_id, same_name.is_builtin),
        custom.id: (custom.content, custom.user_id, custom.is_builtin),
    }

    assert await NoteTemplateService.ensure_builtin_templates(db_session) == 4
    await NoteTemplateService.ensure_builtin_templates(db_session)

    for template in (same_name, custom):
        await db_session.refresh(template)
        assert (template.content, template.user_id, template.is_builtin) == snapshots[template.id]
        assert not template.is_deleted

    builtin_names = set((await db_session.execute(
        select(NoteTemplate.name).where(NoteTemplate.is_builtin == True)  # noqa: E712
    )).scalars().all())
    assert builtin_names == {"会议纪要", "项目决策", "阅读笔记", "每周回顾"}


@pytest.mark.asyncio
async def test_seed_does_not_replace_an_existing_builtin(db_session: AsyncSession) -> None:
    existing = NoteTemplate(
        name="会议纪要",
        note_type="markdown",
        description="已调整过的内置模板",
        content={"text": "# 保留我的修改"},
        is_builtin=True,
        sort_order=99,
    )
    db_session.add(existing)
    await db_session.commit()
    await db_session.refresh(existing)

    assert await NoteTemplateService.ensure_builtin_templates(db_session) == 3
    await db_session.refresh(existing)

    assert existing.content == {"text": "# 保留我的修改"}
    assert existing.description == "已调整过的内置模板"
    assert existing.sort_order == 99


@pytest.mark.asyncio
async def test_create_note_from_seeded_template_reuses_markdown_content(
    db_session: AsyncSession,
    test_user: User,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        "app.services.ai.embedding_service.schedule_note_embedding",
        lambda _note_id: None,
    )
    await NoteTemplateService.ensure_builtin_templates(db_session)
    template = (await NoteTemplateService.list_templates(db_session, note_type="markdown"))[0]

    note = await NoteTemplateService.create_note_from_template(db_session, template.id, test_user.id)

    assert note is not None
    assert note.title == template.name
    assert note.note_type == "markdown"
    assert note.content == template.content
    assert note.created_by == test_user.id
