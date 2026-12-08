"""Persistent Yjs rooms, authorization and debounced JSON projections."""
from __future__ import annotations

import asyncio
import logging
from contextvars import ContextVar
from copy import deepcopy
from datetime import datetime, timezone
from typing import Any, Callable
from uuid import UUID

from fastapi import WebSocketDisconnect
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

try:
    from pycrdt import (
        YMessageType,
        create_update_message,
        is_awareness_disconnect_message,
        read_message,
    )
    from pycrdt.websocket import WebsocketServer, YRoom
    _PYCRDT_AVAILABLE = True
except ImportError:  # pragma: no cover — 允许未安装 pycrdt 的轻量测试环境启动非协作路由
    _PYCRDT_AVAILABLE = False
    YMessageType = None  # type: ignore[assignment]
    create_update_message = None  # type: ignore[assignment]
    is_awareness_disconnect_message = None  # type: ignore[assignment]
    read_message = None  # type: ignore[assignment]

    class YRoom:  # type: ignore[no-redef]
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            self.clients: set[Any] = set()

    class WebsocketServer:  # type: ignore[no-redef]
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            self.rooms: dict[str, Any] = {}
            self.running = False
            self.started = asyncio.Event()
            self.exception_handler = None
            self.log = logging.getLogger(__name__)

        async def start(self) -> None:
            self.running = True
            self.started.set()

        async def stop(self) -> None:
            self.running = False

from app.auth import token_scopes
from app.database import AsyncSessionLocal
from app.models.note.note import Note
from app.models.user import User
from app.services.note.note_lock_service import NoteLockService
from app.services.note.note_service import NoteService

logger = logging.getLogger(__name__)

PERMISSION_RECHECK_SECONDS = 5
BINARY_SAVE_DEBOUNCE_SECONDS = 0.3
PROJECTION_DEBOUNCE_SECONDS = 0.75
_UPDATE_ACTOR: ContextVar[UUID | None] = ContextVar("collab_update_actor", default=None)


def _codec():
    from app.services.note import collab_codec
    return collab_codec


class CollabModelUnavailable(RuntimeError):
    """The shared CollabDocument migration/model has not been installed yet."""


def collab_model():
    """Resolve lazily so model/migration work can be deployed independently."""
    try:
        from app.models.note.intelligence import CollabDocument
    except (ImportError, AttributeError) as exc:
        raise CollabModelUnavailable("CollabDocument 模型尚未就绪") from exc
    return CollabDocument


def _binary_column(model) -> str:
    columns = set(model.__table__.columns.keys())
    for name in ("yjs_state", "ydoc_state", "ydoc", "state", "binary"):
        if name in columns:
            return name
    raise CollabModelUnavailable("CollabDocument 缺少 Yjs 二进制列")


async def is_collaboration_enabled(db: AsyncSession, note_id: UUID) -> bool:
    model = collab_model()
    result = await db.execute(
        select(model.collab_enabled).where(model.note_id == note_id)
    )
    return bool(result.scalar_one_or_none())


async def note_permission(db: AsyncSession, note: Note, user: User) -> str | None:
    """Return owner/edit/view, or None when collaboration is not permitted."""
    if note.is_deleted or note.is_encrypted or await NoteLockService.resolve_lock(db, note):
        return None
    if not await is_collaboration_enabled(db, note.id):
        return None
    if note.created_by is None or note.created_by == user.id:
        permission = "owner"
    else:
        from app.services.note.note_enhance_service import NoteShareService

        if not await NoteShareService.user_can_access(db, note, user.id):
            return None
        permission = (
            "edit" if await NoteShareService.user_can_edit(db, note, user.id) else "view"
        )
    scopes = token_scopes(user)
    if scopes is not None and "write" not in scopes:
        return "view"
    return permission


async def require_note_permission(
    db: AsyncSession, note_id: UUID, user: User, *, write: bool = False,
) -> tuple[Note, str]:
    from app.exceptions import ForbiddenException, NotFoundException

    note = await NoteService.get_note(db, note_id)
    if note is None:
        raise NotFoundException("Note")
    permission = await note_permission(db, note, user)
    if permission is None or (write and permission == "view"):
        raise ForbiddenException("Note collaboration")
    return note, permission


