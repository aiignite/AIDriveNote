"""Scoped notebook CRUD, strict grounding, ownership, and diagram validation."""
from __future__ import annotations

import json
import uuid
from unittest.mock import AsyncMock, patch

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from app.database import get_db
from app.models.note.intelligence import QAScope
from app.models.note.note import Note, NoteFolder, NoteTag
from app.models.user import User
from app.services.ai.qa_scope_service import QAScopeService
from app.services.ai.rag_v2_service import RagV2Service


async def _user(db, email: str) -> User:
    user = User(email=email, password_hash="hash", name=email)
    db.add(user)
    await db.commit()
    await db.refresh(user)
    return user


async def _note(db, owner: User, title: str, *, folder_id=None) -> Note:
    note = Note(
        note_no=f"N-{uuid.uuid4().hex[:12]}", title=title, note_type="markdown",
        content={"text": title}, created_by=owner.id, folder_id=folder_id,
    )
    db.add(note)
    await db.commit()
    await db.refresh(note)
    return note


def _hit(note: Note, *, score: float = 0.03) -> dict:
    return {
        "id": str(uuid.uuid4()), "note_id": str(note.id), "chunk_index": 0,
        "heading_path": "要点", "content": f"{note.title}：范围证据",
        "meta": {}, "score": score, "title": note.title,
        "note_no": note.note_no, "note_type": note.note_type,
    }


@pytest_asyncio.fixture
async def qa_data(db_session):
    owner = await _user(db_session, "qa-owner@test.com")
    other = await _user(db_session, "qa-other@test.com")
    folder = NoteFolder(name="项目", user_id=owner.id)
    db_session.add(folder)
    await db_session.commit()
    await db_session.refresh(folder)
    tag = NoteTag(name="研究", user_id=owner.id)
    db_session.add(tag)
    await db_session.commit()
    await db_session.refresh(tag)
    note = await _note(db_session, owner, "范围内笔记", folder_id=folder.id)
    second = await _note(db_session, owner, "第二篇笔记")
    foreign_note = await _note(db_session, other, "他人的笔记")
    foreign_folder = NoteFolder(name="他人文件夹", user_id=other.id)
    foreign_tag = NoteTag(name="他人标签", user_id=other.id)
    db_session.add_all([foreign_folder, foreign_tag])
    await db_session.commit()
    await db_session.refresh(foreign_folder)
    await db_session.refresh(foreign_tag)
    scope = QAScope(
        user_id=owner.id, name="研究笔记本", description="测试",
        note_ids=[str(note.id)], folder_ids=[], tag_ids=[], min_score=0.015,
    )
    db_session.add(scope)
    await db_session.commit()
    await db_session.refresh(scope)
    return {
        "owner": owner, "other": other, "note": note, "second": second,
        "foreign_note": foreign_note, "folder": folder, "tag": tag,
        "foreign_folder": foreign_folder, "foreign_tag": foreign_tag, "scope": scope,
    }


@pytest_asyncio.fixture
async def qa_client(db_session, qa_data):
    from app.auth import get_current_user
    from app.main import app

    current = qa_data["owner"]
    qa_data["current"] = current

    async def override_db():
        yield db_session

    async def override_user():
        return qa_data["current"]

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = override_user
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test/api/v1",
    ) as client:
        yield client, current
    app.dependency_overrides.clear()


