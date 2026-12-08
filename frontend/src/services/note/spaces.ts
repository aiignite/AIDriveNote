import { api } from '../client';

export type SpaceRole = 'owner' | 'editor' | 'viewer';

export interface SpaceMember {
  userId: string;
  name: string;
  email: string;
  role: SpaceRole;
  joinedAt?: string | null;
}

export interface Space {
  id: string;
  name: string;
  description?: string | null;
  role: SpaceRole | null;
  members?: SpaceMember[];
  createdAt?: string;
  updatedAt?: string;
}

export const spaceApi = {
  list: () => api.get<Space[]>('/spaces'),
  get: (id: string) => api.get<Space>(`/spaces/${encodeURIComponent(id)}`),
  create: (name: string, description?: string) =>
    api.post<Space>('/spaces', { name, description: description || undefined }),
  invite: (id: string, memberId: string, role: Exclude<SpaceRole, 'owner'>) =>
    api.post<Space>(`/spaces/${encodeURIComponent(id)}/members`, {
      memberId,
      role,
    }),
  changeRole: (id: string, memberId: string, role: Exclude<SpaceRole, 'owner'>) =>
    api.patch<Space>(
      `/spaces/${encodeURIComponent(id)}/members/${encodeURIComponent(memberId)}`,
      { role },
    ),
  removeMember: (id: string, memberId: string) =>
    api.delete<void>(
      `/spaces/${encodeURIComponent(id)}/members/${encodeURIComponent(memberId)}`,
    ),
  remove: (id: string) => api.delete<void>(`/spaces/${encodeURIComponent(id)}`),
};
