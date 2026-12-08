"""智能组织：未链接提及、片段推荐、标签健康与建议反馈。"""
from __future__ import annotations

import importlib
import logging
import math
import re
import uuid
from collections import defaultdict
from difflib import SequenceMatcher
from typing import Any, Iterable

from sqlalchemy import Text, bindparam, cast, delete, func, inspect, or_, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.exceptions import BadRequestException, ConflictException
from app.models.note.note import Note, NoteFolder, NoteLink, NoteNoteTag, NoteTag
from app.services.knowledge.keyword_rules import STOPWORDS
from app.services.note.link_parser import WIKI_LINK_PATTERN
from app.services.note.note_lock_service import NoteLockService
from app.services.note.note_service import NoteService
from app.services.note.rich_text_blocks import content_to_preview_text

logger = logging.getLogger(__name__)

_LINKABLE_NOTE_TYPES = ("markdown", "rich_text")
_MENTION_STOPWORDS = STOPWORDS | {
    "the", "and", "for", "with", "this", "that", "from", "note", "notes",
    "使用", "方法", "介绍", "说明", "记录", "总结", "分析", "管理", "支持",
    "服务", "系统", "功能", "数据", "用户", "文件", "文档", "工作", "时间",
    "结果", "情况", "方面", "部分", "怎么", "为什么", "如何", "是否", "一种",
    "一些", "一下", "一定", "一般", "一样", "一项", "一条", "一次", "一人",
}
_KNOWN_TAG_SYNONYMS = (
    ("AI", "人工智能"),
    ("LLM", "大语言模型"),
    ("ML", "机器学习"),
    ("RAG", "检索增强生成"),
    ("API", "应用程序接口"),
)


class DiscoveryStoreUnavailable(RuntimeError):
    """共享智能组织模型尚未迁移或导入。"""


def _resolve_model(names: Iterable[str], table_name: str) -> type[Any] | None:
    """兼容共享模型放在 note.intelligence 或 intelligence 的两种位置。

    反馈类允许更换 Python 类名，以 ``suggestion_feedback`` 表名作为契约锚点。
    """
    for module_name in ("app.models.note.intelligence", "app.models.intelligence"):
        try:
            module = importlib.import_module(module_name)
        except ImportError:
            continue
        for name in names:
            model = getattr(module, name, None)
            if isinstance(model, type) and hasattr(model, "__table__"):
                return model
        for model in vars(module).values():
            if (
                isinstance(model, type)
                and getattr(getattr(model, "__table__", None), "name", None) == table_name
            ):
                return model
    return None


def _note_alias_model() -> type[Any] | None:
    return _resolve_model(("NoteAlias", "NoteMentionAlias"), "note_aliases")


def _tag_synonym_model() -> type[Any] | None:
    return _resolve_model(("TagSynonym",), "tag_synonyms")


def _feedback_model() -> type[Any] | None:
    return _resolve_model(("SuggestionFeedback",), "suggestion_feedback")


def _column(model: type[Any], *names: str) -> Any | None:
    for name in names:
        value = getattr(model, name, None)
        if value is not None:
            return value
    return None


def _clean_term(value: Any) -> str:
    return re.sub(r"\s+", " ", str(value or "")).strip()


def _is_cjk(term: str) -> bool:
    return bool(re.search(r"[\u3400-\u9fff]", term)) and not bool(
        re.search(r"[A-Za-z0-9]", term)
    )


def _term_score(term: str, *, is_alias: bool) -> float:
    """短中文词降权，避免「方案」「AI」等宽泛标题刷屏。"""
    if _is_cjk(term):
        length_factor = 0.55 if len(term) == 2 else 0.8 if len(term) == 3 else 1.0
    else:
        length_factor = 0.7 if len(term) == 2 else 1.0
    return round((0.92 if is_alias else 1.0) * length_factor, 4)


def _mention_terms(note: Note, aliases: Iterable[str]) -> list[dict[str, Any]]:
    unique: dict[str, dict[str, Any]] = {}
    for raw_term, is_alias in [(note.title, False), *((alias, True) for alias in aliases)]:
        term = _clean_term(raw_term)
        key = term.casefold()
        if len(term) < 2 or key in _MENTION_STOPWORDS or "]]" in term:
            continue
        score = _term_score(term, is_alias=is_alias)
        previous = unique.get(key)
        if previous is None or score > previous["score"]:
            unique[key] = {"term": term, "score": score, "isAlias": is_alias}
    return sorted(unique.values(), key=lambda item: (-len(item["term"]), -item["score"]))


