"""块索引、块级反链与局部图谱。

正文始终是事实来源：``sync_note`` 在笔记保存后增量更新块与引用索引。
富文本块优先沿用 BlockNote 的稳定 ``id``；复制粘贴造成的全局重复 ID 会重新生成，
并把新 ID 写回正文。Markdown 没有持久块 ID，使用内容哈希生成可重复重建的锚点。
"""
from __future__ import annotations

import hashlib
import re
import uuid
from copy import deepcopy
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.knowledge import KnowledgeCard
from app.models.note.intelligence import BlockRef, NoteBlock
from app.models.note.note import Note, NoteFolder, NoteLink, NoteNoteTag, NoteShare, NoteTag
from app.services.note.link_parser import WIKI_LINK_PATTERN
from app.services.note.note_crypto import is_encrypted_content
from app.services.note.rich_text_blocks import markdown_to_blocks

_BLOCK_ID_PATTERN = re.compile(r"[A-Za-z0-9_.:-]+\Z")
_BLOCK_REF_PATTERN = re.compile(r"(!?)\(\(([^()\]]+)\)\)")
_CONTENT_REF_TYPES = ("wiki", "block_ref", "embed")
_MAX_BLOCK_ID_LENGTH = 128
_MAX_GRAPH_NOTES = 200
_MAX_GRAPH_EDGES = 1000


@dataclass
class _BlockSpec:
    block_id: str
    parent_index: int | None
    block_type: str
    plain_text: str
    position: float
    content: dict[str, Any]


@dataclass
class _RefSpec:
    src_block_id: str
    target_note_id: uuid.UUID | None
    target_block_id: str | None
    ref_type: str
    target_text: str
    link_text: str


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _inline_text(value: Any) -> str:
    """递归提取 BlockNote inline content，包含 link 节点的内层文本。"""
    if not isinstance(value, list):
        return ""
    parts: list[str] = []
    for item in value:
        if not isinstance(item, dict):
            continue
        text = item.get("text")
        if isinstance(text, str):
            parts.append(text)
        nested = item.get("content")
        if isinstance(nested, list):
            parts.append(_inline_text(nested))
    return "".join(parts)


def _block_plain_text(block: dict[str, Any]) -> str:
    text = _inline_text(block.get("content"))
    if text:
        return text
    if block.get("type") == "image":
        props = block.get("props") if isinstance(block.get("props"), dict) else {}
        return str(props.get("caption") or props.get("name") or "")
    return ""


