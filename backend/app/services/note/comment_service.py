"""Comment threads, permission-checked mentions and in-memory SSE fan-out."""
from __future__ import annotations

import asyncio
import json
import logging
from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any
from uuid import UUID

from sqlalchemy import or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.exceptions import BadRequestException, ConflictException, ForbiddenException, NotFoundException
from app.models.note.intelligence import AuditLog, Comment, CommentThread, Mention, Notification, NoteBlock
from app.models.note.note import Note, NoteShare
from app.models.user import User
from app.services.note.note_enhance_service import NoteShareService
from app.services.note.note_lock_service import NoteLockService
from app.services.note.note_service import NoteService

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class CommentRecord:
    comment: Comment
    author_name: str | None
    mention_user_ids: list[UUID]


@dataclass(frozen=True)
class ThreadRecord:
    thread: CommentThread
    comments: list[CommentRecord]


class NotificationBroker:
    """Process-local SSE broker.

    Queues are created only when a user connects. Publishing to an offline user is
    intentionally a no-op: reconnecting must not replay notifications generated
    while offline. A bounded queue prevents a slow consumer from growing memory
    without bound; the persisted notification remains available through the REST
    endpoint even when a live event is dropped.
    """

    def __init__(self, queue_size: int = 100) -> None:
        self._queue_size = queue_size
        self._subscribers: dict[UUID, set[asyncio.Queue[dict[str, Any]]]] = defaultdict(set)

    def subscribe(self, user_id: UUID) -> asyncio.Queue[dict[str, Any]]:
        queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=self._queue_size)
        self._subscribers[user_id].add(queue)
        return queue

    def unsubscribe(self, user_id: UUID, queue: asyncio.Queue[dict[str, Any]]) -> None:
        subscribers = self._subscribers.get(user_id)
        if subscribers is None:
            return
        subscribers.discard(queue)
        if not subscribers:
            self._subscribers.pop(user_id, None)

    def publish(self, user_id: UUID, payload: dict[str, Any]) -> bool:
        subscribers = self._subscribers.get(user_id)
        if not subscribers:
            return False
        delivered = False
        for queue in tuple(subscribers):
            if queue.full():
                # Drop the oldest live event, never block a comment transaction.
                try:
                    queue.get_nowait()
                except asyncio.QueueEmpty:
                    pass
            try:
                queue.put_nowait(payload)
                delivered = True
            except asyncio.QueueFull:
                logger.warning("SSE notification queue full user=%s", user_id)
        return delivered

    def connection_count(self, user_id: UUID) -> int:
        return len(self._subscribers.get(user_id, ()))


notification_broker = NotificationBroker()


def _json_default(value: Any) -> str:
    if isinstance(value, (UUID, datetime)):
        return str(value)
    raise TypeError(f"Cannot serialize {type(value).__name__}")


def notification_event(notification: Notification) -> dict[str, Any]:
    return {
        "id": notification.id,
        "type": notification.kind,
        "title": notification.title,
        "note_id": notification.note_id,
        "thread_id": notification.payload.get("thread_id"),
        "comment_id": notification.comment_id,
        "actor_id": notification.actor_id,
        "read": notification.status != "unread",
        "created_at": notification.created_at,
    }


def encode_sse(payload: dict[str, Any]) -> str:
    return f"data: {json.dumps(payload, ensure_ascii=False, default=_json_default)}\n\n"