def _wiki_spans(text: str) -> list[tuple[int, int]]:
    return [match.span() for match in WIKI_LINK_PATTERN.finditer(text)]


def _inside_spans(start: int, end: int, spans: list[tuple[int, int]]) -> bool:
    return any(start < span_end and end > span_start for span_start, span_end in spans)


def _term_pattern(term: str) -> re.Pattern[str]:
    left = r"(?<![A-Za-z0-9_])" if re.match(r"[A-Za-z0-9_]", term[0]) else ""
    right = r"(?![A-Za-z0-9_])" if re.search(r"[A-Za-z0-9_]$", term) else ""
    return re.compile(left + re.escape(term) + right, re.IGNORECASE)


def _find_matches(
    text: str,
    terms: list[dict[str, Any]],
) -> list[tuple[int, int, dict[str, Any]]]:
    """找出正文中尚未处于 ``[[...]]`` 内的匹配。"""
    spans = _wiki_spans(text)
    matches: list[tuple[int, int, dict[str, Any]]] = []
    for term_spec in terms:
        for match in _term_pattern(term_spec["term"]).finditer(text):
            if not _inside_spans(match.start(), match.end(), spans):
                matches.append((match.start(), match.end(), term_spec))
    return matches


def _best_match(
    text: str,
    terms: list[dict[str, Any]],
) -> tuple[int, int, dict[str, Any], int] | None:
    matches = _find_matches(text, terms)
    if not matches:
        return None
    counts: dict[str, int] = defaultdict(int)
    for _start, _end, spec in matches:
        counts[spec["term"].casefold()] += 1
    start, end, spec = max(
        matches,
        key=lambda item: (item[2]["score"], counts[item[2]["term"].casefold()], -item[0]),
    )
    return start, end, spec, counts[spec["term"].casefold()]


def _context(text: str, start: int, end: int, radius: int = 90) -> str:
    snippet = text[max(0, start - radius):min(len(text), end + radius)].strip()
    snippet = re.sub(r"\s+", " ", snippet)
    return ("…" if start > radius else "") + snippet + ("…" if end + radius < len(text) else "")


def _content_is_encrypted(note: Note) -> bool:
    return isinstance(note.content, dict) and "__enc__" in note.content


def _body_text(note: Note) -> str:
    """只取可链接笔记的正文；密文（含加密文件夹笔记）一律视为不可见。"""
    if note.is_encrypted or _content_is_encrypted(note) or note.note_type not in _LINKABLE_NOTE_TYPES:
        return ""
    content = note.content
    if not isinstance(content, dict):
        return ""
    if note.note_type == "markdown":
        return str(content.get("text") or "")
    return content_to_preview_text(note.note_type, content, max_chars=1_000_000)


