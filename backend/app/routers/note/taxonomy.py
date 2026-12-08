"""笔记分类组织子路由：标签、文件夹（含文件夹加解密）与模板管理。"""
from __future__ import annotations

from typing import Optional
from uuid import UUID

from fastapi import APIRouter, Depends, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import get_current_user, require_write_scope
from app.database import get_db
from app.exceptions import BadRequestException, ForbiddenException, NotFoundException
from app.models.note.note import NoteFolder
from app.models.user import User
from app.routers.note.common import (
    CreateFromTemplateBody,
    FolderCreate,
    FolderLockOut,
    FolderOut,
    FolderUpdate,
    NoteOut,
    PasswordBody,
    TagCreate,
    TagOut,
    TagUpdate,
    TemplateCreate,
    TemplateOut,
    TemplateUpdate,
    _assert_folder_mutable,
    _assert_folder_owner,
    _enrich_note_out,
)
from app.services.note import note_crypto
from app.services.note.note_enhance_service import NoteTagService
from app.services.note.note_lock_service import NoteLockService
from app.services.note.note_service import NoteFolderService, NoteTemplateService

router = APIRouter()


# ── Tags ──


@router.get("/tags/list", response_model=list[TagOut])
async def list_tags(
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    return await NoteTagService.list_tags(db, user.id)


@router.post("/tags", response_model=TagOut, status_code=status.HTTP_201_CREATED)
async def create_tag(
    body: TagCreate,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    return await NoteTagService.create_tag(db, user.id, body.name, body.color or "#6b7280")


@router.patch("/tags/{tag_id}", response_model=TagOut)
async def update_tag(
    tag_id: UUID,
    body: TagUpdate,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    item = await NoteTagService.update_tag(db, tag_id, user.id, body.model_dump(exclude_unset=True))
    if not item:
        raise NotFoundException("Tag")
    return item


@router.delete("/tags/{tag_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_tag(
    tag_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    ok = await NoteTagService.delete_tag(db, tag_id, user.id)
    if not ok:
        raise NotFoundException("Tag")


# ── Folders ──


@router.get("/folders/list", response_model=list[FolderOut])
async def list_folders(
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    return await NoteFolderService.list_folders(db, user.id)


@router.post("/folders", response_model=FolderOut, status_code=status.HTTP_201_CREATED)
async def create_folder(
    body: FolderCreate,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    data = body.model_dump()
    data["user_id"] = user.id
    return await NoteFolderService.create_folder(db, data)


@router.patch("/folders/{folder_id}", response_model=FolderOut)
async def update_folder(
    folder_id: UUID,
    body: FolderUpdate,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    folder = await NoteFolderService.get_folder(db, folder_id)
    if not folder:
        raise NotFoundException("Folder")
    _assert_folder_owner(folder, user)
    payload = body.model_dump(exclude_unset=True)
    if folder.is_system and "parent_id" in payload and payload["parent_id"] != folder.parent_id:
        _assert_folder_mutable(folder)
    item = await NoteFolderService.update_folder(db, folder_id, payload)
    if not item:
        raise NotFoundException("Folder")
    return item


@router.delete("/folders/{folder_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_folder(
    folder_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    folder = await NoteFolderService.get_folder(db, folder_id)
    if not folder:
        raise NotFoundException("Folder")
    _assert_folder_owner(folder, user)
    _assert_folder_mutable(folder)
    descendant_ids = await NoteFolderService._collect_descendant_folder_ids(db, folder_id)
    if descendant_ids:
        protected = await db.execute(
            select(NoteFolder.id).where(
                NoteFolder.id.in_(descendant_ids),
                NoteFolder.is_system == True,  # noqa: E712
            ),
        )
        if protected.first() is not None:
            raise BadRequestException("文件夹内包含受保护的系统文件夹，不能删除")
    ok = await NoteFolderService.delete_folder(db, folder_id)
    if not ok:
        raise NotFoundException("Folder")


@router.post("/folders/{folder_id}/encrypt", response_model=FolderLockOut)
async def encrypt_folder(
    folder_id: UUID,
    body: PasswordBody,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    """加密文件夹：为子树内笔记用同一密钥重新加密正文。"""
    folder = await NoteFolderService.get_folder(db, folder_id)
    if not folder:
        raise NotFoundException("Folder")
    _assert_folder_owner(folder, user)
    _assert_folder_mutable(folder)
    if folder.is_encrypted:
        raise BadRequestException("文件夹已加密")
    if await NoteLockService.folder_is_locked(db, folder.parent_id):
        raise BadRequestException("父文件夹已加密，无需重复加密")
    password = body.password.strip()
    if len(password) < 4:
        raise BadRequestException("密码至少 4 位")
    key, affected = await NoteLockService.encrypt_folder(db, folder, password)
    token = note_crypto.make_unlock_token(
        scope="folder", target_id=folder.id, user_id=user.id, key_b64=key,
    )
    return FolderLockOut(
        folder=FolderOut.model_validate(folder), unlock_token=token, affected=affected,
    )


@router.post("/folders/{folder_id}/unlock", response_model=FolderLockOut)
async def unlock_folder(
    folder_id: UUID,
    body: PasswordBody,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """校验文件夹密码并返回解锁票据（只读会话可正常解锁读取）。"""
    folder = await NoteFolderService.get_folder(db, folder_id)
    if not folder:
        raise NotFoundException("Folder")
    _assert_folder_owner(folder, user)
    if not folder.is_encrypted:
        raise BadRequestException("文件夹未加密")
    remaining = NoteLockService.check_throttle(user.id, "folder", folder.id)
    if remaining:
        raise BadRequestException(f"尝试过于频繁，请 {remaining} 秒后再试")
    key = await NoteLockService.verify_password(db, "folder", folder.id, body.password)
    if not key:
        NoteLockService.record_failure(user.id, "folder", folder.id)
        raise ForbiddenException("密码错误")
    NoteLockService.record_success(user.id, "folder", folder.id)
    token = note_crypto.make_unlock_token(
        scope="folder", target_id=folder.id, user_id=user.id, key_b64=key,
    )
    return FolderLockOut(folder=FolderOut.model_validate(folder), unlock_token=token)


@router.post("/folders/{folder_id}/decrypt", response_model=FolderLockOut)
async def decrypt_folder(
    folder_id: UUID,
    body: PasswordBody,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    """取消文件夹加密：还原子树内用文件夹密钥加密的笔记正文。"""
    folder = await NoteFolderService.get_folder(db, folder_id)
    if not folder:
        raise NotFoundException("Folder")
    _assert_folder_owner(folder, user)
    if not folder.is_encrypted:
        raise BadRequestException("文件夹未加密")
    remaining = NoteLockService.check_throttle(user.id, "folder", folder.id)
    if remaining:
        raise BadRequestException(f"尝试过于频繁，请 {remaining} 秒后再试")
    affected = await NoteLockService.decrypt_folder(db, folder, body.password)
    if affected < 0:
        NoteLockService.record_failure(user.id, "folder", folder.id)
        raise ForbiddenException("密码错误")
    NoteLockService.record_success(user.id, "folder", folder.id)
    return FolderLockOut(folder=FolderOut.model_validate(folder), affected=affected)


# ── Templates（按 user_id 隔离私有模板，内置模板全局只读） ──


@router.get("/templates/list", response_model=list[TemplateOut])
async def list_templates(
    note_type: Optional[str] = None,
    search: Optional[str] = None,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    return await NoteTemplateService.list_templates(
        db, note_type=note_type, search=search, user_id=user.id,
    )


@router.get("/templates/{template_id}", response_model=TemplateOut)
async def get_template(
    template_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    item = await NoteTemplateService.get_template(db, template_id, user_id=user.id)
    if not item:
        raise NotFoundException("Template")
    return item


@router.post("/templates", response_model=TemplateOut, status_code=status.HTTP_201_CREATED)
async def create_template(
    body: TemplateCreate,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    data = body.model_dump()
    data["created_by"] = user.id
    data["updated_by"] = user.id
    data["user_id"] = user.id
    return await NoteTemplateService.create_template(db, data)


@router.patch("/templates/{template_id}", response_model=TemplateOut)
async def update_template(
    template_id: UUID,
    body: TemplateUpdate,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    data = body.model_dump(exclude_unset=True)
    data["updated_by"] = user.id
    item = await NoteTemplateService.update_template(
        db, template_id, data, user_id=user.id,
    )
    if not item:
        raise NotFoundException("Template")
    return item


@router.delete("/templates/{template_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_template(
    template_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    ok = await NoteTemplateService.delete_template(db, template_id, user_id=user.id)
    if not ok:
        raise NotFoundException("Template")


@router.post("/templates/create-from", response_model=NoteOut, status_code=status.HTTP_201_CREATED)
async def create_note_from_template(
    body: CreateFromTemplateBody,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    note = await NoteTemplateService.create_note_from_template(
        db, body.template_id, user.id,
        folder_id=body.folder_id, title=body.title,
    )
    if not note:
        raise NotFoundException("Template")
    return await _enrich_note_out(db, note, user)
