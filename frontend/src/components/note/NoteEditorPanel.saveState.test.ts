import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Note, NoteUpdate } from '../../services/note';
import { NetworkError } from '../../services/client';
import { NoteSaveController, type NoteSaveField, type NoteSaveValues } from './NoteEditorPanel.saveState';

function note(id: string, values: Partial<NoteSaveValues> = {}): Note {
  return {
    id,
    noteNo: id,
    title: values.title ?? '原标题',
    description: values.description ?? '原描述',
    content: (values.content ?? { text: '原文' }) as Record<string, unknown>,
    noteType: 'markdown',
    status: 'active',
    isPinned: false,
    isDeleted: false,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function setup() {
  const update = vi.fn(async (id: string, data: NoteUpdate, _token: string | null): Promise<Note> => (
    { ...note(id), ...data } as Note
  ));
  const persistOffline = vi.fn(async () => true);
  const onSaved = vi.fn();
  const onOffline = vi.fn();
  const onError = vi.fn();
  const controller = new NoteSaveController('a', {
    title: '原标题', description: '原描述', content: { text: '原文' },
  }, { update, persistOffline, onSaved, onOffline, onError });
  return { controller, update, persistOffline, onSaved, onOffline, onError };
}

describe('NoteEditorPanel unified save state', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('moves title, description and content through idle, saving and saved', async () => {
    const { controller, update } = setup();
    const fields: Array<[NoteSaveField, unknown, number]> = [
      ['title', '新标题', 1000],
      ['description', '新描述', 1000],
      ['content', { text: '新正文' }, 2000],
    ];
    for (const [field, value, delay] of fields) {
      controller.edit(field, value, delay);
      expect(controller.getSnapshot().status).toBe('idle');
      await vi.advanceTimersByTimeAsync(delay);
      expect(update).toHaveBeenLastCalledWith('a', { [field]: value }, null);
      expect(controller.getSnapshot().status).toBe('saved');
    }
  });

  it.each<[NoteSaveField, unknown]>([
    ['title', '失败标题'],
    ['description', '失败描述'],
    ['content', { text: '失败正文' }],
  ])('keeps %s after HTTP 500 and retries the same payload', async (field, value) => {
    const { controller, update, onError } = setup();
    update.mockRejectedValueOnce(new Error('500 Internal Server Error'));
    controller.edit(field, value, field === 'content' ? 2000 : 1000);
    await vi.advanceTimersByTimeAsync(field === 'content' ? 2000 : 1000);

    expect(controller.getSnapshot().status).toBe('error');
    expect(controller.getSnapshot().values[field]).toEqual(value);
    expect(controller.getSnapshot().pending[field]).toEqual(value);
    expect(onError).toHaveBeenCalledWith('a');

    await controller.retry(null);
    expect(update).toHaveBeenLastCalledWith('a', { [field]: value }, null);
    expect(controller.getSnapshot().status).toBe('saved');
  });

  it('queues disconnected edits offline and retains their values', async () => {
    const { controller, update, persistOffline, onOffline } = setup();
    update.mockRejectedValueOnce(new NetworkError());
    controller.edit('content', { text: '离线正文' }, 2000);
    await vi.advanceTimersByTimeAsync(2000);

    expect(persistOffline).toHaveBeenCalledWith('a', { content: { text: '离线正文' } });
    expect(onOffline).toHaveBeenCalledWith('a');
    expect(controller.getSnapshot().status).toBe('offline');
    expect(controller.getSnapshot().values.content).toEqual({ text: '离线正文' });
    expect(controller.hasPending('a', 'content')).toBe(true);
    controller.setRemoteValue('content', { text: '服务端旧正文' });
    expect(controller.getSnapshot().values.content).toEqual({ text: '离线正文' });
    controller.edit('title', '离线期间的新标题', 1000);
    expect(controller.getSnapshot().status).toBe('idle');
    expect(controller.getSnapshot().pending.title).toBe('离线期间的新标题');
  });

  it('clears offline state only after the matching queued payload syncs', async () => {
    const { controller, update } = setup();
    update.mockRejectedValueOnce(new NetworkError());
    controller.edit('content', { text: '离线正文' }, 2000);
    await vi.advanceTimersByTimeAsync(2000);

    controller.acknowledgeOffline('a', { content: { text: '更早的服务端载荷' } });
    expect(controller.getSnapshot().status).toBe('offline');
    expect(controller.hasPending('a', 'content')).toBe(true);

    controller.acknowledgeOffline('a', { content: { text: '离线正文' } });
    expect(controller.getSnapshot().status).toBe('saved');
    expect(controller.hasPending('a', 'content')).toBe(false);
  });

  it('falls back to retryable failure when the offline queue is unavailable', async () => {
    const { controller, update, persistOffline } = setup();
    update.mockRejectedValueOnce(new NetworkError());
    persistOffline.mockResolvedValueOnce(false);
    controller.edit('description', '断网描述', 1000);
    await vi.advanceTimersByTimeAsync(1000);

    expect(controller.getSnapshot().status).toBe('error');
    expect(controller.getSnapshot().pending.description).toBe('断网描述');
    await controller.retry(null);
    expect(controller.getSnapshot().status).toBe('saved');
  });

  it('manual save includes all three fields and retries them together after 500', async () => {
    const { controller, update } = setup();
    controller.edit('title', '手动标题', 1000);
    controller.edit('description', '手动描述', 1000);
    controller.edit('content', { text: '手动正文' }, 2000);
    update.mockRejectedValueOnce(new Error('500'));

    expect(await controller.saveManual(true, true, null)).toBe(false);
    const payload = { title: '手动标题', description: '手动描述', content: { text: '手动正文' } };
    expect(update).toHaveBeenLastCalledWith('a', payload, null);
    expect(controller.getSnapshot().status).toBe('error');
    expect(controller.getSnapshot().pending).toEqual(payload);

    await controller.retry(null);
    expect(update).toHaveBeenLastCalledWith('a', payload, null);
    expect(controller.getSnapshot().status).toBe('saved');
  });

  it('retries a manual 500 even when no autosave timer was started', async () => {
    const { controller, update } = setup();
    update.mockRejectedValueOnce(new Error('500'));
    await controller.saveManual(true, true, null);
    expect(controller.getSnapshot().status).toBe('error');
    await controller.retry(null);
    expect(update).toHaveBeenLastCalledWith('a', {
      title: '原标题', description: '原描述', content: { text: '原文' },
    }, null);
    expect(controller.getSnapshot().status).toBe('saved');
  });

  it('flushes the old note on switch without letting its response overwrite the new note', async () => {
    const { controller, update, onSaved } = setup();
    const oldRequest = deferred<Note>();
    update.mockReturnValueOnce(oldRequest.promise);
    controller.edit('title', '旧笔记待存标题', 1000);
    controller.edit('description', '旧笔记待存描述', 1000);
    controller.edit('content', { text: '旧笔记待存正文' }, 2000);
    controller.selectNote('b', { title: '新笔记', description: '', content: { text: '新正文' } });
    await Promise.resolve();

    expect(update).toHaveBeenCalledWith('a', {
      title: '旧笔记待存标题',
      description: '旧笔记待存描述',
      content: { text: '旧笔记待存正文' },
    }, null);
    expect(controller.getSnapshot().values.title).toBe('新笔记');
    expect(controller.getSnapshot().status).toBe('saved');

    oldRequest.resolve(note('a', { title: '旧笔记待存标题' }));
    await oldRequest.promise;
    await Promise.resolve();
    expect(onSaved).not.toHaveBeenCalled();
    expect(controller.getSnapshot().values.title).toBe('新笔记');
    expect(controller.getSnapshot().status).toBe('saved');
  });

  it('serializes same-note requests so a slower old title cannot win', async () => {
    const { controller, update, onSaved } = setup();
    const first = deferred<Note>();
    update.mockReturnValueOnce(first.promise);
    controller.edit('title', '旧标题', 1000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(controller.getSnapshot().status).toBe('saving');
    controller.edit('title', '最新标题', 1000);
    await vi.advanceTimersByTimeAsync(1000);

    expect(update).toHaveBeenCalledTimes(1);
    first.resolve(note('a', { title: '旧标题' }));
    await vi.advanceTimersByTimeAsync(0);
    expect(update).toHaveBeenLastCalledWith('a', { title: '最新标题' }, null);
    expect(controller.getSnapshot().status).toBe('saved');
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(onSaved.mock.calls[0][1].title).toBe('最新标题');
  });

  it('restores a failed draft when switching away and back', async () => {
    const { controller, update } = setup();
    update.mockRejectedValueOnce(new Error('500'));
    controller.edit('content', { text: '不能丢的正文' }, 2000);
    await vi.advanceTimersByTimeAsync(2000);
    controller.selectNote('b', { title: 'B', description: '', content: null });
    const restored = controller.selectNote('a', { title: '原标题', description: '原描述', content: { text: '原文' } });

    expect(restored.status).toBe('error');
    expect(restored.values.content).toEqual({ text: '不能丢的正文' });
    expect(restored.pending.content).toEqual({ text: '不能丢的正文' });
  });

  it('keeps an empty title visibly unsaved instead of silently dropping it', () => {
    const { controller, update } = setup();
    controller.edit('title', '', 1000);
    vi.advanceTimersByTime(1000);
    expect(update).not.toHaveBeenCalled();
    expect(controller.hasPending('a', 'title')).toBe(true);
    expect(controller.getSnapshot().status).toBe('idle');
  });
});
