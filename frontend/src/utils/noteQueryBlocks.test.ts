import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildQueryBlock, loadQueryBlocks, parseQueryBlocks } from './noteQueryBlocks';

const mocks = vi.hoisted(() => ({ query: vi.fn() }));

vi.mock('../services/note/smartNotes', () => ({
  notePropertyApi: { query: mocks.query },
}));

describe('query blocks', () => {
  beforeEach(() => vi.clearAllMocks());

  it('parses plain and board query fences with trimmed filters', () => {
    const markdown = [
      '# 标题',
      '```query',
      ' tag:decision status:open ',
      '```',
      '正文',
      '```query:board',
      'tag:risk',
      '```',
    ].join('\n');
    expect(parseQueryBlocks(markdown)).toEqual([
      { id: expect.any(String), filter: 'tag:decision status:open', view: 'table' },
      { id: expect.any(String), filter: 'tag:risk', view: 'board' },
    ]);
  });

  it('ignores empty fences so a newly inserted block does not query everything', () => {
    expect(parseQueryBlocks('```query\n\n```')).toEqual([]);
  });

  it('builds a fence that parses back to the same filter', () => {
    const fence = buildQueryBlock(' tag:decision ', 'board');
    expect(fence).toBe('```query:board\ntag:decision\n```');
    expect(parseQueryBlocks(fence)).toEqual([
      { id: expect.any(String), filter: 'tag:decision', view: 'board' },
    ]);
  });

  it('loads every block strictly sequentially and keeps groups', async () => {
    mocks.query.mockImplementation(async (_filter: string, view: string) => ({
      items: [{ noteId: `note-${view}`, title: '决策', properties: { status: 'open' } }],
      columns: ['status'],
      groups: view === 'board' ? [{ key: 'open', items: [{ noteId: 'note-board', title: '分组项', properties: {} }] }] : undefined,
    }));
    const result = await loadQueryBlocks('```query\ntag:decision\n```\n```query:board\ntag:risk\n```');
    expect(mocks.query.mock.calls).toEqual([
      ['tag:decision', 'table'],
      ['tag:risk', 'board'],
    ]);
    expect(result).toEqual([
      {
        id: expect.any(String), filter: 'tag:decision', view: 'table', columns: ['status'],
        rows: [{ noteId: 'note-table', title: '决策', properties: { status: 'open' } }], groups: undefined,
      },
      {
        id: expect.any(String), filter: 'tag:risk', view: 'board', columns: ['status'],
        rows: [{ noteId: 'note-board', title: '决策', properties: { status: 'open' } }],
        groups: [{ key: 'open', items: [{ noteId: 'note-board', title: '分组项', properties: {} }] }],
      },
    ]);
  });
});
