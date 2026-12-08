import { beforeEach, describe, expect, it, vi } from 'vitest';
import { intelligenceApi } from './intelligence';

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
}));

vi.mock('../client', () => ({
  api: mocks,
  buildQuery: (params?: Record<string, unknown>) => {
    const query = new URLSearchParams();
    Object.entries(params ?? {}).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== '') query.set(key, String(value));
    });
    const value = query.toString();
    return value ? `?${value}` : '';
  },
}));

describe('note intelligence contracts', () => {
  beforeEach(() => vi.clearAllMocks());

  it('loads review items with decay weight and posts explicit ratings', async () => {
    mocks.get.mockResolvedValue([]);
    mocks.post.mockResolvedValue({ interval_days: 1 });
    await intelligenceApi.reviewItems(8);
    await intelligenceApi.reviewFeedback('item/1', 2);
    expect(mocks.get).toHaveBeenCalledWith('/review/items?limit=8');
    expect(mocks.post).toHaveBeenCalledWith('/review/items/item%2F1/feedback', { rating: 2 });
  });

  it('loads stale flags, duplicate groups and folder suggestions per note', async () => {
    mocks.get.mockResolvedValue([]);
    mocks.post.mockResolvedValue([]);
    await intelligenceApi.staleFlags('note/1');
    await intelligenceApi.duplicates();
    await intelligenceApi.folderSuggestions('note/1');
    await intelligenceApi.dismissStale('flag/1');
    expect(mocks.get).toHaveBeenNthCalledWith(1, '/notes/note%2F1/stale');
    expect(mocks.get).toHaveBeenNthCalledWith(2, '/duplicates');
    expect(mocks.post).toHaveBeenNthCalledWith(1, '/notes/note%2F1/folder-suggestions', {});
    expect(mocks.post).toHaveBeenNthCalledWith(2, '/stale/flag%2F1/dismiss', {});
  });
});
