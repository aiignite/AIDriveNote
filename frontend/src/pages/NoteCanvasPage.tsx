import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, Check, CloudOff, FileJson, Loader2 } from 'lucide-react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import JsonCanvas, { type CanvasSaveState } from '../components/note/JsonCanvas';
import { useCanvasHistory } from '../hooks/useCanvasHistory';
import { readCachedUser } from '../services/client';
import {
  loadCanvasFromBackend,
  loadLocalCanvas,
  parseCanvas,
  saveCanvasToBackend,
  saveLocalCanvas,
  serializeCanvas,
  type CanvasDocument,
} from '../services/note/canvas';

function downloadCanvas(canvasId: string, canvas: CanvasDocument): void {
  const blob = new Blob([serializeCanvas(canvas)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `${canvasId.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 80) || 'canvas'}.canvas`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** JSON Canvas 页面；路由由主 agent 接入，建议 /canvas/:canvasId。 */
const NoteCanvasPage = () => {
  const { canvasId: routeCanvasId, id } = useParams<{ canvasId?: string; id?: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const userId = readCachedUser()?.id;
  const canvasId = routeCanvasId ?? id ?? searchParams.get('canvasId') ?? 'default';
  const storageId = `${userId ?? 'anonymous'}:${canvasId}`;
  const { canvas, changeCanvas, resetHistory, undo, redo, endHistory, canUndo, canRedo } = useCanvasHistory(
    () => loadLocalCanvas(storageId) ?? { nodes: [], edges: [] },
  );
  const [loadedStorageId, setLoadedStorageId] = useState<string | null>(null);
  const [initializing, setInitializing] = useState(true);
  const [saveState, setSaveState] = useState<CanvasSaveState>('local');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [fitToken, setFitToken] = useState(0);
  const saveSequenceRef = useRef(0);
  const saveTimerRef = useRef<number | null>(null);
  const autoSaveBaselineRef = useRef(serializeCanvas(canvas));

  useEffect(() => {
    let cancelled = false;
    const sequence = ++saveSequenceRef.current;
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    const localDraft = loadLocalCanvas(storageId);
    setLoadedStorageId(null);
    setInitializing(true);
    setSaveState('local');
    setSaveError(null);
    autoSaveBaselineRef.current = serializeCanvas(localDraft ?? { nodes: [], edges: [] });

    // 后端优先；GET 完成前绝不自动 PUT，避免空白初始化覆盖已有文档。
    void loadCanvasFromBackend(canvasId).then(result => {
      if (cancelled || sequence !== saveSequenceRef.current) return;
      const next = result.document ?? localDraft ?? { nodes: [], edges: [] };
      resetHistory(next);
      autoSaveBaselineRef.current = serializeCanvas(next);
      if (result.document) {
        setSaveState('synced');
        setSaveError(null);
      } else {
        setSaveState('local');
        setSaveError(`${result.error ?? '后端没有此画布'}；当前仅本地${localDraft ? '草稿' : '空白画布'}，编辑后可重试同步`);
      }
      setLoadedStorageId(storageId);
      setInitializing(false);
      setFitToken(value => value + 1);
    });
    return () => { cancelled = true; };
  }, [canvasId, storageId]);

  useEffect(() => {
    if (initializing || loadedStorageId !== storageId) return;
    const serialized = serializeCanvas(canvas);
    if (serialized === autoSaveBaselineRef.current) return;
    const sequence = ++saveSequenceRef.current;
    if (!saveLocalCanvas(storageId, canvas)) {
      setSaveState('error');
      setSaveError('浏览器本地存储不可用，请先导出画布以免丢失');
      return;
    }
    setSaveError(null);
    setSaveState('saving');
    const timer = window.setTimeout(() => {
      saveTimerRef.current = null;
      void saveCanvasToBackend(canvasId, canvas).then(result => {
        if (sequence !== saveSequenceRef.current) return;
        if (result.synced) {
          autoSaveBaselineRef.current = serialized;
          setSaveState('synced');
          setSaveError(null);
        } else {
          setSaveState('local');
          setSaveError(`同步失败，画布仅保存在本地：${result.error ?? '后端暂不可用'}`);
        }
      });
    }, 700);
    saveTimerRef.current = timer;
    return () => {
      window.clearTimeout(timer);
      if (saveTimerRef.current === timer) saveTimerRef.current = null;
      if (sequence === saveSequenceRef.current) saveSequenceRef.current += 1;
    };
  }, [canvas, canvasId, storageId, loadedStorageId, initializing]);

  const syncNow = useCallback(async () => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const sequence = ++saveSequenceRef.current;
    const serialized = serializeCanvas(canvas);
    if (!saveLocalCanvas(storageId, canvas)) {
      setSaveState('error');
      setSaveError('浏览器本地存储不可用，请先导出画布以免丢失');
      toast.error('本地保存失败，请导出备份');
      return;
    }
    setSaveState('saving');
    setSaveError(null);
    const result = await saveCanvasToBackend(canvasId, canvas);
    if (sequence !== saveSequenceRef.current) return;
    if (result.synced) {
      autoSaveBaselineRef.current = serialized;
      setSaveState('synced');
      setSaveError(null);
      toast.success('画布已同步到后端');
    } else {
      setSaveState('local');
      const message = `同步失败，画布仅保存在本地：${result.error ?? '后端暂不可用'}`;
      setSaveError(message);
      toast(message);
    }
  }, [canvas, canvasId, storageId]);

  const importFile = useCallback(async (file: File) => {
    try {
      const imported = parseCanvas(await file.text());
      resetHistory(imported);
      setFitToken(value => value + 1);
      toast.success(`已导入 ${imported.nodes.length} 个节点、${imported.edges.length} 条连线`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '画布导入失败');
    }
  }, [resetHistory]);

  const exportCanvas = useCallback(() => {
    try {
      downloadCanvas(canvasId, canvas);
      toast.success('已导出 JSON Canvas 1.0 文件');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '画布导出失败');
    }
  }, [canvas, canvasId]);

  const status = initializing
    ? { label: '加载中', icon: <Loader2 size={13} className="animate-spin" />, className: 'text-gray-400' }
    : saveState === 'synced'
      ? { label: '已同步', icon: <Check size={13} />, className: 'text-green-600 dark:text-green-400' }
      : saveState === 'saving'
        ? { label: '保存中', icon: <Loader2 size={13} className="animate-spin" />, className: 'text-gray-400' }
        : saveState === 'error'
          ? { label: '本地保存失败', icon: <CloudOff size={13} />, className: 'text-red-500' }
          : { label: '仅本地', icon: <CloudOff size={13} />, className: 'text-amber-600 dark:text-amber-400' };

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-white dark:bg-zinc-950">
      <div className="safe-x flex h-10 shrink-0 items-center gap-2.5 border-b border-gray-200/80 bg-gray-50/80 dark:border-zinc-800 dark:bg-zinc-900/80">
        <Link to="/notes" className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-gray-600 hover:bg-gray-200/70 dark:text-zinc-300 dark:hover:bg-zinc-800" aria-label="返回笔记">
          <ArrowLeft size={14} />
          <span>返回笔记</span>
        </Link>
        <span className="h-3.5 w-px bg-gray-200 dark:bg-zinc-700" />
        <FileJson size={14} className="shrink-0 text-orange-500" />
        <h1 className="truncate text-xs font-semibold text-gray-900 dark:text-white">{canvasId === 'default' ? '默认画布' : canvasId}</h1>
        <p className="hidden sm:inline tabular-nums text-[11px] text-gray-400">JSON Canvas 1.0 · {canvas.nodes.length} 节点 · {canvas.edges.length} 连线</p>
        <div className={`ml-auto flex shrink-0 items-center gap-1.5 text-xs ${status.className}`} role="status" aria-live="polite">
          {status.icon}{status.label}
        </div>
      </div>
      {initializing ? (
        <div className="flex flex-1 items-center justify-center gap-2 text-sm text-gray-500 dark:text-gray-400" role="status">
          <Loader2 size={18} className="animate-spin" />
          正在加载后端画布…
        </div>
      ) : (
        <JsonCanvas
          key={storageId}
          canvasId={canvasId}
          canvas={canvas}
          onChange={changeCanvas}
          onHistoryEnd={endHistory}
          canUndo={canUndo}
          canRedo={canRedo}
          onUndo={undo}
          onRedo={redo}
          onOpenNote={noteId => navigate(`/note/${encodeURIComponent(noteId)}`)}
          onImportFile={importFile}
          onExport={exportCanvas}
          onSync={syncNow}
          saveState={saveState}
          saveError={saveError}
          fitToken={fitToken}
        />
      )}
    </div>
  );
};

export default NoteCanvasPage;