class CollabStorage:
    """Small repository boundary; tests can inject an isolated session factory."""

    def __init__(self, session_factory: async_sessionmaker = AsyncSessionLocal):
        self.session_factory = session_factory

    async def load(self, db: AsyncSession, note_id: UUID) -> tuple[bytes | None, Any]:
        model = collab_model()
        column = _binary_column(model)
        result = await db.execute(select(model).where(model.note_id == note_id))
        row = result.scalar_one_or_none()
        if row is None:
            return None, None
        return (bytes(getattr(row, column)) if getattr(row, column) else None), row

    async def save(
        self,
        db: AsyncSession,
        note_id: UUID,
        binary: bytes,
        *,
        state_vector: bytes | None = None,
    ) -> None:
        codec = _codec()
        model = collab_model()
        column = _binary_column(model)
        resolved_vector = (
            state_vector
            if state_vector is not None
            else bytes(codec.load_document(binary).get_state())
        )
        values = {
            column: binary,
            "state_vector": resolved_vector,
            "last_write_at": datetime.now(timezone.utc),
            "version": model.version + 1,
        }
        result = await db.execute(
            update(model).where(model.note_id == note_id).values(**values)
        )
        if result.rowcount == 0:
            note = await NoteService.get_note(db, note_id)
            if note is None:
                raise ValueError("Note not found")
            db.add(model(
                note_id=note_id,
                user_id=note.created_by,
                collab_enabled=True,
                **values,
            ))
        await db.commit()

    async def project(
        self, note_id: UUID, content: dict[str, Any], *, changed_by: UUID | None = None,
    ) -> None:
        """Write the derived JSON/search/index/revision artifacts, never Yjs state."""
        from app.services.ai.embedding_service import schedule_note_embedding
        from app.services.note.link_parser import build_search_text
        from app.services.note.note_enhance_service import NoteLinkService, NoteRevisionService

        async with self.session_factory() as db:
            note = await NoteService.get_note(db, note_id)
            if (
                note is None
                or not await is_collaboration_enabled(db, note.id)
                or note.is_encrypted
                or await NoteLockService.resolve_lock(db, note)
            ):
                return
            previous_content = deepcopy(note.content)
            actor = changed_by or note.created_by
            if content != previous_content:
                await NoteRevisionService.create_revision(
                    db, note, actor, "实时协作更新",
                )
                await NoteRevisionService.prune_revisions(db, note.id)
            note.content = content
            note.updated_by = actor
            note.search_text = build_search_text(
                note.title, note.description, content, note.note_type,
            )
            result = await db.execute(
                select(collab_model()).where(collab_model().note_id == note_id)
            )
            document = result.scalar_one_or_none()
            if document is not None:
                document.snapshot = content
            if note.created_by:
                await NoteLinkService.sync_links(db, note, note.created_by)
            if document is not None:
                document.snapshot = note.content
            await db.commit()
            schedule_note_embedding(note_id)

    async def set_enabled(
        self,
        db: AsyncSession,
        note: Note,
        enabled: bool,
        binary: bytes | None = None,
        *,
        state_vector: bytes | None = None,
    ) -> None:
        model = collab_model()
        column = _binary_column(model)
        result = await db.execute(select(model).where(model.note_id == note.id))
        row = result.scalar_one_or_none()
        now = datetime.now(timezone.utc)
        if enabled:
            if binary is None:
                raise ValueError("binary is required when enabling collaboration")
            resolved_vector = (
                state_vector
                if state_vector is not None
                else bytes(_codec().load_document(binary).get_state())
            )
            if row is None:
                db.add(model(
                    note_id=note.id,
                    user_id=note.created_by,
                    collab_enabled=True,
                    **{
                        column: binary,
                        "state_vector": resolved_vector,
                        "snapshot": note.content,
                        "last_write_at": now,
                    },
                ))
            else:
                row.collab_enabled = True
                setattr(row, column, binary)
                row.state_vector = resolved_vector
                row.snapshot = note.content
                row.last_write_at = now
        elif row is not None:
            row.collab_enabled = False
            row.last_write_at = now
        await db.commit()


