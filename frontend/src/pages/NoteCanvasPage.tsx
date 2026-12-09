import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  ChevronDown,
  CloudOff,
  FileJson,
  Loader2,
  Pencil,
  Plus,
  Trash2,
} from 'lucide-react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import JsonCanvas, { type CanvasSaveState } from '../components/note/JsonCanvas';
import { useCanvasHistory } from '../hooks/useCanvasHistory';
import { readCachedUser } from '../services/client';
import {
  canvasDocumentsEqual,
  deleteCanvas,
  isLocalCanvasDirty,
  listCanvases,
  loadCanvasFromBackend,
  loadLocalCanvas,
  parseCanvas,
  removeLocalCanvas,
  renameCanvas,
  resolveInitialCanvasLoad,
  saveCanvasToBackend,
  saveLocalCanvasSerialized,
  serializeCanvas,
  setLocalCanvasDirty,
  type CanvasDocument,
  type CanvasListItem,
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

function generateCanvasSlug(): string {
  const stamp = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 6);
  return `canvas-${stamp}-${rand}`;
}

/** JSON Canvas 页面；支持多画布切换/新建/重命名/删除与未同步本地草稿防丢恢复。 */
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
  const latestCanvasRef = useRef(canvas);
  latestCanvasRef.current = canvas;

  const [loadedStorageId, setLoadedStorageId] = useState<string | null>(null);
  const [initializing, setInitializing] = useState(true);
  const [saveState, setSaveState] = useState<CanvasSaveState>('local');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [fitToken, setFitToken] = useState(0);
  const [canvasName, setCanvasName] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState('');
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [canvasList, setCanvasList] = useState<CanvasListItem[]>([]);
  const [listLoading, setListLoading] = useState(false);
  const [newCanvasName, setNewCanvasName] = useState('');
  const switcherRef = useRef<HTMLDivElement>(null);

  const saveSequenceRef = useRef(0);
  const [baselineRevision, setBaselineRevision] = useState(0);
  const hasBackendRecordRef = useRef(false);
  const localTimerRef = useRef<number | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const pendingBackendFlushRef = useRef<{ canvasId: string; storageId: string; document: CanvasDocument } | null>(null);
  const autoSaveBaselineRef = useRef<CanvasDocument>(canvas);

  const refreshCanvasList = useCallback(async () => {
    setListLoading(true);
    try {
      const items = await listCanvases(100);
      setCanvasList(items);
    } catch {
      // 离线时允许列表为空，不打断当前画布编辑
    } finally {
      setListLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!switcherOpen) return;
    void refreshCanvasList();
    const closeOutside = (event: PointerEvent) => {
      if (!switcherRef.current?.contains(event.target as Node)) {
        setSwitcherOpen(false);
      }
    };
    document.addEventListener('pointerdown', closeOutside, true);
    return () => document.removeEventListener('pointerdown', closeOutside, true);
  }, [switcherOpen, refreshCanvasList]);

  // 组件卸载或切换画布前，自动冲刷尚未写入 localStorage 与后端的挂起修改，防止点“返回笔记”丢失
  const flushPendingSave = useCallback(() => {
    const pending = pendingBackendFlushRef.current;
    if (!pending) return;
    pendingBackendFlushRef.current = null;
    if (localTimerRef.current !== null) {
      window.clearTimeout(localTimerRef.current);
      localTimerRef.current = null;
    }
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    try {
      const serialized = serializeCanvas(pending.document);
      saveLocalCanvasSerialized(pending.storageId, serialized);
      setLocalCanvasDirty(pending.storageId, true);
    } catch {
      return;
    }
    void saveCanvasToBackend(pending.canvasId, pending.document).then(result => {
      if (result.synced) {
        setLocalCanvasDirty(pending.storageId, false);
      }
    });
  }, []);

  useEffect(() => () => {
    flushPendingSave();
  }, [flushPendingSave]);

  useEffect(() => {
    if (saveState !== 'saving') return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      flushPendingSave();
      event.preventDefault();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [saveState, flushPendingSave]);

  useEffect(() => {
    flushPendingSave();
    let cancelled = false;
    const sequence = ++saveSequenceRef.current;
    const localDraft = loadLocalCanvas(storageId);
    const localDirty = isLocalCanvasDirty(storageId);
    setLoadedStorageId(null);
    setInitializing(true);
    setRenaming(false);
    hasBackendRecordRef.current = false;
    setCanvasName(null);
    setSaveState('local');
    setSaveError(null);
    autoSaveBaselineRef.current = localDraft ?? { nodes: [], edges: [] };

    // 后端加载完成后，若存在未同步的本地脏草稿，优先保留本地草稿并把后端旧版压入撤销历史栈
    void loadCanvasFromBackend(canvasId).then(result => {
      if (cancelled || sequence !== saveSequenceRef.current) return;
      const resolved = resolveInitialCanvasLoad({
        backendDocument: result.document,
        localDraft,
        localDirty,
      });
      hasBackendRecordRef.current = Boolean(result.document);
      resetHistory(resolved.document, resolved.initialPast);
      autoSaveBaselineRef.current = resolved.baselineDocument;
      setCanvasName(result.name ?? null);
      if (resolved.recoveredDirtyDraft) {
        setSaveState('local');
        setSaveError(null);
        toast('已恢复上次未同步的本地画布修改，正在自动同步…');
      } else if (result.document) {
        setLocalCanvasDirty(storageId, false);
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
  }, [canvasId, storageId, resetHistory, flushPendingSave]);

  // 双级防抖持久化：localStorage 180ms（避免 60fps 拖拽每帧同步序列化阻塞主线程），后端 PUT 700ms
  useEffect(() => {
    if (initializing || loadedStorageId !== storageId) return;
    if (canvasDocumentsEqual(canvas, autoSaveBaselineRef.current)) {
      pendingBackendFlushRef.current = null;
      if (hasBackendRecordRef.current) {
        saveLocalCanvasSerialized(storageId, serializeCanvas(canvas));
        setLocalCanvasDirty(storageId, false);
        setSaveState('synced');
        setSaveError(null);
      }
      return;
    }
    const sequence = ++saveSequenceRef.current;
    const snapshot = canvas;
    pendingBackendFlushRef.current = { canvasId, storageId, document: snapshot };
    setSaveError(null);
    setSaveState('saving');

    const localTimer = window.setTimeout(() => {
      localTimerRef.current = null;
      const serialized = serializeCanvas(snapshot);
      if (!saveLocalCanvasSerialized(storageId, serialized)) {
        setSaveState('error');
        setSaveError('浏览器本地存储不可用，请先导出画布以免丢失');
        return;
      }
      setLocalCanvasDirty(storageId, true);
    }, 180);
    localTimerRef.current = localTimer;

    const backendTimer = window.setTimeout(() => {
      saveTimerRef.current = null;
      const serialized = serializeCanvas(snapshot);
      if (!saveLocalCanvasSerialized(storageId, serialized)) {
        setSaveState('error');
        setSaveError('浏览器本地存储不可用，请先导出画布以免丢失');
        return;
      }
      setLocalCanvasDirty(storageId, true);
      void saveCanvasToBackend(canvasId, snapshot).then(result => {
        if (result.synced) {
          hasBackendRecordRef.current = true;
          autoSaveBaselineRef.current = snapshot;
          // 若 PUT 飞行途中用户执行了 Undo/编辑，立即触发下一轮收敛保存而非误标为已同步
          if (!canvasDocumentsEqual(latestCanvasRef.current, snapshot)) {
            setBaselineRevision(rev => rev + 1);
            return;
          }
          if (sequence !== saveSequenceRef.current) return;
          pendingBackendFlushRef.current = null;
          setLocalCanvasDirty(storageId, false);
          setSaveState('synced');
          setSaveError(null);
        } else if (sequence === saveSequenceRef.current) {
          pendingBackendFlushRef.current = null;
          setSaveState('local');
          setSaveError(`同步失败，画布仅保存在本地：${result.error ?? '后端暂不可用'}`);
        }
      });
    }, 700);
    saveTimerRef.current = backendTimer;

    return () => {
      window.clearTimeout(localTimer);
      window.clearTimeout(backendTimer);
      if (localTimerRef.current === localTimer) localTimerRef.current = null;
      if (saveTimerRef.current === backendTimer) saveTimerRef.current = null;
    };
  }, [canvas, canvasId, storageId, loadedStorageId, initializing, baselineRevision]);

  // 拖拽/输入手势结束时立刻落盘到 localStorage，兼顾流畅帧率与断电安全
  const handleHistoryEnd = useCallback(() => {
    endHistory();
    if (localTimerRef.current !== null) {
      window.clearTimeout(localTimerRef.current);
      localTimerRef.current = null;
      try {
        saveLocalCanvasSerialized(storageId, serializeCanvas(latestCanvasRef.current));
        if (!canvasDocumentsEqual(latestCanvasRef.current, autoSaveBaselineRef.current)) {
          setLocalCanvasDirty(storageId, true);
        }
      } catch {
        // ignore
      }
    }
  }, [endHistory, storageId]);

  const syncNow = useCallback(async () => {
    if (localTimerRef.current !== null) {
      window.clearTimeout(localTimerRef.current);
      localTimerRef.current = null;
    }
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    pendingBackendFlushRef.current = null;
    const sequence = ++saveSequenceRef.current;
    const serialized = serializeCanvas(canvas);
    if (!saveLocalCanvasSerialized(storageId, serialized)) {
      setSaveState('error');
      setSaveError('浏览器本地存储不可用，请先导出画布以免丢失');
      toast.error('本地保存失败，请导出备份');
      return;
    }
    setLocalCanvasDirty(storageId, true);
    setSaveState('saving');
    setSaveError(null);
    const result = await saveCanvasToBackend(canvasId, canvas);
    if (sequence !== saveSequenceRef.current) return;
    if (result.synced) {
      hasBackendRecordRef.current = true;
      autoSaveBaselineRef.current = canvas;
      setLocalCanvasDirty(storageId, false);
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

  const commitRename = useCallback(async () => {
    const trimmed = renameDraft.trim();
    const targetName = trimmed ? trimmed.slice(0, 120) : null;
    setRenaming(false);
    if (targetName === (canvasName ?? null)) return;
    try {
      // 若后端尚未创建该画布记录，先幂等写入当前文档再更新名称
      if (saveState !== 'synced') {
        const synced = await saveCanvasToBackend(canvasId, latestCanvasRef.current);
        if (synced.synced) {
          autoSaveBaselineRef.current = latestCanvasRef.current;
          setLocalCanvasDirty(storageId, false);
          setSaveState('synced');
        }
      }
      const updated = await renameCanvas(canvasId, targetName);
      setCanvasName(updated.name ?? targetName);
      toast.success(targetName ? '已重命名画布' : '已恢复默认名称');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '重命名失败');
    }
  }, [canvasId, canvasName, renameDraft, saveState, storageId]);

  const handleCreateCanvas = useCallback(async () => {
    const nextId = generateCanvasSlug();
    const title = newCanvasName.trim().slice(0, 120) || null;
    setNewCanvasName('');
    setSwitcherOpen(false);
    try {
      await saveCanvasToBackend(nextId, { nodes: [], edges: [] });
      if (title) await renameCanvas(nextId, title);
    } catch {
      // 离线模式下也允许直接跳转到新画布本地编辑
    }
    navigate(`/canvas/${encodeURIComponent(nextId)}`);
  }, [navigate, newCanvasName]);

  const handleDeleteCurrentCanvas = useCallback(async () => {
    if (canvasId === 'default') {
      toast.error('默认画布不可删除，可清空其中节点');
      return;
    }
    if (typeof window !== 'undefined' && !window.confirm(`确定删除画布「${canvasName || canvasId}」吗？`)) {
      return;
    }
    pendingBackendFlushRef.current = null;
    setSwitcherOpen(false);
    try {
      await deleteCanvas(canvasId);
      removeLocalCanvas(storageId);
      toast.success('已删除画布');
      navigate('/canvas');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '删除画布失败');
    }
  }, [canvasId, canvasName, navigate, storageId]);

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

  const displayTitle = canvasName || (canvasId === 'default' ? '默认画布' : canvasId);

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
      <div className="safe-x relative flex h-10 shrink-0 items-center gap-2 border-b border-gray-200/80 bg-gray-50/80 dark:border-zinc-800 dark:bg-zinc-900/80">
        <Link to="/notes" className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-gray-600 hover:bg-gray-200/70 dark:text-zinc-300 dark:hover:bg-zinc-800" aria-label="返回笔记">
          <ArrowLeft size={14} />
          <span>返回笔记</span>
        </Link>
        <span className="h-3.5 w-px bg-gray-200 dark:bg-zinc-700" />
        <FileJson size={14} className="shrink-0 text-orange-500" />

        {renaming ? (
          <input
            autoFocus
            value={renameDraft}
            maxLength={120}
            onChange={event => setRenameDraft(event.target.value)}
            onBlur={() => void commitRename()}
            onKeyDown={event => {
              if (event.key === 'Escape') setRenaming(false);
              if (event.key === 'Enter') void commitRename();
            }}
            className="h-7 w-44 rounded-md border border-orange-400 bg-white px-2 text-xs font-semibold text-gray-900 outline-none dark:bg-zinc-900 dark:text-white"
            placeholder={canvasId === 'default' ? '默认画布' : canvasId}
            aria-label="重命名画布"
          />
        ) : (
          <div ref={switcherRef} className="relative flex min-w-0 items-center gap-1">
            <button
              type="button"
              onClick={() => setSwitcherOpen(value => !value)}
              aria-expanded={switcherOpen}
              aria-label="切换或管理画布"
              className="inline-flex max-w-[14rem] items-center gap-1 rounded-md px-1.5 py-1 text-xs font-semibold text-gray-900 hover:bg-gray-200/70 dark:text-white dark:hover:bg-zinc-800"
            >
              <span className="truncate">{displayTitle}</span>
              <ChevronDown size={13} className="shrink-0 text-gray-400" />
            </button>
            <button
              type="button"
              onClick={() => { setRenameDraft(canvasName ?? (canvasId === 'default' ? '' : canvasId)); setRenaming(true); }}
              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-gray-400 hover:bg-gray-200/70 hover:text-gray-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
              aria-label="编辑画布名称"
              title="重命名当前画布"
            >
              <Pencil size={12} />
            </button>

            {switcherOpen && (
              <div
                role="dialog"
                aria-label="画布列表与管理"
                className="absolute left-0 top-9 z-40 w-72 rounded-xl border border-gray-200 bg-white p-2 shadow-2xl dark:border-zinc-700 dark:bg-zinc-900"
              >
                <div className="mb-1.5 flex items-center gap-1.5">
                  <input
                    value={newCanvasName}
                    maxLength={120}
                    onChange={event => setNewCanvasName(event.target.value)}
                    onKeyDown={event => { if (event.key === 'Enter') void handleCreateCanvas(); }}
                    placeholder="新画布名称（可选）"
                    aria-label="新画布名称"
                    className="h-8 min-w-0 flex-1 rounded-lg border border-gray-200 bg-gray-50 px-2.5 text-xs text-gray-800 outline-none focus:border-orange-400 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
                  />
                  <button
                    type="button"
                    onClick={() => void handleCreateCanvas()}
                    className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg bg-orange-500 px-2.5 text-xs font-medium text-white hover:bg-orange-600"
                  >
                    <Plus size={13} />新建
                  </button>
                </div>

                <div className="max-h-56 space-y-0.5 overflow-y-auto py-1">
                  {listLoading && (
                    <div className="flex items-center justify-center gap-1.5 py-4 text-xs text-gray-400">
                      <Loader2 size={13} className="animate-spin" />加载画布列表…
                    </div>
                  )}
                  {!listLoading && !canvasList.some(item => item.canvasId === 'default') && (
                    <button
                      type="button"
                      onClick={() => { setSwitcherOpen(false); navigate('/canvas'); }}
                      className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs ${canvasId === 'default' ? 'bg-orange-50 font-semibold text-orange-700 dark:bg-orange-950/40 dark:text-orange-300' : 'text-gray-700 hover:bg-gray-100 dark:text-zinc-200 dark:hover:bg-zinc-800'}`}
                    >
                      <span className="truncate">默认画布</span>
                      <span className="text-[10px] text-gray-400">default</span>
                    </button>
                  )}
                  {!listLoading && canvasList.map(item => {
                    const active = item.canvasId === canvasId;
                    const label = item.name || (item.canvasId === 'default' ? '默认画布' : item.canvasId);
                    return (
                      <button
                        key={item.canvasId}
                        type="button"
                        onClick={() => {
                          setSwitcherOpen(false);
                          navigate(item.canvasId === 'default' ? '/canvas' : `/canvas/${encodeURIComponent(item.canvasId)}`);
                        }}
                        className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs ${active ? 'bg-orange-50 font-semibold text-orange-700 dark:bg-orange-950/40 dark:text-orange-300' : 'text-gray-700 hover:bg-gray-100 dark:text-zinc-200 dark:hover:bg-zinc-800'}`}
                      >
                        <span className="truncate">{label}</span>
                        <span className="shrink-0 tabular-nums text-[10px] text-gray-400">
                          {item.document.nodeCount} 节点 · {item.document.edgeCount} 线
                        </span>
                      </button>
                    );
                  })}
                </div>

                {canvasId !== 'default' && (
                  <div className="mt-1 border-t border-gray-100 pt-1.5 dark:border-zinc-800">
                    <button
                      type="button"
                      onClick={() => void handleDeleteCurrentCanvas()}
                      className="flex h-8 w-full items-center justify-center gap-1.5 rounded-lg text-xs text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40"
                    >
                      <Trash2 size={13} />删除当前画布
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        <p className="hidden sm:inline tabular-nums text-[11px] text-gray-400">
          JSON Canvas 1.0 · {canvas.nodes.length} 节点 · {canvas.edges.length} 连线
        </p>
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
          onHistoryEnd={handleHistoryEnd}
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
