import { beforeEach, describe, expect, it, vi } from 'vitest';
import { collaborationApi, readCachedCollaborationState, writeCachedCollaborationState } from './collabApi';

const storage = new Map<string, string>();

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
}));

vi.mock('../client', () => ({ api: mocks }));

describe('collaboration API contracts', () => {
  beforeEach(() => vi.clearAllMocks());

  it('reads status and toggles collaboration without REST content writes', async () => {
    mocks.get.mockResolvedValue({ noteId: 'note-1', enabled: true, permission: 'owner' });
    mocks.post.mockResolvedValueOnce({ noteId: 'note-1', enabled: true })
      .mockResolvedValueOnce({ noteId: 'note-1', enabled: false });

    await collaborationApi.getStatus('note/1');
    await collaborationApi.enable('note/1');
    await collaborationApi.disable('note/1');

    expect(mocks.get).toHaveBeenCalledWith('/notes/note%2F1/collab');
    expect(mocks.post).toHaveBeenNthCalledWith(1, '/notes/note%2F1/collab/enable', {});
    expect(mocks.post).toHaveBeenNthCalledWith(2, '/notes/note%2F1/collab/disable', {});
  });

  it('caches the last known state per account and note', () => {
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => { storage.set(key, value); },
        removeItem: (key: string) => { storage.delete(key); },
      },
    });
    writeCachedCollaborationState('note-1', 'user-1', { enabled: true, permission: 'edit' });
    expect(readCachedCollaborationState('note-1', 'user-1')).toEqual({ enabled: true, permission: 'edit' });
    expect(readCachedCollaborationState('note-1', 'user-2')).toBeNull();
    vi.unstubAllGlobals();
  });
});
