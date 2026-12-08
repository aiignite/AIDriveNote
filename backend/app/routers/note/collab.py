"""Yjs collaboration WebSocket and rollout management API."""
from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, WebSocket, WebSocketDisconnect
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import get_current_user, require_write_scope, token_scopes
from app.config import get_settings
from app.database import get_db
from app.exceptions import BadRequestException, ForbiddenException, NotFoundException
from app.models.user import User
from app.services.note.collab_service import (
    CollaborationWebSocket,
    apply_collaboration_content,
    collab_model,
    collab_server,
    disable_collaboration,
    enable_collaboration,
    is_collaboration_enabled,
    require_note_permission,
)
from app.services.note.note_service import NoteService

router = APIRouter(prefix="/notes", tags=["Note collaboration"])


async def _handshake_user(
    websocket: WebSocket,
    db: AsyncSession = Depends(get_db),
) -> User:
    # Native browser WebSockets cannot set Authorization. Prefer the
    # Sec-WebSocket-Protocol carrier (not normally written to access logs), with
    # a query-token fallback for non-browser clients and proxy compatibility.
    token: str | None = websocket.query_params.get("access_token")
    authorization = websocket.headers.get("authorization", "")
    if authorization.lower().startswith("bearer "):
        token = authorization[7:]
    for protocol in websocket.headers.get("sec-websocket-protocol", "").split(","):
        protocol = protocol.strip()
        if protocol.startswith("bearer."):
            token = protocol[len("bearer."):]
            break
    settings = get_settings()
    sso_cookie = (
        websocket.cookies.get("aidrive_token")
        if settings.SSO_ENABLED and settings.SSO_SECRET_KEY else None
    )
    return await get_current_user((sso_cookie, token), db)


@router.websocket("/{note_id}/collab")
async def collaborate(
    websocket: WebSocket,
    note_id: UUID,
    user: User = Depends(_handshake_user),
    db: AsyncSession = Depends(get_db),
):
    note, permission = await require_note_permission(db, note_id, user)
    read_only = permission == "view"
    # Preserve the PAT scope attached by authenticate; periodically reloaded
    # User objects do not carry this non-ORM attribute.
    scopes = token_scopes(user)
    protocol = next(
        (p.strip() for p in websocket.headers.get("sec-websocket-protocol", "").split(",")
         if p.strip().startswith("bearer.")),
        None,
    )
    await websocket.accept(subprotocol=protocol)
    await collab_server.ensure_started()
    channel = CollaborationWebSocket(
        websocket,
        str(note_id),
        note_id=note_id,
        user_id=user.id,
        read_only=read_only,
    )
    channel.token_scopes = scopes
    try:
        await collab_server.serve(channel)
    except WebSocketDisconnect:
        pass


@router.post("/{note_id}/collab/enable")
async def enable(
    note_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    note = await NoteService.get_note(db, note_id)
    if note is None:
        raise NotFoundException("Note")
    await enable_collaboration(db, note, user)
    return await status(note_id, db, user)


@router.post("/{note_id}/collab/disable")
async def disable(
    note_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    note = await NoteService.get_note(db, note_id)
    if note is None:
        raise NotFoundException("Note")
    await disable_collaboration(db, note, user)
    return await status(note_id, db, user)


@router.get("/{note_id}/collab")
async def status(
    note_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    note = await NoteService.get_note(db, note_id)
    if note is None:
        raise NotFoundException("Note")
    from app.services.note.note_enhance_service import NoteShareService

    if note.created_by and note.created_by != user.id:
        if not await NoteShareService.user_can_access(db, note, user.id):
            raise ForbiddenException("Note")
    if await is_collaboration_enabled(db, note_id):
        await require_note_permission(db, note_id, user)
    model = collab_model()
    result = await db.execute(select(model).where(model.note_id == note_id))
    document = result.scalar_one_or_none()
    room = collab_server.rooms.get(str(note_id))
    return {
        "note_id": str(note_id),
        "enabled": bool(document and document.collab_enabled),
        "version": document.version if document else 0,
        "state_bytes": len(document.yjs_state or b"") if document else 0,
        "active_connections": len(room.clients) if room else 0,
        "updated_at": document.updated_at.isoformat() if document else None,
    }


@router.post("/{note_id}/collab/restore")
async def restore_projection(
    note_id: UUID,
    content: dict,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_write_scope),
):
    """Internal/ordinary-save adapter: JSON enters through a Yjs transaction.

    Mainly used by revision restore and external Markdown writers. Editors of
    collaborative notes must use the WebSocket path instead of calling this on
    each change.
    """
    await require_note_permission(db, note_id, user, write=True)
    if not await is_collaboration_enabled(db, note_id):
        raise BadRequestException("Collaboration is not enabled")
    projected = await apply_collaboration_content(
        db, note_id, content, changed_by=user.id,
    )
    return {"note_id": str(note_id), "content": projected}
