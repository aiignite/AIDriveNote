"""单篇笔记扩展子路由：加解密锁、收藏、双链、关联推荐、公开链接、修订与协作分享。"""
from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, Query, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import get_current_user, require_not_guest, require_write_scope
from app.database import get_db
from app.exceptions import BadRequestException, ForbiddenException, NotFoundException
from app.models.note import NoteShare
from app.models.user import User
from app.routers.note.common import (
    BacklinkOut,
    ChangePasswordBody,
    NoteLockOut,
    NoteOut,
    PasswordBody,
    PublicLinkOut,
    RagChunkOut,
    RelatedNoteOut,
    RevisionOut,
    ShareCreate,
    ShareOut,
    TagSuggestionOut,
    _CONTENT_UNSET,
    _assert_note_access,
    _assert_note_edit,
    _assert_note_owner,
    _enrich_note_out,
)
from app.services.auth_service import AuthService
from app.services.note import note_crypto
from app.services.note.note_enhance_service import (
    NoteFavoriteService,
    NoteLinkService,
    NoteRevisionService,
    NoteShareService,
    NoteTagService,
)
from app.services.note.note_lock_service import NoteLockService
from app.services.note.note_service import NoteService

router = APIRouter()


# ── 加密 / 解密 / 解锁（单篇笔记） ──


