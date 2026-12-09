import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import NoteCanvasPage from './NoteCanvasPage';
import { resolveInitialCanvasLoad, type CanvasDocument } from '../services/note/canvas';

vi.mock('../contexts/AppContext', () => ({
  useApp: () => ({ theme: 'light' }),
}));

describe('NoteCanvasPage draft recovery & multi-canvas header', () => {
  const backendDoc: CanvasDocument = {
    nodes: [{ id: 'n1', type: 'text', x: 0, y: 0, width: 200, height: 120, text: '后端旧版本' }],
    edges: [],
  };
  const dirtyDraft: CanvasDocument = {
    nodes: [
      { id: 'n1', type: 'text', x: 40, y: 20, width: 200, height: 120, text: '本地离线修改' },
      { id: 'n2', type: 'text', x: 300, y: 20, width: 200, height: 120, text: '新增节点' },
    ],
    edges: [],
  };

  it('preserves dirty local draft over stale backend document and keeps backend document in undo history', () => {
    const recovered = resolveInitialCanvasLoad({
      backendDocument: backendDoc,
      localDraft: dirtyDraft,
      localDirty: true,
    });
    expect(recovered.recoveredDirtyDraft).toBe(true);
    expect(recovered.document).toEqual(dirtyDraft);
    expect(recovered.initialPast).toEqual([backendDoc]);
    expect(recovered.baselineDocument).toEqual(backendDoc);
  });

  it('uses backend document cleanly when local storage is not marked dirty', () => {
    const clean = resolveInitialCanvasLoad({
      backendDocument: backendDoc,
      localDraft: dirtyDraft,
      localDirty: false,
    });
    expect(clean.recoveredDirtyDraft).toBe(false);
    expect(clean.document).toEqual(backendDoc);
    expect(clean.initialPast).toEqual([]);
  });

  it('renders multi-canvas switcher trigger and rename button in top bar', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/canvas/architecture-board']}>
        <Routes>
          <Route path="/canvas/:canvasId" element={<NoteCanvasPage />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(html).toContain('返回笔记');
    expect(html).toContain('architecture-board');
    expect(html).toContain('aria-label="切换或管理画布"');
    expect(html).toContain('aria-label="编辑画布名称"');
  });
});
