import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../client';
import {
  CanvasValidationError,
  createCanvasEdge,
  createFileNode,
  createGroupNode,
  cloneCanvasDocument,
  createTextNode,
  loadCanvasFromBackend,
  loadLocalCanvas,
  normalizeCanvas,
  parseCanvas,
  saveCanvasToBackend,
  saveLocalCanvas,
  serializeCanvas,
  syncCanvasToBackend,
  type CanvasDocument,
} from './canvas';

vi.mock('../client', () => ({ api: { get: vi.fn(), put: vi.fn() } }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const obsidianCanvas: CanvasDocument = {
  nodes: [
    { id: 'text-1', type: 'text', x: 0, y: 0, width: 300, height: 180, text: '观察\n结论', color: '3' },
    { id: 'file-1', type: 'file', x: 360, y: 20, width: 320, height: 200, file: 'Notes/研究.md', subpath: '#^block' },
    { id: 'link-1', type: 'link', x: 720, y: 20, width: 260, height: 120, url: 'https://example.com', label: '资料' },
    { id: 'group-1', type: 'group', x: -40, y: -40, width: 1060, height: 320, label: '研究材料', color: '4' },
  ],
  edges: [
    { id: 'edge-1', fromNode: 'text-1', fromSide: 'right', fromEnd: 'none', toNode: 'file-1', toSide: 'left', toEnd: 'arrow', label: '支持' },
    { id: 'edge-2', fromNode: 'file-1', toNode: 'link-1', toEnd: 'arrow', color: '5' },
  ],
};

describe('JSON Canvas validation and export', () => {
  it('accepts and round-trips an Obsidian Canvas 1.0 document', () => {
    const parsed = parseCanvas(JSON.stringify(obsidianCanvas));
    expect(parsed).toEqual(obsidianCanvas);
    expect(JSON.parse(serializeCanvas(parsed))).toEqual(obsidianCanvas);
  });

  it('exports only Canvas 1.0 fields and strips application extensions', () => {
    const input = {
      nodes: [{ ...obsidianCanvas.nodes[0], appSelected: true }],
      edges: [],
      applicationMetadata: { viewport: { x: 10 } },
    };
    const exported = JSON.parse(serializeCanvas(input));
    expect(exported).not.toHaveProperty('applicationMetadata');
    expect(exported.nodes[0]).not.toHaveProperty('appSelected');
    expect(exported.nodes[0].type).toBe('text');
  });

  it('rejects duplicate ids, unknown types, and dangling edges', () => {
    expect(() => normalizeCanvas({
      nodes: [obsidianCanvas.nodes[0], obsidianCanvas.nodes[0]],
      edges: [],
    })).toThrow(CanvasValidationError);
    expect(() => normalizeCanvas({
      nodes: [{ ...obsidianCanvas.nodes[0], type: 'unsupported' }],
      edges: [],
    })).toThrow(/不支持的 type/);
    expect(() => normalizeCanvas({
      nodes: [obsidianCanvas.nodes[0]],
      edges: [{ id: 'bad', fromNode: 'text-1', toNode: 'missing' }],
    })).toThrow(/toNode 不存在/);
  });

  it('rejects invalid geometry and malformed JSON with useful errors', () => {
    expect(() => normalizeCanvas({
      nodes: [{ ...obsidianCanvas.nodes[0], width: 0 }],
      edges: [],
    })).toThrow(/width/);
    expect(() => parseCanvas('{broken')).toThrow(/JSON 解析失败/);
  });

  it('allows a newly created blank text node to be saved', () => {
    const blank = createTextNode(0, 0);
    expect(normalizeCanvas({ nodes: [blank], edges: [] }).nodes[0]).toMatchObject({ text: '' });
    expect(() => serializeCanvas({ nodes: [blank], edges: [] })).not.toThrow();
  });

  it('persists a canvas in localStorage and reloads it by id', () => {
    const values = new Map<string, string>();
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => { values.set(key, value); },
      },
    });
    expect(saveLocalCanvas('canvas-1', obsidianCanvas)).toBe(true);
    expect(loadLocalCanvas('canvas-1')).toEqual(obsidianCanvas);
    expect(loadLocalCanvas('missing')).toBeNull();
  });

  it('uses an idempotent backend PUT and degrades cleanly when it is unavailable', async () => {
    vi.mocked(api.put).mockResolvedValueOnce(undefined);
    await expect(syncCanvasToBackend('canvas-1', obsidianCanvas)).resolves.toEqual({ synced: true });
    expect(api.put).toHaveBeenCalledWith('/canvases/canvas-1', obsidianCanvas);

    vi.mocked(api.put).mockRejectedValueOnce(new Error('offline'));
    await expect(saveCanvasToBackend('canvas-1', obsidianCanvas)).resolves.toMatchObject({
      synced: false,
      error: 'offline',
    });
  });

  it('loads and validates the backend envelope without mutating the local draft', async () => {
    const values = new Map<string, string>();
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => { values.set(key, value); },
      },
    });
    saveLocalCanvas('user:canvas-1', obsidianCanvas);
    vi.mocked(api.get).mockResolvedValueOnce({
      canvasId: 'canvas-1', document: obsidianCanvas, createdAt: 'now', updatedAt: 'now',
    });
    await expect(loadCanvasFromBackend('canvas/1')).resolves.toEqual({ document: obsidianCanvas });
    expect(api.get).toHaveBeenCalledWith('/canvases/canvas%2F1');
    expect(loadLocalCanvas('user:canvas-1')).toEqual(obsidianCanvas);
  });

  it('reports a missing or unavailable backend document so the page can fall back locally', async () => {
    vi.mocked(api.get).mockRejectedValueOnce(new Error('Canvas not found'));
    await expect(loadCanvasFromBackend('canvas-1')).resolves.toEqual({
      document: null,
      error: 'Canvas not found',
    });
    vi.mocked(api.get).mockResolvedValueOnce({ canvasId: 'canvas-1' });
    await expect(loadCanvasFromBackend('canvas-1')).resolves.toMatchObject({
      document: null,
      error: '后端画布响应缺少 document',
    });
  });

  it('clones selected nodes and internal edges with fresh ids and a visible offset', () => {
    const first = createTextNode(10, 20, '副本源');
    const second = createTextNode(40, 50, '第二个节点');
    const cloned = cloneCanvasDocument({
      nodes: [first, second],
      edges: [createCanvasEdge(first.id, second.id)],
    }, 24);

    expect(cloned.nodes).toHaveLength(2);
    expect(cloned.nodes[0]).toMatchObject({ text: '副本源', x: 34, y: 44 });
    expect(new Set(cloned.nodes.map(node => node.id)).size).toBe(2);
    expect(cloned.nodes.some(node => node.id === first.id || node.id === second.id)).toBe(false);
    expect(cloned.edges[0]).toMatchObject({
      fromNode: cloned.nodes[0].id,
      toNode: cloned.nodes[1].id,
    });
    expect(cloned.edges[0].id).not.toBe(createCanvasEdge(first.id, second.id).id);
  });

  it('creates usable text, note, group, and directed edge elements', () => {
    const text = createTextNode(10, 20, '内容');
    const note = createFileNode(40, 50, 'note-id', 'block-id');
    const group = createGroupNode(0, 0);
    const edge = createCanvasEdge(text.id, note.id, 'top', 'bottom');
    expect(text.width).toBeGreaterThan(0);
    expect(note.file).toBe('note-id');
    expect(group.type).toBe('group');
    expect(edge).toMatchObject({ fromSide: 'top', toSide: 'bottom', toEnd: 'arrow' });
    expect(normalizeCanvas({ nodes: [text, note, group], edges: [edge] }).edges).toHaveLength(1);
  });
});
