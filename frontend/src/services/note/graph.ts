import { api } from '../client';

export type GraphDepth = 1 | 2;

export interface KnowledgeGraphNode {
  id: string;
  label: string;
  type: string;
  noteId?: string;
}

export interface KnowledgeGraphEdge {
  id: string;
  source: string;
  target: string;
  type: string;
}

export interface KnowledgeGraphData {
  nodes: KnowledgeGraphNode[];
  edges: KnowledgeGraphEdge[];
}

export interface GraphFilterOptions {
  types?: ReadonlySet<string>;
  minDegree?: number;
  hideIsolated?: boolean;
}

export interface NoteGraphResult {
  graph: KnowledgeGraphData;
  source: 'remote' | 'fallback';
  warning?: string;
}

export interface NoteGraphClient {
  graph: (noteId: string, depth: GraphDepth) => Promise<unknown>;
  globalGraph?: () => Promise<unknown>;
  blockBacklinks: (noteId: string) => Promise<unknown>;
  backlinks: (noteId: string) => Promise<unknown>;
  note: (noteId: string) => Promise<{ id?: string; title?: string } | null>;
}

const defaultGraphClient: NoteGraphClient = {
  graph: (noteId, depth) => api.get<unknown>(`/notes/${encodeURIComponent(noteId)}/graph?depth=${depth}`),
  globalGraph: () => api.get<unknown>('/notes/graph'),
  blockBacklinks: noteId => api.get<unknown>(`/notes/${encodeURIComponent(noteId)}/block-backlinks`),
  backlinks: noteId => api.get<unknown>(`/notes/${encodeURIComponent(noteId)}/backlinks`),
  note: noteId => api.get<{ id?: string; title?: string }>(`/notes/${encodeURIComponent(noteId)}`),
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number') return String(value);
  return '';
}

function firstString(record: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = asString(record[key]);
    if (value) return value;
  }
  return '';
}

/** 容忍后端增量期间的字段缺失、重复节点和悬空边。 */
export function normalizeGraph(input: unknown): KnowledgeGraphData {
  const root = isRecord(input) ? input : {};
  const rawNodes = Array.isArray(root.nodes) ? root.nodes : [];
  const rawEdges = Array.isArray(root.edges) ? root.edges : [];
  const nodes: KnowledgeGraphNode[] = [];
  const nodeIds = new Set<string>();

  for (const raw of rawNodes) {
    if (!isRecord(raw)) continue;
    const id = firstString(raw, ['id', 'nodeId', 'node_id']);
    if (!id || nodeIds.has(id)) continue;
    nodeIds.add(id);
    const noteId = firstString(raw, ['noteId', 'note_id']);
    nodes.push({
      id,
      label: firstString(raw, ['label', 'title', 'name']) || id,
      type: firstString(raw, ['type', 'nodeType', 'node_type']) || 'note',
      ...(noteId ? { noteId } : {}),
    });
  }

  const edges: KnowledgeGraphEdge[] = [];
  const edgeIds = new Set<string>();
  for (const raw of rawEdges) {
    if (!isRecord(raw)) continue;
    const source = firstString(raw, ['source', 'from', 'sourceId', 'source_id']);
    const target = firstString(raw, ['target', 'to', 'targetId', 'target_id']);
    if (!source || !target || !nodeIds.has(source) || !nodeIds.has(target)) continue;
    const baseId = firstString(raw, ['id', 'edgeId', 'edge_id']) || `${source}->${target}`;
    let id = baseId;
    let suffix = 1;
    while (edgeIds.has(id)) id = `${baseId}-${suffix++}`;
    edgeIds.add(id);
    edges.push({
      id,
      source,
      target,
      type: firstString(raw, ['type', 'edgeType', 'edge_type', 'relation']) || 'related',
    });
  }
  return { nodes, edges };
}

