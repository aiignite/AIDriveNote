import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bell, Check, Loader2 } from 'lucide-react';
import {
  notificationsApi,
  streamNotifications,
  type NoteNotification,
} from '../services/note/comments';

interface NotificationBellProps {
  isDark?: boolean;
  /** 当前用户 id；切换账号时重连，避免把前一账号的通知带到新会话。 */
  userId?: string | null;
}

export const NotificationBell: React.FC<NotificationBellProps> = ({ isDark = false, userId }) => {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<NoteNotification[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [streamDown, setStreamDown] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const retryRef = useRef(0);

  const unread = items.filter(item => !item.read).length;

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setItems(await notificationsApi.list());
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : '加载通知失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!userId) {
      setItems([]);
      return undefined;
    }
    void load();
    const controller = new AbortController();
    let timer: number | null = null;
    const connect = () => {
      if (controller.signal.aborted) return;
      streamNotifications(notification => {
        setStreamDown(false);
        retryRef.current = 0;
        setItems(previous => [notification, ...previous.filter(item => item.id !== notification.id)]);
      }, controller.signal)
        .then(() => { if (!controller.signal.aborted) setStreamDown(true); })
        .catch(() => {
          if (controller.signal.aborted) return;
          setStreamDown(true);
          const delay = Math.min(1000 * 2 ** retryRef.current, 30000);
          retryRef.current += 1;
          timer = window.setTimeout(connect, delay);
        });
    };
    connect();
    return () => {
      controller.abort();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [userId, load]);

  useEffect(() => {
    if (!open) return undefined;
    const close = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  const markRead = async (notification: NoteNotification) => {
    if (notification.read) return;
    setItems(previous => previous.map(item => item.id === notification.id ? { ...item, read: true } : item));
    try {
      await notificationsApi.markRead(notification.id);
    } catch {
      setItems(previous => previous.map(item => item.id === notification.id ? { ...item, read: false } : item));
    }
  };

  const surface = isDark ? 'border-gray-700 bg-gray-800 text-gray-100' : 'border-gray-200 bg-white text-gray-900';
  const muted = isDark ? 'text-gray-400' : 'text-gray-500';

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen(value => !value)}
        className={`relative rounded-lg p-2 ${isDark ? 'hover:bg-gray-700' : 'hover:bg-gray-100'}`}
        aria-label={`通知${unread ? `（${unread} 条未读）` : ''}`}
        aria-expanded={open}
        title="通知"
      >
        <Bell size={18} className={isDark ? 'text-gray-300' : 'text-gray-600'} />
        {unread > 0 && (
          <span className="absolute -right-0.5 -top-0.5 min-w-[16px] rounded-full bg-red-500 px-1 text-center text-[9px] leading-4 text-white">
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </button>
      {open && (
        <section
          aria-label="通知列表"
          className={`absolute right-0 top-full z-50 mt-1 max-h-[70vh] w-80 max-w-[92vw] overflow-y-auto rounded-xl border p-2 shadow-xl ${surface}`}
        >
          <header className="flex items-center justify-between px-1 pb-1">
            <span className="text-xs font-semibold">通知</span>
            <button type="button" onClick={() => void load()} disabled={loading} className={muted} aria-label="刷新通知">
              {loading ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />}
            </button>
          </header>
          {streamDown && <p className={`px-1 pb-1 text-[10px] ${muted}`}>实时连接中断，正在重连；列表仍可手动刷新</p>}
          {error && <p className="px-1 pb-1 text-[10px] text-red-500" role="alert">{error}</p>}
          {items.length === 0 ? (
            <p className={`px-1 py-6 text-center text-xs ${muted}`}>暂无通知</p>
          ) : items.map(item => (
            <div
              key={item.id}
              className={`rounded-lg px-2 py-1.5 ${item.read ? '' : isDark ? 'bg-orange-950/40' : 'bg-orange-50'}`}
            >
              <button
                type="button"
                onClick={() => void markRead(item)}
                className="w-full text-left"
              >
                <p className="text-xs font-medium">{item.title}</p>
                <p className={`mt-0.5 text-[10px] ${muted}`}>
                  {item.actorName || '系统'} · {new Date(item.createdAt).toLocaleString('zh-CN')}
                </p>
              </button>
              {item.noteId && (
                <Link
                  to={`/note/${encodeURIComponent(item.noteId)}`}
                  onClick={() => setOpen(false)}
                  className="mt-0.5 inline-block text-[10px] text-orange-600 hover:underline dark:text-orange-400"
                >
                  打开 {item.noteTitle || '相关笔记'}
                </Link>
              )}
            </div>
          ))}
        </section>
      )}
    </div>
  );
};

export default NotificationBell;
