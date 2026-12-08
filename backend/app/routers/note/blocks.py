"""块索引、块级反链、局部图谱与引用解析 API。"""
from __future__ import annotations

import json
import math
import re
from datetime import datetime, timezone
from typing import Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Path, Query, Response, status
from pydantic import BaseModel, field_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import get_current_user, require_write_scope
from app.database import get_db
from app.exceptions import BadRequestException, ForbiddenException, NotFoundException
from app.models.note.intelligence import Canvas, NoteBlock
from app.models.note.note import Note
from app.models.user import User
from app.services.note.block_index_service import BlockIndexService
from app.services.note.note_enhance_service import NoteLinkService, NoteShareService
from app.services.note.note_crypto import is_encrypted_content
from app.services.note.note_lock_service import NoteLockService
from app.services.note.note_service import NoteService

router = APIRouter(tags=["Note Blocks"])

_CANVAS_ID_PATTERN = re.compile(r"[A-Za-z0-9_.:-]{1,128}\Z")
_CANVAS_MAX_BYTES = 1024 * 1024
_CANVAS_MAX_NODES = 2000
_CANVAS_MAX_EDGES = 5000
_CANVAS_NODE_TYPES = {"text", "file", "link", "group"}
_CANVAS_SIDES = {"top", "right", "bottom", "left"}
_CANVAS_ENDS = {"none", "arrow"}
_CANVAS_COLOR_PATTERN = re.compile(r"(?:[1-6]|#[0-9A-Fa-f]{6})\Z")


class CanvasDocumentSummary(BaseModel):
    nodeCount: int
    edgeCount: int


class CanvasListItem(BaseModel):
    canvasId: str
    name: str | None
    document: CanvasDocumentSummary
    createdAt: datetime
    updatedAt: datetime


class CanvasOut(BaseModel):
    canvasId: str
    name: str | None
    document: dict[str, Any]
    createdAt: datetime
    updatedAt: datetime


class CanvasNameUpdate(BaseModel):
    name: str | None

    @field_validator("name")
    @classmethod
    def normalize_name(cls, value: str | None) -> str | None:
        if value is None:
            return None
        name = value.strip()
        if len(name) > 120:
            raise _canvas_error("Canvas 名称不能超过 120 个字符")
        return name or None


def _canvas_error(message: str) -> BadRequestException:
    return BadRequestException(message)


def _canvas_out(canvas: Canvas) -> CanvasOut:
    return CanvasOut(
        canvasId=canvas.canvas_id,
        name=canvas.name,
        document=canvas.document,
        createdAt=canvas.created_at,
        updatedAt=canvas.updated_at,
    )


def _canvas_list_item(canvas: Canvas) -> CanvasListItem:
    document = canvas.document or {}
    nodes = document.get("nodes")
    edges = document.get("edges")
    return CanvasListItem(
        canvasId=canvas.canvas_id,
        name=canvas.name,
        document=CanvasDocumentSummary(
            nodeCount=len(nodes) if isinstance(nodes, list) else 0,
            edgeCount=len(edges) if isinstance(edges, list) else 0,
        ),
        createdAt=canvas.created_at,
        updatedAt=canvas.updated_at,
    )


def _canvas_string(value: Any, field: str, context: str, *, required: bool = False) -> str | None:
    if value is None and not required:
        return None
    if not isinstance(value, str) or (required and not value.strip()):
        raise _canvas_error(f"{context}的 {field} 必须是{'非空' if required else ''}字符串")
    if len(value) > 4096:
        raise _canvas_error(f"{context}的 {field} 过长")
    return value


def _canvas_number(value: Any, field: str, context: str, *, positive: bool = False) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise _canvas_error(f"{context}的 {field} 必须是有限数字")
    if positive and value <= 0:
        raise _canvas_error(f"{context}的 {field} 必须大于 0")
    return value


def _canvas_choice(value: Any, field: str, context: str, allowed: set[str]) -> str | None:
    result = _canvas_string(value, field, context)
    if result is not None and result not in allowed:
        raise _canvas_error(f"{context}的 {field} 不在支持范围内")
    return result


def _canvas_color(value: Any, context: str) -> str | None:
    color = _canvas_string(value, "color", context)
    if color is not None and not _CANVAS_COLOR_PATTERN.fullmatch(color):
        raise _canvas_error(f"{context}的 color 必须是 1–6 或六位十六进制颜色")
    return color