/** 无向 BFS 截取根节点 1/2 跳，避免后端返回全量图时页面变成全局团线。 */
export function sliceGraphDepth(graph: KnowledgeGraphData, rootId: string, depth: GraphDepth): KnowledgeGraphData {
  if (!graph.nodes.some(node => node.id === rootId)) return graph;
  const adjacency = new Map<string, string[]>();
  for (const edge of graph.edges) {
    adjacency.set(edge.source, [...(adjacency.get(edge.source) ?? []), edge.target]);
    adjacency.set(edge.target, [...(adjacency.get(edge.target) ?? []), edge.source]);
  }
  const visible = new Set<string>([rootId]);
  let frontier = [rootId];
  for (let hop = 0; hop < depth; hop += 1) {
    const next: string[] = [];
    for (const id of frontier) {
      for (const neighbor of adjacency.get(id) ?? []) {
        if (visible.has(neighbor)) continue;
        visible.add(neighbor);
        next.push(neighbor);
      }
    }
    frontier = next;
    if (!frontier.length) break;
  }
  return {
    nodes: graph.nodes.filter(node => visible.has(node.id)),
    edges: graph.edges.filter(edge => visible.has(edge.source) && visible.has(edge.target)),
  };
}

export function graphDegrees(graph: KnowledgeGraphData): Map<string, number> {
  const degrees = new Map(graph.nodes.map(node => [node.id, 0]));
  for (const edge of graph.edges) {
    if (degrees.has(edge.source)) degrees.set(edge.source, (degrees.get(edge.source) ?? 0) + 1);
    if (degrees.has(edge.target)) degrees.set(edge.target, (degrees.get(edge.target) ?? 0) + 1);
  }
  return degrees;
}

export function filterGraph(graph: KnowledgeGraphData, options: GraphFilterOptions = {}): KnowledgeGraphData {
  const typed = options.types
    ? graph.nodes.filter(node => options.types?.has(node.type))
    : graph.nodes;
  const visibleIds = new Set(typed.map(node => node.id));
  const typedEdges = graph.edges.filter(edge => visibleIds.has(edge.source) && visibleIds.has(edge.target));
  const degrees = graphDegrees({ nodes: typed, edges: typedEdges });
  const minDegree = Math.max(0, Math.floor(options.minDegree ?? 0));
  const nodes = typed.filter(node => {
    const degree = degrees.get(node.id) ?? 0;
    if (degree < minDegree) return false;
    if (options.hideIsolated && degree === 0) return false;
    return true;
  });
  const filteredIds = new Set(nodes.map(node => node.id));
  return {
    nodes,
    edges: typedEdges.filter(edge => filteredIds.has(edge.source) && filteredIds.has(edge.target)),
  };
}

function extractItems(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.filter(isRecord);
  if (!isRecord(value)) return [];
  for (const key of ['items', 'backlinks', 'data', 'results']) {
    if (Array.isArray(value[key])) return value[key].filter(isRecord);
  }
  return [];
}

interface FallbackRelation {
  source: KnowledgeGraphNode;
  target: KnowledgeGraphNode;
  type: string;
}

