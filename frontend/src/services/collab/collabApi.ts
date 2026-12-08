import { api } from '../client';

export type CollaborationPermission = 'owner' | 'edit' | 'view';

export interface CollaborationStatusResponse {
  noteId: string;
  enabled: boolean;
  version?: number;
  stateBytes?: number;
  activeConnections?: number;
  updatedAt?: string | null;
  /** Older backends omit this; the frontend then falls back conservatively. */
  permission?: CollaborationPermission | null;
}

export interface CachedCollaborationState {
  enabled: boolean;
  permission: CollaborationPermission;
}

const CACHE_PREFIX = 'aidrivenote:collab-state:';

function cacheKey(noteId: string, userId: string | null): string {
  return `${CACHE_PREFIX}${encodeURIComponent(userId || 'anonymous')}:${encodeURIComponent(noteId)}`;
}

export function readCachedCollaborationState(
  noteId: string,
  userId: string | null,
): CachedCollaborationState | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(cacheKey(noteId, userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedCollaborationState> | null;
    if (!parsed || typeof parsed.enabled !== 'boolean') return null;
    return {
      enabled: parsed.enabled,
      permission: normalizeCollaborationPermission(parsed.permission),
    };
  } catch {
    return null;
  }
}

export function writeCachedCollaborationState(
  noteId: string,
  userId: string | null,
  state: CachedCollaborationState,
): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(cacheKey(noteId, userId), JSON.stringify(state));
  } catch {
    /* Storage can be unavailable in private mode; live collaboration still works. */
  }
}

export function normalizeCollaborationPermission(value: unknown): CollaborationPermission {
  return value === 'owner' || value === 'edit' || value === 'view' ? value : 'view';
}

/** Missing permission must never turn an unknown shared user into a writer. */
export function resolveCollaborationPermission(input: {
  permission?: unknown;
  createdBy?: string | null;
  userId?: string | null;
}): CollaborationPermission {
  if (input.permission === 'owner' || input.permission === 'edit' || input.permission === 'view') {
    return input.permission;
  }
  return input.userId && input.createdBy === input.userId ? 'owner' : 'view';
}

export const collaborationApi = {
  getStatus: (noteId: string) => api.get<CollaborationStatusResponse>(`/notes/${encodeURIComponent(noteId)}/collab`),
  enable: (noteId: string) => api.post<CollaborationStatusResponse>(
    `/notes/${encodeURIComponent(noteId)}/collab/enable`, {},
  ),
  disable: (noteId: string) => api.post<CollaborationStatusResponse>(
    `/notes/${encodeURIComponent(noteId)}/collab/disable`, {},
  ),
};