def _validate_canvas_document(document: dict[str, Any]) -> dict[str, Any]:
    """校验并输出 JSON Canvas 1.0 标准字段，兼容客户端转换的 snake_case。"""
    try:
        payload_size = len(json.dumps(
            document, ensure_ascii=False, allow_nan=False, separators=(",", ":"),
        ).encode("utf-8"))
    except (TypeError, ValueError) as exc:
        raise _canvas_error("Canvas 包含无效 JSON 或非有限数值") from exc
    if payload_size > _CANVAS_MAX_BYTES:
        raise HTTPException(status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, detail="Canvas 文档超过 1 MiB")

    raw_nodes = document.get("nodes")
    raw_edges = document.get("edges")
    if not isinstance(raw_nodes, list) or not isinstance(raw_edges, list):
        raise _canvas_error("Canvas 必须包含 nodes 与 edges 数组")
    if len(raw_nodes) > _CANVAS_MAX_NODES or len(raw_edges) > _CANVAS_MAX_EDGES:
        raise _canvas_error(f"Canvas 最多支持 {_CANVAS_MAX_NODES} 个节点和 {_CANVAS_MAX_EDGES} 条连线")

    nodes: list[dict[str, Any]] = []
    node_ids: set[str] = set()
    for index, raw in enumerate(raw_nodes):
        context = f"节点 {index + 1}"
        if not isinstance(raw, dict):
            raise _canvas_error(f"{context}必须是对象")
        node_type = _canvas_string(raw.get("type"), "type", context, required=True)
        node_id = _canvas_string(raw.get("id"), "id", context, required=True)
        assert node_type is not None and node_id is not None
        if node_type not in _CANVAS_NODE_TYPES:
            raise _canvas_error(f"{context}使用不支持的 type：{node_type}")
        if len(node_id) > 128:
            raise _canvas_error(f"{context}的 id 过长")
        if node_id in node_ids:
            raise _canvas_error(f"节点 id 重复：{node_id}")
        node_ids.add(node_id)
        node: dict[str, Any] = {
            "id": node_id,
            "type": node_type,
            "x": _canvas_number(raw.get("x"), "x", context),
            "y": _canvas_number(raw.get("y"), "y", context),
            "width": _canvas_number(raw.get("width"), "width", context, positive=True),
            "height": _canvas_number(raw.get("height"), "height", context, positive=True),
        }
        color = _canvas_color(raw.get("color"), context)
        if color is not None:
            node["color"] = color
        if node_type == "text":
            text = raw.get("text")
            if not isinstance(text, str):
                raise _canvas_error(f"{context}的 text 必须是字符串")
            node["text"] = text
        elif node_type == "file":
            file_path = _canvas_string(raw.get("file"), "file", context, required=True)
            assert file_path is not None
            node["file"] = file_path
            subpath = _canvas_string(raw.get("subpath"), "subpath", context)
            if subpath is not None:
                node["subpath"] = subpath
        elif node_type == "link":
            url = _canvas_string(raw.get("url"), "url", context, required=True)
            assert url is not None
            node["url"] = url
            label = _canvas_string(raw.get("label"), "label", context)
            if label is not None:
                node["label"] = label
        else:
            label = _canvas_string(raw.get("label"), "label", context)
            if label is not None:
                node["label"] = label
        nodes.append(node)

    edges: list[dict[str, Any]] = []
    edge_ids: set[str] = set()
    for index, raw in enumerate(raw_edges):
        context = f"连线 {index + 1}"
        if not isinstance(raw, dict):
            raise _canvas_error(f"{context}必须是对象")
        edge_id = _canvas_string(raw.get("id"), "id", context, required=True)
        from_node = _canvas_string(raw.get("fromNode", raw.get("from_node")), "fromNode", context, required=True)
        to_node = _canvas_string(raw.get("toNode", raw.get("to_node")), "toNode", context, required=True)
        assert edge_id is not None and from_node is not None and to_node is not None
        if len(edge_id) > 128:
            raise _canvas_error(f"{context}的 id 过长")
        if edge_id in edge_ids:
            raise _canvas_error(f"连线 id 重复：{edge_id}")
        edge_ids.add(edge_id)
        if from_node not in node_ids or to_node not in node_ids:
            raise _canvas_error(f"连线 {edge_id} 引用了不存在的节点")
        edge: dict[str, Any] = {"id": edge_id, "fromNode": from_node, "toNode": to_node}
        for camel, snake, allowed in (
            ("fromSide", "from_side", _CANVAS_SIDES),
            ("toSide", "to_side", _CANVAS_SIDES),
            ("fromEnd", "from_end", _CANVAS_ENDS),
            ("toEnd", "to_end", _CANVAS_ENDS),
        ):
            choice = _canvas_choice(raw.get(camel, raw.get(snake)), camel, context, allowed)
            if choice is not None:
                edge[camel] = choice
        color = _canvas_color(raw.get("color"), context)
        if color is not None:
            edge["color"] = color
        label = _canvas_string(raw.get("label"), "label", context)
        if label is not None:
            edge["label"] = label
        edges.append(edge)
    return {"nodes": nodes, "edges": edges}


