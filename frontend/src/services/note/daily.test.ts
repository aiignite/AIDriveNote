import { describe, expect, it, vi } from 'vitest';
import type { Note } from './note';
import {
  createDailyReviewHandler,
  ensureDailyReview,
  getDailyReviewTitle,
  getLocalDateKey,
  type DailyReviewResult,
} from './daily';

function note(id: string, title: string): Note {
  return {
    id,
    noteNo: `N-${id}`,
    title,
    noteType: 'markdown',
    status: 'Active',
    isPinned: false,
    isDeleted: false,
  };
}

const date = '2026-11-26';
const title = getDailyReviewTitle(date);

describe('daily review service', () => {
  it('uses the local calendar date instead of UTC at day boundaries', () => {
    expect(getLocalDateKey(new Date(2026, 10, 26, 23, 30))).toBe(date);
    expect(getLocalDateKey(new Date(2026, 10, 27, 0, 30))).toBe('2026-11-27');
  });

  it('requests the selected date and creates a Markdown review, including rule fallback content', async () => {
    const created = note('created', title);
    const list = vi.fn().mockResolvedValue({ items: [], total: 0 });
    const review = vi.fn().mockResolvedValue({ date, markdown: '## 规则摘要', noteCount: 2, model: null });
    const create = vi.fn().mockResolvedValue(created);

    const result = await ensureDailyReview(date, { list, review, create });

    expect(list).toHaveBeenCalledWith({ search: title, noteType: 'markdown', limit: 100 });
    expect(review).toHaveBeenCalledWith(date);
    expect(create).toHaveBeenCalledWith({
      title,
      noteType: 'markdown',
      content: { text: '## 规则摘要' },
    });
    expect(result).toEqual({ note: created, review: { date, markdown: '## 规则摘要', noteCount: 2, model: null }, reused: false });
  });

  it('reopens the exact same-day review without regenerating or creating another note', async () => {
    const existing = note('existing', title);
    const list = vi.fn().mockResolvedValue({
      items: [note('other', '回顾 2026-11-25'), existing],
      total: 2,
    });
    const review = vi.fn();
    const create = vi.fn();

    const result = await ensureDailyReview(date, { list, review, create });

    expect(result).toEqual({ note: existing, reused: true });
    expect(review).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });
});

describe('daily review handler', () => {
  it('blocks duplicate clicks while loading and reopens the same note after same-day success', async () => {
    let resolveReview!: (result: DailyReviewResult) => void;
    const ensureReview = vi.fn(() => new Promise<DailyReviewResult>(resolve => { resolveReview = resolve; }));
    const openNote = vi.fn();
    const onLoadingChange = vi.fn();
    const onSuccess = vi.fn();
    const onError = vi.fn();
    const run = createDailyReviewHandler({
      ensureReview,
      getDate: () => date,
      openNote,
      onLoadingChange,
      onSuccess,
      onError,
    });
    const created = note('created', title);

    const first = run();
    const duplicate = run();
    expect(ensureReview).toHaveBeenCalledTimes(1);
    expect(onLoadingChange).toHaveBeenCalledWith(true);

    resolveReview({ note: created, reused: false });
    await Promise.all([first, duplicate]);
    await run();

    expect(ensureReview).toHaveBeenCalledTimes(1);
    expect(openNote).toHaveBeenCalledTimes(2);
    expect(openNote).toHaveBeenNthCalledWith(1, created);
    expect(openNote).toHaveBeenNthCalledWith(2, created);
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
    expect(onLoadingChange.mock.calls).toEqual([[true], [false]]);
  });

  it('reports failure, clears loading and allows a retry', async () => {
    const failure = new Error('network');
    const created = note('created', title);
    const ensureReview = vi.fn()
      .mockRejectedValueOnce(failure)
      .mockResolvedValueOnce({ note: created, reused: false });
    const openNote = vi.fn();
    const onLoadingChange = vi.fn();
    const onSuccess = vi.fn();
    const onError = vi.fn();
    const run = createDailyReviewHandler({
      ensureReview,
      getDate: () => date,
      openNote,
      onLoadingChange,
      onSuccess,
      onError,
    });

    await run();
    expect(onError).toHaveBeenCalledWith(failure);
    expect(openNote).not.toHaveBeenCalled();
    expect(onLoadingChange.mock.calls).toEqual([[true], [false]]);

    await run();
    expect(ensureReview).toHaveBeenCalledTimes(2);
    expect(openNote).toHaveBeenCalledWith(created);
    expect(onSuccess).toHaveBeenCalledTimes(1);
  });
});
