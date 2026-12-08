"""Note Management router – 笔记核心 CRUD、检索、资产与文档入口（聚合 taxonomy / sharing 子路由）。"""
from __future__ import annotations

import logging
from typing import Optional
from uuid import UUID

from fastapi import APIRouter, Depends, File, Form, Header, Query, UploadFile, status
from fastapi.responses import FileResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import get_current_user, require_write_scope
from app.config import get_settings
from app.database import get_db
from app.exceptions import BadRequestException, ForbiddenException, NotFoundException
from app.models.note.document import NoteDocument
from app.models.note.note import Note
from app.models.user import User
from app.routers.note.common import (
    NOTE_TYPES,
    AssetOut,
    BacklinkOut,
    ChangePasswordBody,
    CreateFromTemplateBody,
    DocumentOut,
    FolderCreate,
    FolderLockOut,
    FolderOut,
    FolderUpdate,
    NoteAppend,
    NoteCreate,
    NoteListOut,
    NoteLockOut,
    NoteOut,
    NoteType,
    NoteUpdate,
    PasswordBody,
    PublicLinkOut,
    RagChunkOut,
    RelatedNoteOut,
    RevisionOut,
    SearchKnowledgeOut,
    SearchResultOut,
    ShareCreate,
    ShareOut,
    TagCreate,
    TagOut,
    TagSuggestionOut,
    TagUpdate,
    TemplateCreate,
    TemplateOut,
    TemplateUpdate,
    _CONTENT_UNSET,
    _assert_folder_mutable,
    _assert_folder_owner,
    _assert_note_access,
    _assert_note_edit,
    _assert_note_owner,
    _enrich_note_out,
    _enrich_notes_batch,
    _load_index_status_map,
)
from app.routers.note.sharing import router as sharing_router
from app.routers.note.taxonomy import router as taxonomy_router
from app.services.note import document_service, document_storage, note_crypto
from app.services.note.link_parser import build_search_text
from app.services.note.note_asset_service import MAX_IMAGE_BYTES, NoteAssetService, read_asset
from app.services.note.note_enhance_service import NoteSearchService, highlight_snippet
from app.services.note.note_lock_service import NoteLockService
from app.services.note.note_service import NoteService

router = APIRouter(prefix="/notes", tags=["Notes"])
logger = logging.getLogger(__name__)


# ── Static Collection & Search Endpoints（必须先于 /{note_id} 注册） ──