class CollaborationWebSocket:
    """Starlette WebSocket adapter with identity and an active close operation."""

    def __init__(self, websocket, path: str, *, note_id: UUID, user_id: UUID, read_only: bool):
        self.websocket = websocket
        self.path = path
        self.note_id = note_id
        self.user_id = user_id
        self.read_only = read_only
        self.closed = False
        self._send_lock = asyncio.Lock()

    def __aiter__(self):
        return self

    async def __anext__(self) -> bytes:
        if self.closed:
            raise StopAsyncIteration
        try:
            return bytes(await self.websocket.receive_bytes())
        except WebSocketDisconnect as exc:
            self.closed = True
            raise StopAsyncIteration from exc

    async def send(self, message: bytes) -> None:
        if self.closed:
            raise WebSocketDisconnect()
        async with self._send_lock:
            await self.websocket.send_bytes(message)

    async def close(self, code: int = 1008, reason: str = "Permission revoked") -> None:
        if self.closed:
            return
        self.closed = True
        try:
            await self.websocket.close(code=code, reason=reason)
        except (RuntimeError, WebSocketDisconnect):
            logger.warning("主动关闭协作连接未送达 note=%s", self.note_id, exc_info=True)


class CollaborationRoom(YRoom):
    """A room that never sends document sync/update bytes to view clients."""

    def __init__(self, *args, note_id: UUID, on_update: Callable, **kwargs):
        super().__init__(*args, **kwargs)
        self.note_id = note_id
        self.on_update = on_update
        self._update_actors: dict[bytes, UUID | None] = {}
        self._ai_state: dict[str, Any] | None = None
        self._ai_renew_scope: Any = None
        self.ydoc.observe(self._capture_update_actor)

    def _capture_update_actor(self, event) -> None:
        if len(self._update_actors) > 2048:
            self._update_actors.clear()
        self._update_actors[bytes(event.update)] = _UPDATE_ACTOR.get()

    async def _broadcast_updates(self) -> None:
        async with self._update_receive_stream:
            async for _update in self._update_receive_stream:
                if self._task_group.cancel_scope.cancel_called:
                    return
                actor = self._update_actors.pop(bytes(_update), None)
                if self.clients:
                    message = create_update_message(_update)
                    for client in self.clients:
                        self._task_group.start_soon(self._send_to_client, client, message)
                # 先广播、后异步防抖落盘，避免每次击键同步提交事务并重新反序列化整篇 Y.Doc。
                try:
                    await self.on_update(self.note_id, None, actor=actor, flush=False)
                except Exception:  # noqa: BLE001 — one failed write must not kill sync
                    logger.exception("协作增量调度落盘失败 note=%s", self.note_id)

    async def _send_to_client(self, client, message: bytes) -> None:
        if getattr(client, "read_only", False) and message[:1] == bytes([YMessageType.SYNC]):
            return
        await super()._send_to_client(client, message)

    def register_ai_collaborator(
        self, state: dict | None = None, *, name: str = "AI 助手", color: str = "#f97316",
        keep_alive_seconds: float = 0,
    ) -> int:
        self._ai_state = {
            "user": {"name": name, "color": color, "kind": "ai"},
            **(state or {}),
        }
        self.awareness.set_local_state(self._ai_state)
        self._stop_ai_renewal()
        if keep_alive_seconds > 0 and self._task_group is not None:
            from anyio import CancelScope

            scope = CancelScope()
            self._ai_renew_scope = scope
            interval = max(0.5, keep_alive_seconds / 3)
            self._task_group.start_soon(
                self._renew_ai_collaborator, interval, scope,
            )
        return self.awareness.client_id

    async def _renew_ai_collaborator(self, interval: float, scope: Any) -> None:
        with scope:
            while self._ai_state is not None:
                await asyncio.sleep(interval)
                if self._ai_state is None:
                    return
                self.awareness.set_local_state(self._ai_state)

    def _stop_ai_renewal(self) -> None:
        scope = self._ai_renew_scope
        self._ai_renew_scope = None
        if scope is not None and not scope.cancel_called:
            scope.cancel()

    async def _await_ai_renewal_stopped(self) -> None:
        self._stop_ai_renewal()
        await asyncio.sleep(0)

    def clear_ai_collaborator(self) -> None:
        self._ai_state = None
        self._stop_ai_renewal()
        self.awareness.set_local_state({})

    async def serve(self, channel) -> None:
        if not getattr(channel, "read_only", False):
            await super().serve(channel)
            return
        self.clients.add(channel)
        try:
            async for message in channel:
                if not message or message[0] != YMessageType.AWARENESS:
                    continue
                disconnected = is_awareness_disconnect_message(message[1:])
                for client in list(self.clients):
                    if disconnected and client is channel:
                        continue
                    if self._task_group is not None:
                        self._task_group.start_soon(self._send_to_client, client, message)
                self.awareness.apply_awareness_update(read_message(message[1:]), self)
        finally:
            self.clients.discard(channel)

    async def stop(self) -> None:
        codec = _codec()
        await self._await_ai_renewal_stopped()
        self._stop_ai_renewal()
        await self.on_update(
            self.note_id,
            codec.document_binary(self.ydoc),
            state_vector=bytes(self.ydoc.get_state()),
            flush=True,
        )
        await super().stop()