function relationFromBacklink(item: Record<string, unknown>, rootId: string): FallbackRelation | null {
  const source = isRecord(item.source) ? item.source : {};
  const target = isRecord(item.target) ? item.target : {};
  const sourceId = firstString(item, ['sourceId', 'source_id', 'sourceNoteId', 'source_note_id', 'fromNoteId', 'from_note_id'])
    || firstString(source, ['id', 'noteId', 'note_id']);
  const targetId = firstString(item, ['targetId', 'target_id', 'targetNoteId', 'target_note_id', 'toNoteId', 'to_note_id'])
    || firstString(target, ['id', 'noteId', 'note_id']) || rootId;
  if (!sourceId) return null;

  const resolvedSourceId = sourceId;
  const resolvedTargetId = targetId || rootId;
  const sourceLabel = firstString(item, ['sourceTitle', 'source_title', 'title', 'label']) || firstString(source, ['title', 'label', 'name']);
  const targetLabel = firstString(item, ['targetTitle', 'target_title']) || firstString(target, ['title', 'label', 'name']);
  const sourceNode: KnowledgeGraphNode = {
    id: resolvedSourceId,
    label: sourceLabel || resolvedSourceId,
    type: firstString(item, ['sourceType', 'source_type']) || firstString(source, ['type']) || 'note',
  };
  const targetNode: KnowledgeGraphNode = {
    id: resolvedTargetId,
    label: targetLabel || resolvedTargetId,
    type: firstString(item, ['targetType', 'target_type']) || firstString(target, ['type']) || 'note',
  };
  return {
    source: sourceNode,
    target: targetNode,
    type: firstString(item, ['refType', 'ref_type', 'relation', 'type']) || 'backlink',
  };
}

async function buildFallbackGraph(noteId: string, client: NoteGraphClient): Promise<KnowledgeGraphData> {
  const [noteResult, blockResult, backlinkResult] = await Promise.allSettled([
    client.note(noteId),
    client.blockBacklinks(noteId),
    client.backlinks(noteId),
  ]);
  const note = noteResult.status === 'fulfilled' ? noteResult.value : null;
  const root: KnowledgeGraphNode = { id: noteId, label: note?.title || '当前笔记', type: 'note' };
  const nodes = new Map<string, KnowledgeGraphNode>([[root.id, root]]);
  const edges: KnowledgeGraphEdge[] = [];

  const addRelations = (items: Record<string, unknown>[]) => {
    for (const item of items) {
      const relation = relationFromBacklink(item, noteId);
      if (!relation || relation.source.id === root.id && relation.target.id === root.id) continue;
      nodes.set(relation.source.id, relation.source.id === root.id ? root : relation.source);
      nodes.set(relation.target.id, relation.target.id === root.id ? root : relation.target);
      edges.push({
        id: `fallback-${edges.length + 1}`,
        source: relation.source.id,
        target: relation.target.id,
        type: relation.type,
      });
    }
  };

  const blockItems = blockResult.status === 'fulfilled' ? extractItems(blockResult.value) : [];
  addRelations(blockItems);
  if (!blockItems.length && backlinkResult.status === 'fulfilled') {
    addRelations(extractItems(backlinkResult.value));
  }
  return { nodes: [...nodes.values()], edges };
}

/** 主接口失败/空数据时降级到块反链与笔记反链，始终保留可查看的根节点。 */
export async function loadNoteGraph(
  noteId: string,
  depth: GraphDepth,
  client: NoteGraphClient = defaultGraphClient,
): Promise<NoteGraphResult> {
  try {
    const remote = normalizeGraph(await client.graph(noteId, depth));
    if (remote.nodes.length) {
      const withRoot = remote.nodes.some(node => node.id === noteId)
        ? remote
        : { nodes: [{ id: noteId, label: '当前笔记', type: 'note' }, ...remote.nodes], edges: remote.edges };
      return { graph: sliceGraphDepth(withRoot, noteId, depth), source: 'remote' };
    }
  } catch {
    // 局部图谱接口失败时使用当前笔记的可读反链降级。
  }

  const graph = await buildFallbackGraph(noteId, client);
  return {
    graph: sliceGraphDepth(graph, noteId, 1),
    source: 'fallback',
    warning: '图谱接口暂不可用，已降级为笔记反链视图',
  };
}

/** 无根节点页面使用独立全局接口，不伪造当前笔记，也不降级成越权全量数据。 */
export async function loadGlobalGraph(
  client: NoteGraphClient = defaultGraphClient,
): Promise<NoteGraphResult> {
  if (!client.globalGraph) throw new Error('全局图谱接口不可用');
  const graph = normalizeGraph(await client.globalGraph());
  return { graph, source: 'remote' };
}
