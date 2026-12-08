import { describe, expect, it, vi } from 'vitest';
import { api } from '../client';
import {
  filterGraph,
  graphDegrees,
  loadGlobalGraph,
  loadNoteGraph,
  normalizeGraph,
  sliceGraphDepth,
  type KnowledgeGraphData,
  type NoteGraphClient,
} from './graph';

vi.mock('../client', () => ({ api: { get: vi.fn() } }));

const graph: KnowledgeGraphData = {
  nodes: [
    { id: 'root', label: '当前笔记', type: 'note' },
    { id: 'a', label: '笔记 A', type: 'note' },
    { id: 'b', label: '概念 B', type: 'concept' },
    { id: 'c', label: '实体 C', type: 'entity' },
    { id: 'isolated', label: '孤立', type: 'topic' },
  ],
  edges: [
    { id: 'e1', source: 'root', target: 'a', type: 'wiki' },
    { id: 'e2', source: 'a', target: 'b', type: 'related' },
    { id: 'e3', source: 'b', target: 'c', type: 'sources' },
  ],
};

describe('knowledge graph data', () => {
  it('normalizes snake_case payloads and drops dangling edges', () => {
    const normalized = normalizeGraph({
      nodes: [{ id: 'root', title: '根', node_type: 'note' }, { id: 'a', label: 'A', type: 'concept' }],
      edges: [
        { id: 'e1', source_id: 'root', target_id: 'a', edge_type: 'wiki' },
        { id: 'bad', source: 'root', target: 'missing' },
      ],
    });
    expect(normalized.nodes).toHaveLength(2);
    expect(normalized.edges).toEqual([{ id: 'e1', source: 'root', target: 'a', type: 'wiki' }]);
  });

  it('limits the local graph to one or two undirected hops', () => {
    expect(sliceGraphDepth(graph, 'root', 1).nodes.map(node => node.id)).toEqual(['root', 'a']);
    expect(sliceGraphDepth(graph, 'root', 2).nodes.map(node => node.id)).toEqual(['root', 'a', 'b']);
    expect(sliceGraphDepth(graph, 'a', 1).nodes.map(node => node.id)).toEqual(['root', 'a', 'b']);
  });

  it('filters by type, degree, and isolated nodes', () => {
    expect(graphDegrees(graph).get('isolated')).toBe(0);
    const typed = filterGraph(graph, { types: new Set(['note']) });
    expect(typed.nodes.map(node => node.id)).toEqual(['root', 'a']);
    expect(typed.edges).toHaveLength(1);
    expect(filterGraph(graph, { minDegree: 2 }).nodes.map(node => node.id)).toEqual(['a', 'b']);
    expect(filterGraph(graph, { hideIsolated: true }).nodes.map(node => node.id)).not.toContain('isolated');
  });

  it('falls back to block backlinks when the graph endpoint fails', async () => {
    const client: NoteGraphClient = {
      graph: vi.fn().mockRejectedValue(new Error('404')),
      blockBacklinks: vi.fn().mockResolvedValue({
        items: [{ source_id: 'source-1', source_title: '引用笔记', ref_type: 'block_ref' }],
      }),
      backlinks: vi.fn().mockResolvedValue([]),
      note: vi.fn().mockResolvedValue({ id: 'root', title: '当前笔记' }),
    };
    const result = await loadNoteGraph('root', 2, client);
    expect(result.source).toBe('fallback');
    expect(result.warning).toContain('降级');
    expect(result.graph.nodes).toEqual([
      { id: 'root', label: '当前笔记', type: 'note' },
      { id: 'source-1', label: '引用笔记', type: 'note' },
    ]);
    expect(result.graph.edges[0]).toMatchObject({ source: 'source-1', target: 'root', type: 'block_ref' });
  });

  it('falls back to legacy backlinks and keeps a root when all endpoints fail', async () => {
    const client: NoteGraphClient = {
      graph: vi.fn().mockResolvedValue({ nodes: [], edges: [] }),
      blockBacklinks: vi.fn().mockRejectedValue(new Error('404')),
      backlinks: vi.fn().mockResolvedValue([{ sourceId: 'legacy', sourceTitle: '旧反链' }]),
      note: vi.fn().mockResolvedValue({ title: '根笔记' }),
    };
    const result = await loadNoteGraph('root', 1, client);
    expect(result.graph.nodes.map(node => node.id)).toEqual(['root', 'legacy']);

    const emptyClient: NoteGraphClient = {
      graph: vi.fn().mockRejectedValue(new Error('offline')),
      blockBacklinks: vi.fn().mockRejectedValue(new Error('offline')),
      backlinks: vi.fn().mockRejectedValue(new Error('offline')),
      note: vi.fn().mockRejectedValue(new Error('offline')),
    };
    const degraded = await loadNoteGraph('root', 1, emptyClient);
    expect(degraded.graph).toEqual({ nodes: [{ id: 'root', label: '当前笔记', type: 'note' }], edges: [] });
  });

  it('requests the registered global endpoint through the default client', async () => {
    vi.mocked(api.get).mockResolvedValueOnce(graph);
    await expect(loadGlobalGraph()).resolves.toEqual({ graph, source: 'remote' });
    expect(api.get).toHaveBeenCalledWith('/notes/graph');
  });

  it('loads the global endpoint without inventing a root or invoking local graph requests', async () => {
    const client: NoteGraphClient = {
      graph: vi.fn(),
      globalGraph: vi.fn().mockResolvedValue(graph),
      blockBacklinks: vi.fn(),
      backlinks: vi.fn(),
      note: vi.fn(),
    };
    const result = await loadGlobalGraph(client);
    expect(client.globalGraph).toHaveBeenCalledOnce();
    expect(client.graph).not.toHaveBeenCalled();
    expect(client.blockBacklinks).not.toHaveBeenCalled();
    expect(result).toEqual({ graph, source: 'remote' });
  });

  it('surfaces global graph failures instead of building an unsafe fallback', async () => {
    const client: NoteGraphClient = {
      graph: vi.fn(),
      globalGraph: vi.fn().mockRejectedValue(new Error('offline')),
      blockBacklinks: vi.fn(),
      backlinks: vi.fn(),
      note: vi.fn(),
    };
    await expect(loadGlobalGraph(client)).rejects.toThrow('offline');
    expect(client.graph).not.toHaveBeenCalled();
  });

  it('uses the remote graph when available and enforces the requested depth', async () => {
    const client: NoteGraphClient = {
      graph: vi.fn().mockResolvedValue(graph),
      blockBacklinks: vi.fn(),
      backlinks: vi.fn(),
      note: vi.fn(),
    };
    const result = await loadNoteGraph('root', 2, client);
    expect(client.graph).toHaveBeenCalledWith('root', 2);
    expect(result.source).toBe('remote');
    expect(result.graph.nodes).toHaveLength(3);
    expect(client.blockBacklinks).not.toHaveBeenCalled();
  });
});