class CollaborationServer(WebsocketServer):
    def __init__(self, storage: CollabStorage):
        super().__init__(auto_clean_rooms=True)
        self.storage = storage
        self._room_lock = asyncio.Lock()
        self.connections: dict[UUID, set[CollaborationWebSocket]] = {}
        self._monitor_task: asyncio.Task | None = None
        self._binary_save_tasks: dict[UUID, asyncio.Task] = {}
        self._projection_tasks: dict[UUID, asyncio.Task] = {}
        self._projection_actors: dict[UUID, UUID | None] = {}

    async def _load_room_doc(self, note_id: UUID):
        codec = _codec()
        async with self.storage.session_factory() as db:
            binary, _row = await self.storage.load(db, note_id)
            note = await NoteService.get_note(db, note_id)
            content = note.content if note else None
        return codec.load_document(binary, content)

    async def get_room(self, name: str) -> CollaborationRoom:
        if not _PYCRDT_AVAILABLE:
            raise CollabModelUnavailable("pycrdt 尚未安装，无法启动实时协作房间")
        async with self._room_lock:
            room = self.rooms.get(name)
            if room is None:
                note_id = UUID(name)
                doc = await self._load_room_doc(note_id)
                room = CollaborationRoom(
                    note_id=note_id,
                    ydoc=doc,
                    on_update=self._on_document_update,
                    exception_handler=self.exception_handler,
                    log=self.log,
                )
                self.rooms[name] = room
            await self.start_room(room)
            return room

    async def _persist_room_binary(
        self,
        note_id: UUID,
        binary: bytes | None = None,
        *,
        state_vector: bytes | None = None,
    ) -> None:
        codec = _codec()
        if binary is None:
            room = self.rooms.get(str(note_id))
            if room is None:
                return
            binary = codec.document_binary(room.ydoc)
            state_vector = bytes(room.ydoc.get_state())
        async with self.storage.session_factory() as db:
            await self.storage.save(db, note_id, binary, state_vector=state_vector)

    async def _debounced_binary_save(self, note_id: UUID) -> None:
        try:
            await asyncio.sleep(BINARY_SAVE_DEBOUNCE_SECONDS)
            await self._persist_room_binary(note_id)
        except asyncio.CancelledError:
            raise

    async def _on_document_update(
        self,
        note_id: UUID,
        binary: bytes | None = None,
        *,
        actor: UUID | None = None,
        flush: bool = False,
        state_vector: bytes | None = None,
    ) -> None:
        if actor is not None:
            self._projection_actors[note_id] = actor

        save_task = self._binary_save_tasks.get(note_id)
        if save_task is not None and not save_task.done():
            save_task.cancel()
        proj_task = self._projection_tasks.get(note_id)
        if proj_task is not None and not proj_task.done():
            proj_task.cancel()

        if flush:
            await self._persist_room_binary(note_id, binary, state_vector=state_vector)
            await self._flush_projection(note_id, actor=actor)
            return

        if binary is not None:
            await self._persist_room_binary(note_id, binary, state_vector=state_vector)
        else:
            self._binary_save_tasks[note_id] = asyncio.create_task(
                self._debounced_binary_save(note_id),
            )
        self._projection_tasks[note_id] = asyncio.create_task(
            self._debounced_projection(note_id),
        )

    async def _debounced_projection(self, note_id: UUID) -> None:
        try:
            await asyncio.sleep(PROJECTION_DEBOUNCE_SECONDS)
            await self._flush_projection(note_id)
        except asyncio.CancelledError:
            raise

    async def _flush_projection(
        self, note_id: UUID, *, actor: UUID | None = None,
    ) -> None:
        codec = _codec()
        room = self.rooms.get(str(note_id))
        if room is not None:
            changed_by = actor or self._projection_actors.get(note_id)
            await self.storage.project(
                note_id, codec.derived_content(room.ydoc), changed_by=changed_by,
            )

    async def ensure_started(self) -> None:
        if not _PYCRDT_AVAILABLE:
            return
        if not self.running:
            self._start_task = asyncio.create_task(self.start())
            await self.started.wait()
        if self._monitor_task is None:
            self._monitor_task = asyncio.create_task(self._monitor_permissions())

    async def serve(self, websocket) -> None:
        if not _PYCRDT_AVAILABLE:
            raise CollabModelUnavailable("pycrdt 尚未安装")
        key = websocket.note_id
        self.connections.setdefault(key, set()).add(websocket)
        actor_token = _UPDATE_ACTOR.set(websocket.user_id)
        try:
            await super().serve(websocket)
        finally:
            _UPDATE_ACTOR.reset(actor_token)
            connections = self.connections.get(key)
            if connections is not None:
                connections.discard(websocket)
                if not connections:
                    self.connections.pop(key, None)

    async def disconnect_note_user(
        self, note_id: UUID, user_id: UUID, reason: str = "Permission revoked",
    ) -> None:
        room = self.rooms.get(str(note_id))
        if room is None:
            return
        clients = [c for c in room.clients if c.user_id == user_id]
        await asyncio.gather(*(client.close(reason=reason) for client in clients), return_exceptions=True)

    async def disconnect_user_everywhere(
        self, user_id: UUID, reason: str = "Account purged",
    ) -> None:
        targets: list[CollaborationWebSocket] = []
        for clients in list(self.connections.values()):
            for client in list(clients):
                if client.user_id == user_id:
                    targets.append(client)
        if targets:
            await asyncio.gather(
                *(client.close(reason=reason) for client in targets),
                return_exceptions=True,
            )

    async def disable_note(self, note_id: UUID) -> None:
        room = self.rooms.get(str(note_id))
        if room is None:
            return
        clients = list(room.clients)
        await asyncio.gather(*(client.close(reason="Collaboration disabled") for client in clients), return_exceptions=True)
        for _ in range(20):
            if not room.clients:
                break
            await asyncio.sleep(0.01)
        await self.delete_room(room=room)

    async def _monitor_permissions(self) -> None:
        from app.services.note.note_enhance_service import NoteShareService

        while True:
            try:
                await asyncio.sleep(PERMISSION_RECHECK_SECONDS)
                snapshot = [
                    (note_id, list(clients))
                    for note_id, clients in list(self.connections.items())
                    if clients
                ]
                if not snapshot:
                    continue

                all_user_ids = {c.user_id for _nid, clients in snapshot for c in clients}
                async with self.storage.session_factory() as db:
                    users_by_id = {
                        u.id: u
                        for u in (
                            await db.execute(select(User).where(User.id.in_(all_user_ids)))
                        ).scalars().all()
                    }
                    for note_id, clients in snapshot:
                        note = await NoteService.get_note(db, note_id)
                        room_invalid = (
                            note is None
                            or note.is_deleted
                            or note.is_encrypted
                            or bool(await NoteLockService.resolve_lock(db, note))
                            or not await is_collaboration_enabled(db, note.id)
                        )
                        if room_invalid:
                            for client in clients:
                                await client.close(
                                    reason="Note unavailable" if note is None else "Permission revoked",
                                )
                            continue

                        assert note is not None
                        perm_cache: dict[UUID, str | None] = {}
                        for client in clients:
                            user = users_by_id.get(client.user_id)
                            if user is None or user.is_deleted or user.status != "Active":
                                await client.close(reason="Account unavailable")
                                continue
                            if user.id not in perm_cache:
                                if note.created_by is None or note.created_by == user.id:
                                    perm_cache[user.id] = "owner"
                                elif not await NoteShareService.user_can_access(db, note, user.id):
                                    perm_cache[user.id] = None
                                else:
                                    perm_cache[user.id] = (
                                        "edit"
                                        if await NoteShareService.user_can_edit(db, note, user.id)
                                        else "view"
                                    )
                            permission = perm_cache[user.id]
                            scopes = getattr(client, "token_scopes", None)
                            if permission is not None and scopes is not None and "write" not in scopes:
                                permission = "view"
                            if permission is None:
                                await client.close(reason="Permission revoked")
                            elif permission == "view" and not client.read_only:
                                await client.close(reason="Write permission revoked")
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001 — monitoring must survive transient DB errors
                logger.exception("协作权限巡检失败")

    async def stop(self) -> None:
        if self._monitor_task is not None:
            self._monitor_task.cancel()
            await asyncio.gather(self._monitor_task, return_exceptions=True)
            self._monitor_task = None
        for note_id, task in list(self._binary_save_tasks.items()):
            if not task.done():
                task.cancel()
                try:
                    await self._persist_room_binary(note_id)
                except Exception:  # noqa: BLE001
                    logger.debug("关停补存协作二进制失败 note=%s", note_id, exc_info=True)
        await asyncio.gather(*self._binary_save_tasks.values(), return_exceptions=True)
        self._binary_save_tasks.clear()
        for task in self._projection_tasks.values():
            task.cancel()
        await asyncio.gather(*self._projection_tasks.values(), return_exceptions=True)
        self._projection_tasks.clear()
        self._projection_actors.clear()
        if self.running:
            await super().stop()


