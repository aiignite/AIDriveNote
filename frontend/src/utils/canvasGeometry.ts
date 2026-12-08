import type { CanvasDocument, CanvasNode, CanvasSide } from '../services/note/canvas';

export interface CanvasPoint {
  x: number;
  y: number;
}

export interface CanvasRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type ResizeHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

export function nodeRect(node: CanvasNode): CanvasRect {
  return { x: node.x, y: node.y, width: node.width, height: node.height };
}

export function canvasBounds(nodes: CanvasNode[]): CanvasRect | null {
  if (!nodes.length) return null;
  const minX = Math.min(...nodes.map(node => node.x));
  const minY = Math.min(...nodes.map(node => node.y));
  const maxX = Math.max(...nodes.map(node => node.x + node.width));
  const maxY = Math.max(...nodes.map(node => node.y + node.height));
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

export function nodeIntersectsRect(node: CanvasNode, rect: CanvasRect): boolean {
  return node.x < rect.x + rect.width
    && node.x + node.width > rect.x
    && node.y < rect.y + rect.height
    && node.y + node.height > rect.y;
}

export function closestCanvasSide(node: CanvasNode, point: CanvasPoint): CanvasSide {
  const normalizedX = (point.x - (node.x + node.width / 2)) / Math.max(1, node.width / 2);
  const normalizedY = (point.y - (node.y + node.height / 2)) / Math.max(1, node.height / 2);
  if (Math.abs(normalizedX) > Math.abs(normalizedY)) return normalizedX > 0 ? 'right' : 'left';
  return normalizedY > 0 ? 'bottom' : 'top';
}

export function canvasViewportRect(
  viewport: { x: number; y: number; scale: number },
  size: { width: number; height: number },
  screenPadding = 0,
): CanvasRect {
  const scale = Math.max(0.001, viewport.scale);
  const worldPadding = screenPadding / scale;
  const x = -viewport.x / scale - worldPadding;
  const y = -viewport.y / scale - worldPadding;
  return {
    x: x === 0 ? 0 : x,
    y: y === 0 ? 0 : y,
    width: size.width / scale + worldPadding * 2,
    height: size.height / scale + worldPadding * 2,
  };
}

export function visibleCanvasNodeIds(
  nodes: CanvasNode[],
  rect: CanvasRect,
  requiredIds: ReadonlySet<string> = new Set(),
): Set<string> {
  const visible = new Set(requiredIds);
  for (const node of nodes) {
    if (nodeIntersectsRect(node, rect)) visible.add(node.id);
  }
  return visible;
}

export function moveCanvasNodes(document: CanvasDocument, ids: Set<string>, delta: CanvasPoint): CanvasDocument {
  if (!delta.x && !delta.y) return document;
  return {
    ...document,
    nodes: document.nodes.map(node => ids.has(node.id) ? { ...node, x: node.x + delta.x, y: node.y + delta.y } : node),
  };
}

export function resizeCanvasNode(
  node: CanvasNode,
  handle: ResizeHandle,
  delta: CanvasPoint,
  minWidth = 160,
  minHeight = 96,
): CanvasNode {
  let { x, y, width, height } = node;
  if (handle.includes('e')) width = Math.max(minWidth, node.width + delta.x);
  if (handle.includes('s')) height = Math.max(minHeight, node.height + delta.y);
  if (handle.includes('w')) {
    width = Math.max(minWidth, node.width - delta.x);
    x = node.x + node.width - width;
  }
  if (handle.includes('n')) {
    height = Math.max(minHeight, node.height - delta.y);
    y = node.y + node.height - height;
  }
  return { ...node, x, y, width, height };
}

export function snapCanvasPoint(point: CanvasPoint, gridSize = 24): CanvasPoint {
  const grid = Math.max(1, gridSize);
  return { x: Math.round(point.x / grid) * grid, y: Math.round(point.y / grid) * grid };
}

export function snapCanvasNode(node: CanvasNode, gridSize = 24, minWidth = 160, minHeight = 96): CanvasNode {
  const position = snapCanvasPoint(node, gridSize);
  const grid = Math.max(1, gridSize);
  return {
    ...node,
    ...position,
    width: Math.max(minWidth, Math.round(node.width / grid) * grid),
    height: Math.max(minHeight, Math.round(node.height / grid) * grid),
  };
}

function duplicateId(prefix: string): string {
  return `${prefix}-${globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`}`;
}

export function duplicateCanvasNodes(document: CanvasDocument, ids: Set<string>, offset: CanvasPoint = { x: 28, y: 28 }) {
  const idMap = new Map<string, string>();
  const copies = document.nodes.flatMap(node => {
    if (!ids.has(node.id)) return [];
    const id = duplicateId(node.type);
    idMap.set(node.id, id);
    return [{ ...node, id, x: node.x + offset.x, y: node.y + offset.y }];
  });
  const copiedEdges = document.edges.flatMap(edge => {
    if (!idMap.has(edge.fromNode) || !idMap.has(edge.toNode)) return [];
    return [{ ...edge, id: duplicateId('edge'), fromNode: idMap.get(edge.fromNode)!, toNode: idMap.get(edge.toNode)! }];
  });
  return {
    document: { nodes: [...document.nodes, ...copies], edges: [...document.edges, ...copiedEdges] },
    nodeIds: new Set(idMap.values()),
    edgeIds: new Set(copiedEdges.map(edge => edge.id)),
  };
}

export function reorderCanvasNodes(document: CanvasDocument, ids: Set<string>, direction: 'front' | 'back'): CanvasDocument {
  const selected = document.nodes.filter(node => ids.has(node.id));
  const rest = document.nodes.filter(node => !ids.has(node.id));
  return {
    ...document,
    nodes: direction === 'front' ? [...rest, ...selected] : [...selected, ...rest],
  };
}

export type CanvasAlignment = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom';

export function alignCanvasNodes(document: CanvasDocument, ids: Set<string>, alignment: CanvasAlignment): CanvasDocument {
  const selected = document.nodes.filter(node => ids.has(node.id));
  if (selected.length < 2) return document;
  const bounds = canvasBounds(selected)!;
  return {
    ...document,
    nodes: document.nodes.map(node => {
      if (!ids.has(node.id)) return node;
      if (alignment === 'left') return { ...node, x: bounds.x };
      if (alignment === 'right') return { ...node, x: bounds.x + bounds.width - node.width };
      if (alignment === 'center') return { ...node, x: bounds.x + (bounds.width - node.width) / 2 };
      if (alignment === 'top') return { ...node, y: bounds.y };
      if (alignment === 'bottom') return { ...node, y: bounds.y + bounds.height - node.height };
      return { ...node, y: bounds.y + (bounds.height - node.height) / 2 };
    }),
  };
}

export function distributeCanvasNodes(document: CanvasDocument, ids: Set<string>, axis: 'horizontal' | 'vertical'): CanvasDocument {
  const selected = document.nodes.filter(node => ids.has(node.id));
  if (selected.length < 3) return document;
  const sorted = [...selected].sort((a, b) => axis === 'horizontal' ? a.x - b.x : a.y - b.y);
  const bounds = canvasBounds(selected)!;
  const totalSize = sorted.reduce((sum, node) => sum + (axis === 'horizontal' ? node.width : node.height), 0);
  const span = axis === 'horizontal' ? bounds.width : bounds.height;
  const gap = (span - totalSize) / (sorted.length - 1);
  let cursor = axis === 'horizontal' ? bounds.x : bounds.y;
  const positions = new Map<string, number>();
  for (const node of sorted) {
    positions.set(node.id, cursor);
    cursor += (axis === 'horizontal' ? node.width : node.height) + gap;
  }
  return {
    ...document,
    nodes: document.nodes.map(node => {
      const position = positions.get(node.id);
      if (position === undefined) return node;
      return axis === 'horizontal' ? { ...node, x: position } : { ...node, y: position };
    }),
  };
}

export type CanvasAutoLayout = 'grid' | 'horizontal' | 'vertical';

export function autoLayoutCanvasNodes(document: CanvasDocument, ids: Set<string>, mode: CanvasAutoLayout): CanvasDocument {
  const selected = document.nodes.filter(node => ids.has(node.id));
  const movable = selected.filter(node => node.type !== 'group');
  if (movable.length < 2) return document;

  const ordered = [...movable].sort((a, b) => mode === 'vertical'
    ? a.y - b.y || a.x - b.x
    : a.x - b.x || a.y - b.y);
  const bounds = canvasBounds(movable)!;
  const gap = 56;
  const cellWidth = Math.max(...ordered.map(node => node.width)) + gap;
  const cellHeight = Math.max(...ordered.map(node => node.height)) + gap;
  const columns = mode === 'horizontal' ? ordered.length : mode === 'vertical' ? 1 : Math.ceil(Math.sqrt(ordered.length));
  const positions = new Map<string, CanvasPoint>();

  ordered.forEach((node, index) => {
    const column = mode === 'vertical' ? 0 : mode === 'horizontal' ? index : index % columns;
    const row = mode === 'horizontal' ? 0 : mode === 'vertical' ? index : Math.floor(index / columns);
    positions.set(node.id, { x: bounds.x + column * cellWidth, y: bounds.y + row * cellHeight });
  });

  const groupBounds = new Map<string, CanvasRect>();
  for (const group of selected.filter(node => node.type === 'group')) {
    const members = ordered.filter(node => {
      const centerX = node.x + node.width / 2;
      const centerY = node.y + node.height / 2;
      return centerX >= group.x && centerX <= group.x + group.width
        && centerY >= group.y && centerY <= group.y + group.height;
    });
    if (!members.length) continue;
    const memberBounds = canvasBounds(members.map(node => ({ ...node, ...positions.get(node.id)! })))!;
    groupBounds.set(group.id, {
      x: memberBounds.x - 32,
      y: memberBounds.y - 48,
      width: memberBounds.width + 64,
      height: memberBounds.height + 96,
    });
  }

  return {
    ...document,
    nodes: document.nodes.map(node => {
      const position = positions.get(node.id);
      if (position) return { ...node, ...position };
      const boundsForGroup = groupBounds.get(node.id);
      return boundsForGroup ? { ...node, ...boundsForGroup } : node;
    }),
  };
}

export function expandGroupSelection(document: CanvasDocument, ids: Set<string>): Set<string> {
  const expanded = new Set(ids);
  let changed = true;
  while (changed) {
    changed = false;
    for (const group of document.nodes.filter(node => node.type === 'group' && expanded.has(node.id))) {
      for (const node of document.nodes) {
        if (node.id === group.id || node.type === 'group' || expanded.has(node.id)) continue;
        const centerX = node.x + node.width / 2;
        const centerY = node.y + node.height / 2;
        if (centerX >= group.x && centerX <= group.x + group.width && centerY >= group.y && centerY <= group.y + group.height) {
          expanded.add(node.id);
          changed = true;
        }
      }
    }
  }
  return expanded;
}

export function groupCanvasNodes(document: CanvasDocument, ids: Set<string>): { document: CanvasDocument; groupId: string } | null {
  const selected = document.nodes.filter(node => ids.has(node.id));
  if (!selected.length) return null;
  const bounds = canvasBounds(selected)!;
  const groupId = duplicateId('group');
  const group: CanvasNode = {
    id: groupId,
    type: 'group',
    x: bounds.x - 32,
    y: bounds.y - 48,
    width: bounds.width + 64,
    height: bounds.height + 96,
    label: '新分组',
  };
  const withoutGroups = document.nodes.filter(node => !ids.has(node.id) || node.type !== 'group');
  return { document: { ...document, nodes: [...withoutGroups, group] }, groupId };
}

