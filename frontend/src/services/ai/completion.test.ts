import { afterEach, describe, expect, it, vi } from 'vitest';

const fetchWithAuth = vi.fn();
vi.mock('../client', () => ({ fetchWithAuth: (...args: unknown[]) => fetchWithAuth(...args) }));

import { cancelCompletion, requestCompletion } from './completion';

afterEach(() => {
  fetchWithAuth.mockReset();
});

describe('ghost text client', () => {
  it('aborts the previous request for the same note', async () => {
    let firstSignal: AbortSignal | undefined;
    fetchWithAuth.mockImplementation((_path, options) => {
      if (!firstSignal) {
        firstSignal = options.signal;
        return new Promise((_resolve, reject) => {
          options.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        });
      }
      return Promise.resolve({ ok: true, json: async () => ({ text: '新结果', runId: '2', noteId: 'note-1' }) });
    });
    const first = requestCompletion('note-1', '第一段');
    const second = requestCompletion('note-1', '第二段');
    expect(await first).toBeNull();
    expect((await second)?.text).toBe('新结果');
    expect(firstSignal?.aborted).toBe(true);
  });

  it('does not reject when cancelled', async () => {
    fetchWithAuth.mockImplementation((_path, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    }));
    const pending = requestCompletion('note-1', '内容');
    await cancelCompletion('note-1');
    await expect(pending).resolves.toBeNull();
  });

  it('surfaces an explicit degradation reason instead of fake suggestion text', async () => {
    fetchWithAuth.mockResolvedValue({
      ok: true,
      json: async () => ({ text: '', degraded: 'provider_error', runId: '3', noteId: 'note-1' }),
    });
    const result = await requestCompletion('note-1', '内容');
    expect(result?.text).toBe('');
    expect(result?.degraded).toBe('provider_error');
  });
});