@pytest.mark.asyncio
async def test_qa_scope_crud_and_user_isolation(qa_client, qa_data):
    client, current = qa_client
    empty = await client.get("/ai/qa-scopes")
    assert empty.status_code == 200
    scope_id = qa_data["scope"].id

    listed = await client.get("/ai/qa-scopes")
    assert listed.status_code == 200
    assert [item["id"] for item in listed.json()] == [str(scope_id)]
    detail = await client.get(f"/ai/qa-scopes/{scope_id}")
    assert detail.status_code == 200
    assert detail.json()["scopeJson"]["note_ids"] == [str(qa_data["note"].id)]

    created = await client.post("/ai/qa-scopes", json={
        "name": "新笔记本", "scopeJson": {"tag_ids": [str(qa_data["tag"].id)]},
    })
    assert created.status_code == 201
    new_id = created.json()["id"]
    patched = await client.patch(f"/ai/qa-scopes/{new_id}", json={
        "name": "改名", "scope_json": {"folder_ids": [str(qa_data["folder"].id)]},
    })
    assert patched.status_code == 200
    assert patched.json()["name"] == "改名"
    assert patched.json()["scopeJson"] == {
        "note_ids": [], "folder_ids": [str(qa_data["folder"].id)], "tag_ids": [],
    }
    deleted = await client.delete(f"/ai/qa-scopes/{new_id}")
    assert deleted.status_code == 204
    assert (await client.get(f"/ai/qa-scopes/{new_id}")).status_code == 404

    qa_data["current"] = qa_data["other"]
    assert (await client.get(f"/ai/qa-scopes/{scope_id}")).status_code == 404
    assert (await client.patch(f"/ai/qa-scopes/{scope_id}", json={"name": "越权"})).status_code == 404
    assert (await client.delete(f"/ai/qa-scopes/{scope_id}")).status_code == 404
    assert (await client.post(f"/ai/qa-scopes/{scope_id}/ask", json={
        "question": "秘密", "strict": True,
    })).status_code == 404


@pytest.mark.asyncio
@pytest.mark.parametrize("selector", ["note_ids", "folder_ids", "tag_ids"])
async def test_create_scope_rejects_foreign_members(qa_client, qa_data, selector):
    client, _current = qa_client
    foreign_id = {
        "note_ids": qa_data["foreign_note"].id,
        "folder_ids": qa_data["foreign_folder"].id,
        "tag_ids": qa_data["foreign_tag"].id,
    }[selector]
    response = await client.post("/ai/qa-scopes", json={
        "name": "越权笔记本", "scope_json": {selector: [str(foreign_id)]},
    })
    assert response.status_code == 400


@pytest.mark.asyncio
async def test_empty_or_invalid_scope_is_rejected(qa_client):
    client, _current = qa_client
    assert (await client.post("/ai/qa-scopes", json={
        "name": "空范围", "scope_json": {},
    })).status_code == 400
    assert (await client.post("/ai/qa-scopes", json={
        "name": "无效范围", "scope_json": {"note_ids": ["not-a-uuid"]},
    })).status_code == 400


@pytest.mark.asyncio
async def test_folder_tag_and_note_scope_union(qa_data, db_session):
    # Link the tag to the folder note; the union must contain each note once.
    from app.models.note.note import NoteNoteTag

    db_session.add(NoteNoteTag(note_id=qa_data["note"].id, tag_id=qa_data["tag"].id))
    await db_session.commit()
    scope = QAScope(
        user_id=qa_data["owner"].id, name="复合范围",
        note_ids=[str(qa_data["second"].id)],
        folder_ids=[str(qa_data["folder"].id)],
        tag_ids=[str(qa_data["tag"].id)], min_score=0.015,
    )
    db_session.add(scope)
    await db_session.commit()
    await db_session.refresh(scope)
    ids = await QAScopeService.resolve_note_ids(db_session, qa_data["owner"].id, scope)
    assert set(ids) == {str(qa_data["note"].id), str(qa_data["second"].id)}
    assert str(qa_data["foreign_note"].id) not in ids


