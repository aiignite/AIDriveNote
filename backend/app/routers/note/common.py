"""笔记路由共享模型、权限断言与批量富化辅助函数。"""
from __future__ import annotations

import logging
from datetime import datetime
from typing import Literal, Optional, get_args
from uuid import UUID

from pydantic import BaseModel
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import set_committed_value

from app.config import get_settings
from app.exceptions import BadRequestException, ForbiddenException
from app.models.note.document import NoteDocument
from app.models.note.note import Note, NoteFolder
from app.models.user import User
from app.services.note import document_service
from app.services.note.note_enhance_service import (
    NoteFavoriteService,
    NoteShareService,
    NoteTagService,
    note_preview_text,
)
from app.services.note.note_lock_service import NoteLockService

logger = logging.getLogger(__name__)

# 笔记类型的唯一合法取值；与数据库 CHECK 约束 ck_note_notes_note_type 保持一致。
NoteType = Literal["rich_text", "markdown", "mindmap", "flowchart", "document"]
NOTE_TYPES: tuple[str, ...] = get_args(NoteType)

# 哨兵：区分「未传入 lock」与「显式传入 None（已解锁）」
_UNSET = object()
_DOC_UNSET = object()
_CONTENT_UNSET = object()


def _assert_note_owner(note: Note, user: User) -> None:
    if note.created_by and note.created_by != user.id:
        raise ForbiddenException("Note")


async def _assert_note_access(db: AsyncSession, note: Note, user: User) -> None:
    if note.created_by and note.created_by != user.id:
        if not await NoteShareService.user_can_access(db, note, user.id):
            raise ForbiddenException("Note")


async def _assert_note_edit(db: AsyncSession, note: Note, user: User) -> None:
    if note.created_by and note.created_by != user.id:
        if not await NoteShareService.user_can_edit(db, note, user.id):
            raise ForbiddenException("Note")


def _assert_folder_owner(folder: NoteFolder, user: User) -> None:
    if folder.user_id != user.id:
        raise ForbiddenException("Folder")


def _assert_folder_mutable(folder: NoteFolder) -> None:
    """系统文件夹（知识库根）承担固定映射职责，禁止删除、移动与加密。"""
    if folder.is_system:
        raise BadRequestException("系统文件夹受保护，不能删除、移动或加密")


# ── Note & Subdomain Schemas ──


class NoteCreate(BaseModel):
    title: str
    note_type: NoteType
    content: Optional[dict] = None
    folder_id: Optional[UUID] = None
    description: Optional[str] = None
    status: Optional[str] = "Active"


class NoteAppend(BaseModel):
    """追加内容请求体。"""

    text: str
    mode: str = "text"


class NoteUpdate(BaseModel):
    title: Optional[str] = None
    note_type: Optional[NoteType] = None
    content: Optional[dict] = None
    folder_id: Optional[UUID] = None
    description: Optional[str] = None
    status: Optional[str] = None
    is_pinned: Optional[bool] = None


class PasswordBody(BaseModel):
    """加解密 / 解锁请求体（笔记与文件夹共用）。"""

    password: str


class ChangePasswordBody(BaseModel):
    """修改笔记密码请求体。"""

    old_password: str
    new_password: str


class TagOut(BaseModel):
    model_config = {"from_attributes": True}
    id: UUID
    name: str
    color: str


class TagCreate(BaseModel):
    name: str
    color: Optional[str] = "#6b7280"


class TagUpdate(BaseModel):
    name: Optional[str] = None
    color: Optional[str] = None


class DocumentOut(BaseModel):
    file_name: str
    mime: str
    ext: str
    size_bytes: int
    page_count: Optional[int] = None
    etag: str
    viewable: bool = True
    extract_status: str = "pending"


