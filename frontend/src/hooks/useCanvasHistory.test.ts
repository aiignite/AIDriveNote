import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { useCanvasHistory } from './useCanvasHistory';
import type { CanvasDocument } from '../services/note/canvas';

describe('useCanvasHistory', () => {
  it('coalesces continuous drag frames into one undo step and drops zero-delta gestures on endHistory', () => {
    const initial: CanvasDocument = {
      nodes: [{ id: 'n1', type: 'text', x: 0, y: 0, width: 200, height: 120, text: '初始' }],
      edges: [],
    };
    const frame1: CanvasDocument = { nodes: [{ ...initial.nodes[0], x: 10 }], edges: [] };
    const frame2: CanvasDocument = { nodes: [{ ...initial.nodes[0], x: 25 }], edges: [] };
    const frame3: CanvasDocument = { nodes: [{ ...initial.nodes[0], x: 40 }], edges: [] };

    let step = 0;
    let captured!: ReturnType<typeof useCanvasHistory>;

    function Harness() {
      const state = useCanvasHistory(initial);
      if (step === 0) {
        step = 1;
        state.changeCanvas(frame1, { historyKey: 'drag:1' });
        state.changeCanvas(frame2, { historyKey: 'drag:1' });
        state.changeCanvas(frame3, { historyKey: 'drag:1' });
        state.endHistory();
      } else if (step === 1) {
        step = 2;
        state.undo();
      }
      captured = state;
      return React.createElement('span', null, String(state.canvas.nodes[0]?.x));
    }

    const html = renderToStaticMarkup(React.createElement(Harness));
    expect(html).toContain('>0<');
    expect(captured.canUndo).toBe(false);
    expect(captured.canRedo).toBe(true);
  });

  it('pops no-op gesture snapshot if dragged away and back to origin before endHistory', () => {
    const initial: CanvasDocument = {
      nodes: [{ id: 'n1', type: 'text', x: 0, y: 0, width: 200, height: 120, text: '初始' }],
      edges: [],
    };
    const moved: CanvasDocument = { nodes: [{ ...initial.nodes[0], x: 30 }], edges: [] };
    const back: CanvasDocument = { nodes: [{ ...initial.nodes[0], x: 0 }], edges: [] };

    let ran = false;
    let captured!: ReturnType<typeof useCanvasHistory>;

    function ZeroDeltaHarness() {
      const state = useCanvasHistory(initial);
      if (!ran) {
        ran = true;
        state.changeCanvas(moved, { historyKey: 'drag:2' });
        state.changeCanvas(back, { historyKey: 'drag:2' });
        state.endHistory();
      }
      captured = state;
      return null;
    }

    renderToStaticMarkup(React.createElement(ZeroDeltaHarness));
    expect(captured.canUndo).toBe(false);
  });

  it('supports seeding initialPast in resetHistory for unsynced draft recovery', () => {
    let captured!: ReturnType<typeof useCanvasHistory>;
    const backendDoc: CanvasDocument = {
      nodes: [{ id: 'n1', type: 'text', x: 0, y: 0, width: 200, height: 120, text: '后端旧版' }],
      edges: [],
    };
    const localDraft: CanvasDocument = {
      nodes: [{ id: 'n1', type: 'text', x: 80, y: 0, width: 200, height: 120, text: '本地未同步草稿' }],
      edges: [],
    };

    function RecoveryHarness() {
      const state = useCanvasHistory(backendDoc);
      if (state.canvas === backendDoc && !state.canUndo) {
        state.resetHistory(localDraft, [backendDoc]);
      }
      captured = state;
      const first = state.canvas.nodes[0];
      return React.createElement('span', null, first?.type === 'text' ? first.text : '');
    }

    const html = renderToStaticMarkup(React.createElement(RecoveryHarness));
    expect(html).toContain('本地未同步草稿');
    expect(captured.canUndo).toBe(true);
  });
});
