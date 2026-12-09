import { useCallback, useRef, useState } from 'react';
import { canvasDocumentsEqual, type CanvasDocument } from '../services/note/canvas';

export interface CanvasChangeOptions {
  historyKey?: string;
}

interface HistoryState {
  past: CanvasDocument[];
  future: CanvasDocument[];
}

const HISTORY_LIMIT = 100;

export function useCanvasHistory(initialDocument: CanvasDocument | (() => CanvasDocument)) {
  const [canvas, setCanvas] = useState(initialDocument);
  const canvasRef = useRef(canvas);
  const [history, setHistory] = useState<HistoryState>({ past: [], future: [] });
  const historyRef = useRef(history);
  const historyKeyRef = useRef<string | null>(null);

  const updateHistory = useCallback((next: HistoryState) => {
    historyRef.current = next;
    setHistory(next);
  }, []);

  const changeCanvas = useCallback((next: CanvasDocument, options?: CanvasChangeOptions) => {
    const current = canvasRef.current;
    if (current === next) return;
    const historyKey = options?.historyKey ?? null;
    const coalesce = historyKey !== null && historyKeyRef.current === historyKey;
    // 连续拖拽/缩放帧（coalesce=true）直接 O(1) 更新状态，不在 60fps 热路径上重复全量序列化
    if (!coalesce && canvasDocumentsEqual(current, next)) return;
    const state = historyRef.current;
    if (!coalesce || state.future.length > 0) {
      updateHistory({
        past: coalesce ? state.past : [...state.past, current].slice(-HISTORY_LIMIT),
        future: [],
      });
    }
    historyKeyRef.current = historyKey;
    canvasRef.current = next;
    setCanvas(next);
  }, [updateHistory]);

  const endHistory = useCallback(() => {
    // 若连续手势最终回到起点（如拖出去又拖回原位），自动弹出冗余快照
    if (historyKeyRef.current !== null) {
      const state = historyRef.current;
      const previous = state.past.at(-1);
      if (previous && canvasDocumentsEqual(previous, canvasRef.current)) {
        updateHistory({ past: state.past.slice(0, -1), future: state.future });
      }
    }
    historyKeyRef.current = null;
  }, [updateHistory]);

  const undo = useCallback(() => {
    historyKeyRef.current = null;
    const state = historyRef.current;
    const previous = state.past.at(-1);
    if (!previous) return;
    updateHistory({
      past: state.past.slice(0, -1),
      future: [canvasRef.current, ...state.future].slice(0, HISTORY_LIMIT),
    });
    canvasRef.current = previous;
    setCanvas(previous);
  }, [updateHistory]);

  const redo = useCallback(() => {
    historyKeyRef.current = null;
    const state = historyRef.current;
    const next = state.future[0];
    if (!next) return;
    updateHistory({
      past: [...state.past, canvasRef.current].slice(-HISTORY_LIMIT),
      future: state.future.slice(1),
    });
    canvasRef.current = next;
    setCanvas(next);
  }, [updateHistory]);

  const resetHistory = useCallback((next: CanvasDocument, initialPast: CanvasDocument[] = []) => {
    canvasRef.current = next;
    setCanvas(next);
    updateHistory({ past: initialPast.slice(-HISTORY_LIMIT), future: [] });
    historyKeyRef.current = null;
  }, [updateHistory]);

  return {
    canvas,
    changeCanvas,
    resetHistory,
    undo,
    redo,
    endHistory,
    canUndo: history.past.length > 0,
    canRedo: history.future.length > 0,
  };
}