class CommentService:
    @staticmethod
    async def _accessible_note(
        db: AsyncSession, note_id: UUID, user: User, *, write: bool,
    ) -> Note:
        note = await NoteService.get_note(db, note_id)
        if note is None:
            raise NotFoundException("Note", str(note_id))
        if not await NoteShareService.user_can_access(db, note, user.id):
            raise ForbiddenException("没有该笔记的访问权限")
        if write and not await NoteShareService.user_can_edit(db, note, user.id):
            raise ForbiddenException("当前笔记权限为只读，不能发表评论")
        if await NoteLockService.resolve_lock(db, note) is not None:
            raise ForbiddenException("加密笔记不支持评论")
        return note

    @staticmethod
    async def _validate_block(db: AsyncSession, note: Note, block_id: str | None) -> None:
        if block_id is None:
            return
        if not block_id.strip():
            raise BadRequestException("块锚点不能为空")
        block_note_id = (
            await db.execute(
                select(NoteBlock.note_id).where(
                    NoteBlock.block_id == block_id,
                    NoteBlock.is_deleted == False,  # noqa: E712
                )
            )
        ).scalar_one_or_none()
        if block_note_id != note.id:
            raise BadRequestException("块锚点不存在或不属于当前笔记")

    @staticmethod
    async def _validate_mentions(
        db: AsyncSession, note: Note, mention_user_ids: list[UUID],
    ) -> list[UUID]:
        # Deduplicate while preserving request order.
        mentioned = list(dict.fromkeys(mention_user_ids))
        if len(mentioned) > 20:
            raise BadRequestException("一条评论最多 @ 20 位用户")
        if not mentioned:
            return []

        result = await db.execute(
            select(User.id).where(
                User.id.in_(mentioned),
                User.is_deleted == False,  # noqa: E712
                User.status == "Active",
            )
        )
        active_ids = set(result.scalars().all())
        if active_ids != set(mentioned):
            raise BadRequestException("@ 的用户不存在或已停用")

        shared_ids = set(
            (
                await db.execute(
                    select(NoteShare.shared_with_user_id).where(
                        NoteShare.note_id == note.id,
                        NoteShare.shared_with_user_id.in_(mentioned),
                    )
                )
            ).scalars().all()
        )
        accessible_ids = shared_ids | ({note.created_by} if note.created_by else set())
        unauthorized = [uid for uid in mentioned if uid not in accessible_ids]
        if unauthorized:
            raise ForbiddenException("被 @ 的用户没有笔记访问权限，请先同时分享笔记")
        return mentioned

    @staticmethod
    async def _audit(
        db: AsyncSession,
        *,
        user_id: UUID,
        action: str,
        resource_type: str,
        resource_id: UUID,
        note_id: UUID,
        metadata: dict[str, Any] | None = None,
    ) -> None:
        db.add(AuditLog(
            user_id=user_id,
            actor_id=user_id,
            actor_type="user",
            action=action,
            resource_type=resource_type,
            resource_id=resource_id,
            note_id=note_id,
            annotations=metadata or {},
        ))

    @staticmethod
    async def _thread_with_comments(db: AsyncSession, thread_id: UUID) -> ThreadRecord:
        thread = (
            await db.execute(
                select(CommentThread).where(
                    CommentThread.id == thread_id,
                    CommentThread.is_deleted == False,  # noqa: E712
                )
            )
        ).scalar_one_or_none()
        if thread is None:
            raise NotFoundException("Comment thread", str(thread_id))

        rows = (
            await db.execute(
                select(Comment, User.name)
                .outerjoin(User, User.id == Comment.author_id)
                .where(Comment.thread_id == thread_id, Comment.is_deleted == False)  # noqa: E712
                .order_by(Comment.created_at.asc(), Comment.id.asc())
            )
        ).all()
        comment_ids = [row[0].id for row in rows]
        mentions: dict[UUID, list[UUID]] = defaultdict(list)
        if comment_ids:
            mention_rows = (
                await db.execute(
                    select(Mention.comment_id, Mention.mentioned_user_id)
                    .where(Mention.comment_id.in_(comment_ids))
                    .order_by(Mention.mentioned_user_id)
                )
            ).all()
            for comment_id, user_id in mention_rows:
                mentions[comment_id].append(user_id)
        comments = [
            CommentRecord(comment=comment, author_name=name, mention_user_ids=mentions[comment.id])
            for comment, name in rows
        ]
        return ThreadRecord(thread=thread, comments=comments)

    @staticmethod
    async def list_threads(db: AsyncSession, note_id: UUID, user: User) -> list[ThreadRecord]:
        await CommentService._accessible_note(db, note_id, user, write=False)
        thread_ids = list(
            (
                await db.execute(
                    select(CommentThread.id)
                    .where(
                        CommentThread.note_id == note_id,
                        CommentThread.is_deleted == False,  # noqa: E712
                    )
                    .order_by(CommentThread.updated_at.desc(), CommentThread.created_at.desc())
                )
            ).scalars().all()
        )
        return [await CommentService._thread_with_comments(db, thread_id) for thread_id in thread_ids]

    @staticmethod
    async def mentionable_users(
        db: AsyncSession, note_id: UUID, user: User, *, query: str | None = None, limit: int = 20,
    ) -> list[User]:
        note = await CommentService._accessible_note(db, note_id, user, write=False)
        shared_ids = select(NoteShare.shared_with_user_id).where(NoteShare.note_id == note.id)
        access_filter = User.id.in_(shared_ids)
        if note.created_by:
            access_filter = or_(access_filter, User.id == note.created_by)
        stmt = select(User).where(
            access_filter,
            User.is_deleted == False,  # noqa: E712
            User.is_guest == False,  # noqa: E712
            User.status == "Active",
        )
        if query and query.strip():
            pattern = f"%{query.strip()}%"
            stmt = stmt.where(or_(User.name.ilike(pattern), User.email.ilike(pattern)))
        stmt = stmt.order_by(User.name, User.email).limit(limit)
        return list((await db.execute(stmt)).scalars().all())

    @staticmethod
    async def create_comment(
        db: AsyncSession,
        note_id: UUID,
        user: User,
        *,
        content: str,
        block_id: str | None = None,
        thread_id: UUID | None = None,
        mention_user_ids: list[UUID] | None = None,
    ) -> ThreadRecord:
        note = await CommentService._accessible_note(db, note_id, user, write=True)
        content = content.strip()
        if not content:
            raise BadRequestException("评论内容不能为空")
        await CommentService._validate_block(db, note, block_id)
        mentions = await CommentService._validate_mentions(db, note, mention_user_ids or [])

        is_new_thread = thread_id is None
        if is_new_thread:
            thread = CommentThread(
                user_id=user.id,
                note_id=note.id,
                block_id=block_id,
                created_by=user.id,
                created_at=datetime.now(timezone.utc),
                status="open",
                anchor={"block_id": block_id} if block_id else {},
            )
            db.add(thread)
            await db.flush()
        else:
            thread = (
                await db.execute(
                    select(CommentThread).where(
                        CommentThread.id == thread_id,
                        CommentThread.note_id == note.id,
                        CommentThread.is_deleted == False,  # noqa: E712
                    )
                )
            ).scalar_one_or_none()
            if thread is None:
                raise NotFoundException("Comment thread", str(thread_id))
            if thread.status == "resolved":
                raise ConflictException("评论线程已解决，请先重新打开")
            if block_id is not None and block_id != thread.block_id:
                raise BadRequestException("回复必须使用原评论线程的块锚点")

        comment = Comment(
            user_id=user.id,
            thread_id=thread.id,
            author_id=user.id,
            body=content,
            created_at=datetime.now(timezone.utc),
        )
        db.add(comment)
        await db.flush()
        db.add_all([
            Mention(
                user_id=user.id,
                actor_id=user.id,
                mentioned_user_id=mentioned_id,
                note_id=note.id,
                comment_id=comment.id,
                block_id=thread.block_id,
            )
            for mentioned_id in mentions
        ])
        thread.updated_at = datetime.now(timezone.utc)

        recipients: dict[UUID, str] = {
            mentioned_id: "mention" for mentioned_id in mentions if mentioned_id != user.id
        }
        if not is_new_thread and thread.created_by and thread.created_by != user.id:
            recipients.setdefault(thread.created_by, "comment")
        notifications = [
            Notification(
                user_id=recipient_id,
                actor_id=user.id,
                kind=kind,
                title=f"{user.name} 在评论中提到了你" if kind == "mention" else f"{user.name} 回复了你的评论",
                note_id=note.id,
                comment_id=comment.id,
                payload={"thread_id": str(thread.id)},
                action_url=f"/notes/{note.id}?comment={comment.id}",
                status="unread",
                created_at=datetime.now(timezone.utc),
            )
            for recipient_id, kind in recipients.items()
        ]
        db.add_all(notifications)
        await CommentService._audit(
            db,
            user_id=user.id,
            action="comment.create",
            resource_type="comment",
            resource_id=comment.id,
            note_id=note.id,
            metadata={"thread_id": str(thread.id), "mention_user_ids": [str(uid) for uid in mentions]},
        )
        await db.commit()
        for notification in notifications:
            notification_broker.publish(notification.user_id, notification_event(notification))
        return await CommentService._thread_with_comments(db, thread.id)

    @staticmethod
    async def _comment_context(
        db: AsyncSession, comment_id: UUID, user: User,
    ) -> tuple[Comment, CommentThread, Note]:
        result = (
            await db.execute(
                select(Comment, CommentThread)
                .join(CommentThread, CommentThread.id == Comment.thread_id)
                .where(
                    Comment.id == comment_id,
                    CommentThread.is_deleted == False,  # noqa: E712
                )
            )
        ).one_or_none()
        if result is None or result[0].is_deleted:
            raise NotFoundException("Comment", str(comment_id))
        comment, thread = result
        note = await CommentService._accessible_note(db, thread.note_id, user, write=True)
        return comment, thread, note

    @staticmethod
    async def update_comment(
        db: AsyncSession, comment_id: UUID, user: User, *, content: str,
    ) -> Comment:
        comment, _thread, note = await CommentService._comment_context(db, comment_id, user)
        if comment.author_id != user.id:
            raise ForbiddenException("只能编辑自己的评论")
        content = content.strip()
        if not content:
            raise BadRequestException("评论内容不能为空")
        comment.body = content
        comment.edited_at = datetime.now(timezone.utc)
        comment.updated_at = comment.edited_at
        await CommentService._audit(
            db,
            user_id=user.id,
            action="comment.update",
            resource_type="comment",
            resource_id=comment.id,
            note_id=note.id,
            metadata={"thread_id": str(comment.thread_id)},
        )
        await db.commit()
        await db.refresh(comment)
        return comment

    @staticmethod
    async def delete_comment(db: AsyncSession, comment_id: UUID, user: User) -> None:
        comment, _thread, note = await CommentService._comment_context(db, comment_id, user)
        if comment.author_id != user.id and note.created_by != user.id:
            raise ForbiddenException("只能删除自己的评论")
        comment.is_deleted = True
        comment.deleted_at = datetime.now(timezone.utc)
        comment.updated_at = comment.deleted_at
        await CommentService._audit(
            db,
            user_id=user.id,
            action="comment.delete",
            resource_type="comment",
            resource_id=comment.id,
            note_id=note.id,
            metadata={"thread_id": str(comment.thread_id)},
        )
        await db.commit()

    @staticmethod
    async def set_thread_resolved(
        db: AsyncSession, thread_id: UUID, user: User, *, resolved: bool,
    ) -> ThreadRecord:
        thread = (
            await db.execute(
                select(CommentThread).where(
                    CommentThread.id == thread_id,
                    CommentThread.is_deleted == False,  # noqa: E712
                )
            )
        ).scalar_one_or_none()
        if thread is None:
            raise NotFoundException("Comment thread", str(thread_id))
        note = await CommentService._accessible_note(db, thread.note_id, user, write=True)
        if (thread.status == "resolved") != resolved:
            thread.status = "resolved" if resolved else "open"
            thread.resolved_by = user.id if resolved else None
            thread.resolved_at = datetime.now(timezone.utc) if resolved else None
            thread.updated_at = thread.resolved_at or datetime.now(timezone.utc)
            await CommentService._audit(
                db,
                user_id=user.id,
                action="comment.resolve" if resolved else "comment.reopen",
                resource_type="comment_thread",
                resource_id=thread.id,
                note_id=note.id,
            )
            await db.commit()
        return await CommentService._thread_with_comments(db, thread.id)

    @staticmethod
    async def list_notifications(
        db: AsyncSession, user_id: UUID, *, unread_only: bool = False, limit: int = 50,
    ) -> list[dict[str, Any]]:
        stmt = (
            select(Notification, User.name, Note.title)
            .outerjoin(User, User.id == Notification.actor_id)
            .outerjoin(Note, Note.id == Notification.note_id)
            .where(
                Notification.user_id == user_id,
                Notification.is_deleted == False,  # noqa: E712
            )
        )
        if unread_only:
            stmt = stmt.where(Notification.status == "unread")
        stmt = stmt.order_by(Notification.created_at.desc()).limit(limit)
        rows = (await db.execute(stmt)).all()
        return [
            {
                **notification_event(notification),
                "actor_name": actor_name,
                "title": notification.title,
                "note_title": note_title,
            }
            for notification, actor_name, note_title in rows
        ]

    @staticmethod
    async def mark_notification_read(db: AsyncSession, notification_id: UUID, user_id: UUID) -> None:
        notification = (
            await db.execute(
                select(Notification).where(
                    Notification.id == notification_id,
                    Notification.user_id == user_id,
                    Notification.is_deleted == False,  # noqa: E712
                )
            )
        ).scalar_one_or_none()
        if notification is None:
            raise NotFoundException("Notification", str(notification_id))
        if notification.status == "unread":
            notification.status = "read"
            read_at = datetime.now(timezone.utc)
            notification.read_at = read_at
            if notification.comment_id is not None:
                await db.execute(
                    update(Mention)
                    .where(
                        Mention.comment_id == notification.comment_id,
                        Mention.mentioned_user_id == user_id,
                    )
                    .values(read_at=read_at)
                )
            await db.commit()
