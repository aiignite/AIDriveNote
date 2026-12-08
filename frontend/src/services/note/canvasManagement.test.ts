import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../client';
import { deleteCanvas, listCanvases, renameCanvas } from './canvas';

vi.mock('../client', () => ({
  api: { get: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));

beforeEach(() => vi.clearAllMocks());

describe('canvas management client', () => {
  it('loads the current user canvas summaries', async () => {
    const items = [{ canvasId: 'default', name: '默认画布', document: { nodeCount: 2, edgeCount: 1 } }];
    vi.mocked(api.get).mockResolvedValueOnce(items);
    await expect(listCanvases()).resolves.toEqual(items);
    expect(api.get).toHaveBeenCalledWith('/canvases?limit=100');
  });

  it('renames and deletes canvases through encoded ids', async () => {
    vi.mocked(api.patch).mockResolvedValueOnce({ canvasId: 'team:1', name: '团队画布' });
    await expect(renameCanvas('team:1', '团队画布')).resolves.toMatchObject({ name: '团队画布' });
    expect(api.patch).toHaveBeenCalledWith('/canvases/team%3A1', { name: '团队画布' });

    vi.mocked(api.delete).mockResolvedValueOnce(undefined);
    await expect(deleteCanvas('team:1')).resolves.toBeUndefined();
    expect(api.delete).toHaveBeenCalledWith('/canvases/team%3A1');
  });
});
