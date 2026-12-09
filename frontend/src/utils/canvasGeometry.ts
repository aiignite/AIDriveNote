import type { CanvasDocument, CanvasEdge, CanvasNode, CanvasSide } from '../services/note/canvas';
import { createCanvasElementId } from '../services/note/canvas';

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

export interface CanvasEdgeCurve {
  start: CanvasPoint;
  end: CanvasPoint;
  control1: CanvasPoint;
  control2: CanvasPoint;
  labelPoint: CanvasPoint;
  bounds: CanvasRect;
  path: string;
}

export type ResizeHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

export function nodeRect(node: CanvasNode): CanvasRect {
  return { x: node.x, y: node.y, width: node.width, height: node.height };
}

export function canvasNodeCenter(node: CanvasNode): CanvasPoint {
  return { x: node.x + node.width / 2, y: node.y + node.height / 2 };
}

export function canvasSidePoint(node: CanvasNode, side: CanvasSide = 'right'): CanvasPoint {
  switch (side) {
    case 'top': return { x: node.x + node.width / 2, y: node.y };
    case 'right': return { x: node.x + node.width, y: node.y + node.height / 2 };
    case 'bottom': return { x: node.x + node.width / 2, y: node.y + node.height };
    case 'left': return { x: node.x, y: node.y + node.height / 2 };
  }
}

export function canvasSideVector(side: CanvasSide): CanvasPoint {
  switch (side) {
    case 'top': return { x: 0, y: -1 };
    case 'right': return { x: 1, y: 0 };
    case 'bottom': return { x: 0, y: 1 };
    case 'left': return { x: -1, y: 0 };
  }
}

function cubicBezierMidpoint(p0: CanvasPoint, c1: CanvasPoint, c2: CanvasPoint, p3: CanvasPoint): CanvasPoint {
  return {
    x: 0.125 * p0.x + 0.375 * c1.x + 0.375 * c2.x + 0.125 * p3.x,
    y: 0.125 * p0.y + 0.375 * c1.y + 0.375 * c2.y + 0.125 * p3.y,
  };
}

export function computeCanvasEdgeCurve(
  start: CanvasPoint,
  fromSide: CanvasSide,
  end: CanvasPoint,
  toSide: CanvasSide,
): CanvasEdgeCurve {
  const fromVector = canvasSideVector(fromSide);
  const toVector = canvasSideVector(toSide);
  const bend = Math.max(70, Math.hypot(end.x - start.x, end.y - start.y) * 0.45);
  const control1 = { x: start.x + fromVector.x * bend, y: start.y + fromVector.y * bend };
  // toSide 指向节点外侧法向量，因此终点控制点应为 end + toVector * bend，保证从对应侧自然进入节点
  const control2 = { x: end.x + toVector.x * bend, y: end.y + toVector.y * bend };
  const labelPoint = cubicBezierMidpoint(start, control1, control2, end);
  const minX = Math.min(start.x, end.x, control1.x, control2.x);
  const minY = Math.min(start.y, end.y, control1.y, control2.y);
  const maxX = Math.max(start.x, end.x, control1.x, control2.x);
  const maxY = Math.max(start.y, end.y, control1.y, control2.y);
  return {
    start,
    end,
    control1,
    control2,
    labelPoint,
    bounds: { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) },
    path: `M ${start.x} ${start.y} C ${control1.x} ${control1.y}, ${control2.x} ${control2.y}, ${end.x} ${end.y}`,
  };
}

export function computeCanvasEdgeGeometry(
  edge: CanvasEdge,
  nodesById: ReadonlyMap<string, CanvasNode>,
): CanvasEdgeCurve | null {
  const from = nodesById.get(edge.fromNode);
  const to = nodesById.get(edge.toNode);
  if (!from || !to) return null;
  const fromSide = edge.fromSide ?? 'right';
  const toSide = edge.toSide ?? 'left';
  return computeCanvasEdgeCurve(
    canvasSidePoint(from, fromSide),
    fromSide,
    canvasSidePoint(to, toSide),
    toSide,
  );
}

export function canvasBounds(nodes: CanvasNode[]): CanvasRect | null {
  if (!nodes.length) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const node of nodes) {
    if (node.x < minX) minX = node.x;
    if (node.y < minY) minY = node.y;
    if (node.x + node.width > maxX) maxX = node.x + node.width;
    if (node.y + node.height > maxY) maxY = node.y + node.height;
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

export function rectIntersectsRect(a: CanvasRect, b: CanvasRect): boolean {
  return a.x < b.x + b.width
    && a.x + a.width > b.x
    && a.y < b.y + b.height
    && a.y + a.height > b.y;
}

export function nodeIntersectsRect(node: CanvasNode, rect: CanvasRect): boolean {
  return rectIntersectsRect(node, rect);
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

/** 视口裁剪连线：保留任一端点可见，或两端都在屏外但贝塞尔包围盒横跨当前视口的长连线。 */
export function visibleCanvasEdges(
  edges: CanvasEdge[],
  nodesById: ReadonlyMap<string, CanvasNode>,
  rect: CanvasRect,
  visibleNodeIds: ReadonlySet<string>,
  requiredEdgeId?: string | null,
): CanvasEdge[] {
  return edges.filter(edge => {
    if (requiredEdgeId && edge.id === requiredEdgeId) return true;
    if (visibleNodeIds.has(edge.fromNode) || visibleNodeIds.has(edge.toNode)) return true;
    const geometry = computeCanvasEdgeGeometry(edge, nodesById);
    return geometry ? rectIntersectsRect(geometry.bounds, rect) : false;
  });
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
  const x = Math.round(point.x / grid) * grid;
  const y = Math.round(point.y / grid) * grid;
  return { x: x === 0 ? 0 : x, y: y === 0 ? 0 : y };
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

export function duplicateCanvasNodes(document: CanvasDocument, ids: Set<string>, offset: CanvasPoint = { x: 28, y: 28 }) {
  const idMap = new Map<string, string>();
  const copies = document.nodes.flatMap(node => {
    if (!ids.has(node.id)) return [];
    const id = createCanvasElementId(node.type);
    idMap.set(node.id, id);
    return [{ ...node, id, x: node.x + offset.x, y: node.y + offset.y }];
  });
  const copiedEdges = document.edges.flatMap(edge => {
    if (!idMap.has(edge.fromNode) || !idMap.has(edge.toNode)) return [];
    return [{ ...edge, id: createCanvasElementId('edge'), fromNode: idMap.get(edge.fromNode)!, toNode: idMap.get(edge.toNode)! }];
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
  const groupId = createCanvasElementId('group');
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