def _escape_like(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _candidate_body_filter(terms: list[dict[str, Any]]) -> Any | None:
    if not terms:
        return None
    clauses = []
    for spec in terms:
        pattern = f"%{_escape_like(spec['term'])}%"
        clauses.extend((
            Note.search_text.ilike(pattern, escape="\\"),
            cast(Note.content, Text).ilike(pattern, escape="\\"),
        ))
    return or_(*clauses)


async def _encrypted_folder_filter(db: AsyncSession, user_id: uuid.UUID) -> Any:
    """返回所有加密文件夹子树之外的 SQL 条件（兼容 SQLite 测试）。"""
    result = await db.execute(
        select(NoteFolder.id, NoteFolder.parent_id, NoteFolder.is_encrypted).where(
            NoteFolder.user_id == user_id,
            NoteFolder.is_deleted == False,  # noqa: E712
        )
    )
    children: dict[str, list[str]] = defaultdict(list)
    pending: list[str] = []
    for folder_id, parent_id, is_encrypted in result.all():
        if parent_id:
            children[str(parent_id)].append(str(folder_id))
        if is_encrypted:
            pending.append(str(folder_id))
    locked: set[str] = set()
    while pending:
        folder_id = str(pending.pop())
        if folder_id in locked:
            continue
        locked.add(folder_id)
        pending.extend(children.get(folder_id, []))
    return Note.folder_id.is_(None) | Note.folder_id.not_in([
        uuid.UUID(folder_id) for folder_id in locked
    ])


async def _load_aliases(
    db: AsyncSession,
    user_id: uuid.UUID,
    note_ids: list[uuid.UUID],
) -> dict[str, list[str]]:
    if not note_ids:
        return {}
    model = _note_alias_model()
    if model is None:
        # 共享别名 ORM 模型可能晚于本服务落地；表存在时直接读取，避免功能失效。
        def has_alias_table(session: Any) -> bool:
            return bool(inspect(session.connection()).has_table("note_aliases"))

        if not await db.run_sync(has_alias_table):
            return {}
        try:
            async with db.begin_nested():
                result = await db.execute(
                    text("SELECT note_id, alias FROM note_aliases WHERE note_id IN :note_ids")
                    .bindparams(bindparam("note_ids", expanding=True)),
                    {"note_ids": [str(note_id) for note_id in note_ids]},
                )
                rows = result.all()
        except Exception:  # noqa: BLE001
            logger.debug("无法读取 note_aliases 表", exc_info=True)
            return {}
        aliases: dict[str, list[str]] = defaultdict(list)
        for note_id, alias in rows:
            value = _clean_term(alias)
            if value:
                aliases[str(note_id)].append(value)
        return aliases
    note_column = _column(model, "note_id")
    alias_column = _column(model, "alias", "name", "alias_name")
    user_column = _column(model, "user_id")
    enabled_column = _column(model, "is_enabled", "is_active")
    if note_column is None or alias_column is None:
        return {}
    stmt = select(note_column, alias_column).where(note_column.in_(note_ids))
    if user_column is not None:
        stmt = stmt.where(user_column == user_id)
    if enabled_column is not None:
        stmt = stmt.where(enabled_column == True)  # noqa: E712
    result = await db.execute(stmt)
    aliases: dict[str, list[str]] = defaultdict(list)
    for note_id, alias in result.all():
        value = _clean_term(alias)
        if value:
            aliases[str(note_id)].append(value)
    return aliases


def _existing_link_filter(*, incoming_target_id: uuid.UUID | None = None, outgoing_source_id: uuid.UUID | None = None):
    if incoming_target_id is not None:
        return ~select(NoteLink.id).where(
            NoteLink.source_id == Note.id,
            NoteLink.target_id == incoming_target_id,
        ).exists()
    return ~select(NoteLink.id).where(
        NoteLink.source_id == outgoing_source_id,
        NoteLink.target_id == Note.id,
    ).exists()


def _mention_result(note: Note, text: str, match: tuple[int, int, dict[str, Any], int]) -> dict[str, Any]:
    start, end, spec, count = match
    score = min(1.0, spec["score"] + min(0.05, (count - 1) * 0.01))
    return {
        "sourceNoteId": str(note.id),
        "sourceId": str(note.id),  # 兼容早期调用方
        "sourceTitle": note.title,
        "sourceNoteNo": note.note_no,
        "context": _context(text, start, end),
        "matchedText": spec["term"],
        "isAlias": spec["isAlias"],
        "occurrences": count,
        "score": round(score, 4),
    }


class DiscoveryService:
    @staticmethod
    async def list_aliases(db: AsyncSession, user_id: uuid.UUID, note_id: uuid.UUID) -> list[dict[str, Any]]:
        from app.models.note.intelligence import NoteAlias

        rows = list((await db.execute(select(NoteAlias).where(
            NoteAlias.user_id == user_id,
            NoteAlias.note_id == note_id,
            NoteAlias.is_deleted == False,  # noqa: E712
        ).order_by(NoteAlias.created_at))).scalars().all())
        return [{"id": str(row.id), "alias": row.alias, "enabled": row.is_enabled} for row in rows]

    @staticmethod
    async def replace_aliases(
        db: AsyncSession, user_id: uuid.UUID, note_id: uuid.UUID, aliases: list[dict[str, Any]],
    ) -> list[dict[str, Any]]:
        from app.models.note.intelligence import NoteAlias

        if len(aliases) > 20:
            raise BadRequestException("每篇笔记最多支持 20 个别名")
        normalized: dict[str, tuple[str, bool]] = {}
        for item in aliases:
            alias = str(item.get("alias", "")).strip()
            if not _clean_term(alias) or len(alias) > 200 or "]]" in alias:
                raise BadRequestException("别名长度需为 2–200 字且不能包含链接标记")
            key = alias.casefold()
            if key in normalized:
                raise BadRequestException("别名不能重复")
            normalized[key] = (alias, bool(item.get("enabled", True)))
        rows = list((await db.execute(select(NoteAlias).where(
            NoteAlias.user_id == user_id,
            NoteAlias.note_id == note_id,
        ))).scalars().all())
        by_alias = {row.alias.casefold(): row for row in rows}
        for key, row in by_alias.items():
            if key not in normalized:
                row.is_deleted = True
                row.deleted_at = datetime.now(timezone.utc)
        for key, (alias, enabled) in normalized.items():
            row = by_alias.get(key)
            if row is None:
                row = NoteAlias(user_id=user_id, note_id=note_id, alias=alias)
                db.add(row)
            row.alias = alias
            row.is_enabled = enabled
            row.is_deleted = False
            row.deleted_at = None
        await db.commit()
        return await DiscoveryService.list_aliases(db, user_id, note_id)

    @staticmethod
    async def unlinked_incoming(
        db: AsyncSession,
        user_id: uuid.UUID,
        target: Note,
        *,
        limit: int = 20,
    ) -> list[dict[str, Any]]:
        aliases = await _load_aliases(db, user_id, [target.id])
        terms = _mention_terms(target, aliases.get(str(target.id), []))
        body_filter = _candidate_body_filter(terms)
        if body_filter is None:
            return []
        stmt = select(Note).where(
            Note.created_by == user_id,
            Note.id != target.id,
            Note.is_deleted == False,  # noqa: E712
            Note.is_encrypted == False,  # noqa: E712
            Note.note_type.in_(_LINKABLE_NOTE_TYPES),
            await _encrypted_folder_filter(db, user_id),
            _existing_link_filter(incoming_target_id=target.id),
            body_filter,
        )
        result = await db.execute(stmt.order_by(Note.updated_at.desc()))
        suggestions: list[dict[str, Any]] = []
        for source in result.scalars().all():
            text = _body_text(source)
            match = _best_match(text, terms)
            if not match:
                continue
            item = _mention_result(source, text, match)
            item.update({
                "targetId": str(target.id),
                "targetTitle": target.title,
                "targetNoteNo": target.note_no,
            })
            suggestions.append(item)
        suggestions.sort(key=lambda item: (-item["score"], item["sourceTitle"]))
        return suggestions[:limit]

    @staticmethod
    async def unlinked_outgoing(
        db: AsyncSession,
        user_id: uuid.UUID,
        source: Note,
        *,
        limit: int = 20,
    ) -> list[dict[str, Any]]:
        from types import SimpleNamespace

        text = _body_text(source)
        if not text:
            return []
        # 仅投影候选目标笔记的轻量元数据，禁止把全库数千篇笔记的完整 content JSONB 拉入内存
        result = await db.execute(
            select(
                Note.id,
                Note.title,
                Note.note_no,
                cast(Note.content, Text).like('%"__enc__"%'),
            ).where(
                Note.created_by == user_id,
                Note.id != source.id,
                Note.is_deleted == False,  # noqa: E712
                Note.is_encrypted == False,  # noqa: E712
                await _encrypted_folder_filter(db, user_id),
                _existing_link_filter(outgoing_source_id=source.id),
            ).order_by(Note.updated_at.desc())
        )
        targets = [
            SimpleNamespace(id=nid, title=title, note_no=nno, has_enc=bool(has_enc))
            for nid, title, nno, has_enc in result.all()
        ]
        aliases = await _load_aliases(db, user_id, [note.id for note in targets])
        suggestions: list[dict[str, Any]] = []
        for target in targets:
            if target.has_enc:
                continue
            terms = _mention_terms(target, aliases.get(str(target.id), []))  # type: ignore[arg-type]
            match = _best_match(text, terms)
            if not match:
                continue
            item = _mention_result(source, text, match)
            item.update({
                "sourceId": str(source.id),
                "sourceTitle": source.title,
                "sourceNoteNo": source.note_no,
                "targetId": str(target.id),
                "targetTitle": target.title,
                "targetNoteNo": target.note_no,
            })
            suggestions.append(item)
        suggestions.sort(key=lambda item: (-item["score"], item["targetTitle"]))
        return suggestions[:limit]

    @staticmethod
    async def link_mention(
        db: AsyncSession,
        user_id: uuid.UUID,
        target: Note,
        *,
        source_id: uuid.UUID,
        matched_text: str | None = None,
    ) -> tuple[Note, int]:
        source = await NoteService.get_note(db, source_id)
        if not source:
            raise BadRequestException("未找到来源笔记")
        if source.created_by != user_id:
            raise BadRequestException("来源笔记不属于当前用户")
        if (
            _content_is_encrypted(source)
            or _content_is_encrypted(target)
            or await NoteLockService.resolve_lock(db, source) is not None
            or await NoteLockService.resolve_lock(db, target) is not None
        ):
            raise BadRequestException("加密笔记或加密文件夹不支持自动添加链接")
        if source.note_type not in _LINKABLE_NOTE_TYPES:
            raise BadRequestException("仅支持 markdown/rich_text 笔记")
        aliases = await _load_aliases(db, user_id, [target.id])
        terms = _mention_terms(target, aliases.get(str(target.id), []))
        needle = _clean_term(matched_text) if matched_text else _clean_term(target.title)
        allowed = {spec["term"].casefold() for spec in terms}
        if len(needle) < 2 or needle.casefold() not in allowed:
            raise BadRequestException("待链接文本不是目标笔记的标题或别名")
        link_text = f"[[{target.title}]]"
        if source.note_type == "markdown":
            original = _body_text(source)
            replaced, count = _replace_unlinked(original, needle, link_text)
            if not count:
                raise BadRequestException("来源正文中没有可链接的未链接提及")
            content = {**(source.content or {}), "text": replaced}
        else:
            content, count = _replace_rich_text_mentions(source.content or {}, needle, link_text)
            if not count:
                raise BadRequestException("来源正文中没有可链接的未链接提及")
        updated = await NoteService.update_note(
            db,
            source.id,
            {"content": content, "updated_by": user_id},
            change_summary="智能组织：添加双链",
        )
        if updated is None:
            raise BadRequestException("链接写入失败")
        return updated, count

    @staticmethod
    async def related_live(
        db: AsyncSession,
        user_id: uuid.UUID,
        *,
        text: str,
        note_id: uuid.UUID | None,
        limit: int,
    ) -> dict[str, Any]:
        from app.services.ai.embedding_service import EmbeddingService
        from app.services.ai.rag_v2_schema import rag_v2_available
        from app.services.ai.rag_v2_service import RagV2Service

        query = text.strip()
        if not query and note_id:
            note = await NoteService.get_note(db, note_id)
            if note:
                query = _body_text(note).strip() or note.title
        if not query:
            raise BadRequestException("推荐文本不能为空")

        try:
            rag_ready = bool(await rag_v2_available(db))
        except Exception:  # noqa: BLE001
            rag_ready = False
        embedding_ready = False
        if rag_ready:
            try:
                embedding_ready = bool(await EmbeddingService.effective_model_name())
            except Exception:  # noqa: BLE001
                logger.debug("无法确认向量模型配置", exc_info=True)

        rows: list[dict[str, Any]] | None
        try:
            rows = await RagV2Service.search_chunks(
                db, user_id, query, top_k=max(20, limit * 4),
            )
        except Exception:  # noqa: BLE001
            logger.warning("实时相关片段检索失败", exc_info=True)
            rows = None

        excluded_ids = {str(note_id)} if note_id else set()
        if note_id:
            linked = await db.execute(
                select(NoteLink.target_id).where(NoteLink.source_id == note_id),
            )
            excluded_ids.update(str(value) for value in linked.scalars().all())

        grouped: dict[str, dict[str, Any]] = {}
        for row in rows or []:
            try:
                target_id = str(uuid.UUID(str(row.get("note_id"))))
                score = float(row.get("score"))
            except (TypeError, ValueError, AttributeError):
                continue
            if target_id in excluded_ids or not math.isfinite(score):
                continue
            chunk_id = str(row.get("id") or row.get("chunk_id") or "")
            chunk_text = str(row.get("content") or row.get("chunk_text") or "")
            if not chunk_id or not chunk_text:
                continue
            group = grouped.setdefault(target_id, {
                "noteId": target_id,
                "noteNo": row.get("note_no"),
                "title": row.get("title") or "",
                "noteType": row.get("note_type"),
                "score": score,
                "chunks": [],
            })
            group["score"] = max(group["score"], score)
            group["chunks"].append({
                "chunkId": chunk_id,
                "chunkText": chunk_text,
                "headingPath": row.get("heading_path") or None,
                "score": score,
            })

        if grouped:
            result = await db.execute(select(Note).where(Note.id.in_([
                uuid.UUID(note_id) for note_id in grouped
            ])))
            visible_ids: set[str] = set()
            for note in result.scalars().all():
                if (
                    note.is_deleted
                    or note.is_encrypted
                    or _content_is_encrypted(note)
                    or await NoteLockService.resolve_lock(db, note) is not None
                ):
                    grouped.pop(str(note.id), None)
                    continue
                visible_ids.add(str(note.id))
                group = grouped.get(str(note.id))
                if group:
                    group.update({
                        "noteNo": note.note_no,
                        "title": note.title,
                        "noteType": note.note_type,
                    })
            # 检索结果不得返回已删除、无权限或不存在的“幽灵笔记”。
            for target_id in list(grouped):
                if target_id not in visible_ids:
                    grouped.pop(target_id, None)

        items = sorted(grouped.values(), key=lambda item: (-item["score"], item["title"]))[:limit]
        for item in items:
            item["score"] = round(item["score"], 6)
            item["chunks"].sort(key=lambda chunk: -chunk["score"])
            for chunk in item["chunks"]:
                chunk["score"] = round(chunk["score"], 6)
            best_chunk = item["chunks"][0] if item["chunks"] else None
            item["snippet"] = best_chunk["chunkText"][:300] if best_chunk else ""
            item["chunkId"] = best_chunk["chunkId"] if best_chunk else None
            item["chunkText"] = best_chunk["chunkText"] if best_chunk else None
            item["linked"] = False  # 已链接笔记已在聚合前排除

        if rows is None:
            degraded_reason = "rag_unavailable" if not rag_ready else "retrieval_unavailable"
        elif not embedding_ready:
            degraded_reason = "embedding_unavailable"
        else:
            degraded_reason = None
        return {
            "items": items,
            "degraded": degraded_reason is not None,
            "degradedReason": degraded_reason,
            "retrievalMode": "hybrid" if embedding_ready and rag_ready else "keyword",
            # RagV2Service 的真实得分是 RRF；降级为空时不伪造 0 分。
            "scoreKind": "rrf" if rows is not None else None,
        }

    @staticmethod
    async def tags_health(
        db: AsyncSession,
        user_id: uuid.UUID,
        *,
        low_frequency_max: int = 1,
        limit: int = 50,
    ) -> dict[str, Any]:
        result = await db.execute(
            select(NoteTag, func.count(Note.id))
            .outerjoin(
                NoteNoteTag,
                NoteNoteTag.tag_id == NoteTag.id,
            )
            .outerjoin(
                Note,
                (Note.id == NoteNoteTag.note_id) & (Note.is_deleted == False),  # noqa: E712
            )
            .where(
                NoteTag.user_id == user_id,
                NoteTag.is_deleted == False,  # noqa: E712
            )
            .group_by(NoteTag.id)
            .order_by(func.count(Note.id), NoteTag.name)
        )
        tags: list[dict[str, Any]] = []
        by_name: dict[str, dict[str, Any]] = {}
        for tag, count in result.all():
            item = {
                "id": str(tag.id),
                "name": tag.name,
                "color": tag.color,
                "usageCount": int(count),
                "count": int(count),
                "synonyms": [],
                "lowFrequency": int(count) <= low_frequency_max,
            }
            tags.append(item)
            by_name[tag.name.casefold()] = item
        synonyms = await DiscoveryService.list_tag_synonyms(db, user_id)
        for mapping in synonyms:
            canonical = by_name.get(mapping["canonicalName"].casefold())
            if canonical:
                canonical["synonyms"].append(mapping["synonymName"])
        low_frequency = [item for item in tags if item["lowFrequency"]][:limit]
        configured_pairs = {
            frozenset((item["canonicalName"].casefold(), item["synonymName"].casefold()))
            for item in synonyms
        }
        candidates: list[dict[str, Any]] = []
        seen_pairs: set[frozenset[str]] = set()

        def add_candidate(left: dict[str, Any], right: dict[str, Any], reason: str, score: float) -> None:
            pair = frozenset((left["name"].casefold(), right["name"].casefold()))
            if len(pair) < 2 or pair in seen_pairs or pair in configured_pairs:
                return
            seen_pairs.add(pair)
            candidates.append({
                "canonicalTagId": left["id"],
                "canonicalName": left["name"],
                "synonymTagId": right["id"],
                "synonymName": right["name"],
                "reason": reason,
                "score": round(score, 4),
            })

        for canonical, synonym in _KNOWN_TAG_SYNONYMS:
            left = by_name.get(canonical.casefold())
            right = by_name.get(synonym.casefold())
            if left and right:
                add_candidate(left, right, "known_synonym", 0.98)

        ordered = sorted(tags, key=lambda item: (-len(item["name"]), item["name"]))
        for index, left in enumerate(ordered):
            left_name = left["name"].casefold()
            for right in ordered[index + 1:]:
                right_name = right["name"].casefold()
                shorter, longer = sorted((left_name, right_name), key=len)
                if len(shorter) < 2 or shorter not in longer:
                    continue
                if len(shorter) / len(longer) < 0.5:
                    continue
                add_candidate(left, right, "name_overlap", len(shorter) / len(longer))
                if len(candidates) >= limit:
                    break
            if len(candidates) >= limit:
                break
        if len(candidates) < limit:
            for index, left in enumerate(ordered):
                if len(left["name"]) < 3:
                    continue
                for right in ordered[index + 1:]:
                    if len(right["name"]) < 3:
                        continue
                    ratio = SequenceMatcher(None, left["name"].casefold(), right["name"].casefold()).ratio()
                    if ratio >= 0.86:
                        add_candidate(left, right, "similar_spelling", ratio)
                    if len(candidates) >= limit:
                        break
                if len(candidates) >= limit:
                    break
        candidates.sort(key=lambda item: -item["score"])
        return {
            "items": tags[:limit],
            "lowFrequency": low_frequency,
            "synonymCandidates": candidates[:limit],
            "synonyms": synonyms,
        }

    @staticmethod
    async def list_tag_synonyms(db: AsyncSession, user_id: uuid.UUID) -> list[dict[str, Any]]:
        model = _tag_synonym_model()
        if model is None:
            return []
        user_column = _column(model, "user_id")
        canonical_column = _column(model, "canonical", "canonical_name")
        synonym_column = _column(model, "synonym", "synonym_name")
        if user_column is None or canonical_column is None or synonym_column is None:
            return []
        result = await db.execute(
            select(model).where(user_column == user_id).order_by(model.created_at.desc())
        )
        output: list[dict[str, Any]] = []
        for row in result.scalars().all():
            output.append({
                "id": str(row.id),
                "canonicalName": str(getattr(row, canonical_column.key)),
                "synonymName": str(getattr(row, synonym_column.key)),
            })
        return output

    @staticmethod
    async def add_tag_synonym(
        db: AsyncSession,
        user_id: uuid.UUID,
        *,
        canonical_name: str,
        synonym_name: str,
    ) -> dict[str, Any]:
        model = _tag_synonym_model()
        if model is None:
            raise DiscoveryStoreUnavailable("标签同义词存储尚未就绪")
        canonical_name = _clean_term(canonical_name)
        synonym_name = _clean_term(synonym_name)
        if not canonical_name or not synonym_name:
            raise BadRequestException("标准标签和同义词不能为空")
        if canonical_name.casefold() == synonym_name.casefold():
            raise BadRequestException("标准标签与同义词不能相同")
        canonical = (
            await db.execute(
                select(NoteTag).where(
                    NoteTag.user_id == user_id,
                    NoteTag.is_deleted == False,  # noqa: E712
                    func.lower(NoteTag.name) == canonical_name.casefold(),
                ).limit(1)
            )
        ).scalar_one_or_none()
        if not canonical:
            raise BadRequestException("标准标签不存在或不属于当前用户")
        user_column = _column(model, "user_id")
        canonical_column = _column(model, "canonical", "canonical_name")
        synonym_column = _column(model, "synonym", "synonym_name")
        if user_column is None or canonical_column is None or synonym_column is None:
            raise DiscoveryStoreUnavailable("标签同义词模型字段不兼容")
        usage_count = (
            await db.execute(
                select(func.count(Note.id)).join(
                    NoteNoteTag, NoteNoteTag.note_id == Note.id,
                ).where(
                    NoteNoteTag.tag_id == canonical.id,
                    Note.is_deleted == False,  # noqa: E712
                )
            )
        ).scalar_one()
        existing = (
            await db.execute(select(model).where(user_column == user_id))
        ).scalars().all()
        for row in existing:
            existing_canonical = str(getattr(row, canonical_column.key))
            existing_synonym = str(getattr(row, synonym_column.key))
            if (
                existing_canonical.casefold() == canonical.name.casefold()
                and existing_synonym.casefold() == synonym_name.casefold()
            ):
                return {
                    "id": str(row.id),
                    "name": canonical.name,
                    "count": int(usage_count),
                    "lowFrequency": int(usage_count) <= 1,
                    "canonicalName": canonical.name,
                    "synonymName": synonym_name,
                    "synonyms": [synonym_name],
                }
            if existing_synonym.casefold() == synonym_name.casefold():
                raise ConflictException("该同义词已经映射到其他标准标签")
        row = model(user_id=user_id, canonical=canonical.name, synonym=synonym_name)
        db.add(row)
        await db.commit()
        await db.refresh(row)
        return {
            "id": str(row.id),
            "name": canonical.name,
            "count": int(usage_count),
            "synonyms": [synonym_name],
            "lowFrequency": int(usage_count) <= 1,
            "canonicalName": canonical.name,
            "synonymName": synonym_name,
        }

    @staticmethod
    async def delete_tag_synonym(
        db: AsyncSession,
        user_id: uuid.UUID,
        synonym_id: uuid.UUID,
    ) -> bool:
        model = _tag_synonym_model()
        if model is None:
            raise DiscoveryStoreUnavailable("标签同义词存储尚未就绪")
        user_column = _column(model, "user_id")
        if user_column is None:
            raise DiscoveryStoreUnavailable("标签同义词模型缺少用户字段")
        result = await db.execute(
            delete(model).where(user_column == user_id, model.id == synonym_id),
        )
        await db.commit()
        return bool(result.rowcount)

    @staticmethod
    async def save_feedback(
        db: AsyncSession,
        user_id: uuid.UUID,
        *,
        suggestion_type: str,
        action: str,
        target_id: uuid.UUID | None,
        score: float | None,
        context: dict[str, Any] | None,
    ) -> dict[str, Any]:
        model = _feedback_model()
        if model is None:
            raise DiscoveryStoreUnavailable("建议反馈存储尚未就绪")
        columns = set(model.__table__.columns.keys())
        values: dict[str, Any] = {"user_id": user_id}
        field_aliases = {
            "suggestion_type": ("suggestion_type", "type", "kind"),
            "action": ("action", "decision", "feedback"),
            "target_id": ("target_id", "note_id"),
            "score": ("score", "similarity"),
            "context": ("context", "context_json", "metadata", "meta", "payload"),
        }
        payload = {
            "suggestion_type": suggestion_type,
            "action": action,
            "target_id": target_id,
            "score": score,
            "context": context,
        }
        for key, names in field_aliases.items():
            if payload[key] is None:
                continue
            for name in names:
                if name in columns:
                    values[name] = payload[key]
                    break
        if "user_id" not in columns:
            raise DiscoveryStoreUnavailable("建议反馈模型缺少用户字段")
        required = [
            column for column in model.__table__.columns
            if not column.nullable and column.default is None and column.server_default is None
            and column.name not in values and column.name != "id"
        ]
        if required:
            raise DiscoveryStoreUnavailable(
                "建议反馈模型字段不兼容: " + ", ".join(column.name for column in required)
            )
        row = model(**values)
        db.add(row)
        await db.commit()
        await db.refresh(row)
        return {
            "id": str(row.id),
            "suggestionType": suggestion_type,
            "targetId": str(target_id) if target_id else None,
            "action": action,
            "score": score,
            "context": context,
            "createdAt": row.created_at.isoformat() if getattr(row, "created_at", None) else None,
        }


def _replace_unlinked(text: str, needle: str, replacement: str) -> tuple[str, int]:
    matches = _find_matches(text, [{"term": needle, "score": 1.0, "isAlias": False}])
    if not matches:
        return text, 0
    output: list[str] = []
    cursor = 0
    for start, end, _spec in sorted(matches):
        output.append(text[cursor:start])
        output.append(replacement)
        cursor = end
    output.append(text[cursor:])
    return "".join(output), len(matches)


def _replace_rich_text_mentions(content: dict[str, Any], needle: str, replacement: str) -> tuple[dict[str, Any], int]:
    total = 0

    def replace_inline(items: Any) -> list[Any]:
        nonlocal total
        if not isinstance(items, list):
            return items
        output: list[Any] = []
        for item in items:
            if not isinstance(item, dict) or item.get("type") != "text":
                output.append(item)
                continue
            original = str(item.get("text") or "")
            replaced, count = _replace_unlinked(original, needle, replacement)
            if not count:
                output.append(item)
                continue
            total += count
            output.append({**item, "text": replaced})
        return output

    def visit(value: Any) -> Any:
        if isinstance(value, list):
            return [visit(item) for item in value]
        if not isinstance(value, dict):
            return value
        result = dict(value)
        if "content" in result:
            result["content"] = replace_inline(result["content"])
        if "children" in result:
            result["children"] = visit(result["children"])
        return result

    return visit(content), total
