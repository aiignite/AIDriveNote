import { beforeEach, describe, expect, it, vi } from 'vitest';
import { commentsApi, notificationsApi, parseSSEFrames } from './comments';

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  delete: vi.fn(),
}));

vi.mock('../client', () => ({
  api: mocks,
  fetchWithAuth: vi.fn(),
  buildQuery: (params?: Record<string, unknown>) => {
    const query = new URLSearchParams();
    Object.entries(params ?? {}).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== '') query.set(key, String(value));
    });
    const value = query.toString();
    return value ? `?${value}` : '';
  },
}));

describe('comments and notification contracts', () => {
  beforeEach(() => vi.clearAllMocks());

  it('uses note-scoped comment routes, mention users and state transitions', async () => {
    mocks.get.mockResolvedValue([]);
    mocks.post.mockResolvedValue({ id: 'thread-1' });
    await commentsApi.listThreads('note/1');
    await commentsApi.mentionableUsers('note/1', '张 三');
    await commentsApi.create('note/1', {
      content: '请确认', threadId: 'thread-1', mentionUserIds: ['user-1'],
    });
    await commentsApi.resolve('thread/1');
    await commentsApi.reopen('thread/1');
    await commentsApi.remove('comment/1');

    expect(mocks.get).toHaveBeenNthCalledWith(1, '/notes/note%2F1/comments');
    expect(mocks.get).toHaveBeenNthCalledWith(2, '/notes/note%2F1/mentionable-users?q=%E5%BC%A0+%E4%B8%89');
    expect(mocks.post).toHaveBeenNthCalledWith(1, '/notes/note%2F1/comments', {
      content: '请确认', threadId: 'thread-1', mentionUserIds: ['user-1'],
    });
    expect(mocks.post).toHaveBeenNthCalledWith(2, '/comments/thread%2F1/resolve', {});
    expect(mocks.post).toHaveBeenNthCalledWith(3, '/comments/thread%2F1/reopen', {});
    expect(mocks.delete).toHaveBeenCalledWith('/comments/comment%2F1');
  });

  it('loads unread notifications and marks only the selected one read', async () => {
    mocks.get.mockResolvedValue([]);
    mocks.post.mockResolvedValue({ success: true });
    await notificationsApi.list(true);
    await notificationsApi.markRead('notification/1');
    expect(mocks.get).toHaveBeenCalledWith('/notifications?unread_only=true');
    expect(mocks.post).toHaveBeenCalledWith('/notifications/notification%2F1/read', {});
  });

  it('parses split SSE frames, ignores heartbeats and preserves the partial tail', () => {
    const first = parseSSEFrames('event: ready\ndata: {}\n\n: heartbeat\n\ndata: {"id":"n1"}\n\ndata: {"id":"n2"}');
    expect(first.events).toEqual([
      { event: 'ready', data: '{}' },
      { event: 'message', data: '{"id":"n1"}' },
    ]);
    expect(first.rest).toBe('data: {"id":"n2"}');

    const second = parseSSEFrames(`${first.rest}\n\n`);
    expect(second.events).toEqual([{ event: 'message', data: '{"id":"n2"}' }]);
    expect(second.rest).toBe('');
  });
});
