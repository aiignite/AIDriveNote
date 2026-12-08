import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NetworkError } from '../client';
import type { CaptureOutboxItem } from '../offline/offlineDb';

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  enqueueCapture: vi.fn(),
  listCaptures: vi.fn(),
  removeCapture: vi.fn(),
  updateCapture: vi.fn(),
}));

vi.mock('../client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../client')>()),
  api: { get: mocks.get, post: mocks.post },
}));
vi.mock('../offline/offlineDb', () => ({
  enqueueCapture: mocks.enqueueCapture,
  listCaptures: mocks.listCaptures,
  removeCapture: mocks.removeCapture,
  updateCapture: mocks.updateCapture,
}));

import {
  captureApi,
  dailyApi,
  flushCaptureOutbox,
  normalizeCaptureList,
  submitCapture,
} from './capture';

const input = {
  rawText: '整理发布计划',
  url: 'https://example.com',
  source: 'quick',
  dailyDate: '2026-11-27',
  attachments: [{ name: 'photo.jpg', mimeType: 'image/jpeg', dataUrl: 'data:image/jpeg;base64,AA==' }],
};

function queued(id: number, payload = input): CaptureOutboxItem {
  return { id, opId: `capture-${id}`, userId: 'user-1', payload, createdAt: id, attempts: 0 };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('navigator', { onLine: true });
  mocks.enqueueCapture.mockResolvedValue(10);
  mocks.listCaptures.mockResolvedValue([]);
  mocks.post.mockResolvedValue({ id: 'server-1', status: 'inbox' });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('unified capture service', () => {
  it('posts text, URL and attachments with the local daily date', async () => {
    await submitCapture(input, 'user-1');
    expect(mocks.post).toHaveBeenCalledWith('/captures', input);
    expect(mocks.enqueueCapture).not.toHaveBeenCalled();
  });

  it('persists an offline capture without making a request that could lose it', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    const result = await submitCapture(input, 'user-1');
    expect(mocks.post).not.toHaveBeenCalled();
    expect(mocks.enqueueCapture).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'user-1', payload: input, attempts: 0,
    }));
    expect(result).toMatchObject({ id: 10, payload: input });
  });

  it('falls back to IndexedDB on NetworkError but not on authentication/business errors', async () => {
    mocks.post.mockRejectedValueOnce(new NetworkError('offline'));
    await expect(submitCapture(input, 'user-1')).resolves.toMatchObject({ id: 10 });
    expect(mocks.enqueueCapture).toHaveBeenCalledTimes(1);

    mocks.post.mockRejectedValueOnce(new Error('Unauthorized'));
    await expect(submitCapture(input, 'user-1')).rejects.toThrow('Unauthorized');
    expect(mocks.enqueueCapture).toHaveBeenCalledTimes(1);
  });

  it('queues a new online capture behind pending offline captures instead of overtaking them', async () => {
    const head = queued(1, { ...input, rawText: '离线第一条' });
    mocks.listCaptures.mockResolvedValue([head]);
    mocks.enqueueCapture.mockImplementationOnce(async item => {
      mocks.listCaptures.mockResolvedValue([head, { ...item, id: 10 }]);
      return 10;
    });
    mocks.post.mockResolvedValue({ id: 'server-capture', status: 'inbox' });

    const result = await submitCapture({ ...input, rawText: '联网新捕获' }, 'user-1');
    expect(mocks.post).toHaveBeenNthCalledWith(1, '/captures', expect.objectContaining({ rawText: '离线第一条' }));
    expect(mocks.post).toHaveBeenNthCalledWith(2, '/captures', expect.objectContaining({ rawText: '联网新捕获' }));
    expect(result).toMatchObject({ id: 'server-capture' });
  });

  it('surfaces IndexedDB failure instead of pretending the capture was saved', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    mocks.enqueueCapture.mockRejectedValueOnce(new Error('QuotaExceededError'));
    await expect(submitCapture(input, 'user-1')).rejects.toThrow('QuotaExceededError');
  });
});

