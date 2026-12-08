import { api } from '../client';

/** JSON Canvas 1.0 支持的预设颜色。 */
export const CANVAS_COLORS = ['1', '2', '3', '4', '5', '6'] as const;
export type CanvasColor = typeof CANVAS_COLORS[number];
export type CanvasSide = 'top' | 'right' | 'bottom' | 'left';
export type CanvasEnd = 'none' | 'arrow';

interface CanvasNodeBase {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  color?: string;
}

export interface CanvasTextNode extends CanvasNodeBase {
  type: 'text';
  text: string;
}

export interface CanvasFileNode extends CanvasNodeBase {
  type: 'file';
  /** AIDriveNote 中保存笔记 id；导入的 Obsidian 文件路径也原样保留。 */
  file: string;
  subpath?: string;
}

export interface CanvasLinkNode extends CanvasNodeBase {
  type: 'link';
  url: string;
  label?: string;
}

export interface CanvasGroupNode extends CanvasNodeBase {
  type: 'group';
  label?: string;
}

export type CanvasNode = CanvasTextNode | CanvasFileNode | CanvasLinkNode | CanvasGroupNode;

export interface CanvasEdge {
  id: string;
  fromNode: string;
  fromSide?: CanvasSide;
  fromEnd?: CanvasEnd;
  toNode: string;
  toSide?: CanvasSide;
  toEnd?: CanvasEnd;
  color?: string;
  label?: string;
}

export interface CanvasDocument {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
}

export class CanvasValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CanvasValidationError';
  }
}

const SIDES = new Set<CanvasSide>(['top', 'right', 'bottom', 'left']);
const ENDS = new Set<CanvasEnd>(['none', 'arrow']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requiredString(value: unknown, field: string, context: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new CanvasValidationError(`${context}缺少有效的 ${field}`);
  }
  return value;
}

function optionalString(value: unknown, field: string, context: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') {
    throw new CanvasValidationError(`${context}的 ${field} 必须是字符串`);
  }
  return value;
}

function finiteNumber(value: unknown, field: string, context: string, positive = false): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || (positive && value <= 0)) {
    throw new CanvasValidationError(`${context}的 ${field} 必须是${positive ? '正' : ''}有限数字`);
  }
  return value;
}

function optionalColor(value: unknown, context: string): string | undefined {
  const color = optionalString(value, 'color', context)?.trim();
  if (!color) return undefined;
  if (color.length > 64) {
    throw new CanvasValidationError(`${context}的 color 过长`);
  }
  return color;
}

function normalizeNode(value: unknown, index: number): CanvasNode {
  const context = `节点 ${index + 1}`;
  if (!isRecord(value)) throw new CanvasValidationError(`${context}必须是对象`);
  const id = requiredString(value.id, 'id', context);
  const type = requiredString(value.type, 'type', context);
  const base = {
    id,
    x: finiteNumber(value.x, 'x', context),
    y: finiteNumber(value.y, 'y', context),
    width: finiteNumber(value.width, 'width', context, true),
    height: finiteNumber(value.height, 'height', context, true),
    color: optionalColor(value.color, context),
  };

  switch (type) {
    case 'text': {
      if (typeof value.text !== 'string') {
        throw new CanvasValidationError(`${context}的 text 必须是字符串`);
      }
      return { ...base, type, text: value.text };
    }
    case 'file':
      return {
        ...base,
        type,
        file: requiredString(value.file, 'file', context),
        subpath: optionalString(value.subpath, 'subpath', context),
      };
    case 'link':
      return {
        ...base,
        type,
        url: requiredString(value.url, 'url', context),
        label: optionalString(value.label, 'label', context),
      };
    case 'group':
      return { ...base, type, label: optionalString(value.label, 'label', context) };
    default:
      throw new CanvasValidationError(`${context}使用不支持的 type：${type}`);
  }
}