def _valid_block_id(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    value = value.strip()
    if not value or len(value) > _MAX_BLOCK_ID_LENGTH:
        return None
    if not _BLOCK_ID_PATTERN.fullmatch(value):
        return None
    return value


def _new_block_id() -> str:
    return f"blk_{uuid.uuid4().hex[:16]}"


def _markdown_block_id(
    block_type: str,
    plain_text: str,
    occurrence: int,
    namespace: str,
) -> str:
    # block_id 全局唯一；Markdown 锚点仍由内容决定，但加入笔记命名空间，
    # 避免两篇相同 Markdown 生成同一个 ID 后每次重建都随机漂移。
    digest = hashlib.sha1(
        f"{namespace}\0{block_type}\0{plain_text}\0{occurrence}".encode("utf-8")
    ).hexdigest()[:16]
    return f"blk_md_{digest}"


def _ref_db_key(ref: _RefSpec) -> tuple[str, uuid.UUID | None, str | None, str]:
    return (ref.src_block_id, ref.target_note_id, ref.target_block_id, ref.ref_type)


def _ref_raw_key(ref: _RefSpec) -> tuple[str, str, str]:
    return (ref.src_block_id, ref.ref_type, ref.target_text)


class BlockIndexService:
    """维护 ``note_blocks`` / ``block_refs``，并提供反链与局部图谱查询。"""

    @staticmethod
    async def _accessible_note_ids(
        db: AsyncSession,
        user_id: uuid.UUID,
        note_ids: list[uuid.UUID] | set[uuid.UUID] | None = None,
    ) -> set[uuid.UUID]:
        shared = select(NoteShare.note_id).where(NoteShare.shared_with_user_id == user_id)
        stmt = select(Note.id).where(
            Note.is_deleted == False,  # noqa: E712
            or_(Note.created_by == user_id, Note.id.in_(shared)),
        )
        if note_ids is not None:
            stmt = stmt.where(Note.id.in_(set(note_ids)))
        return set((await db.execute(stmt)).scalars().all())

    @staticmethod
    async def _visible_notes(
        db: AsyncSession,
        user_id: uuid.UUID,
        note_ids: list[uuid.UUID] | set[uuid.UUID] | None = None,
    ) -> dict[uuid.UUID, Note]:
        """返回当前用户可读、未删除且未受加密保护的笔记。"""
        accessible = await BlockIndexService._accessible_note_ids(db, user_id, note_ids)
        if not accessible:
            return {}
        result = await db.execute(select(Note).where(Note.id.in_(accessible)))
        notes = {note.id: note for note in result.scalars().all()}
        folder_ids = {note.folder_id for note in notes.values() if note.folder_id}
        if not folder_ids:
            return {
                note_id: note for note_id, note in notes.items()
                if not note.is_encrypted and not is_encrypted_content(note.content)
            }

        folder_rows: dict[uuid.UUID, tuple[uuid.UUID | None, bool, bool]] = {}
        pending = set(folder_ids)
        while pending:
            rows = (
                await db.execute(
                    select(NoteFolder.id, NoteFolder.parent_id, NoteFolder.is_encrypted, NoteFolder.is_deleted).where(
                        NoteFolder.id.in_(pending),
                    )
                )
            ).all()
            pending = set()
            for folder_id, parent_id, encrypted, deleted in rows:
                folder_rows[folder_id] = (parent_id, encrypted, deleted)
                if parent_id and parent_id not in folder_rows:
                    pending.add(parent_id)

        def _locked(note: Note) -> bool:
            if note.is_encrypted or is_encrypted_content(note.content):
                return True
            current = note.folder_id
            seen: set[uuid.UUID] = set()
            while current and current not in seen:
                row = folder_rows.get(current)
                # 文件夹链缺失/已删除时按不可见处理，避免绕过加密祖先。
                if row is None or row[1] or row[2]:
                    return True
                seen.add(current)
                current = row[0]
            return False

        return {note_id: note for note_id, note in notes.items() if not _locked(note)}

    @staticmethod
    def _extract_ref_specs(block: _BlockSpec) -> list[tuple[str, str, str]]:
        """返回 ``(ref_type, target_text, link_text)``；block_ref 的 target_text 是块 ID。"""
        found: list[tuple[str, str, str]] = []
        for match in WIKI_LINK_PATTERN.finditer(block.plain_text):
            link_text = match.group(1).strip()
            if link_text:
                found.append(("wiki", link_text, link_text))
        for match in _BLOCK_REF_PATTERN.finditer(block.plain_text):
            target = match.group(2).strip()
            if target:
                found.append(("embed" if match.group(1) else "block_ref", target, target))
        return found

    @staticmethod
    async def _resolve_ref_targets(
        db: AsyncSession,
        user_id: uuid.UUID,
        refs: list[tuple[str, str, str, str]],
        existing_refs: list[BlockRef],
    ) -> list[_RefSpec]:
        """把正文中的标题/块 ID 解析为可访问的目标；无法解析时保留悬空引用。"""
        wiki_texts = {target for ref_type, target, _text, _src in refs if ref_type == "wiki"}
        block_ids = {target for ref_type, target, _text, _src in refs if ref_type != "wiki"}

        wiki_targets: dict[str, uuid.UUID] = {}
        if wiki_texts:
            rows = (
                await db.execute(
                    select(Note.id, Note.title, Note.note_no, Note.created_by).where(
                        Note.is_deleted == False,  # noqa: E712
                        or_(Note.title.in_(wiki_texts), Note.note_no.in_(wiki_texts)),
                    )
                )
            ).all()
            visible = await BlockIndexService._visible_notes(
                db, user_id, [row[0] for row in rows],
            )
            candidates = sorted(
                (row for row in rows if row[0] in visible),
                key=lambda row: (row[3] != user_id, row[2] or ""),
            )
            for note_id, title, note_no, _owner_id in candidates:
                if title in wiki_texts:
                    wiki_targets.setdefault(title, note_id)
                if note_no in wiki_texts:
                    wiki_targets[note_no] = note_id

        block_targets: dict[str, uuid.UUID] = {}
        if block_ids:
            rows = (
                await db.execute(
                    select(NoteBlock.block_id, NoteBlock.note_id).where(
                        NoteBlock.block_id.in_(block_ids),
                        NoteBlock.is_deleted == False,  # noqa: E712
                    )
                )
            ).all()
            visible = await BlockIndexService._visible_notes(
                db, user_id, [row[1] for row in rows],
            )
            for block_id, note_id in rows:
                if note_id in visible:
                    block_targets[block_id] = note_id

        # 目标随后被软删除时，沿用同一来源块中已有引用的目标 ID，而不是把
        # target_block_id 清空；查询层仍会过滤删除/加密/越权目标。
        previous_by_raw: dict[tuple[str, str, str], BlockRef] = {}
        for ref in sorted(existing_refs, key=lambda item: item.is_deleted):
            meta = ref.meta or {}
            target_text = str(
                meta.get("target_text") or meta.get("link_text") or ref.target_block_id or ""
            )
            if target_text:
                previous_by_raw.setdefault(
                    (str(ref.src_block_id or ""), ref.ref_type, target_text), ref,
                )

        resolved: list[_RefSpec] = []
        seen_resolved: set[tuple[str, uuid.UUID | None, str | None, str]] = set()
        seen_unresolved: set[tuple[str, uuid.UUID | None, str | None, str, str]] = set()
        for ref_type, target, link_text, src_block_id in refs:
            previous = previous_by_raw.get((src_block_id, ref_type, target))
            if ref_type == "wiki":
                target_note_id = wiki_targets.get(target)
                target_block_id = None
                if target_note_id is None and previous is not None:
                    target_note_id = previous.target_note_id
            else:
                target_note_id = block_targets.get(target)
                target_block_id = target if target_note_id is not None else None
                if target_note_id is None and previous is not None:
                    target_note_id = previous.target_note_id
                    target_block_id = previous.target_block_id

            spec = _RefSpec(
                src_block_id, target_note_id, target_block_id,
                ref_type, target, link_text,
            )
            db_key = _ref_db_key(spec)
            if target_note_id is None:
                key = (*db_key, target)
                if key in seen_unresolved:
                    continue
                seen_unresolved.add(key)
            else:
                # 数据库唯一键不包含 meta；同一来源块中解析到同一目标的别名合并。
                if db_key in seen_resolved:
                    continue
                seen_resolved.add(db_key)
            resolved.append(spec)
        return resolved

    @staticmethod
    async def sync_note(
        db: AsyncSession,
        source: Note,
        user_id: uuid.UUID,
    ) -> tuple[int, int]:
        """增量同步一篇 rich_text / markdown 笔记；不提交事务。"""
        if source.is_encrypted or is_encrypted_content(source.content):
            return (0, 0)

        existing_result = await db.execute(
            select(NoteBlock).where(NoteBlock.note_id == source.id)
        )
        existing_blocks = {block.block_id: block for block in existing_result.scalars().all()}
        specs: list[_BlockSpec] = []

        if source.note_type == "rich_text":
            if isinstance(source.content, list):
                content = {"blocks": deepcopy(source.content)}
            else:
                content = deepcopy(source.content) if isinstance(source.content, dict) else {}
            raw_blocks = content.get("blocks")
            if not isinstance(raw_blocks, list):
                raw_blocks = []

            def _walk(blocks: list[Any], parent_index: int | None) -> None:
                for index, raw in enumerate(blocks):
                    if not isinstance(raw, dict):
                        raw = {
                            "type": "paragraph",
                            "content": [{"type": "text", "text": str(raw), "styles": {}}],
                        }
                        blocks[index] = raw
                    block = deepcopy(raw)
                    props = block.get("props") if isinstance(block.get("props"), dict) else {}
                    candidate = _valid_block_id(block.get("id")) or _valid_block_id(props.get("blockId"))
                    block_type = str(block.get("type") or "paragraph")
                    plain_text = _block_plain_text(block)
                    specs.append(_BlockSpec(
                        block_id=candidate or _new_block_id(),
                        parent_index=parent_index,
                        block_type=block_type,
                        plain_text=plain_text,
                        position=float(len(specs)),
                        content=block,
                    ))
                    children = block.get("children")
                    if isinstance(children, list):
                        _walk(children, len(specs) - 1)

            # 先给缺 ID 的块分配随机稳定锚点，再在全局唯一性校验后统一回写。
            _walk(raw_blocks, None)

        elif source.note_type == "markdown":
            text = source.content.get("text", "") if isinstance(source.content, dict) else ""
            for raw in markdown_to_blocks(str(text or "")):
                block = deepcopy(raw)
                block_type = str(block.get("type") or "paragraph")
                plain_text = _block_plain_text(block)
                occurrence = sum(1 for item in specs if item.block_type == block_type and item.plain_text == plain_text)
                block_id = _markdown_block_id(
                    block_type, plain_text, occurrence, str(source.id),
                )
                block["id"] = block_id
                specs.append(_BlockSpec(
                    block_id=block_id,
                    parent_index=None,
                    block_type=block_type,
                    plain_text=plain_text,
                    position=float(len(specs)),
                    content=block,
                ))
        else:
            content = deepcopy(source.content) if isinstance(source.content, dict) else {}

        candidate_ids = {spec.block_id for spec in specs}
        global_rows = (
            await db.execute(
                select(NoteBlock.block_id).where(NoteBlock.block_id.in_(candidate_ids))
            )
        ).scalars().all() if candidate_ids else []
        globally_used = set(global_rows)
        seen_ids: set[str] = set()
        blocks_by_id: dict[str, NoteBlock] = {}

        for spec in specs:
            block_id = spec.block_id
            if block_id in seen_ids or (
                block_id in globally_used and block_id not in existing_blocks
            ):
                block_id = _new_block_id()
                while block_id in seen_ids or block_id in globally_used or block_id in existing_blocks:
                    block_id = _new_block_id()
            seen_ids.add(block_id)
            globally_used.add(block_id)
            spec.block_id = block_id
            spec.content["id"] = block_id
            props = spec.content.get("props")
            spec.content["props"] = {
                **(props if isinstance(props, dict) else {}),
                "blockId": block_id,
            }

            block = existing_blocks.get(block_id)
            if block is None:
                block = NoteBlock(
                    user_id=user_id,
                    note_id=source.id,
                    block_id=block_id,
                    is_deleted=False,
                    deleted_at=None,
                )
                db.add(block)
            block.user_id = user_id
            block.note_id = source.id
            block.parent_block_id = None  # 第二次 flush 时回填，避免自引用 FK 插入顺序问题
            block.type = spec.block_type
            block.plain_text = spec.plain_text
            block.content = deepcopy(spec.content)
            block.position = spec.position
            block.is_deleted = False
            block.deleted_at = None
            blocks_by_id[block_id] = block

        await db.flush()
        for index, spec in enumerate(specs):
            parent_id = specs[spec.parent_index].block_id if spec.parent_index is not None else None
            blocks_by_id[spec.block_id].parent_block_id = parent_id
        await db.flush()

        now = _utcnow()
        for block_id, block in existing_blocks.items():
            if block_id not in seen_ids and not block.is_deleted:
                block.is_deleted = True
                block.deleted_at = now

        if source.note_type == "rich_text":
            # 将服务端修正后的稳定 ID 写回正文，后续编辑与重建才能沿用。
            normalized = deepcopy(content)
            normalized_blocks = normalized.get("blocks") if isinstance(normalized.get("blocks"), list) else []
            spec_iter = iter(specs)

            def _assign(nodes: list[Any]) -> None:
                for index, node in enumerate(nodes):
                    spec = next(spec_iter, None)
                    if spec is None:
                        break
                    if not isinstance(node, dict):
                        node = deepcopy(spec.content)
                        nodes[index] = node
                    node["id"] = spec.block_id
                    props = node.get("props")
                    node["props"] = {
                        **(props if isinstance(props, dict) else {}),
                        "blockId": spec.block_id,
                    }
                    children = node.get("children")
                    if isinstance(children, list):
                        _assign(children)

            _assign(normalized_blocks)
            if normalized != source.content:
                source.content = normalized

        raw_refs: list[tuple[str, str, str, str]] = []
        for spec in specs:
            for ref_type, target, link_text in BlockIndexService._extract_ref_specs(spec):
                raw_refs.append((ref_type, target, link_text, spec.block_id))
        existing_ref_rows = list((await db.execute(
            select(BlockRef).where(
                BlockRef.user_id == user_id,
                BlockRef.src_note_id == source.id,
                BlockRef.ref_type.in_(_CONTENT_REF_TYPES),
            )
        )).scalars().all())
        resolved_refs = await BlockIndexService._resolve_ref_targets(
            db, user_id, raw_refs, existing_ref_rows,
        )

        rows_by_db: dict[tuple[str, uuid.UUID | None, str | None, str], list[BlockRef]] = {}
        rows_by_raw: dict[tuple[str, str, str], list[BlockRef]] = {}
        for ref in existing_ref_rows:
            meta = ref.meta or {}
            target_text = str(
                meta.get("target_text") or meta.get("link_text") or ref.target_block_id or ""
            )
            row_spec = _RefSpec(
                str(ref.src_block_id or ""), ref.target_note_id,
                ref.target_block_id, ref.ref_type, target_text, target_text,
            )
            rows_by_db.setdefault(_ref_db_key(row_spec), []).append(ref)
            if target_text:
                rows_by_raw.setdefault(_ref_raw_key(row_spec), []).append(ref)

        used_ids: set[uuid.UUID] = set()
        for spec in resolved_refs:
            # 唯一约束不包含 is_deleted：优先恢复同数据库键的软删行，再复用
            # 同一原始目标的行，最后才新建，避免恢复引用时撞唯一约束。
            exact_rows = sorted(rows_by_db.get(_ref_db_key(spec), []), key=lambda item: item.is_deleted)
            raw_rows = sorted(rows_by_raw.get(_ref_raw_key(spec), []), key=lambda item: item.is_deleted)
            # 未解析目标的数据库键包含 NULL，不能唯一定位业务行，优先按原始目标复用。
            candidates = [*raw_rows, *exact_rows] if spec.target_note_id is None else [*exact_rows, *raw_rows]
            ref = next(
                (item for item in candidates if item.id not in used_ids),
                None,
            )
            if ref is None:
                ref = BlockRef(
                    user_id=user_id,
                    src_note_id=source.id,
                    is_deleted=False,
                    deleted_at=None,
                )
                db.add(ref)
            if ref.id is not None:
                used_ids.add(ref.id)
            ref.src_block_id = spec.src_block_id
            ref.target_note_id = spec.target_note_id
            ref.target_block_id = spec.target_block_id
            ref.ref_type = spec.ref_type
            ref.meta = {
                **(ref.meta or {}),
                "target_text": spec.target_text,
                "link_text": spec.link_text,
            }
            ref.is_deleted = False
            ref.deleted_at = None

        for ref in existing_ref_rows:
            if ref.id not in used_ids and not ref.is_deleted:
                ref.is_deleted = True
                ref.deleted_at = now
        await db.flush()
        return len(specs), len(resolved_refs)

    @staticmethod
    async def list_blocks(db: AsyncSession, note_id: uuid.UUID) -> list[dict[str, Any]]:
        result = await db.execute(
            select(NoteBlock).where(
                NoteBlock.note_id == note_id,
                NoteBlock.is_deleted == False,  # noqa: E712
            ).order_by(NoteBlock.position, NoteBlock.block_id)
        )
        return [
            {
                "id": str(block.id),
                "blockId": block.block_id,
                "noteId": str(block.note_id),
                "parentBlockId": block.parent_block_id,
                "type": block.type,
                "plainText": block.plain_text,
                "position": block.position,
                "content": block.content,
            }
            for block in result.scalars().all()
        ]

    @staticmethod
    async def get_backlinks(
        db: AsyncSession,
        user_id: uuid.UUID,
        note_id: uuid.UUID,
        block_id: str | None = None,
    ) -> list[dict[str, Any]]:
        stmt = select(BlockRef).where(
            BlockRef.target_note_id == note_id,
            BlockRef.is_deleted == False,  # noqa: E712
        )
        if block_id is not None:
            stmt = stmt.where(
                BlockRef.target_block_id == block_id,
                BlockRef.ref_type.in_(("block_ref", "embed")),
            )
        refs = list((await db.execute(stmt)).scalars().all())

        # 未 reindex 的存量笔记仍通过 note_links 提供兼容反链。
        legacy_rows = [] if block_id is not None else list((await db.execute(
            select(NoteLink, Note).join(Note, Note.id == NoteLink.source_id).where(
                NoteLink.target_id == note_id,
            )
        )).all())
        source_ids = {ref.src_note_id for ref in refs}
        source_ids.update(link.source_id for link, _note in legacy_rows)
        source_notes = await BlockIndexService._visible_notes(db, user_id, source_ids)
        refs = [ref for ref in refs if ref.src_note_id in source_notes]

        source_block_ids = {ref.src_block_id for ref in refs if ref.src_block_id}
        source_blocks: dict[str, NoteBlock] = {}
        if source_block_ids:
            rows = (
                await db.execute(
                    select(NoteBlock).where(
                        NoteBlock.block_id.in_(source_block_ids),
                        NoteBlock.is_deleted == False,  # noqa: E712
                    )
                )
            ).scalars().all()
            source_blocks = {block.block_id: block for block in rows}

        target_rows = (
            await db.execute(
                select(NoteBlock).where(
                    NoteBlock.note_id == note_id,
                    NoteBlock.is_deleted == False,  # noqa: E712
                )
            )
        ).scalars().all()
        target_blocks = {block.block_id: block for block in target_rows}

        items: list[dict[str, Any]] = []
        seen: set[tuple[uuid.UUID, str | None, str | None, str, str | None]] = set()
        wiki_sources: set[uuid.UUID] = set()
        for ref in refs:
            note = source_notes[ref.src_note_id]
            source_block = source_blocks.get(ref.src_block_id or "")
            dangling = ref.ref_type in ("block_ref", "embed") and (
                ref.target_block_id is None or ref.target_block_id not in target_blocks
            )
            link_text = (ref.meta or {}).get("link_text")
            key = (
                ref.src_note_id, ref.src_block_id, ref.target_block_id,
                ref.ref_type, link_text,
            )
            if key in seen:
                continue
            seen.add(key)
            if ref.ref_type == "wiki":
                wiki_sources.add(ref.src_note_id)
            items.append({
                "id": str(ref.id),
                "sourceId": str(note.id),
                "sourceTitle": note.title,
                "sourceNoteNo": note.note_no,
                "sourceBlockId": ref.src_block_id,
                "sourceBlockText": source_block.plain_text if source_block else None,
                "sourceBlockPosition": source_block.position if source_block else None,
                "targetBlockId": ref.target_block_id,
                "refType": ref.ref_type,
                "linkText": link_text,
                "dangling": dangling,
            })

        for link, note in legacy_rows:
            if note.id not in source_notes or note.id in wiki_sources:
                continue
            items.append({
                "id": str(link.id),
                "sourceId": str(note.id),
                "sourceTitle": note.title,
                "sourceNoteNo": note.note_no,
                "sourceBlockId": None,
                "sourceBlockText": None,
                "sourceBlockPosition": None,
                "targetBlockId": None,
                "refType": "wiki",
                "linkText": link.link_text,
                "dangling": False,
            })

        return sorted(items, key=lambda item: (
            item["sourceTitle"], item["sourceBlockPosition"] if item["sourceBlockPosition"] is not None else -1,
            str(item["sourceBlockId"] or ""),
        ))

    @staticmethod
    async def get_graph(
        db: AsyncSession,
        user_id: uuid.UUID,
        note_id: uuid.UUID,
        depth: int,
    ) -> dict[str, Any]:
        initial = await BlockIndexService._visible_notes(db, user_id, [note_id])
        if note_id not in initial:
            return {"nodes": [], "edges": [], "depth": depth}
        visible = {note_id: initial[note_id]}
        # 保留确定的 BFS 顺序；截断时根节点与先发现的邻居优先。
        note_order = [note_id]
        visited: set[uuid.UUID] = {note_id}
        frontier: set[uuid.UUID] = {note_id}
        edges: list[dict[str, Any]] = []
        edge_keys: set[tuple[str, str, str, str | None, str | None]] = set()

        # BFS 只展开新发现节点，保证 depth=1/2 的跳数语义。
        for _hop in range(depth):
            if not frontier:
                break
            ref_rows = list((await db.execute(
                select(BlockRef).where(
                    BlockRef.is_deleted == False,  # noqa: E712
                    or_(
                        BlockRef.src_note_id.in_(frontier),
                        BlockRef.target_note_id.in_(frontier),
                    ),
                )
            )).scalars().all())
            legacy_rows = list((await db.execute(
                select(NoteLink).where(
                    or_(NoteLink.source_id.in_(frontier), NoteLink.target_id.in_(frontier)),
                )
            )).scalars().all())
            candidate_ids: set[uuid.UUID] = set()
            for ref in ref_rows:
                candidate_ids.add(ref.src_note_id)
                if ref.target_note_id:
                    candidate_ids.add(ref.target_note_id)
            for link in legacy_rows:
                candidate_ids.update((link.source_id, link.target_id))
            discovered = await BlockIndexService._visible_notes(db, user_id, candidate_ids)
            visible.update(discovered)

            # 已删除的目标块不形成可遍历边，但反链查询仍可报告悬空状态。
            target_block_ids = {
                ref.target_block_id for ref in ref_rows
                if ref.target_block_id and ref.ref_type in ("block_ref", "embed")
            }
            active_target_blocks: set[str] = set()
            if target_block_ids:
                active_target_blocks = set((await db.execute(
                    select(NoteBlock.block_id).where(
                        NoteBlock.block_id.in_(target_block_ids),
                        NoteBlock.is_deleted == False,  # noqa: E712
                    )
                )).scalars().all())

            wiki_block_pairs: set[tuple[uuid.UUID, uuid.UUID]] = set()
            connected_ids: set[uuid.UUID] = set()
            for ref in sorted(ref_rows, key=lambda item: str(item.id)):
                if ref.target_note_id is None or ref.src_note_id == ref.target_note_id:
                    continue
                if ref.src_note_id not in visible or ref.target_note_id not in visible:
                    continue
                if ref.ref_type in ("block_ref", "embed") and (
                    not ref.target_block_id or ref.target_block_id not in active_target_blocks
                ):
                    continue
                if ref.ref_type == "wiki":
                    wiki_block_pairs.add((ref.src_note_id, ref.target_note_id))
                key = (
                    str(ref.src_note_id), str(ref.target_note_id), ref.ref_type,
                    ref.src_block_id, ref.target_block_id,
                )
                if key in edge_keys or len(edges) >= _MAX_GRAPH_EDGES:
                    continue
                edge_keys.add(key)
                connected_ids.update((ref.src_note_id, ref.target_note_id))
                edge_id = hashlib.sha1("|".join(str(part or "") for part in key).encode()).hexdigest()[:16]
                edges.append({
                    "id": f"edge_{edge_id}",
                    "source": str(ref.src_note_id),
                    "target": str(ref.target_note_id),
                    "type": ref.ref_type,
                    "refType": ref.ref_type,
                    "sourceBlockId": ref.src_block_id,
                    "targetBlockId": ref.target_block_id,
                })
            for link in sorted(legacy_rows, key=lambda item: str(item.id)):
                if link.source_id == link.target_id:
                    continue
                if link.source_id not in visible or link.target_id not in visible:
                    continue
                if (link.source_id, link.target_id) in wiki_block_pairs:
                    continue
                key = (str(link.source_id), str(link.target_id), "wiki", None, None)
                if key in edge_keys or len(edges) >= _MAX_GRAPH_EDGES:
                    continue
                edge_keys.add(key)
                connected_ids.update((link.source_id, link.target_id))
                edge_id = hashlib.sha1("|".join(str(part or "") for part in key).encode()).hexdigest()[:16]
                edges.append({
                    "id": f"edge_{edge_id}",
                    "source": str(link.source_id),
                    "target": str(link.target_id),
                    "type": "wiki",
                    "refType": "wiki",
                    "sourceBlockId": None,
                    "targetBlockId": None,
                })

            new_ids = sorted((connected_ids & set(discovered)) - visited, key=str)
            if len(new_ids) > _MAX_GRAPH_NOTES - len(note_order):
                new_ids = new_ids[:max(0, _MAX_GRAPH_NOTES - len(note_order))]
            frontier = set(new_ids)
            note_order.extend(new_ids)
            visited.update(frontier)

        note_ids = set(note_order)
        nodes: list[dict[str, Any]] = [
            {
                "id": str(note_id),
                "type": "note",
                "label": visible[note_id].title,
                "title": visible[note_id].title,
                "noteType": visible[note_id].note_type,
            }
            for note_id in sorted(note_ids, key=lambda item: (visible[item].title, str(item)))
        ]
        edges = [
            edge for edge in edges
            if edge["source"] in {str(note_id) for note_id in note_ids}
            and edge["target"] in {str(note_id) for note_id in note_ids}
        ]

        if note_ids:
            tag_rows = (
                await db.execute(
                    select(NoteTag, NoteNoteTag.note_id).join(
                        NoteNoteTag, NoteNoteTag.tag_id == NoteTag.id,
                    ).where(
                        NoteTag.user_id == user_id,
                        NoteTag.is_deleted == False,  # noqa: E712
                        NoteNoteTag.note_id.in_(note_ids),
                    )
                )
            ).all()
            for tag, linked_note_id in tag_rows:
                node_id = f"tag:{tag.id}"
                if not any(node["id"] == node_id for node in nodes):
                    nodes.append({
                        "id": node_id,
                        "type": "tag",
                        "label": tag.name,
                        "color": tag.color,
                    })
                edges.append({
                    "id": f"tag_edge_{tag.id}_{linked_note_id}",
                    "source": str(linked_note_id),
                    "target": node_id,
                    "type": "tag",
                    "refType": "tag",
                })

            cards = (
                await db.execute(
                    select(KnowledgeCard).where(
                        KnowledgeCard.user_id == user_id,
                        KnowledgeCard.note_id.in_(note_ids),
                        KnowledgeCard.status.in_(["approved", "merged"]),
                    )
                )
            ).scalars().all()
            for card in cards:
                node_id = f"entity:{card.id}"
                entity_type = card.knowledge_type if card.knowledge_type in {
                    "concept", "entity", "topic", "decision",
                } else "entity"
                nodes.append({
                    "id": node_id,
                    "type": entity_type,
                    "label": card.title,
                    "title": card.title,
                    "noteId": str(card.note_id),
                })
                edges.append({
                    "id": f"entity_edge_{card.id}",
                    "source": str(card.note_id),
                    "target": node_id,
                    "type": "knowledge",
                    "refType": "entity",
                })

        return {
            "nodes": nodes,
            "edges": edges[:_MAX_GRAPH_EDGES],
            "depth": depth,
        }

    @staticmethod
    async def get_global_graph(
        db: AsyncSession,
        user_id: uuid.UUID,
        *,
        node_type: str | None = None,
        tag: str | None = None,
        min_degree: int = 0,
        hide_isolated: bool = False,
    ) -> dict[str, Any]:
        """返回当前用户可读笔记的受限全局图谱，不包含加密或越权笔记。"""
        max_nodes = 600
        shared = select(NoteShare.note_id).where(NoteShare.shared_with_user_id == user_id)
        candidate_stmt = select(Note.id).where(
            Note.is_deleted == False,  # noqa: E712
            or_(Note.created_by == user_id, Note.id.in_(shared)),
        )
        if tag is not None:
            # 先过滤标签再截断，避免近期 200 篇之外的目标标签笔记被误判为空。
            tagged_notes = select(NoteNoteTag.note_id).join(
                NoteTag, NoteTag.id == NoteNoteTag.tag_id,
            ).where(
                NoteTag.user_id == user_id,
                NoteTag.name == tag,
                NoteTag.is_deleted == False,  # noqa: E712
            )
            candidate_stmt = candidate_stmt.where(Note.id.in_(tagged_notes))
        candidate_rows = list((await db.execute(
            candidate_stmt.order_by(Note.updated_at.desc(), Note.id).limit(_MAX_GRAPH_NOTES + 1)
        )).scalars().all())
        visible = await BlockIndexService._visible_notes(db, user_id, candidate_rows)
        note_order = [note_id for note_id in candidate_rows if note_id in visible][:_MAX_GRAPH_NOTES]
        notes = {note_id: visible[note_id] for note_id in note_order}
        truncated = len(candidate_rows) > _MAX_GRAPH_NOTES
        if not notes:
            return {
                "nodes": [], "edges": [], "scope": "global", "depth": None, "truncated": False,
            }

        tag_stmt = select(NoteTag, NoteNoteTag.note_id).join(
            NoteNoteTag, NoteNoteTag.tag_id == NoteTag.id,
        ).where(
            NoteTag.user_id == user_id,
            NoteTag.is_deleted == False,  # noqa: E712
            NoteNoteTag.note_id.in_(notes),
        )
        if tag is not None:
            tag_stmt = tag_stmt.where(NoteTag.name == tag)
        tag_rows = list((await db.execute(
            tag_stmt.order_by(NoteNoteTag.note_id, NoteTag.name).limit(max_nodes)
        )).all())

        # 标签过滤只保留带该标签的笔记，以及这些笔记上的标签/知识实体。
        if tag is not None:
            tagged_ids = {linked_note_id for _tag, linked_note_id in tag_rows}
            notes = {note_id: note for note_id, note in notes.items() if note_id in tagged_ids}
            tag_rows = [row for row in tag_rows if row[1] in notes]
            if not notes:
                return {
                    "nodes": [], "edges": [], "scope": "global", "depth": None, "truncated": False,
                }
        note_ids = set(notes)

        nodes: list[dict[str, Any]] = [
            {
                "id": str(note_id),
                "type": "note",
                "label": notes[note_id].title,
                "title": notes[note_id].title,
                "noteType": notes[note_id].note_type,
            }
            for note_id in sorted(note_ids, key=lambda item: (notes[item].title, str(item)))
        ]
        edges: list[dict[str, Any]] = []
        edge_keys: set[tuple[str, str, str, str | None, str | None]] = set()
        wiki_pairs: set[tuple[uuid.UUID, uuid.UUID]] = set()

        ref_rows = list((await db.execute(
            select(BlockRef).where(
                BlockRef.is_deleted == False,  # noqa: E712
                BlockRef.src_note_id.in_(note_ids),
                BlockRef.target_note_id.in_(note_ids),
            ).order_by(BlockRef.id).limit(_MAX_GRAPH_EDGES + 1)
        )).scalars().all())
        target_block_ids = {
            ref.target_block_id for ref in ref_rows
            if ref.target_block_id and ref.ref_type in ("block_ref", "embed")
        }
        active_target_blocks: set[str] = set()
        if target_block_ids:
            active_target_blocks = set((await db.execute(
                select(NoteBlock.block_id).where(
                    NoteBlock.block_id.in_(target_block_ids),
                    NoteBlock.is_deleted == False,  # noqa: E712
                )
            )).scalars().all())

        for ref in ref_rows:
            if ref.src_note_id == ref.target_note_id:
                continue
            if ref.ref_type in ("block_ref", "embed") and (
                not ref.target_block_id or ref.target_block_id not in active_target_blocks
            ):
                continue
            key = (
                str(ref.src_note_id), str(ref.target_note_id), ref.ref_type,
                ref.src_block_id, ref.target_block_id,
            )
            if key in edge_keys:
                continue
            edge_keys.add(key)
            if ref.ref_type == "wiki":
                wiki_pairs.add((ref.src_note_id, ref.target_note_id))
            edge_id = hashlib.sha1("|".join(str(part or "") for part in key).encode()).hexdigest()[:16]
            edges.append({
                "id": f"edge_{edge_id}",
                "source": str(ref.src_note_id),
                "target": str(ref.target_note_id),
                "type": ref.ref_type,
                "refType": ref.ref_type,
                "sourceBlockId": ref.src_block_id,
                "targetBlockId": ref.target_block_id,
            })

        legacy_rows = list((await db.execute(
            select(NoteLink).where(
                NoteLink.source_id.in_(note_ids), NoteLink.target_id.in_(note_ids),
            ).order_by(NoteLink.id).limit(_MAX_GRAPH_EDGES + 1)
        )).scalars().all())
        for link in legacy_rows:
            if link.source_id == link.target_id or (link.source_id, link.target_id) in wiki_pairs:
                continue
            key = (str(link.source_id), str(link.target_id), "wiki", None, None)
            if key in edge_keys:
                continue
            edge_keys.add(key)
            edge_id = hashlib.sha1("|".join(str(part or "") for part in key).encode()).hexdigest()[:16]
            edges.append({
                "id": f"edge_{edge_id}",
                "source": str(link.source_id),
                "target": str(link.target_id),
                "type": "wiki",
                "refType": "wiki",
                "sourceBlockId": None,
                "targetBlockId": None,
            })

        for linked_tag, linked_note_id in tag_rows:
            node_id = f"tag:{linked_tag.id}"
            if len(nodes) >= max_nodes or len(edges) >= _MAX_GRAPH_EDGES:
                truncated = True
                break
            if not any(node["id"] == node_id for node in nodes):
                nodes.append({
                    "id": node_id, "type": "tag", "label": linked_tag.name, "color": linked_tag.color,
                })
            edges.append({
                "id": f"tag_edge_{linked_tag.id}_{linked_note_id}",
                "source": str(linked_note_id),
                "target": node_id,
                "type": "tag",
                "refType": "tag",
            })

        cards = list((await db.execute(
            select(KnowledgeCard).where(
                KnowledgeCard.user_id == user_id,
                KnowledgeCard.note_id.in_(note_ids),
                KnowledgeCard.status.in_(["approved", "merged"]),
            ).order_by(KnowledgeCard.title, KnowledgeCard.id).limit(max_nodes)
        )).scalars().all())
        for card in cards:
            if card.note_id is None:
                continue
            if len(nodes) >= max_nodes or len(edges) >= _MAX_GRAPH_EDGES:
                truncated = True
                break
            node_id = f"entity:{card.id}"
            entity_type = card.knowledge_type if card.knowledge_type in {
                "concept", "entity", "topic", "decision",
            } else "entity"
            nodes.append({
                "id": node_id,
                "type": entity_type,
                "label": card.title,
                "title": card.title,
                "noteId": str(card.note_id),
            })
            edges.append({
                "id": f"entity_edge_{card.id}",
                "source": str(card.note_id),
                "target": node_id,
                "type": "knowledge",
                "refType": "entity",
            })

        if node_type is not None:
            nodes = [node for node in nodes if node["type"] == node_type]
            allowed_ids = {node["id"] for node in nodes}
            edges = [edge for edge in edges if edge["source"] in allowed_ids and edge["target"] in allowed_ids]

        degrees = {node["id"]: 0 for node in nodes}
        for edge in edges:
            if edge["source"] in degrees:
                degrees[edge["source"]] += 1
            if edge["target"] in degrees:
                degrees[edge["target"]] += 1
        threshold = max(1 if hide_isolated else 0, min_degree)
        if threshold:
            nodes = [node for node in nodes if degrees[node["id"]] >= threshold]
            allowed_ids = {node["id"] for node in nodes}
            edges = [edge for edge in edges if edge["source"] in allowed_ids and edge["target"] in allowed_ids]

        if len(edges) > _MAX_GRAPH_EDGES:
            truncated = True

        return {
            "nodes": nodes,
            "edges": edges[:_MAX_GRAPH_EDGES],
            "scope": "global",
            "depth": None,
            "truncated": truncated,
        }
