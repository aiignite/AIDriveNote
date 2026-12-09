import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { JsonCanvas } from './JsonCanvas';
import { KnowledgeGraph } from './KnowledgeGraph';
import type { CanvasDocument } from '../../services/note/canvas';

vi.mock('../../contexts/AppContext', () => ({
  useApp: () => ({ theme: 'light' }),
}));

describe('visualization components', () => {
  it('renders an editable SVG canvas with its core toolbar and hex color support', () => {
    const canvas: CanvasDocument = {
      nodes: [
        { id: 'text-1', type: 'text', x: 0, y: 0, width: 280, height: 170, text: '可编辑内容', color: '#2563eb' },
      ],
      edges: [],
    };
    const html = renderToStaticMarkup(
      <JsonCanvas
        canvasId="test"
        canvas={canvas}
        onChange={vi.fn()}
        onOpenNote={vi.fn()}
        onImportFile={vi.fn()}
        onExport={vi.fn()}
        onSync={vi.fn()}
        saveState="local"
      />,
    );
    expect(html).toContain('<svg');
    expect(html).toContain('可编辑内容');
    expect(html).toContain('#2563eb');
    expect(html).toContain('新增文本');
    expect(html).toContain('导入');
    expect(html).toContain('导出');
    expect(html).toContain('PNG');
    expect(html).toContain('SVG');
    expect(html).toContain('aria-label="画布显示设置"');
    expect(html).toContain('aria-label="撤销"');
    expect(html).toContain('aria-label="重做"');
    expect(html).toContain('aria-label="创建副本"');
    expect(html).toContain('aria-label="画布移动端快捷操作"');
    expect(html).toContain('aria-label="移动端新增文本"');
    expect(html).toContain('双指缩放 · 拖拽空白平移 · 点按工具切换');
  });

  it('marks edges for context-menu targeting with hex color and curve midpoint labels', () => {
    const canvas: CanvasDocument = {
      nodes: [
        { id: 'text-1', type: 'text', x: 0, y: 0, width: 220, height: 140, text: '起点' },
        { id: 'text-2', type: 'text', x: 300, y: 0, width: 220, height: 140, text: '终点' },
      ],
      edges: [{ id: 'edge-1', fromNode: 'text-1', toNode: 'text-2', toEnd: 'arrow', color: '#10b981', label: '推导' }],
    };
    const html = renderToStaticMarkup(
      <JsonCanvas
        canvasId="test"
        canvas={canvas}
        onChange={vi.fn()}
        onOpenNote={vi.fn()}
        onImportFile={vi.fn()}
        onExport={vi.fn()}
        onSync={vi.fn()}
        saveState="local"
      />,
    );
    expect(html).toContain('data-edge-id="edge-1"');
    expect(html).toContain('data-from-side="right"');
    expect(html).toContain('data-to-side="left"');
    expect(html).toContain('#10b981');
    expect(html).toContain('推导');
  });

  it('renders graph depth, filtering, and loading states without a browser', () => {
    const html = renderToStaticMarkup(<KnowledgeGraph noteId="note-1" onOpenNote={vi.fn()} />);
    expect(html).toContain('1 跳');
    expect(html).toContain('2 跳');
    expect(html).toContain('隐藏孤立节点');
    expect(html).toContain('正在加载局部图谱');
  });

  it('renders a rootless global graph without local depth or root controls', () => {
    const html = renderToStaticMarkup(<KnowledgeGraph onOpenNote={vi.fn()} />);
    expect(html).toContain('正在加载全局图谱');
    expect(html).toContain('隐藏孤立节点');
    expect(html).not.toContain('1 跳');
    expect(html).not.toContain('定位当前笔记');
  });
});