@pytest.mark.asyncio
async def test_strict_answer_uses_only_scoped_v2_and_citations(qa_client, qa_data, db_session):
    client, _current = qa_client
    search = AsyncMock(return_value=[_hit(qa_data["note"])])
    complete = AsyncMock(return_value="根据范围笔记，结论如下 [1]。")
    with patch.object(RagV2Service, "search_chunks", search), patch.object(
        QAScopeService, "_complete", complete,
    ), patch("app.services.ai.ai_service.AIService.prepare_chat", new_callable=AsyncMock) as general:
        response = await client.post(f"/ai/qa-scopes/{qa_data['scope'].id}/ask", json={
            "question": "范围结论是什么？", "strict": True,
        })
    assert response.status_code == 200
    body = response.json()
    assert body["answered"] is True
    assert body["reason"] is None
    assert body["citations"][0]["noteId"] == str(qa_data["note"].id)
    search.assert_awaited_once()
    assert search.await_args.kwargs["scope"] == {
        "type": "note", "id": str(qa_data["note"].id),
    }
    complete.assert_awaited_once()
    general.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("mode, reason_part", [
    ("empty", "未找到"),
    ("low", "阈值"),
    ("unavailable", "不可用"),
])
async def test_strict_no_hit_refuses_without_fallback(
    qa_client, qa_data, mode, reason_part,
):
    client, _current = qa_client
    rows = {
        "empty": [], "low": [_hit(qa_data["note"], score=0.001)], "unavailable": None,
    }[mode]
    complete = AsyncMock(return_value="不应回答")
    with patch.object(RagV2Service, "search_chunks", AsyncMock(return_value=rows)), patch.object(
        QAScopeService, "_complete", complete,
    ), patch.object(QAScopeService, "_general_answer", new_callable=AsyncMock) as general, patch(
        "app.services.ai.rag_service.RagService.build_context_with_citations", new_callable=AsyncMock,
    ) as v1, patch("app.services.ai.tool_executor.ToolExecutor.execute", new_callable=AsyncMock) as tools:
        response = await client.post(f"/ai/qa-scopes/{qa_data['scope'].id}/ask", json={
            "question": "范围外问题", "strict": True,
        })
    assert response.status_code == 200
    body = response.json()
    assert body["answered"] is False
    assert body["answer"] == ""
    assert body["citations"] == []
    assert reason_part in body["reason"]
    complete.assert_not_awaited()
    general.assert_not_awaited()
    v1.assert_not_awaited()
    tools.assert_not_awaited()


@pytest.mark.asyncio
async def test_retrieval_result_outside_whitelist_is_discarded(qa_client, qa_data):
    client, _current = qa_client
    with patch.object(RagV2Service, "search_chunks", AsyncMock(
        return_value=[_hit(qa_data["foreign_note"])],
    )), patch.object(QAScopeService, "_complete", new_callable=AsyncMock) as complete:
        response = await client.post(f"/ai/qa-scopes/{qa_data['scope'].id}/ask", json={
            "question": "能否读到他人笔记", "strict": True,
        })
    assert response.json()["answered"] is False
    assert response.json()["citations"] == []
    complete.assert_not_awaited()


@pytest.mark.asyncio
async def test_non_strict_miss_reuses_general_qa(qa_client, qa_data):
    client, _current = qa_client
    fallback = AsyncMock(return_value=("通用回答", [], "非严格兜底"))
    with patch.object(RagV2Service, "search_chunks", AsyncMock(return_value=[])), patch.object(
        QAScopeService, "_general_answer", fallback,
    ):
        response = await client.post(f"/ai/qa-scopes/{qa_data['scope'].id}/ask", json={
            "question": "通用问题", "strict": False,
        })
    assert response.status_code == 200
    assert response.json() == {
        "answer": "通用回答", "citations": [], "answered": True, "reason": "非严格兜底",
    }
    fallback.assert_awaited_once()


@pytest.mark.asyncio
async def test_diagram_returns_validated_mindmap(qa_client, qa_data):
    client, _current = qa_client
    tree = {"data": {"text": "主题"}, "children": [{"data": {"text": "结论"}, "children": []}]}
    complete = AsyncMock(return_value=f"```json\n{json.dumps(tree)}\n```")
    with patch.object(RagV2Service, "search_chunks", AsyncMock(
        return_value=[_hit(qa_data["note"])],
    )), patch.object(QAScopeService, "_complete", complete):
        response = await client.post(f"/ai/qa-scopes/{qa_data['scope'].id}/diagram", json={
            "diagramType": "mindmap",
        })
    assert response.status_code == 200
    body = response.json()
    assert body["answered"] is True
    assert body["diagramType"] == "mindmap"
    assert body["diagram"] == tree
    assert body["citations"][0]["noteId"] == str(qa_data["note"].id)