@router.post("/{note_id}/encrypt", response_model=NoteLockOut)
async def encrypt_note(
    note_id: UUID,
    body: PasswordBody,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    """给笔记设置密码并加密正文；返回解锁票据以便当次会话直接可读。"""
    note = await NoteService.get_note(db, note_id)
    if not note:
        raise NotFoundException("Note")
    _assert_note_owner(note, user)
    if note.note_type == "document":
        raise BadRequestException("文档笔记不支持单独加密（原文件不加密存储）")
    if note.is_encrypted:
        raise BadRequestException("文档已加密")
    if await NoteLockService.folder_is_locked(db, note.folder_id):
        raise BadRequestException("该文档已受所在加密文件夹保护，无需单独加密")
    password = body.password.strip()
    if len(password) < 4:
        raise BadRequestException("密码至少 4 位")
    plain = note.content
    key = await NoteLockService.encrypt_note(db, note, password)
    from app.services.note.collab_service import disable_collaboration

    await disable_collaboration(db, note, user)
    token = note_crypto.make_unlock_token(
        scope="note", target_id=note.id, user_id=user.id, key_b64=key,
    )
    out = await _enrich_note_out(
        db, note, user, lock=("note", note.id), is_locked=False, content_override=plain,
    )
    return NoteLockOut(note=out, unlock_token=token)


@router.post("/{note_id}/decrypt", response_model=NoteLockOut)
async def decrypt_note(
    note_id: UUID,
    body: PasswordBody,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    """取消笔记加密（需正确密码）。"""
    note = await NoteService.get_note(db, note_id)
    if not note:
        raise NotFoundException("Note")
    _assert_note_owner(note, user)
    if not note.is_encrypted:
        if await NoteLockService.folder_is_locked(db, note.folder_id):
            raise BadRequestException("该文档受所在文件夹加密保护，请在文件夹上取消加密")
        raise BadRequestException("文档未加密")
    remaining = NoteLockService.check_throttle(user.id, "note", note.id)
    if remaining:
        raise BadRequestException(f"尝试过于频繁，请 {remaining} 秒后再试")
    if not await NoteLockService.decrypt_note(db, note, body.password):
        NoteLockService.record_failure(user.id, "note", note.id)
        raise ForbiddenException("密码错误")
    NoteLockService.record_success(user.id, "note", note.id)
    out = await _enrich_note_out(db, note, user, lock=None)
    return NoteLockOut(note=out, unlock_token=None)


@router.post("/{note_id}/unlock", response_model=NoteLockOut)
async def unlock_note(
    note_id: UUID,
    body: PasswordBody,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """校验密码并返回解锁票据；票据覆盖笔记自身加密或所属加密文件夹。"""
    note = await NoteService.get_note(db, note_id)
    if not note:
        raise NotFoundException("Note")
    await _assert_note_access(db, note, user)
    lock = await NoteLockService.resolve_lock(db, note)
    if not lock:
        raise BadRequestException("文档未加密")
    scope, target_id = lock
    remaining = NoteLockService.check_throttle(user.id, scope, target_id)
    if remaining:
        raise BadRequestException(f"尝试过于频繁，请 {remaining} 秒后再试")
    key = await NoteLockService.verify_password(db, scope, target_id, body.password)
    if not key:
        NoteLockService.record_failure(user.id, scope, target_id)
        raise ForbiddenException("密码错误")
    NoteLockService.record_success(user.id, scope, target_id)
    token = note_crypto.make_unlock_token(
        scope=scope, target_id=target_id, user_id=user.id, key_b64=key,
    )
    plain = note_crypto.decrypt_content(note.content, key)
    out = await _enrich_note_out(
        db, note, user, lock=lock, is_locked=False,
        content_override=plain if plain is not None else _CONTENT_UNSET,
    )
    return NoteLockOut(note=out, unlock_token=token)


@router.post("/{note_id}/change-password", response_model=NoteLockOut)
async def change_note_password(
    note_id: UUID,
    body: ChangePasswordBody,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    """修改笔记加密密码（需提供原密码）。"""
    note = await NoteService.get_note(db, note_id)
    if not note:
        raise NotFoundException("Note")
    _assert_note_owner(note, user)
    if not note.is_encrypted:
        raise BadRequestException("文档未加密")
    new_password = body.new_password.strip()
    if len(new_password) < 4:
        raise BadRequestException("新密码至少 4 位")
    if not note.enc_verifier or not AuthService.verify_password(body.old_password, note.enc_verifier):
        raise ForbiddenException("原密码错误")
    old_key = note_crypto.derive_fernet_key(body.old_password, note.enc_salt or "")
    plain = note_crypto.decrypt_content(note.content, old_key)
    if plain is None:
        raise BadRequestException("解密失败，无法修改密码")
    new_salt = note_crypto.new_salt()
    new_key = note_crypto.derive_fernet_key(new_password, new_salt)
    note.enc_salt = new_salt
    note.enc_verifier = AuthService.hash_password(new_password)
    note.content = note_crypto.encrypt_content(plain, new_key)
    await db.commit()
    await db.refresh(note)
    token = note_crypto.make_unlock_token(
        scope="note", target_id=note.id, user_id=user.id, key_b64=new_key,
    )
    out = await _enrich_note_out(
        db, note, user, lock=("note", note.id), is_locked=False, content_override=plain,
    )
    return NoteLockOut(note=out, unlock_token=token)


# ── Note Tags & Favorites ──


@router.post("/{note_id}/tags/{tag_id}", status_code=status.HTTP_204_NO_CONTENT)
async def add_tag_to_note(
    note_id: UUID,
    tag_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    note = await NoteService.get_note(db, note_id)
    if not note:
        raise NotFoundException("Note")
    _assert_note_owner(note, user)
    ok = await NoteTagService.add_tag_to_note(db, note_id, tag_id, user.id)
    if not ok:
        raise NotFoundException("Tag")


@router.delete("/{note_id}/tags/{tag_id}", status_code=status.HTTP_204_NO_CONTENT)
async def remove_tag_from_note(
    note_id: UUID,
    tag_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    note = await NoteService.get_note(db, note_id)
    if not note:
        raise NotFoundException("Note")
    _assert_note_owner(note, user)
    await NoteTagService.remove_tag_from_note(db, note_id, tag_id)


@router.post("/{note_id}/favorite", status_code=status.HTTP_204_NO_CONTENT)
async def add_favorite(
    note_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    note = await NoteService.get_note(db, note_id)
    if not note:
        raise NotFoundException("Note")
    await _assert_note_access(db, note, user)
    await NoteFavoriteService.add_favorite(db, user.id, note_id)


@router.delete("/{note_id}/favorite", status_code=status.HTTP_204_NO_CONTENT)
async def remove_favorite(
    note_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    await NoteFavoriteService.remove_favorite(db, user.id, note_id)


# ── Backlinks, Related Notes & Tag Suggestions ──


@router.get("/{note_id}/backlinks", response_model=list[BacklinkOut])
async def get_backlinks(
    note_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    note = await NoteService.get_note(db, note_id)
    if not note:
        raise NotFoundException("Note")
    await _assert_note_access(db, note, user)
    return await NoteLinkService.get_backlinks(db, note_id)


@router.get("/{note_id}/related", response_model=list[RelatedNoteOut])
async def get_related_notes(
    note_id: UUID,
    limit: int = Query(6, ge=1, le=20),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    note = await NoteService.get_note(db, note_id)
    if not note:
        raise NotFoundException("Note")
    await _assert_note_access(db, note, user)
    from app.services.ai.related_service import RelatedNoteService

    return await RelatedNoteService.related(db, user.id, note, limit=limit)


@router.post("/{note_id}/related/{target_id}/link")
async def link_related_note(
    note_id: UUID,
    target_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    """在来源笔记末尾追加一条 `[[目标标题]]`，建立可解析的双向链接。"""
    source = await NoteService.get_note(db, note_id)
    target = await NoteService.get_note(db, target_id)
    if not source or not target:
        raise NotFoundException("Note")
    await _assert_note_edit(db, source, user)
    await _assert_note_access(db, target, user)

    updated, error = await NoteService.append_text(
        db, note_id, user.id, f"\n\n[[{target.title}]]",
    )
    if updated is None:
        raise BadRequestException(error or "该笔记类型不支持自动插入链接")
    return {"success": True, "noteId": str(note_id), "targetId": str(target_id)}


@router.get("/{note_id}/tag-suggestions", response_model=list[TagSuggestionOut])
async def suggest_tags(
    note_id: UUID,
    limit: int = Query(5, ge=1, le=10),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    note = await NoteService.get_note(db, note_id)
    if not note:
        raise NotFoundException("Note")
    await _assert_note_access(db, note, user)
    from app.services.note.tag_suggestion_service import TagSuggestionService

    return await TagSuggestionService.suggest(
        db, user.id, note, limit=limit,
        is_guest=bool(getattr(user, "is_guest", False)),
    )


# ── Public Read-Only Link & RAG Chunks ──


@router.post("/{note_id}/public-link", response_model=PublicLinkOut)
async def create_public_link(
    note_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_not_guest),
):
    await require_write_scope(user)
    note = await NoteService.get_note(db, note_id)
    if not note:
        raise NotFoundException("Note")
    await _assert_note_access(db, note, user)
    if note.is_encrypted or await NoteLockService.resolve_lock(db, note):
        raise BadRequestException("加密笔记不能创建公开链接")
    from app.services.note.public_link_service import NotePublicLinkService

    link = await NotePublicLinkService.create_or_get(db, note, user.id)
    return PublicLinkOut(
        token=link.token,
        expiresAt=link.expires_at.isoformat() if link.expires_at else None,
    )


@router.delete("/{note_id}/public-link")
async def revoke_public_link(
    note_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_not_guest),
):
    await require_write_scope(user)
    note = await NoteService.get_note(db, note_id)
    if not note:
        raise NotFoundException("Note")
    await _assert_note_access(db, note, user)
    from app.services.note.public_link_service import NotePublicLinkService

    removed = await NotePublicLinkService.revoke(db, note_id)
    return {"success": True, "revoked": removed}


@router.get("/{note_id}/chunks/{chunk_id}", response_model=RagChunkOut)
async def get_rag_chunk(
    note_id: UUID,
    chunk_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """AI 引用跳转：取回被引用的块原文，供编辑器定位与校验。"""
    note = await NoteService.get_note(db, note_id)
    if not note:
        raise NotFoundException("Note")
    await _assert_note_access(db, note, user)
    from app.services.ai.rag_v2_service import RagV2Service

    chunk = await RagV2Service.get_chunk(db, user.id, note_id, chunk_id)
    if chunk is None:
        raise NotFoundException("RAG chunk")
    return chunk


# ── Revisions ──


@router.get("/{note_id}/revisions", response_model=list[RevisionOut])
async def list_revisions(
    note_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    note = await NoteService.get_note(db, note_id)
    if not note:
        raise NotFoundException("Note")
    await _assert_note_access(db, note, user)
    return await NoteRevisionService.list_revisions(db, note_id)


@router.post("/{note_id}/revisions/{revision_id}/restore", response_model=NoteOut)
async def restore_revision(
    note_id: UUID,
    revision_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    note = await NoteService.get_note(db, note_id)
    if not note:
        raise NotFoundException("Note")
    await _assert_note_edit(db, note, user)
    from app.services.note.collab_service import (
        apply_collaboration_content,
        is_collaboration_enabled,
    )

    if await is_collaboration_enabled(db, note_id):
        revision = await NoteRevisionService.get_revision(db, revision_id)
        if revision is None or revision.note_id != note_id:
            raise NotFoundException("Revision")
        await NoteRevisionService.create_revision(
            db, note, user.id, "恢复前快照", pinned=True,
        )
        await apply_collaboration_content(
            db, note_id, revision.content_snapshot, changed_by=user.id,
        )
        await db.refresh(note)
        note.title = revision.title
        note.description = revision.description
        note.updated_by = user.id
        await db.commit()
        item = note
    else:
        item = await NoteRevisionService.restore_revision(db, note_id, revision_id, user.id)
    if not item:
        raise NotFoundException("Revision")
    return await _enrich_note_out(db, item, user)


# ── Shares（附带协作者姓名与邮箱，供分享面板直观展示） ──


async def _enrich_shares(db: AsyncSession, shares: list[NoteShare]) -> list[ShareOut]:
    if not shares:
        return []
    user_ids = [s.shared_with_user_id for s in shares]
    rows = (
        await db.execute(
            select(User.id, User.name, User.email).where(User.id.in_(user_ids))
        )
    ).all()
    user_map = {r[0]: (r[1], r[2]) for r in rows}
    result: list[ShareOut] = []
    for share in shares:
        u_info = user_map.get(share.shared_with_user_id)
        result.append(
            ShareOut(
                id=share.id,
                note_id=share.note_id,
                shared_with_user_id=share.shared_with_user_id,
                shared_with_name=u_info[0] if u_info else None,
                shared_with_email=u_info[1] if u_info else None,
                permission=share.permission,
                created_by=share.created_by,
                created_at=share.created_at,
            )
        )
    return result


@router.get("/{note_id}/shares", response_model=list[ShareOut])
async def list_shares(
    note_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_not_guest),
):
    note = await NoteService.get_note(db, note_id)
    if not note:
        raise NotFoundException("Note")
    _assert_note_owner(note, user)
    shares = await NoteShareService.list_shares(db, note_id)
    return await _enrich_shares(db, shares)


@router.post("/{note_id}/shares", response_model=ShareOut, status_code=status.HTTP_201_CREATED)
async def add_share(
    note_id: UUID,
    body: ShareCreate,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_not_guest),
):
    await require_write_scope(user)
    note = await NoteService.get_note(db, note_id)
    if not note:
        raise NotFoundException("Note")
    _assert_note_owner(note, user)
    if body.permission not in ("view", "edit"):
        raise BadRequestException("Invalid permission")
    if body.shared_with_user_id == user.id:
        raise BadRequestException("不能将笔记分享给自己")
    share = await NoteShareService.add_share(
        db, note_id, body.shared_with_user_id, body.permission, user.id,
    )
    enriched = await _enrich_shares(db, [share])
    return enriched[0]


@router.delete("/{note_id}/shares/{shared_user_id}", status_code=status.HTTP_204_NO_CONTENT)
async def remove_share(
    note_id: UUID,
    shared_user_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_not_guest),
):
    await require_write_scope(user)
    note = await NoteService.get_note(db, note_id)
    if not note:
        raise NotFoundException("Note")
    _assert_note_owner(note, user)
    ok = await NoteShareService.remove_share(db, note_id, shared_user_id)
    if not ok:
        raise NotFoundException("Share")
    from app.services.note.collab_service import collab_server

    await collab_server.disconnect_note_user(note_id, shared_user_id)