function normalizeEdge(value: unknown, index: number): CanvasEdge {
  const context = `连线 ${index + 1}`;
  if (!isRecord(value)) throw new CanvasValidationError(`${context}必须是对象`);
  const fromSide = optionalString(value.fromSide, 'fromSide', context) as CanvasSide | undefined;
  const toSide = optionalString(value.toSide, 'toSide', context) as CanvasSide | undefined;
  const fromEnd = optionalString(value.fromEnd, 'fromEnd', context) as CanvasEnd | undefined;
  const toEnd = optionalString(value.toEnd, 'toEnd', context) as CanvasEnd | undefined;
  if (fromSide && !SIDES.has(fromSide)) {
    throw new CanvasValidationError(`${context}的 fromSide 无效`);
  }
  if (toSide && !SIDES.has(toSide)) {
    throw new CanvasValidationError(`${context}的 toSide 无效`);
  }
  if (fromEnd && !ENDS.has(fromEnd)) {
    throw new CanvasValidationError(`${context}的 fromEnd 无效`);
  }
  if (toEnd && !ENDS.has(toEnd)) {
    throw new CanvasValidationError(`${context}的 toEnd 无效`);
  }
  return {
    id: requiredString(value.id, 'id', context),
    fromNode: requiredString(value.fromNode, 'fromNode', context),
    toNode: requiredString(value.toNode, 'toNode', context),
    ...(fromSide ? { fromSide } : {}),
    ...(toSide ? { toSide } : {}),
    ...(fromEnd ? { fromEnd } : {}),
    ...(toEnd ? { toEnd } : {}),
    color: optionalColor(value.color, context),
    label: optionalString(value.label, 'label', context),
  };
}

/** 校验并清理 JSON Canvas 文档；未知扩展字段不会写入导出文件。 */
export function normalizeCanvas(input: unknown): CanvasDocument {
  if (!isRecord(input)) throw new CanvasValidationError('Canvas 根节点必须是对象');
  if (!Array.isArray(input.nodes) || !Array.isArray(input.edges)) {
    throw new CanvasValidationError('Canvas 必须包含 nodes 与 edges 数组');
  }

  const nodes = input.nodes.map(normalizeNode);
  const edges = input.edges.map(normalizeEdge);
  const nodeIds = new Set<string>();
  for (const node of nodes) {
    if (nodeIds.has(node.id)) throw new CanvasValidationError(`节点 id 重复：${node.id}`);
    nodeIds.add(node.id);
  }

  const edgeIds = new Set<string>();
  for (const edge of edges) {
    if (edgeIds.has(edge.id)) throw new CanvasValidationError(`连线 id 重复：${edge.id}`);
    edgeIds.add(edge.id);
    if (!nodeIds.has(edge.fromNode)) {
      throw new CanvasValidationError(`连线 ${edge.id} 的 fromNode 不存在`);
    }
    if (!nodeIds.has(edge.toNode)) {
      throw new CanvasValidationError(`连线 ${edge.id} 的 toNode 不存在`);
    }
  }
  return { nodes, edges };
}

/** 解析 Obsidian .canvas / JSON Canvas 1.0 文件。 */
export function parseCanvas(text: string): CanvasDocument {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new CanvasValidationError(`Canvas JSON 解析失败：${error instanceof Error ? error.message : '未知错误'}`);
  }
  return normalizeCanvas(parsed);
}

/** 导出稳定的 JSON Canvas 1.0 文档。 */
export function serializeCanvas(canvas: CanvasDocument): string {
  return JSON.stringify(normalizeCanvas(canvas), null, 2);
}