@router.get("", response_model=NoteListOut)
async def list_notes(
    skip: int = Query(0, ge=0),
    limit: int = Query(100, ge=1, le=500),
    search: Optional[str] = None,
    note_type: Optional[str] = None,
    folder_id: Optional[str] = None,
    status: Optional[str] = None,
    is_pinned: Optional[bool] = None,
    is_favorite: Optional[bool] = None,
    tag_ids: Optional[str] = None,
    include_shared: bool = False,
    include_content: bool = False,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    parsed_tag_ids = [UUID(t) for t in tag_ids.split(",")] if tag_ids else None
    items, total = await NoteService.list_notes(
        db,
        skip=skip,
        limit=limit,
        search=search,
        note_type=note_type,
        folder_id=UUID(folder_id) if folder_id else None,
        user_id=user.id,
        status=status,
        is_pinned=is_pinned,
        is_favorite=is_favorite,
        tag_ids=parsed_tag_ids,
        include_shared=include_shared,
        include_content=include_content,
    )
    enriched = await _enrich_notes_batch(db, items, user, include_content=include_content)
    return NoteListOut(items=enriched, total=total)


@router.get("/trash/list", response_model=NoteListOut)
async def list_trash_notes(
    skip: int = Query(0, ge=0),
    limit: int = Query(100, ge=1, le=500),
    search: Optional[str] = None,
    include_content: bool = False,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    items, total = await NoteService.list_trash_notes(
        db,
        user_id=user.id,
        skip=skip,
        limit=limit,
        search=search,
        include_content=include_content,
    )
    enriched = await _enrich_notes_batch(db, items, user, include_content=include_content)
    return NoteListOut(items=enriched, total=total)


async def _knowledge_search_meta(
    db: AsyncSession, note_ids: list[UUID],
) -> dict[str, SearchKnowledgeOut]:
    """给搜索结果补充知识卡摘要/关键词/来源；每篇笔记只取最新一张已批准卡。"""
    if not note_ids:
        return {}
    from app.models.knowledge import IngestDocument, KnowledgeCard

    rows = await db.execute(
        select(KnowledgeCard, IngestDocument)
        .join(IngestDocument, IngestDocument.id == KnowledgeCard.document_id)
        .where(
            KnowledgeCard.note_id.in_(note_ids),
            KnowledgeCard.status.in_(["approved", "merged"]),
        )
        .order_by(KnowledgeCard.decided_at.desc())
    )
    result: dict[str, SearchKnowledgeOut] = {}
    for card, doc in rows.all():
        key = str(card.note_id)
        if key in result:
            continue
        payload = card.payload or {}
        result[key] = SearchKnowledgeOut(
            summary=(card.summary or "")[:300] or None,
            keywords=[str(item) for item in payload.get("keywords") or []][:8],
            source_type=doc.source_type,
            knowledge_type=card.knowledge_type,
            confidence=card.confidence,
        )
    return result


@router.get("/search/fulltext", response_model=SearchResultOut)
async def search_notes_fulltext(
    q: str,
    skip: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=100),
    include_content: bool = False,
    include_shared: bool = False,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    items, total = await NoteSearchService.full_text_search(
        db, user_id=user.id, query=q, skip=skip, limit=limit,
        include_shared=include_shared,
    )
    enriched = await _enrich_notes_batch(db, items, user, include_content=include_content)
    highlights = {
        str(n.id): highlight_snippet(
            n.search_text or build_search_text(n.title, n.description, n.content, n.note_type),
            q,
            max_len=200,
        )
        for n in items
    }
    knowledge = await _knowledge_search_meta(db, [n.id for n in items])
    return SearchResultOut(
        items=enriched, total=total, highlights=highlights, knowledge=knowledge,
    )


# 挂载标签 / 文件夹 / 模板等静态前缀子路由（必须先于 /{note_id}）
router.include_router(taxonomy_router)


# ── 图片资产与文档笔记（必须先于 /{note_id}） ──


@router.post("/assets", response_model=AssetOut, status_code=status.HTTP_201_CREATED)
async def upload_note_asset(
    file: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    """上传图片资产，返回可写入正文的相对 URL（SHA-256 内容寻址去重）。"""
    payload = await file.read()
    if len(payload) > MAX_IMAGE_BYTES:
        raise BadRequestException(
            f"图片过大（{len(payload) / 1024 / 1024:.1f}MB > {MAX_IMAGE_BYTES / 1024 / 1024:.0f}MB）",
        )
    result = await NoteAssetService.store_image(
        db, user.id, payload, file.content_type or "",
    )
    return AssetOut(**result)


@router.get("/assets/{asset_name}")
async def get_note_asset(asset_name: str):
    """读取图片资产（严格校验 64 位十六进制 SHA-256 文件名）。"""
    path, mime = await read_asset(f"/notes/assets/{asset_name}")
    return FileResponse(path, media_type=mime)


async def _auto_ingest_document_note(
    db: AsyncSession,
    user_id: UUID,
    note_id: UUID,
) -> None:
    """上传文档笔记后直接送入知识管线：正文已解析，只需入队蒸馏。"""
    if not get_settings().KNOWLEDGE_INGEST_ENABLED:
        return
    row = (
        await db.execute(
            select(
                Note.title,
                NoteDocument.extracted_text,
                NoteDocument.sha256,
                NoteDocument.mime,
                NoteDocument.file_name,
            )
            .join(NoteDocument, NoteDocument.note_id == Note.id)
            .where(Note.id == note_id)
        )
    ).first()
    if row is None:
        return
    note_title, extracted_text, sha256, mime, file_name = row
    text = (extracted_text or "").strip()
    if not text:
        return
    from app.services.knowledge.ingest_service import ingest

    try:
        await ingest(
            db,
            user_id,
            source_type="upload",
            external_id=f"note-doc:{sha256}",
            title=note_title,
            text=text,
            mime=mime,
            raw_meta={"filename": file_name, "noteId": str(note_id)},
            document_note_id=note_id,
        )
    except Exception:  # noqa: BLE001 — 自动蒸馏失败不应阻断上传
        logger.warning("文档笔记自动入库失败: %s", note_id, exc_info=True)


@router.post("/documents", response_model=NoteOut, status_code=status.HTTP_201_CREATED)
async def upload_document_note(
    file: UploadFile = File(...),
    title: Optional[str] = Form(None),
    folder_id: Optional[UUID] = Form(None),
    description: Optional[str] = Form(None),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    """上传 PDF / Office / HTML，创建文档笔记并抽取正文。"""
    payload = await file.read()
    limit = document_storage.max_document_bytes()
    if len(payload) > limit:
        raise BadRequestException(
            f"文件过大（{len(payload) / 1024 / 1024:.1f}MB > {limit / 1024 / 1024:.0f}MB）",
        )
    from app.services.guest_quota_service import GuestQuotaService

    await GuestQuotaService.ensure_storage(db, user, len(payload))
    note, document = await document_service.create_document_note(
        db,
        user.id,
        data=payload,
        filename=file.filename or "document",
        folder_id=folder_id,
        title=title,
        description=description,
    )
    await _auto_ingest_document_note(db, user.id, note.id)
    await db.refresh(document)
    return await _enrich_note_out(db, note, user, document=document)


# ── Daily Note / Review（静态前缀，先于 /{note_id}） ──


@router.get("/daily/today", response_model=NoteOut)
async def get_daily_note(
    date: Optional[str] = Query(None, description="YYYY-MM-DD，默认今天"),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    from app.services.note.daily_service import DailyNoteService

    note = await DailyNoteService.ensure_daily_note(db, user.id, date)
    enriched = await _enrich_notes_batch(db, [note], user, include_content=True)
    return enriched[0]


@router.post("/daily/review")
async def daily_review(
    date: Optional[str] = Query(None, description="YYYY-MM-DD，默认今天"),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    from app.services.note.daily_service import DailyNoteService

    return await DailyNoteService.build_review(
        db, user.id, date, is_guest=bool(getattr(user, "is_guest", False)),
    )


# ── Core Single-Note CRUD ──


@router.post("", response_model=NoteOut, status_code=status.HTTP_201_CREATED)
async def create_note(
    body: NoteCreate,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    data = body.model_dump()
    if data.get("note_type") == "document":
        raise BadRequestException("请使用 /notes/documents 上传文档创建笔记")
    data["created_by"] = user.id
    data["updated_by"] = user.id
    note = await NoteService.create_note(db, data)
    return await _enrich_note_out(db, note, user)


@router.get("/{note_id}/document")
async def download_note_document(
    note_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
    x_note_unlock: Optional[str] = Header(default=None, alias="X-Note-Unlock"),
):
    """下载/读取文档笔记的原文件；锁定态必须带有效解锁票据。"""
    note = await NoteService.get_note(db, note_id)
    if not note:
        raise NotFoundException("Note")
    await _assert_note_access(db, note, user)
    lock = await NoteLockService.resolve_lock(db, note)
    if lock and not NoteLockService.resolve_key_from_token(lock, x_note_unlock, user.id):
        raise ForbiddenException("文档已加密，请先解锁")

    document = await document_service.get_document(db, note_id)
    if document is None:
        raise NotFoundException("Document")
    path = document_storage.resolve_path(document.storage_path)
    if path is None:
        raise NotFoundException("Document file")
    return FileResponse(
        path,
        media_type=document.mime,
        filename=document.file_name,
        content_disposition_type="attachment",
        headers={
            "X-Content-Type-Options": "nosniff",
            "X-Frame-Options": "DENY",
            "Content-Security-Policy": "sandbox; default-src 'none'",
            "Cache-Control": "private, no-cache",
            "ETag": f'"{document.etag}"',
        },
    )


@router.get("/{note_id}", response_model=NoteOut)
async def get_note(
    note_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
    x_note_unlock: Optional[str] = Header(default=None, alias="X-Note-Unlock"),
):
    item = await NoteService.get_note(db, note_id)
    if not item:
        raise NotFoundException("Note")
    await _assert_note_access(db, item, user)
    index_status = (await _load_index_status_map(db, [item.id])).get(str(item.id))
    lock = await NoteLockService.resolve_lock(db, item)
    if lock:
        key = NoteLockService.resolve_key_from_token(lock, x_note_unlock, user.id)
        if key:
            plain = note_crypto.decrypt_content(item.content, key)
            if plain is not None:
                return await _enrich_note_out(
                    db, item, user, lock=lock, is_locked=False,
                    index_status=index_status, content_override=plain,
                )
    return await _enrich_note_out(db, item, user, lock=lock, index_status=index_status)


@router.patch("/{note_id}", response_model=NoteOut)
async def update_note(
    note_id: UUID,
    body: NoteUpdate,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
    x_note_unlock: Optional[str] = Header(default=None, alias="X-Note-Unlock"),
):
    data = body.model_dump(exclude_unset=True)
    data["updated_by"] = user.id
    existing = await NoteService.get_note(db, note_id)
    if not existing:
        raise NotFoundException("Note")
    await _assert_note_edit(db, existing, user)

    if existing.note_type == "document":
        if data.get("content") is not None:
            raise BadRequestException("文档笔记不支持编辑正文")
        if "note_type" in data and data["note_type"] != "document":
            raise BadRequestException("文档笔记不能变更类型")
    elif data.get("note_type") == "document":
        raise BadRequestException("普通笔记不能变更为文档笔记")

    lock = await NoteLockService.resolve_lock(db, existing)
    if lock:
        key = NoteLockService.resolve_key_from_token(lock, x_note_unlock, user.id)
        if not key:
            raise ForbiddenException("文档已加密，请先解锁")
        if "folder_id" in data and data["folder_id"] != existing.folder_id:
            if lock[0] == "folder":
                target_lock = await NoteLockService.folder_lock(db, data["folder_id"])
                if target_lock != lock:
                    raise BadRequestException("请先取消文件夹加密，再移动该文档")
            elif await NoteLockService.folder_is_locked(db, data["folder_id"]):
                raise BadRequestException("请先对文档自身加密，再移入加密文件夹")
        if "content" in data:
            data["content"] = note_crypto.encrypt_content(data["content"], key)
        item = await NoteService.update_note(
            db, note_id, data, save_revision=False, skip_derived=True,
        )
        if not item:
            raise NotFoundException("Note")
        content_override: object = _CONTENT_UNSET
        if "content" in data:
            content_override = note_crypto.decrypt_content(item.content, key)
        return await _enrich_note_out(
            db, item, user, lock=lock, is_locked=False, content_override=content_override,
        )

    item = await NoteService.update_note(
        db, note_id, data, save_revision=existing.note_type != "document",
    )
    if not item:
        raise NotFoundException("Note")
    return await _enrich_note_out(db, item, user)


@router.delete("/{note_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_note(
    note_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    existing = await NoteService.get_note(db, note_id)
    if not existing:
        raise NotFoundException("Note")
    _assert_note_owner(existing, user)
    ok = await NoteService.delete_note(db, note_id)
    if not ok:
        raise NotFoundException("Note")


@router.post("/{note_id}/duplicate", response_model=NoteOut, status_code=status.HTTP_201_CREATED)
async def duplicate_note(
    note_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    original = await NoteService.get_note(db, note_id)
    if not original:
        raise NotFoundException("Note")
    _assert_note_owner(original, user)
    if await NoteLockService.resolve_lock(db, original):
        raise BadRequestException("加密文档不支持复制")
    copied = await NoteService.duplicate_note(db, note_id, user.id)
    if not copied:
        raise NotFoundException("Note")
    if original.note_type == "document":
        await document_service.duplicate_document(db, note_id, copied.id)
    return await _enrich_note_out(db, copied, user)


@router.post("/{note_id}/append", response_model=NoteOut)
async def append_to_note(
    note_id: UUID,
    body: NoteAppend,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    """向笔记末尾追加内容（仅支持 markdown / rich_text）。"""
    existing = await NoteService.get_note(db, note_id)
    if not existing:
        raise NotFoundException("Note")
    await _assert_note_edit(db, existing, user)
    if await NoteLockService.resolve_lock(db, existing):
        raise ForbiddenException("加密文档不支持追加内容")
    item, error = await NoteService.append_text(db, note_id, user.id, body.text)
    if error or item is None:
        raise BadRequestException(error or "追加失败")
    return await _enrich_note_out(db, item, user)


@router.post("/{note_id}/restore", response_model=NoteOut)
async def restore_note(
    note_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    existing = await NoteService.get_note_any(db, note_id)
    if not existing:
        raise NotFoundException("Note")
    _assert_note_owner(existing, user)
    item = await NoteService.restore_note(db, note_id)
    if not item:
        raise NotFoundException("Note")
    return await _enrich_note_out(db, item, user)


@router.delete("/{note_id}/permanent", status_code=status.HTTP_204_NO_CONTENT)
async def permanently_delete_note(
    note_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    existing = await NoteService.get_note_any(db, note_id)
    if not existing:
        raise NotFoundException("Note")
    _assert_note_owner(existing, user)
    if not existing.is_deleted:
        raise BadRequestException("请先将笔记移入回收站，再永久删除")
    await document_service.delete_document_for_note(db, note_id)
    ok = await NoteService.permanently_delete_note(db, note_id)
    if not ok:
        raise NotFoundException("Note")


# 挂载单篇笔记扩展子路由（加解密锁、标签绑定、收藏、双链、修订、分享与公开链接）
router.include_router(sharing_router)

__all__ = [
    "NOTE_TYPES",
    "AssetOut",
    "BacklinkOut",
    "ChangePasswordBody",
    "CreateFromTemplateBody",
    "DocumentOut",
    "FolderCreate",
    "FolderLockOut",
    "FolderOut",
    "FolderUpdate",
    "NoteAppend",
    "NoteCreate",
    "NoteListOut",
    "NoteLockOut",
    "NoteOut",
    "NoteType",
    "NoteUpdate",
    "PasswordBody",
    "PublicLinkOut",
    "RagChunkOut",
    "RelatedNoteOut",
    "RevisionOut",
    "SearchKnowledgeOut",
    "SearchResultOut",
    "ShareCreate",
    "ShareOut",
    "TagCreate",
    "TagOut",
    "TagSuggestionOut",
    "TagUpdate",
    "TemplateCreate",
    "TemplateOut",
    "TemplateUpdate",
    "_assert_folder_mutable",
    "_assert_folder_owner",
    "_assert_note_access",
    "_assert_note_edit",
    "_assert_note_owner",
    "router",
]