@pytest.mark.asyncio
async def test_diagram_returns_validated_flowchart(qa_client, qa_data):
    client, _current = qa_client
    xml = """<mxGraphModel><root>
      <mxCell id="a" value="开始" style="ellipse" vertex="1" parent="1">
        <mxGeometry x="0" y="0" width="80" height="40" as="geometry"/>
      </mxCell>
      <mxCell id="b" value="处理" style="rounded=1" vertex="1" parent="1">
        <mxGeometry x="120" y="0" width="100" height="40" as="geometry"/>
      </mxCell>
      <mxCell id="e" value="" style="edgeStyle=orthogonalEdgeStyle" edge="1"
              source="a" target="b" parent="1">
        <mxGeometry relative="1" as="geometry"/>
      </mxCell>
    </root></mxGraphModel>"""
    with patch.object(RagV2Service, "search_chunks", AsyncMock(
        return_value=[_hit(qa_data["note"])],
    )), patch.object(QAScopeService, "_complete", AsyncMock(return_value=xml)):
        response = await client.post(f"/ai/qa-scopes/{qa_data['scope'].id}/diagram", json={
            "type": "flowchart",
        })
    assert response.status_code == 200
    assert response.json()["diagramType"] == "flowchart"
    assert "<mxGraphModel>" in response.json()["diagram"]["xml"]


@pytest.mark.asyncio
async def test_diagram_rejects_invalid_model_output(qa_client, qa_data):
    client, _current = qa_client
    with patch.object(RagV2Service, "search_chunks", AsyncMock(
        return_value=[_hit(qa_data["note"])],
    )), patch.object(QAScopeService, "_complete", AsyncMock(
        return_value='{"data":{"text":"only root"},"children":[]}',
    )):
        response = await client.post(f"/ai/qa-scopes/{qa_data['scope'].id}/diagram", json={})
    assert response.status_code == 400
    assert "未通过校验" in response.json()["detail"]


@pytest.mark.asyncio
async def test_folder_scope_includes_descendants_but_not_foreign_children(qa_data, db_session):
    child_folder = NoteFolder(name="子项目", parent_id=qa_data["folder"].id, user_id=qa_data["owner"].id)
    foreign_child = NoteFolder(
        name="跨用户子项目", parent_id=qa_data["folder"].id, user_id=qa_data["other"].id,
    )
    db_session.add_all([child_folder, foreign_child])
    await db_session.commit()
    await db_session.refresh(child_folder)
    await db_session.refresh(foreign_child)
    child_note = await _note(db_session, qa_data["owner"], "子项目笔记", folder_id=child_folder.id)
    foreign_child_note = await _note(db_session, qa_data["other"], "跨用户笔记", folder_id=foreign_child.id)
    scope = QAScope(
        user_id=qa_data["owner"].id, name="递归文件夹",
        note_ids=[], folder_ids=[str(qa_data["folder"].id)], tag_ids=[], min_score=0.015,
    )
    db_session.add(scope)
    await db_session.commit()
    await db_session.refresh(scope)
    ids = await QAScopeService.resolve_note_ids(db_session, qa_data["owner"].id, scope)
    assert str(child_note.id) in ids
    assert str(foreign_child_note.id) not in ids


@pytest.mark.asyncio
async def test_ask_uses_saved_strict_mode_when_request_omits_it(qa_client, qa_data, db_session):
    client, _current = qa_client
    qa_data["scope"].strict_mode = False
    await db_session.commit()
    fallback = AsyncMock(return_value=("通用回答", [], "使用已保存的非严格模式"))
    with patch.object(RagV2Service, "search_chunks", AsyncMock(return_value=[])), patch.object(
        QAScopeService, "_general_answer", fallback,
    ):
        response = await client.post(f"/ai/qa-scopes/{qa_data['scope'].id}/ask", json={
            "question": "测试默认模式",
        })
    assert response.status_code == 200
    assert response.json()["answered"] is True
    fallback.assert_awaited_once()


@pytest.mark.asyncio
async def test_diagram_no_hit_refuses_without_llm(qa_client, qa_data):
    client, _current = qa_client
    with patch.object(RagV2Service, "search_chunks", AsyncMock(return_value=[])), patch.object(
        QAScopeService, "_complete", new_callable=AsyncMock,
    ) as complete:
        response = await client.post(f"/ai/qa-scopes/{qa_data['scope'].id}/diagram", json={})
    assert response.status_code == 200
    assert response.json()["answered"] is False
    assert response.json()["diagram"] is None
    complete.assert_not_awaited()
