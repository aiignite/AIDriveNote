import { describe, expect, it } from 'vitest';
import type { CanvasDocument } from '../services/note/canvas';
import {
  alignCanvasNodes,
  autoLayoutCanvasNodes,
  canvasBounds,
  canvasViewportRect,
  closestCanvasSide,
  computeCanvasEdgeGeometry,
  distributeCanvasNodes,
  duplicateCanvasNodes,
  expandGroupSelection,
  groupCanvasNodes,
  moveCanvasNodes,
  resizeCanvasNode,
  snapCanvasNode,
  snapCanvasPoint,
  visibleCanvasEdges,
  visibleCanvasNodeIds,
} from './canvasGeometry';

const document: CanvasDocument = {
  nodes: [
    { id: 'a', type: 'text', x: 0, y: 10, width: 100, height: 80, text: 'A' },
    { id: 'b', type: 'text', x: 200, y: 100, width: 120, height: 60, text: 'B' },
    { id: 'c', type: 'text', x: 400, y: 30, width: 80, height: 100, text: 'C' },
  ],
  edges: [{ id: 'ab', fromNode: 'a', toNode: 'b', toEnd: 'arrow' }],
};

const all = new Set(['a', 'b', 'c']);

describe('canvas geometry', () => {
  it('computes bounds and moves only selected nodes', () => {
    expect(canvasBounds(document.nodes)).toEqual({ x: 0, y: 10, width: 480, height: 150 });
    const moved = moveCanvasNodes(document, new Set(['a', 'b']), { x: 20, y: -5 });
    expect(moved.nodes.map(node => [node.x, node.y])).toEqual([[20, 5], [220, 95], [400, 30]]);
    expect(moveCanvasNodes(document, all, { x: 0, y: 0 })).toBe(document);
  });

  it('resizes from every handle while enforcing minimum dimensions', () => {
    const node = document.nodes[0];
    expect(resizeCanvasNode(node, 'se', { x: 50, y: 20 })).toMatchObject({ width: 160, height: 100, x: 0, y: 10 });
    expect(resizeCanvasNode(node, 'nw', { x: 30, y: 20 })).toMatchObject({ width: 160, height: 96, x: -60, y: -6 });
    expect(resizeCanvasNode(node, 'nw', { x: 500, y: 500 })).toMatchObject({ width: 160, height: 96, x: -60, y: -6 });
  });

  it('snaps points and node geometry to the requested grid', () => {
    expect(snapCanvasPoint({ x: 13, y: -13 })).toEqual({ x: 24, y: -24 });
    expect(snapCanvasPoint({ x: 13, y: 35 }, 10)).toEqual({ x: 10, y: 40 });
    expect(snapCanvasNode(document.nodes[0], 24, 80, 80)).toMatchObject({ x: 0, y: 0, width: 96, height: 80 });
    expect(snapCanvasNode(document.nodes[0])).toMatchObject({ width: 160, height: 96 });
  });

  it('aligns and evenly distributes selections', () => {
    expect(alignCanvasNodes(document, all, 'left').nodes.map(node => node.x)).toEqual([0, 0, 0]);
    expect(alignCanvasNodes(document, all, 'right').nodes.map(node => node.x + node.width)).toEqual([480, 480, 480]);
    const horizontal = distributeCanvasNodes(document, all, 'horizontal');
    expect(horizontal.nodes.map(node => node.x)).toEqual([0, 190, 400]);
    const vertical = distributeCanvasNodes(document, all, 'vertical');
    expect(vertical.nodes.map(node => node.y)).toEqual([10, 100, 45]);
  });

  it('duplicates internal edges without changing original connections', () => {
    const source: CanvasDocument = {
      nodes: [...document.nodes, { id: 'd', type: 'text', x: 0, y: 0, width: 10, height: 10, text: '' }],
      edges: [
        { id: 'ab', fromNode: 'a', toNode: 'b', label: 'internal' },
        { id: 'bc', fromNode: 'b', toNode: 'c' },
      ],
    };
    const result = duplicateCanvasNodes(source, new Set(['a', 'b']));
    expect(result.document.nodes).toHaveLength(6);
    expect(result.document.edges).toHaveLength(3);
    expect(result.document.edges[0].id).toBe('ab');
    expect(result.document.edges[1].id).toBe('bc');
    expect(result.document.edges[2].id).not.toBe('ab');
    expect(result.document.edges[2].fromNode).not.toBe('a');
    expect(result.document.edges[2].toNode).not.toBe('b');
  });

  it('chooses the nearest node side for edge reconnection', () => {
    const node = document.nodes[0];
    expect(closestCanvasSide(node, { x: 130, y: 50 })).toBe('right');
    expect(closestCanvasSide(node, { x: -30, y: 50 })).toBe('left');
    expect(closestCanvasSide(node, { x: 50, y: 120 })).toBe('bottom');
    expect(closestCanvasSide(node, { x: 50, y: -20 })).toBe('top');
  });

  it('culls offscreen nodes while retaining long cross-viewport edges and required nodes', () => {
    const rect = canvasViewportRect({ x: 0, y: 0, scale: 2 }, { width: 100, height: 100 });
    expect(rect).toEqual({ x: 0, y: 0, width: 50, height: 50 });
    const ids = visibleCanvasNodeIds(document.nodes, rect, new Set(['c']));
    expect(ids.has('a')).toBe(true);
    expect(ids.has('b')).toBe(false);
    expect(ids.has('c')).toBe(true);

    const longNodes: CanvasDocument['nodes'] = [
      { id: 'left', type: 'text', x: -800, y: 0, width: 120, height: 80, text: 'L' },
      { id: 'right', type: 'text', x: 800, y: 0, width: 120, height: 80, text: 'R' },
      { id: 'far', type: 'text', x: 2000, y: 2000, width: 120, height: 80, text: 'F' },
    ];
    const longEdges: CanvasDocument['edges'] = [
      { id: 'span', fromNode: 'left', toNode: 'right', fromSide: 'right', toSide: 'left' },
      { id: 'offscreen', fromNode: 'right', toNode: 'far', fromSide: 'right', toSide: 'left' },
    ];
    const nodesById = new Map(longNodes.map(n => [n.id, n]));
    const centerRect = { x: -100, y: -50, width: 200, height: 200 };
    const visibleIds = visibleCanvasNodeIds(longNodes, centerRect);
    expect(visibleIds.size).toBe(0);
    const keptEdges = visibleCanvasEdges(longEdges, nodesById, centerRect, visibleIds);
    expect(keptEdges.map(edge => edge.id)).toEqual(['span']);
  });

  it('computes inward-curving Bezier control points and exact curve midpoints', () => {
    const nodesById = new Map<string, CanvasDocument['nodes'][number]>([
      ['a', { id: 'a', type: 'text', x: 0, y: 100, width: 100, height: 80, text: 'A' }],
      ['b', { id: 'b', type: 'text', x: 300, y: 100, width: 100, height: 80, text: 'B' }],
    ]);
    const topArch = computeCanvasEdgeGeometry(
      { id: 'top-arch', fromNode: 'a', toNode: 'b', fromSide: 'top', toSide: 'top' },
      nodesById,
    )!;
    // 顶到顶连线控制点均应向上拱起（y < 100），标签中点也位于上方弧顶而非节点中心 y=140
    expect(topArch.control1.y).toBeLessThan(100);
    expect(topArch.control2.y).toBeLessThan(100);
    expect(topArch.labelPoint.y).toBeLessThan(100);
  });

  it('automatically arranges selections into grids and ordered flows', () => {
    const grid = autoLayoutCanvasNodes(document, all, 'grid');
    expect(grid.nodes.map(node => [node.x, node.y])).toEqual([[0, 10], [176, 10], [0, 166]]);
    const horizontal = autoLayoutCanvasNodes(document, all, 'horizontal');
    expect(horizontal.nodes.map(node => [node.x, node.y])).toEqual([[0, 10], [176, 10], [352, 10]]);
    const vertical = autoLayoutCanvasNodes(document, all, 'vertical');
    expect(vertical.nodes.map(node => [node.x, node.y])).toEqual([[0, 10], [0, 322], [0, 166]]);
    expect(autoLayoutCanvasNodes(document, new Set(['a']), 'grid')).toBe(document);
  });

  it('keeps groups around their members after automatic layout', () => {
    const grouped: CanvasDocument = {
      nodes: [
        { id: 'g', type: 'group', x: 0, y: 0, width: 500, height: 300, label: 'G' },
        { id: 'a', type: 'text', x: 20, y: 20, width: 100, height: 100, text: '' },
        { id: 'b', type: 'text', x: 200, y: 20, width: 100, height: 100, text: '' },
      ],
      edges: [],
    };
    const result = autoLayoutCanvasNodes(grouped, new Set(['g', 'a', 'b']), 'horizontal');
    expect(result.nodes.find(node => node.id === 'g')).toMatchObject({ x: -12, y: -28, width: 320, height: 196 });
  });

  it('moves contained children with groups and creates enclosing groups', () => {
    const grouped: CanvasDocument = {
      nodes: [
        { id: 'g', type: 'group', x: 0, y: 0, width: 500, height: 400, label: 'G' },
        { id: 'a', type: 'text', x: 20, y: 20, width: 100, height: 100, text: '' },
        { id: 'b', type: 'text', x: 600, y: 20, width: 100, height: 100, text: '' },
      ],
      edges: [],
    };
    expect([...expandGroupSelection(grouped, new Set(['g']))]).toEqual(['g', 'a']);
    const result = groupCanvasNodes(grouped, new Set(['a', 'b']))!;
    const group = result.document.nodes.at(-1)!;
    expect(group).toMatchObject({ type: 'group', x: -12, y: -28, width: 744, height: 196 });
  });
});
