import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, Check, Loader2, MessageSquare, RefreshCw, Send, UserRound, X } from 'lucide-react';
import {
  commentsApi,
  type CommentThread,
  type MentionableUser,
  type NoteComment,
} from '../../services/note/comments';

interface NoteCommentsPanelProps {
  noteId: string;
  currentUserId?: string | null;
  isDark?: boolean;
  readOnly?: boolean;
}

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function threadBlockId(thread: CommentThread): string {
  return thread.blockId || '整篇笔记';
}

const inputClass = (isDark: boolean) =>
  `w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none focus:border-orange-500 ${
    isDark ? 'border-gray-600 bg-gray-900 text-gray-100' : 'border-gray-200 bg-white text-gray-800'
  }`;

export const NoteCommentsPanel: React.FC<NoteCommentsPanelProps> = ({
  noteId,
  currentUserId = null,
  isDark = false,
  readOnly = false,
}) => {
  const [threads, setThreads] = useState<CommentThread[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [content, setContent] = useState('');
  const [busy, setBusy] = useState('');
  const [showResolved, setShowResolved] = useState(false);
  const [mentionOpen, setMentionOpen] = useState(false);
  const [mentionQuery, setMentionQuery] = useState('');
  const [mentionUsers, setMentionUsers] = useState<MentionableUser[]>([]);
  const [mentions, setMentions] = useState<MentionableUser[]>([]);
  const [replyText, setReplyText] = useState<Record<string, string>>({});
  const mounted = useRef(true);
  const mentionSeq = useRef(0);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const result = await commentsApi.listThreads(noteId);
      if (mounted.current) setThreads(result ?? []);
    } catch (loadError) {
      if (mounted.current) setError(errorText(loadError, '加载评论失败'));
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [noteId]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    setThreads([]);
    setContent('');
    setMentions([]);
    setReplyText({});
    setShowResolved(false);
  }, [noteId]);

  useEffect(() => {
    if (!mentionOpen) return undefined;
    const seq = ++mentionSeq.current;
    const timer = window.setTimeout(() => {
      void commentsApi.mentionableUsers(noteId, mentionQuery)
        .then(users => {
          if (mounted.current && seq === mentionSeq.current) setMentionUsers(users ?? []);
        })
        .catch(() => { if (mounted.current && seq === mentionSeq.current) setMentionUsers([]); });
    }, 200);
    return () => window.clearTimeout(timer);
  }, [mentionOpen, mentionQuery, noteId]);

  const handleContentChange = (value: string) => {
    setContent(value);
    const match = value.match(/(?:^|\s)@([^\s@]*)$/);
    setMentionOpen(Boolean(match));
    setMentionQuery(match?.[1] ?? '');
  };

  const addMention = (user: MentionableUser) => {
    setMentions(previous => previous.some(item => item.id === user.id) ? previous : [...previous, user]);
    setContent(previous => previous.replace(/(?:^|\s)@([^\s@]*)$/, prefix => `${prefix.trimEnd()}@${user.name} `));
    setMentionOpen(false);
    setMentionQuery('');
  };

  const submit = async () => {
    const text = content.trim();
    if (!text || readOnly || busy) return;
    setBusy('new');
    setError('');
    try {
      const thread = await commentsApi.create(noteId, {
        content: text,
        mentionUserIds: mentions.map(item => item.id),
      });
      setThreads(previous => [thread, ...previous.filter(item => item.id !== thread.id)]);
      setContent('');
      setMentions([]);
    } catch (submitError) {
      setError(errorText(submitError, '发表评论失败'));
    } finally {
      if (mounted.current) setBusy('');
    }
  };

  const reply = async (thread: CommentThread) => {
    const text = (replyText[thread.id] ?? '').trim();
    if (!text || readOnly || busy) return;
    setBusy(`reply:${thread.id}`);
    setError('');
    try {
      const updated = await commentsApi.create(noteId, { content: text, threadId: thread.id });
      setThreads(previous => previous.map(item => item.id === updated.id ? updated : item));
      setReplyText(previous => ({ ...previous, [thread.id]: '' }));
    } catch (replyError) {
      setError(errorText(replyError, '回复失败'));
    } finally {
      if (mounted.current) setBusy('');
    }
  };

  const toggleResolved = async (thread: CommentThread) => {
    setBusy(`resolve:${thread.id}`);
    setError('');
    try {
      const updated = thread.resolved
        ? await commentsApi.reopen(thread.id)
        : await commentsApi.resolve(thread.id);
      setThreads(previous => previous.map(item => item.id === updated.id ? updated : item));
    } catch (resolveError) {
      setError(errorText(resolveError, '更新评论状态失败'));
    } finally {
      if (mounted.current) setBusy('');
    }
  };

  const removeComment = async (comment: NoteComment) => {
    setBusy(`delete:${comment.id}`);
    setError('');
    try {
      await commentsApi.remove(comment.id);
      setThreads(previous => previous
        .map(thread => ({ ...thread, comments: thread.comments.filter(item => item.id !== comment.id) }))
        .filter(thread => thread.comments.length > 0));
    } catch (deleteError) {
      setError(errorText(deleteError, '删除评论失败'));
    } finally {
      if (mounted.current) setBusy('');
    }
  };

  const visibleThreads = showResolved ? threads : threads.filter(thread => !thread.resolved);
  const labelClass = isDark ? 'text-gray-400' : 'text-gray-500';

  return (
    <section aria-label="笔记评论" className="space-y-3">
      <div className="flex items-center justify-between">
        <h4 className={`flex items-center gap-1 text-xs font-semibold ${isDark ? 'text-gray-300' : 'text-gray-600'}`}>
          <MessageSquare size={13} /> 评论 ({threads.filter(thread => !thread.resolved).length})
        </h4>
        <div className="flex items-center gap-2">
          <label className={`text-[11px] ${labelClass}`}>
            <input
              type="checkbox"
              className="mr-1"
              checked={showResolved}
              onChange={event => setShowResolved(event.target.checked)}
            />
            显示已解决
          </label>
          <button type="button" onClick={() => void load()} disabled={loading} aria-label="刷新评论" className={labelClass}>
            {loading ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
          </button>
        </div>
      </div>
      {error && (
        <div role="alert" className={`flex items-start gap-1 rounded-lg p-2 text-[11px] ${isDark ? 'bg-red-950/50 text-red-300' : 'bg-red-50 text-red-700'}`}>
          <AlertCircle size={13} className="mt-0.5 shrink-0" /><span>{error}</span>
        </div>
      )}
      {!readOnly && (
        <div className="relative space-y-1.5">
          <textarea
            value={content}
            onChange={event => handleContentChange(event.target.value)}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                void submit();
              }
            }}
            placeholder="写评论，输入 @ 提及成员，⌘/Ctrl+Enter 发送"
            rows={2}
            className={`${inputClass(isDark)} resize-y`}
          />
          {mentionOpen && mentionUsers.length > 0 && (
            <div className={`absolute z-20 mt-1 max-h-40 w-full overflow-y-auto rounded-lg border shadow-lg ${isDark ? 'border-gray-600 bg-gray-800' : 'border-gray-200 bg-white'}`}>
              {mentionUsers.map(user => (
                <button
                  key={user.id}
                  type="button"
                  onClick={() => addMention(user)}
                  className={`flex w-full items-center gap-2 px-2 py-1.5 text-left text-[11px] ${isDark ? 'text-gray-200 hover:bg-gray-700' : 'text-gray-700 hover:bg-orange-50'}`}
                >
                  <UserRound size={12} /> {user.name || user.email}
                  <span className={`ml-auto truncate text-[10px] ${labelClass}`}>{user.email}</span>
                </button>
              ))}
            </div>
          )}
          {mentions.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {mentions.map(user => (
                <button
                  key={user.id}
                  type="button"
                  onClick={() => setMentions(previous => previous.filter(item => item.id !== user.id))}
                  className="inline-flex items-center gap-1 rounded-full bg-orange-100 px-2 py-0.5 text-[10px] text-orange-700 dark:bg-orange-900/40 dark:text-orange-300"
                  title="移除提及"
                >
                  @{user.name || user.email}<X size={9} />
                </button>
              ))}
            </div>
          )}
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => void submit()}
              disabled={!content.trim() || Boolean(busy)}
              className="inline-flex items-center gap-1 rounded-lg bg-orange-600 px-2.5 py-1 text-[11px] text-white disabled:opacity-50"
            >
              {busy === 'new' ? <Loader2 size={12} className="animate-spin" /> : <Send size={12} />}发表
            </button>
          </div>
        </div>
      )}
      {loading && threads.length === 0 ? (
        <p role="status" className={`flex items-center gap-1 text-[11px] ${labelClass}`}>
          <Loader2 size={12} className="animate-spin" />加载评论…
        </p>
      ) : visibleThreads.length === 0 ? (
        <p className={`text-[11px] ${labelClass}`}>{showResolved ? '还没有评论' : '没有未解决的评论'}</p>
      ) : visibleThreads.map(thread => (
        <article key={thread.id} className={`rounded-lg border p-2.5 ${isDark ? 'border-gray-700 bg-gray-900/50' : 'border-gray-200 bg-white'}`}>
          <div className="flex items-center justify-between gap-2">
            <span className={`truncate text-[10px] ${labelClass}`}>块 {threadBlockId(thread)}</span>
            <button
              type="button"
              onClick={() => void toggleResolved(thread)}
              disabled={busy === `resolve:${thread.id}`}
              className={`inline-flex shrink-0 items-center gap-1 text-[10px] ${thread.resolved ? 'text-green-600' : 'text-orange-600 hover:underline'}`}
            >
              {busy === `resolve:${thread.id}` ? <Loader2 size={10} className="animate-spin" /> : <Check size={10} />}
              {thread.resolved ? '已解决' : '标记解决'}
            </button>
          </div>
          <div className="mt-1.5 space-y-1.5">
            {thread.comments.map(comment => (
              <div key={comment.id} className={`rounded-md px-2 py-1.5 ${isDark ? 'bg-gray-800' : 'bg-gray-50'}`}>
                <div className="flex items-center gap-1.5">
                  <span className={`truncate text-[10px] font-medium ${isDark ? 'text-gray-200' : 'text-gray-700'}`}>
                    {comment.authorName || comment.authorId.slice(0, 8)}
                  </span>
                  <span className={`text-[9px] ${labelClass}`}>
                    {new Date(comment.createdAt).toLocaleString('zh-CN')}
                  </span>
                  {!readOnly && comment.authorId === currentUserId && (
                    <button
                      type="button"
                      onClick={() => void removeComment(comment)}
                      disabled={busy === `delete:${comment.id}`}
                      className="ml-auto text-red-500 hover:underline disabled:opacity-50"
                      aria-label="删除评论"
                    >
                      <X size={10} />
                    </button>
                  )}
                </div>
                <p className={`mt-0.5 whitespace-pre-wrap break-words text-[11px] ${isDark ? 'text-gray-300' : 'text-gray-700'}`}>
                  {comment.content}
                </p>
              </div>
            ))}
          </div>
          {!readOnly && !thread.resolved && (
            <div className="mt-1.5 flex gap-1">
              <input
                value={replyText[thread.id] ?? ''}
                onChange={event => setReplyText(previous => ({ ...previous, [thread.id]: event.target.value }))}
                onKeyDown={event => {
                  if (event.nativeEvent.isComposing) return;
                  if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault();
                    void reply(thread);
                  }
                }}
                placeholder="回复…"
                className={inputClass(isDark)}
              />
              <button
                type="button"
                onClick={() => void reply(thread)}
                disabled={!(replyText[thread.id] ?? '').trim() || Boolean(busy)}
                className="shrink-0 rounded-lg bg-gray-700 px-2 text-white disabled:opacity-50 dark:bg-gray-600"
                aria-label="发送回复"
              >
                {busy === `reply:${thread.id}` ? <Loader2 size={12} className="animate-spin" /> : <Send size={12} />}
              </button>
            </div>
          )}
        </article>
      ))}
    </section>
  );
};

export default NoteCommentsPanel;
