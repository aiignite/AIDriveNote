import { describe, expect, it } from 'vitest';
import type { CanvasDocument } from '../services/note/canvas';
import { canvasToSvg } from './canvasExport';

const document: CanvasDocument = {
  nodes: [
    { id: 'group-1', type: 'group', x: -20, y: -20, width: 500, height: 320, label: '研究分组' },
    { id: 'text-1', type: 'text', x: 0, y: 0, width: 220, height: 140, text: '<安全> & 可导出', color: '#2563eb' },
    { id: 'file-1', type: 'file', x: 260, y: 180, width: 200, height: 100, file: '550e8400-e29b-41d4-a716-446655440000' },
    { id: 'link-1', type: 'link', x: 260, y: 20, width: 200, height: 120, url: 'https://example.com', label: '参考资料' },
  ],
  edges: [
    { id: 'edge-1', fromNode: 'text-1', toNode: 'link-1', fromSide: 'right', toSide: 'left', toEnd: 'arrow', label: '引用', color: '#10b981' },
  ],
};

describe('canvas image export', () => {
  it('renders a self-contained SVG with nodes, groups, hex colors, note titles, and escaped text', () => {
    const noteTitles = new Map([['550e8400-e29b-41d4-a716-446655440000', '架构决策记录 ADR-01']]);
    const svg = canvasToSvg(document, { dark: true, noteTitles });
    expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(svg).toContain('研究分组');
    expect(svg).toContain('&lt;安全&gt; &amp; 可导出');
    expect(svg).toContain('参考资料');
    expect(svg).toContain('架构决策记录 ADR-01');
    expect(svg).toContain('#2563eb');
    expect(svg).toContain('#10b981');
    expect(svg).toContain('marker-end="url(#canvas-export-arrow)"');
    expect(svg).toContain('引用');
    expect(svg).toContain('fill="#111827"');
    expect(svg.indexOf('研究分组')).toBeLessThan(svg.indexOf('参考资料'));
  });

  it('offsets exported edge coordinates by originX/originY and includes padding', () => {
    const svg = canvasToSvg(document, { padding: 100 });
    expect(svg).toContain('width="700"');
    expect(svg).toContain('height="520"');
    // text-1 right side world (220, 70) with origin (-120, -120) => SVG M 340 190
    expect(svg).toContain('M 340 190 C');
  });

  it('rejects an empty canvas instead of producing an unusable image', () => {
    expect(() => canvasToSvg({ nodes: [], edges: [] })).toThrow('空白画布无法导出图像');
  });
});
