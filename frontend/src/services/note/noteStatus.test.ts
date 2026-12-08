import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  NOTE_STATUSES,
  NOTE_STATUS_LABEL,
  buildNoteListParams,
  matchesNoteStatus,
  normalizeNoteStatus,
  noteApi,
  type Note,
} from './note';

function response(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

function legacyNote(status?: unknown): Note {
  return {
    id: 'note-1',
    note_no: 'N-1',
    title: '可搜索的归档笔记',
    note_type: 'markdown',
    status,
    is_pinned: false,
    is_deleted: false,
  } as unknown as Note;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('note workflow status', () => {
  it('defaults legacy, missing and unknown statuses to Active', () => {
    expect(normalizeNoteStatus(undefined)).toBe('Active');
    expect(normalizeNoteStatus(null)).toBe('Active');
    expect(normalizeNoteStatus('active')).toBe('Active');
    expect(normalizeNoteStatus('unknown')).toBe('Active');
    expect(normalizeNoteStatus(' draft ')).toBe('Draft');
    expect(normalizeNoteStatus('ARCHIVED')).toBe('Archived');

    expect(matchesNoteStatus(undefined, 'Active')).toBe(true);
    expect(matchesNoteStatus(undefined, 'Archived')).toBe(false);
    expect(matchesNoteStatus(undefined, 'all')).toBe(true);
  });

  it('uses the existing backend values and clear Chinese labels', () => {
    expect(NOTE_STATUSES).toEqual(['Draft', 'Active', 'Archived']);
    expect(NOTE_STATUS_LABEL).toEqual({
      Draft: '草稿（Draft）',
      Active: '活跃（Active）',
      Archived: '已归档（Archived）',
    });
  });

  it('PATCHes only status and retains Archived after a fresh GET', async () => {
    let stored: Record<string, unknown> = {
      id: 'note-1',
      note_no: 'N-1',
      title: '状态保持测试',
      note_type: 'markdown',
      status: 'Active',
      is_pinned: false,
      is_deleted: false,
    };
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost');
      if (init?.method === 'PATCH' && url.pathname === '/api/v1/notes/note-1') {
        stored = { ...stored, ...JSON.parse(String(init.body)) };
        return response(stored);
      }
      if ((init?.method ?? 'GET') === 'GET' && url.pathname === '/api/v1/notes/note-1') {
        return response(stored);
      }
      throw new Error(`Unexpected request: ${init?.method ?? 'GET'} ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const updated = await noteApi.update('note-1', { status: 'Archived' });
    const patchCall = fetchMock.mock.calls[0];
    expect(patchCall[1]?.method).toBe('PATCH');
    expect(JSON.parse(String(patchCall[1]?.body))).toEqual({ status: 'Archived' });
    expect(updated.status).toBe('Archived');
    expect(updated.isDeleted).toBe(false);

    const refreshed = await noteApi.get('note-1');
    expect(refreshed.status).toBe('Archived');
    expect(refreshed.isDeleted).toBe(false);
  });

  it('combines status with search, type, folder and multiple tags in list params', async () => {
    let requestedUrl = '';
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      requestedUrl = String(input);
      return response({
        items: [{
          id: 'note-1',
          note_no: 'N-1',
          title: '可搜索的归档笔记',
          note_type: 'markdown',
          status: 'Archived',
          is_pinned: false,
          is_deleted: false,
        }],
        total: 1,
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const params = buildNoteListParams({
      search: '归档',
      noteType: 'markdown',
      folderId: 'folder-1',
      status: 'Archived',
      tagIds: ['tag-1', 'tag-2'],
      category: 'favorites',
    });
    expect(params).toEqual({
      search: '归档',
      noteType: 'markdown',
      folderId: 'folder-1',
      status: 'Archived',
      tagIds: ['tag-1', 'tag-2'],
      isPinned: undefined,
      isFavorite: true,
      limit: 500,
    });

    const result = await noteApi.list(params);
    const url = new URL(requestedUrl, 'http://localhost');
    expect(url.pathname).toBe('/api/v1/notes');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      limit: '500',
      search: '归档',
      note_type: 'markdown',
      folder_id: 'folder-1',
      status: 'Archived',
      is_favorite: 'true',
      tag_ids: 'tag-1,tag-2',
    });
    expect(result.items[0].status).toBe('Archived');
    expect(result.items[0].isDeleted).toBe(false);
  });

  it('omits the all-status filter so legacy notes remain in the default list', () => {
    const params = buildNoteListParams({ noteType: 'all', status: 'all', tagIds: [] });
    expect(params.status).toBeUndefined();
    expect(params.noteType).toBeUndefined();
    expect(params.tagIds).toBeUndefined();
    expect(matchesNoteStatus(legacyNote().status, 'all')).toBe(true);
    expect(matchesNoteStatus(legacyNote().status, 'Active')).toBe(true);
  });
});