describe('capture outbox ordering and retention', () => {
  it('POSTs captures strictly in IndexedDB order and removes only after success', async () => {
    mocks.listCaptures.mockResolvedValue([queued(1), queued(2, { ...input, rawText: '第二条' })]);
    let resolveFirst!: (value: unknown) => void;
    mocks.post.mockImplementationOnce(() => new Promise(resolve => { resolveFirst = resolve; }));

    const flushing = flushCaptureOutbox('user-1');
    await vi.waitFor(() => expect(mocks.post).toHaveBeenCalledTimes(1));
    expect(mocks.post).toHaveBeenNthCalledWith(1, '/captures', input);
    expect(mocks.removeCapture).not.toHaveBeenCalled();

    resolveFirst({ id: 'server-1', status: 'inbox' });
    const result = await flushing;
    expect(mocks.post).toHaveBeenNthCalledWith(2, '/captures', expect.objectContaining({ rawText: '第二条' }));
    expect(mocks.removeCapture.mock.calls).toEqual([[1], [2]]);
    expect(result).toMatchObject({ uploaded: 2, failed: 0 });
    expect(result.synced.map(item => item.opId)).toEqual(['capture-1', 'capture-2']);
  });

  it('retains a failed queue head and never lets later captures overtake it', async () => {
    mocks.listCaptures.mockResolvedValue([queued(1), queued(2)]);
    mocks.post.mockRejectedValueOnce(new Error('服务端拒绝'));

    const result = await flushCaptureOutbox('user-1');
    expect(mocks.post).toHaveBeenCalledTimes(1);
    expect(mocks.removeCapture).not.toHaveBeenCalled();
    expect(mocks.updateCapture).toHaveBeenCalledWith(expect.objectContaining({ id: 1, attempts: 1, lastError: '服务端拒绝' }));
    expect(result).toMatchObject({ uploaded: 0, failed: 1 });
  });

  it('does not upload another user’s queued captures', async () => {
    mocks.listCaptures.mockResolvedValue([queued(1), { ...queued(2), userId: 'user-2' }]);
    const result = await flushCaptureOutbox('user-1');
    expect(mocks.post).toHaveBeenCalledTimes(1);
    expect(mocks.removeCapture).toHaveBeenCalledWith(1);
    expect(result.uploaded).toBe(1);
  });
});

describe('daily and inbox contracts', () => {
  it.each([
    [{ id: 'daily-note' }, { id: 'daily-note' }],
    [{ id: 'daily-link', noteId: 'daily-note', note: { id: 'daily-note' } }, { id: 'daily-note' }],
  ])('uses idempotent POST and normalizes the journal response', async (response, expected) => {
    mocks.post.mockResolvedValueOnce(response);
    await expect(dailyApi.ensure('2026-11-27')).resolves.toEqual(expected);
    expect(mocks.post).toHaveBeenCalledWith('/daily/2026-11-27', {});
  });

  it('normalizes list envelopes and supports all capture statuses', async () => {
    mocks.get.mockResolvedValueOnce({ items: [{ id: 'capture-1' }] });
    expect(normalizeCaptureList(await captureApi.list('inbox'))).toEqual([{ id: 'capture-1' }]);
    expect(mocks.get).toHaveBeenCalledWith('/captures?status=inbox');
    await captureApi.list('all');
    expect(mocks.get).toHaveBeenLastCalledWith('/captures');
  });

  it('reads daily tasks and toggles their done state', async () => {
    mocks.get.mockResolvedValueOnce({ items: [{ id: 'task-1', text: '发布', done: false }] });
    await expect(dailyApi.tasks('2026-11-27')).resolves.toEqual([{ id: 'task-1', text: '发布', done: false }]);
    expect(mocks.get).toHaveBeenCalledWith('/daily/2026-11-27/tasks');

    mocks.post.mockResolvedValueOnce({ id: 'task-1', text: '发布', done: true });
    await expect(dailyApi.toggleTask('task-1', true)).resolves.toMatchObject({ done: true });
    expect(mocks.post).toHaveBeenLastCalledWith('/tasks/task-1/toggle', { done: true });
  });
});