@router.get("/notes/graph")
async def get_global_note_graph(
    type: str | None = Query(default=None, max_length=40),
    tag: str | None = Query(default=None, max_length=50),
    min_degree: int = Query(default=0, ge=0, le=1000),
    hide_isolated: bool = Query(default=False),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    # 必须位于 /notes/{note_id} 之前；blocks router 也在 note router 之前注册。
    return await BlockIndexService.get_global_graph(
        db, user.id, node_type=type, tag=tag,
        min_degree=min_degree, hide_isolated=hide_isolated,
    )


@router.get("/canvases", response_model=list[CanvasListItem])
async def list_canvases(
    limit: int = Query(default=100, ge=1, le=200),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    canvases = (await db.execute(
        select(Canvas).where(
            Canvas.user_id == user.id,
            Canvas.is_deleted == False,  # noqa: E712
        ).order_by(Canvas.updated_at.desc(), Canvas.canvas_id.asc()).limit(limit)
    )).scalars().all()
    return [_canvas_list_item(canvas) for canvas in canvases]


@router.get("/canvases/{canvas_id}", response_model=CanvasOut)
async def get_canvas(
    canvas_id: str = Path(pattern=r"^[A-Za-z0-9_.:-]{1,128}$"),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    canvas = (await db.execute(
        select(Canvas).where(
            Canvas.user_id == user.id,
            Canvas.canvas_id == canvas_id,
            Canvas.is_deleted == False,  # noqa: E712
        )
    )).scalar_one_or_none()
    if canvas is None:
        raise NotFoundException("Canvas", canvas_id)
    return _canvas_out(canvas)


@router.patch("/canvases/{canvas_id}", response_model=CanvasOut)
async def patch_canvas(
    body: CanvasNameUpdate,
    canvas_id: str = Path(pattern=r"^[A-Za-z0-9_.:-]{1,128}$"),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    canvas = (await db.execute(
        select(Canvas).where(
            Canvas.user_id == user.id,
            Canvas.canvas_id == canvas_id,
            Canvas.is_deleted == False,  # noqa: E712
        )
    )).scalar_one_or_none()
    if canvas is None:
        raise NotFoundException("Canvas", canvas_id)
    canvas.name = body.name
    await db.commit()
    await db.refresh(canvas)
    return _canvas_out(canvas)


@router.delete("/canvases/{canvas_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_canvas(
    canvas_id: str = Path(pattern=r"^[A-Za-z0-9_.:-]{1,128}$"),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    canvas = (await db.execute(
        select(Canvas).where(Canvas.user_id == user.id, Canvas.canvas_id == canvas_id)
    )).scalar_one_or_none()
    # 删除按当前用户作用域处理：不存在或已删除都直接成功，避免暴露其他用户的画布。
    if canvas is not None and not canvas.is_deleted:
        canvas.is_deleted = True
        canvas.deleted_at = datetime.now(timezone.utc)
        await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.put("/canvases/{canvas_id}", response_model=CanvasOut)
async def put_canvas(
    document: dict[str, Any],
    canvas_id: str = Path(pattern=r"^[A-Za-z0-9_.:-]{1,128}$"),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    normalized = _validate_canvas_document(document)
    canvas = (await db.execute(
        select(Canvas).where(Canvas.user_id == user.id, Canvas.canvas_id == canvas_id)
    )).scalar_one_or_none()
    if canvas is None:
        canvas = Canvas(user_id=user.id, canvas_id=canvas_id, document=normalized)
        db.add(canvas)
    else:
        canvas.document = normalized
        canvas.is_deleted = False
        canvas.deleted_at = None
    await db.commit()
    await db.refresh(canvas)
    return _canvas_out(canvas)


class BlockOut(BaseModel):
    id: UUID
    blockId: str
    noteId: UUID
    parentBlockId: str | None = None
    type: str
    plainText: str
    position: float
    content: dict | None = None


class BlockResolveOut(BaseModel):
    blockId: str
    noteId: UUID | None = None
    title: str | None = None
    type: str | None = None
    plainText: str | None = None
    content: dict | None = None
    position: float | None = None
    dangling: bool
    reason: str | None = None


class ReindexOut(BaseModel):
    noteId: UUID
    blocks: int
    refs: int
    reindexed: bool = True


async def _assert_note_access(db: AsyncSession, note: Note, user: User) -> None:
    if note.created_by is None:
        raise ForbiddenException("Note")
    if note.created_by != user.id:
        if not await NoteShareService.user_can_access(db, note, user.id):
            raise ForbiddenException("Note")


async def _assert_note_edit(db: AsyncSession, note: Note, user: User) -> None:
    if note.created_by is None:
        raise ForbiddenException("Note")
    if note.created_by != user.id:
        if not await NoteShareService.user_can_edit(db, note, user.id):
            raise ForbiddenException("Note")


async def _assert_unlocked(db: AsyncSession, note: Note, operation: str) -> None:
    if note.is_encrypted or is_encrypted_content(note.content):
        raise ForbiddenException(f"加密笔记不支持{operation}")
    if await NoteLockService.resolve_lock(db, note):
        raise ForbiddenException(f"加密笔记不支持{operation}")


async def _readable_note(db: AsyncSession, note_id: UUID, user: User) -> Note:
    note = await NoteService.get_note(db, note_id)
    if not note:
        raise NotFoundException("Note")
    await _assert_note_access(db, note, user)
    await _assert_unlocked(db, note, "块索引查询")
    return note


@router.get("/notes/{note_id}/blocks", response_model=list[BlockOut])
async def list_note_blocks(
    note_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    await _readable_note(db, note_id, user)
    return await BlockIndexService.list_blocks(db, note_id)


@router.get("/notes/{note_id}/block-backlinks")
async def list_note_block_backlinks(
    note_id: UUID,
    block_id: str | None = Query(default=None, min_length=1, max_length=128),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    await _readable_note(db, note_id, user)
    return await BlockIndexService.get_backlinks(db, user.id, note_id, block_id)


@router.get("/notes/{note_id}/graph")
async def get_note_graph(
    note_id: UUID,
    depth: Literal[1, 2] = Query(default=1),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    await _readable_note(db, note_id, user)
    return await BlockIndexService.get_graph(db, user.id, note_id, depth)


@router.post("/blocks/{block_id}/resolve", response_model=BlockResolveOut)
async def resolve_block(
    block_id: str = Path(min_length=1, max_length=128),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    block = (
        await db.execute(select(NoteBlock).where(NoteBlock.block_id == block_id))
    ).scalar_one_or_none()
    if block is None:
        return BlockResolveOut(blockId=block_id, dangling=True, reason="not_found")

    note = await NoteService.get_note_any(db, block.note_id)
    if note is None:
        return BlockResolveOut(blockId=block_id, dangling=True, reason="note_deleted")
    # 先校验权限与加密状态，再返回删除/块内容，避免通过块 ID 探测他人笔记。
    await _assert_note_access(db, note, user)
    await _assert_unlocked(db, note, "块引用解析")
    if note.is_deleted:
        return BlockResolveOut(
            blockId=block_id, noteId=note.id, title=note.title,
            dangling=True, reason="note_deleted",
        )
    if block.is_deleted:
        return BlockResolveOut(
            blockId=block_id, noteId=note.id, title=note.title,
            dangling=True, reason="block_deleted",
        )

    return BlockResolveOut(
        blockId=block.block_id,
        noteId=note.id,
        title=note.title,
        type=block.type,
        plainText=block.plain_text,
        content=block.content,
        position=block.position,
        dangling=False,
    )


@router.post("/notes/{note_id}/blocks/reindex", response_model=ReindexOut)
async def reindex_note_blocks(
    note_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    note = await NoteService.get_note(db, note_id)
    if not note:
        raise NotFoundException("Note")
    await _assert_note_edit(db, note, user)
    if note.note_type not in ("rich_text", "markdown"):
        raise ForbiddenException("仅富文本或 Markdown 笔记支持重建块索引")
    await _assert_unlocked(db, note, "重建块索引")

    blocks, refs = await BlockIndexService.sync_note(db, note, note.created_by)
    # 同时修复存量 note_links；避免再次调用块同步形成重复写入。
    await NoteLinkService.sync_links(db, note, note.created_by, sync_blocks=False)
    return ReindexOut(noteId=note.id, blocks=blocks, refs=refs)