class NoteOut(BaseModel):
    model_config = {"from_attributes": True}
    id: UUID
    note_no: str
    title: str
    note_type: str
    content: Optional[dict] = None
    document: Optional[DocumentOut] = None
    folder_id: Optional[UUID] = None
    description: Optional[str] = None
    status: str
    is_pinned: bool = False
    is_deleted: bool
    deleted_at: Optional[datetime] = None
    is_encrypted: bool = False
    is_locked: bool = False
    locked_scope: Optional[str] = None
    locked_id: Optional[UUID] = None
    created_by: Optional[UUID] = None
    updated_by: Optional[UUID] = None
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None
    preview_text: Optional[str] = None
    is_favorite: bool = False
    index_status: Optional[str] = None
    tags: list[TagOut] = []


class NoteListOut(BaseModel):
    items: list[NoteOut]
    total: int


class NoteLockOut(BaseModel):
    """笔记加解密 / 解锁响应：携带更新后的笔记与（可选）解锁票据。"""

    note: NoteOut
    unlock_token: Optional[str] = None


class FolderCreate(BaseModel):
    name: str
    parent_id: Optional[UUID] = None


class FolderUpdate(BaseModel):
    name: Optional[str] = None
    parent_id: Optional[UUID] = None
    sort_order: Optional[int] = None


class FolderOut(BaseModel):
    model_config = {"from_attributes": True}
    id: UUID
    name: str
    parent_id: Optional[UUID] = None
    user_id: UUID
    sort_order: int
    is_system: bool = False
    is_encrypted: bool = False
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None


class FolderLockOut(BaseModel):
    """文件夹加解密 / 解锁响应。"""

    folder: FolderOut
    unlock_token: Optional[str] = None
    affected: int = 0


class TemplateCreate(BaseModel):
    name: str
    note_type: str
    description: Optional[str] = None
    content: Optional[dict] = None
    thumbnail: Optional[str] = None
    sort_order: int = 0


class TemplateUpdate(BaseModel):
    name: Optional[str] = None
    note_type: Optional[str] = None
    description: Optional[str] = None
    content: Optional[dict] = None
    thumbnail: Optional[str] = None
    sort_order: Optional[int] = None


class TemplateOut(BaseModel):
    model_config = {"from_attributes": True}
    id: UUID
    name: str
    note_type: str
    description: Optional[str] = None
    content: Optional[dict] = None
    thumbnail: Optional[str] = None
    is_builtin: bool = False
    sort_order: int = 0
    user_id: Optional[UUID] = None
    created_by: Optional[UUID] = None
    updated_by: Optional[UUID] = None
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None


class CreateFromTemplateBody(BaseModel):
    template_id: UUID
    title: Optional[str] = None
    folder_id: Optional[UUID] = None


class AssetOut(BaseModel):
    url: str
    hash: str
    size: int


class RevisionOut(BaseModel):
    model_config = {"from_attributes": True}
    id: UUID
    note_id: UUID
    title: str
    content_snapshot: Optional[dict] = None
    description: Optional[str] = None
    change_summary: Optional[str] = None
    changed_by: Optional[UUID] = None
    created_at: Optional[datetime] = None


class ShareOut(BaseModel):
    model_config = {"from_attributes": True}
    id: UUID
    note_id: UUID
    shared_with_user_id: UUID
    shared_with_name: Optional[str] = None
    shared_with_email: Optional[str] = None
    permission: str
    created_by: Optional[UUID] = None
    created_at: Optional[datetime] = None


class ShareCreate(BaseModel):
    shared_with_user_id: UUID
    permission: str = "view"


class BacklinkOut(BaseModel):
    link_id: str
    source_id: str
    source_title: str
    source_note_no: str
    link_text: str


class SearchKnowledgeOut(BaseModel):
    summary: Optional[str] = None
    keywords: list[str] = []
    source_type: Optional[str] = None
    knowledge_type: Optional[str] = None
    confidence: Optional[str] = None


class SearchResultOut(BaseModel):
    items: list[NoteOut]
    total: int
    highlights: dict[str, str] = {}
    knowledge: dict[str, SearchKnowledgeOut] = {}