collab_storage = CollabStorage()
collab_server = CollaborationServer(collab_storage)


async def enable_collaboration(db: AsyncSession, note: Note, user: User) -> None:
    codec = _codec()
    if note.created_by is not None and note.created_by != user.id:
        from app.exceptions import ForbiddenException

        raise ForbiddenException("Note")
    if note.is_encrypted or await NoteLockService.resolve_lock(db, note):
        from app.exceptions import BadRequestException

        raise BadRequestException("加密笔记不支持实时协作")
    doc = codec.load_document(None, note.content)
    await collab_server.storage.set_enabled(
        db,
        note,
        True,
        codec.document_binary(doc),
        state_vector=bytes(doc.get_state()),
    )
    await collab_server.disable_note(note.id)


async def disable_collaboration(db: AsyncSession, note: Note, user: User) -> None:
    if note.created_by is not None and note.created_by != user.id:
        from app.exceptions import ForbiddenException

        raise ForbiddenException("Note")
    room = collab_server.rooms.get(str(note.id))
    if room is not None:
        await collab_server._persist_room_binary(note.id)
        await collab_server._flush_projection(note.id)
    await collab_server.storage.set_enabled(db, note, False)
    await collab_server.disable_note(note.id)


async def apply_collaboration_content(
    db: AsyncSession, note_id: UUID, content: dict[str, Any] | None,
    *, changed_by: UUID | None = None,
) -> dict[str, Any]:
    """Apply REST/revision JSON as a Yjs transaction without replacing the doc."""
    codec = _codec()
    storage = collab_server.storage
    binary, _row = await storage.load(db, note_id)
    doc = codec.load_document(binary)
    update_bytes = codec.apply_content_transaction(doc, content)
    if update_bytes:
        await storage.save(
            db,
            note_id,
            codec.document_binary(doc),
            state_vector=bytes(doc.get_state()),
        )
    projected = codec.derived_content(doc)
    await storage.project(note_id, projected, changed_by=changed_by)
    room = collab_server.rooms.get(str(note_id))
    if room is not None and update_bytes:
        token = _UPDATE_ACTOR.set(changed_by)
        try:
            room.ydoc.apply_update(update_bytes)
        finally:
            _UPDATE_ACTOR.reset(token)
    return projected


async def apply_ai_collaboration_content(
    db: AsyncSession, note_id: UUID, content: dict[str, Any] | None,
    *, changed_by: UUID, name: str = "AI 助手",
) -> dict[str, Any]:
    """Apply an AI-authored edit as an awareness-visible collaborator."""
    room = collab_server.rooms.get(str(note_id))
    if room is not None:
        room.register_ai_collaborator(
            {"field": "document"}, name=name, keep_alive_seconds=60,
        )
    try:
        return await apply_collaboration_content(
            db, note_id, content, changed_by=changed_by,
        )
    finally:
        if room is not None:
            room.clear_ai_collaborator()