function createId(prefix: string): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  return `${prefix}-${uuid ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`}`;
}

export function createTextNode(x: number, y: number, text = ''): CanvasTextNode {
  return { id: createId('text'), type: 'text', x, y, width: 280, height: 170, text };
}

export function createFileNode(x: number, y: number, file: string, subpath?: string): CanvasFileNode {
  return {
    id: createId('file'), type: 'file', x, y, width: 280, height: 170, file,
    ...(subpath ? { subpath } : {}),
  };
}

export function createLinkNode(x: number, y: number, url = 'https://', label = ''): CanvasLinkNode {
  return { id: createId('link'), type: 'link', x, y, width: 280, height: 150, url, label };
}

export function createGroupNode(x: number, y: number, label = '新分组'): CanvasGroupNode {
  return { id: createId('group'), type: 'group', x, y, width: 520, height: 360, label };
}

export function createCanvasEdge(
  fromNode: string,
  toNode: string,
  fromSide: CanvasSide = 'right',
  toSide: CanvasSide = 'left',
): CanvasEdge {
  return {
    id: createId('edge'), fromNode, toNode,
    fromSide, fromEnd: 'none', toSide, toEnd: 'arrow',
  };
}

export function cloneCanvasDocument(document: CanvasDocument, offset = 32): CanvasDocument {
  const idMap = new Map(document.nodes.map(node => [node.id, createId(node.type)]));
  return {
    nodes: document.nodes.map(node => ({ ...node, id: idMap.get(node.id)!, x: node.x + offset, y: node.y + offset })),
    edges: document.edges
      .filter(edge => idMap.has(edge.fromNode) && idMap.has(edge.toNode))
      .map(edge => ({ ...edge, id: createId('edge'), fromNode: idMap.get(edge.fromNode)!, toNode: idMap.get(edge.toNode)! })),
  };
}

export function canvasStorageKey(canvasId: string): string {
  return `aidrivenote.canvas.${encodeURIComponent(canvasId)}`;
}

export function loadLocalCanvas(canvasId: string): CanvasDocument | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(canvasStorageKey(canvasId));
    return raw ? parseCanvas(raw) : null;
  } catch {
    return null;
  }
}

export function saveLocalCanvas(canvasId: string, canvas: CanvasDocument): boolean {
  if (typeof window === 'undefined') return false;
  try {
    window.localStorage.setItem(canvasStorageKey(canvasId), serializeCanvas(canvas));
    return true;
  } catch {
    return false;
  }
}

export interface CanvasBackendEnvelope {
  canvasId: string;
  name?: string | null;
  document: CanvasDocument;
  createdAt: string;
  updatedAt: string;
}

export interface CanvasListItem {
  canvasId: string;
  name: string | null;
  document: { nodeCount: number; edgeCount: number };
  createdAt: string;
  updatedAt: string;
}

export interface CanvasLoadResult {
  document: CanvasDocument | null;
  name?: string | null;
  error?: string;
}

export interface CanvasSyncResult {
  synced: boolean;
  error?: string;
}

function canvasRequestError(error: unknown): string {
  return error instanceof Error ? error.message : '后端暂不可用';
}

/** 先读取后端文档；不存在、离线或失败时由页面决定是否回退到本地草稿。 */
export async function loadCanvasFromBackend(canvasId: string): Promise<CanvasLoadResult> {
  try {
    const response = await api.get<CanvasBackendEnvelope>(`/canvases/${encodeURIComponent(canvasId)}`);
    if (!response || typeof response !== 'object' || !('document' in response)) {
      throw new Error('后端画布响应缺少 document');
    }
    return { document: normalizeCanvas(response.document) };
  } catch (error) {
    return { document: null, error: canvasRequestError(error) };
  }
}

/** 使用幂等 PUT 保存完整 JSON Canvas 文档。 */
export async function saveCanvasToBackend(canvasId: string, canvas: CanvasDocument): Promise<CanvasSyncResult> {
  try {
    await api.put(`/canvases/${encodeURIComponent(canvasId)}`, normalizeCanvas(canvas));
    return { synced: true };
  } catch (error) {
    return { synced: false, error: canvasRequestError(error) };
  }
}

/** 手动同步与防抖自动保存共用同一个 PUT 实现。 */
export async function syncCanvasToBackend(canvasId: string, canvas: CanvasDocument): Promise<CanvasSyncResult> {
  return saveCanvasToBackend(canvasId, canvas);
}

export async function listCanvases(limit = 100): Promise<CanvasListItem[]> {
  const response = await api.get<CanvasListItem[]>(`/canvases?limit=${limit}`);
  return Array.isArray(response) ? response : [];
}

export async function renameCanvas(canvasId: string, name: string | null): Promise<CanvasBackendEnvelope> {
  return api.patch<CanvasBackendEnvelope>(`/canvases/${encodeURIComponent(canvasId)}`, { name });
}

export async function deleteCanvas(canvasId: string): Promise<void> {
  await api.delete(`/canvases/${encodeURIComponent(canvasId)}`);
}