class RelatedNoteOut(BaseModel):
    id: str
    noteNo: Optional[str] = None
    title: str
    noteType: str
    snippet: str = ""
    score: float = 0.0
    linked: bool = False


class TagSuggestionOut(BaseModel):
    name: str
    color: Optional[str] = None
    existing: bool = False
    score: float = 0.0


class PublicLinkOut(BaseModel):
    token: str
    expiresAt: Optional[str] = None


class RagChunkOut(BaseModel):
    chunkId: str
    noteId: str
    headingPath: Optional[str] = None
    content: str
    title: str


# ── Enrichment Helpers ──


async def _load_folder_maps(db: AsyncSession, user_id: UUID) -> tuple[dict, set]:
    """一次性加载用户的文件夹父子关系与加密文件夹集合，供批量脱敏使用。"""
    rows = (
        await db.execute(
            select(NoteFolder.id, NoteFolder.parent_id, NoteFolder.is_encrypted).where(
                NoteFolder.user_id == user_id,
                NoteFolder.is_deleted == False,  # noqa: E712
            )
        )
    ).all()
    parent_map = {r[0]: r[1] for r in rows}
    enc_ids = {r[0] for r in rows if r[2]}
    return parent_map, enc_ids


def _resolve_lock_fast(note: Note, parent_map: dict, enc_ids: set) -> tuple[str, UUID] | None:
    """基于预加载的文件夹映射廉价解析锁定对象（避免逐条查库）。"""
    if note.is_encrypted:
        return ("note", note.id)
    fid = note.folder_id
    seen: set = set()
    while fid and fid not in seen:
        seen.add(fid)
        if fid in enc_ids:
            return ("folder", fid)
        fid = parent_map.get(fid)
    return None


async def _load_index_status_map(
    db: AsyncSession, note_ids: list[UUID],
) -> dict[str, str]:
    """批量读取 RAG 文档状态；非 PG / 未启用 / 未装 pgvector 时返回空。"""
    if not note_ids or not get_settings().RAG_V2_ENABLED:
        return {}
    try:
        if db.get_bind().dialect.name != "postgresql":
            return {}
        from app.services.ai.rag_v2_schema import rag_v2_available

        if not await rag_v2_available(db):
            return {}
        params = {f"id{index}": str(note_id) for index, note_id in enumerate(note_ids)}
        placeholders = ", ".join(f":{key}" for key in params)
        result = await db.execute(
            text(f"SELECT note_id, status FROM rag_documents WHERE note_id IN ({placeholders})"),
            params,
        )
        return {str(row[0]): str(row[1]) for row in result.fetchall()}
    except Exception:  # noqa: BLE001 — 状态展示不能影响列表接口
        logger.warning("读取 RAG 索引状态失败", exc_info=True)
        return {}


def _preview_from_search_prefix(note: Note, prefix: str, max_len: int = 120) -> str:
    raw = " ".join(prefix.split())
    title = " ".join((note.title or "").split())
    if title and raw.startswith(title):
        raw = raw[len(title):].lstrip()
    return raw[:max_len]


