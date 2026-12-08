import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  update: vi.fn(),
  listOps: vi.fn(),
  removeOp: vi.fn(),
  updateOp: vi.fn(),
  cacheFullNote: vi.fn(),
}));

vi.mock('../note', () => ({ noteApi: { get: mocks.get, update: mocks.update } }));
vi.mock('./noteCache', () => ({ cacheFullNote: mocks.cacheFullNote, dropCached: vi.fn() }));
vi.mock('./offlineDb', () => ({
  enqueueOp: vi.fn(),
  listOps: mocks.listOps,
  putNotes: vi.fn(),
  removeOp: mocks.removeOp,
  updateOp: mocks.updateOp,
}));

import { runOutbox } from './offlineQueue';

describe('offline outbox retry safety', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('keeps a failed update queued after the retry limit', async () => {
    mocks.listOps.mockResolvedValue([{
      opId: 'op-1',
      noteId: 'note-1',
      type: 'update',
      payload: { title: '本地标题' },
      baseUpdatedAt: '2026-11-26T00:00:00Z',
      title: '本地标题',
      userId: 'user-1',
      createdAt: 1,
      attempts: 2,
    }]);
    mocks.get.mockResolvedValue({
      id: 'note-1',
      noteType: 'markdown',
      updatedAt: '2026-11-26T00:00:00Z',
    });
    mocks.update.mockRejectedValue(new Error('服务端暂不可用'));

    const result = await runOutbox();

    expect(result.uploaded).toBe(0);
    expect(result.failed).toEqual([{
      title: '本地标题',
      message: '服务端暂不可用（已重试 3 次，修改仍保留在待同步队列中）',
    }]);
    expect(mocks.updateOp).toHaveBeenCalledWith(expect.objectContaining({ opId: 'op-1', attempts: 3 }));
    expect(mocks.removeOp).not.toHaveBeenCalled();
  });
});
