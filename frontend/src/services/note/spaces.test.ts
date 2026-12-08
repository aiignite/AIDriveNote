import { beforeEach, describe, expect, it, vi } from 'vitest';
import { spaceApi } from './spaces';

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  delete: vi.fn(),
}));

vi.mock('../client', () => ({ api: mocks }));

describe('space contracts', () => {
  beforeEach(() => vi.clearAllMocks());

  it('creates a space and lists the caller membership', async () => {
    mocks.get.mockResolvedValue([]);
    mocks.post.mockResolvedValue({ id: 'space-1', role: 'owner' });
    await spaceApi.list();
    expect(await spaceApi.create('研究空间', '团队共享')).toEqual({ id: 'space-1', role: 'owner' });
    expect(mocks.get).toHaveBeenCalledWith('/spaces');
    expect(mocks.post).toHaveBeenCalledWith('/spaces', { name: '研究空间', description: '团队共享' });
  });

  it('invites, updates and removes members with encoded ids', async () => {
    mocks.get.mockResolvedValue({ id: 'space-1' });
    mocks.post.mockResolvedValue({ id: 'space-1' });
    mocks.patch.mockResolvedValue({ id: 'space-1' });
    mocks.delete.mockResolvedValue(undefined);

    await spaceApi.invite('space/1', 'user-1', 'viewer');
    await spaceApi.changeRole('space/1', 'user-1', 'editor');
    await spaceApi.removeMember('space/1', 'user-1');
    await spaceApi.remove('space/1');

    expect(mocks.post).toHaveBeenCalledWith('/spaces/space%2F1/members', { memberId: 'user-1', role: 'viewer' });
    expect(mocks.patch).toHaveBeenCalledWith('/spaces/space%2F1/members/user-1', { role: 'editor' });
    expect(mocks.delete).toHaveBeenNthCalledWith(1, '/spaces/space%2F1/members/user-1');
    expect(mocks.delete).toHaveBeenNthCalledWith(2, '/spaces/space%2F1');
  });
});