async def _enrich_note_out(
    db: AsyncSession,
    note: Note,
    user: User,
    *,
    tags: list | None = None,
    is_favorite: bool | None = None,
    include_content: bool = True,
    lock: object = _UNSET,
    is_locked: bool | None = None,
    index_status: str | None = None,
    document: NoteDocument | None | object = _DOC_UNSET,
    content_override: object = _CONTENT_UNSET,
    preview_override: str | None | object = _UNSET,
) -> NoteOut:
    from sqlalchemy import inspect as sa_inspect

    if sa_inspect(note).expired_attributes:
        await db.refresh(note)
    if content_override is not _CONTENT_UNSET:
        set_committed_value(note, "content", content_override)
    if tags is None:
        tags = await NoteTagService.get_note_tags(db, note.id)
    if is_favorite is None:
        is_favorite = await NoteFavoriteService.is_favorited(db, user.id, note.id)
    if lock is _UNSET:
        lock = await NoteLockService.resolve_lock(db, note)
    if document is _DOC_UNSET:
        document = (
            await document_service.get_document(db, note.id)
            if note.note_type == "document" else None
        )
    locked = is_locked if is_locked is not None else lock is not None
    content = None if locked else (note.content if include_content else None)
    doc_meta = None
    if not locked and document is not None:
        doc_meta = DocumentOut(**document_service.build_document_meta(document))
    if locked:
        preview_text = None
    elif preview_override is not _UNSET:
        preview_text = preview_override  # type: ignore[assignment]
    elif document is not None:
        preview_text = note.description or document_service.preview_text(document)
    else:
        preview_text = note_preview_text(note)
    return NoteOut(
        id=note.id,
        note_no=note.note_no,
        title=note.title,
        note_type=note.note_type,
        content=content,
        document=doc_meta,
        folder_id=note.folder_id,
        description=note.description,
        status=note.status,
        is_pinned=note.is_pinned,
        is_deleted=note.is_deleted,
        deleted_at=note.deleted_at,
        is_encrypted=note.is_encrypted,
        is_locked=locked,
        locked_scope=lock[0] if lock else None,  # type: ignore[index]
        locked_id=lock[1] if lock else None,  # type: ignore[index]
        created_by=note.created_by,
        updated_by=note.updated_by,
        created_at=note.created_at,
        updated_at=note.updated_at,
        preview_text=preview_text,
        is_favorite=is_favorite,
        index_status=index_status,
        tags=[TagOut.model_validate(t) for t in tags],
    )


async def _enrich_notes_batch(
    db: AsyncSession, notes: list[Note], user: User, *, include_content: bool = True,
) -> list[NoteOut]:
    if not notes:
        return []
    note_ids = [n.id for n in notes]
    tags_map = await NoteTagService.get_tags_for_notes(db, note_ids)
    fav_ids = await NoteFavoriteService.get_favorited_note_ids(db, user.id, note_ids)
    parent_map, enc_ids = await _load_folder_maps(db, user.id)
    index_map = await _load_index_status_map(db, note_ids)
    doc_note_ids = [n.id for n in notes if n.note_type == "document"]
    doc_map = (
        await document_service.get_document_meta_map(db, doc_note_ids)
        if doc_note_ids else {}
    )
    locks = {n.id: _resolve_lock_fast(n, parent_map, enc_ids) for n in notes}

    preview_overrides: dict[UUID, object] = {}
    if not include_content:
        fallback_ids: list[UUID] = []
        for note in notes:
            if locks[note.id] is not None or note.note_type == "document":
                continue
            if note.description:
                preview_overrides[note.id] = note.description[:120]
                continue
            prefix = getattr(note, "_search_preview", _UNSET)
            if isinstance(prefix, str):
                preview_overrides[note.id] = _preview_from_search_prefix(note, prefix)
            elif prefix is None:
                fallback_ids.append(note.id)
        if fallback_ids:
            from app.services.note.rich_text_blocks import content_to_preview_text

            rows = await db.execute(
                select(Note.id, Note.content).where(Note.id.in_(fallback_ids)),
            )
            content_map = {row[0]: row[1] for row in rows.all()}
            for note in notes:
                if note.id in content_map:
                    raw_content = content_map[note.id]
                    preview_overrides[note.id] = (
                        content_to_preview_text(note.note_type, raw_content, max_chars=120)[:120]
                        if raw_content else ""
                    )

    return [
        await _enrich_note_out(
            db, note, user,
            tags=tags_map.get(note.id, []),
            is_favorite=note.id in fav_ids,
            include_content=include_content,
            lock=locks[note.id],
            index_status=index_map.get(str(note.id)),
            document=doc_map.get(str(note.id)),
            preview_override=preview_overrides.get(note.id, _UNSET),
        )
        for note in notes
    ]
