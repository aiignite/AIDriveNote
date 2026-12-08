import { api, buildQuery, fetchWithAuth } from '../client';

export interface NoteComment {
  id: string;
  threadId: string;
  authorId: string;
  authorName?: string | null;
  content: string;
  mentionUserIds: string[];
  createdAt: string;
  updatedAt: string;
}

export interface CommentThread {
  id: string;
  noteId: string;
  blockId?: string | null;
  createdBy: string;
  resolved: boolean;
  resolvedBy?: string | null;
  resolvedAt?: string | null;
  createdAt: string;
  updatedAt: string;
  comments: NoteComment[];
}

export interface MentionableUser {
  id: string;
  name: string;
  email: string;
}

export interface NoteNotification {
  id: string;
  type: string;
  title: string;
  noteId?: string | null;
  noteTitle?: string | null;
  threadId?: string | null;
  commentId?: string | null;
  actorId?: string | null;
  actorName?: string | null;
  read: boolean;
  createdAt: string;
}

export interface CommentWrite {
  content: string;
  threadId?: string;
  blockId?: string;
  mentionUserIds?: string[];
}

export const commentsApi = {
  listThreads: (noteId: string) =>
    api.get<CommentThread[]>(`/notes/${encodeURIComponent(noteId)}/comments`),
  create: (noteId: string, data: CommentWrite) =>
    api.post<CommentThread>(`/notes/${encodeURIComponent(noteId)}/comments`, data),
  update: (commentId: string, content: string) =>
    api.patch<NoteComment>(`/comments/${encodeURIComponent(commentId)}`, { content }),
  remove: (commentId: string) =>
    api.delete<void>(`/comments/${encodeURIComponent(commentId)}`),
  resolve: (threadId: string) =>
    api.post<CommentThread>(`/comments/${encodeURIComponent(threadId)}/resolve`, {}),
  reopen: (threadId: string) =>
    api.post<CommentThread>(`/comments/${encodeURIComponent(threadId)}/reopen`, {}),
  mentionableUsers: (noteId: string, query = '') =>
    api.get<MentionableUser[]>(
      `/notes/${encodeURIComponent(noteId)}/mentionable-users${buildQuery({ q: query || undefined })}`,
    ),
};

export const notificationsApi = {
  list: (unreadOnly = false) =>
    api.get<NoteNotification[]>(`/notifications${buildQuery({ unread_only: unreadOnly || undefined })}`),
  markRead: (id: string) =>
    api.post<{ success?: boolean }>(`/notifications/${encodeURIComponent(id)}/read`, {}),
};

export interface ParsedSSE {
  events: Array<{ event: string; data: string }>;
  rest: string;
}

/** Parse complete SSE frames and keep a trailing partial frame for the next chunk. */
export function parseSSEFrames(buffer: string): ParsedSSE {
  const normalized = buffer.replace(/\r\n/g, '\n');
  const chunks = normalized.split('\n\n');
  const rest = chunks.pop() ?? '';
  const events: Array<{ event: string; data: string }> = [];
  for (const chunk of chunks) {
    let event = 'message';
    const data: string[] = [];
    for (const line of chunk.split('\n')) {
      if (line.startsWith(':')) continue;
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
    }
    if (data.length) events.push({ event, data: data.join('\n') });
  }
  return { events, rest };
}

/**
 * EventSource cannot attach Authorization headers, so the notification stream is
 * consumed through fetchWithAuth. Cancellation closes the response body reader.
 */
export async function streamNotifications(
  onEvent: (notification: NoteNotification) => void,
  signal: AbortSignal,
): Promise<void> {
  const response = await fetchWithAuth('/notifications/stream', {
    headers: { Accept: 'text/event-stream' },
    signal,
  });
  if (!response.ok || !response.body) throw new Error(`通知流连接失败：${response.status}`);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (!signal.aborted) {
      const { value, done } = await reader.read();
      if (done) break;
      const parsed = parseSSEFrames(buffer + decoder.decode(value, { stream: true }));
      buffer = parsed.rest;
      for (const event of parsed.events) {
        if (event.event !== 'message' || !event.data) continue;
        try {
          onEvent(JSON.parse(event.data) as NoteNotification);
        } catch {
          // Ignore malformed frames; the persisted REST feed remains authoritative.
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}
