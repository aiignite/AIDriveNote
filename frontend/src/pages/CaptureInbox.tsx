import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Archive, ArrowLeft, CheckSquare, ExternalLink, Inbox, Loader2, RefreshCw, Sparkles, X } from 'lucide-react';
import { useApp } from '../contexts/AppContext';
import { useAuth } from '../contexts/AuthContext';
import {
  CAPTURES_UPDATED_EVENT,
  captureApi,
  flushCaptureOutbox,
  normalizeCaptureList,
  type Capture,
  type CaptureStatus,
} from '../services/note/capture';
import { isNetworkError } from '../services/client';
import { listCaptures, type CaptureOutboxItem } from '../services/offline/offlineDb';

const STATUS_TABS: { key: CaptureStatus | 'all'; label: string }[] = [
  { key: 'inbox', label: '待整理' },
  { key: 'suggested', label: '已处理' },
  { key: 'filed', label: '已归档' },
  { key: 'dismissed', label: '已忽略' },
  { key: 'all', label: '全部' },
];

interface CaptureItem extends Capture {
  pending?: boolean;
  outboxId?: number;
  syncError?: string;
}

function pendingCapture(item: CaptureOutboxItem): CaptureItem {
  return {
    id: item.opId,
    source: item.payload.source,
    rawText: item.payload.rawText,
    url: item.payload.url,
    attachments: item.payload.attachments,
    dailyDate: item.payload.dailyDate,
    status: 'inbox',
    createdAt: new Date(item.createdAt).toISOString(),
    pending: true,
    outboxId: item.id,
    syncError: item.lastError,
  };
}

/** /inbox 的短捕获页签；长文蒸馏仍由原知识卡审核页负责。 */
const CaptureInbox: React.FC = () => {
  const { theme } = useApp();
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const requested = params.get('status');
  const status: CaptureStatus | 'all' = STATUS_TABS.some(tab => tab.key === requested)
    ? requested as CaptureStatus | 'all'
    : 'inbox';
  const [items, setItems] = useState<CaptureItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [targetNoteId, setTargetNoteId] = useState('');
  const selectedRef = useRef<string | null>(null);
  selectedRef.current = selectedId;

  const load = useCallback(async (spinner = false) => {
    if (!user) return;
    if (spinner) setLoading(true);
    setError('');
    let remote: Capture[] = [];
    let pending: CaptureItem[] = [];
    let loadError = '';
    // 两个来源独立等待：远端断网不能阻止本地 outbox 显示，否则离线捕获看似消失。
    const queuedPromise = listCaptures().then(
      items => ({ items, error: null as unknown | null }),
      error => ({ items: [] as CaptureOutboxItem[], error }),
    );
    try {
      remote = normalizeCaptureList(await captureApi.list(status));
    } catch (err) {
      if (!isNetworkError(err)) loadError = err instanceof Error ? err.message : '加载捕获失败';
    }
    const queued = await queuedPromise;
    if (queued.error) {
      loadError = queued.error instanceof Error ? queued.error.message : '读取离线捕获失败';
    } else {
      pending = queued.items.filter(item => item.userId === user.id).map(pendingCapture);
    }
    if (loadError && pending.length === 0) setError(loadError);
    const local = pending.filter(item => status === 'all' || item.status === status);
    const next = [...local, ...remote];
    setItems(next);
    const keepId = selectedRef.current;
    const targetId = keepId && next.some(item => item.id === keepId) ? keepId : next[0]?.id ?? null;
    setSelectedId(targetId);
    setTargetNoteId(next.find(item => item.id === targetId)?.targetNoteId ?? '');
    setLoading(false);
  }, [status, user]);

  useEffect(() => { void load(true); }, [load]);

  useEffect(() => {
    const refresh = () => void load(false);
    const online = () => {
      if (user) void flushCaptureOutbox(user.id).finally(() => void load(false));
    };
    window.addEventListener(CAPTURES_UPDATED_EVENT, refresh);
    window.addEventListener('online', online);
    return () => {
      window.removeEventListener(CAPTURES_UPDATED_EVENT, refresh);
      window.removeEventListener('online', online);
    };
  }, [load, user]);

  const selected = items.find(item => item.id === selectedId) ?? null;

  const run = async (key: string, action: () => Promise<void>) => {
    setBusy(key);
    setError('');
    setNotice('');
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败');
    } finally {
      setBusy('');
    }
  };

  const process = () => {
    if (!selected || selected.pending) return;
    void run('process', async () => {
      const result = await captureApi.process(selected.id);
      setItems(current => current.map(item => item.id === selected.id ? { ...item, ...result, status: result.status ?? 'suggested' } : item));
      setNotice('已提取待办、要点与归档建议');
    });
  };

  const file = (createNote: boolean) => {
    if (!selected || selected.pending || (!createNote && !targetNoteId.trim())) return;
    void run('file', async () => {
      const result = await captureApi.file(selected.id, createNote
        ? { createNote: true }
        : { targetNoteId: targetNoteId.trim() });
      const capture = result && 'capture' in result
        ? result.capture
        : result && 'status' in result ? result : undefined;
      setItems(current => current.map(item => item.id === selected.id
        ? { ...item, ...capture, status: capture?.status ?? 'filed', targetNoteId: capture?.targetNoteId ?? (createNote ? undefined : targetNoteId.trim()) }
        : item));
      setNotice(createNote ? '已新建笔记并归档' : '已归档到指定笔记');
    });
  };

  const dismiss = () => {
    if (!selected || selected.pending) return;
    void run('dismiss', async () => {
      const result = await captureApi.dismiss(selected.id);
      setItems(current => current.map(item => item.id === selected.id ? { ...item, ...result, status: result?.status ?? 'dismissed' } : item));
      setNotice('已忽略该捕获');
    });
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-slate-50 dark:bg-gray-950">
      <div className="shrink-0 border-b border-gray-200 bg-white px-[var(--app-gutter)] py-3 dark:border-gray-700 dark:bg-gray-900">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Link to="/notes" title="返回笔记工作台" className="flex items-center gap-1 rounded-lg border border-gray-200 px-2.5 py-1.5 text-sm text-gray-600 hover:bg-gray-50 dark:border-gray-700 dark:text-gray-300 dark:hover:bg-gray-800">
              <ArrowLeft size={15} /> <span className="hidden sm:inline">返回笔记</span>
            </Link>
            <Inbox size={20} className="text-orange-500" />
            <h1 className="text-base font-semibold text-gray-900 dark:text-gray-100">收件箱</h1>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => window.dispatchEvent(new Event('aidrivenote:open-capture'))} className="rounded-lg bg-orange-500 px-3 py-1.5 text-sm text-white hover:bg-orange-600">捕获 (⌘⇧K)</button>
            <button type="button" onClick={() => void load(true)} className="flex items-center gap-1 rounded-lg border border-gray-200 px-3 py-1.5 text-sm text-gray-600 hover:bg-gray-50 dark:border-gray-700 dark:text-gray-300 dark:hover:bg-gray-800"><RefreshCw size={14} /> 刷新</button>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <Link to="/inbox" className={`rounded-full px-3 py-1 text-sm ${theme === 'dark' ? 'bg-gray-800 text-gray-300' : 'bg-gray-100 text-gray-600'}`}>知识卡审核</Link>
          <Link to="/inbox?view=captures" className="rounded-full bg-orange-500 px-3 py-1 text-sm text-white">捕获</Link>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          {STATUS_TABS.map(tab => (
            <button key={tab.key} type="button" onClick={() => { setParams(tab.key === 'inbox' ? { view: 'captures' } : { view: 'captures', status: tab.key }); }} className={`rounded-full px-3 py-1 text-xs ${status === tab.key ? 'bg-orange-100 text-orange-700 dark:bg-orange-900/40 dark:text-orange-200' : 'bg-gray-100 text-gray-600 hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-300'}`}>
              {tab.label}
            </button>
          ))}
        </div>
        {(error || notice) && <p role={error ? 'alert' : 'status'} className={`mt-2 text-sm ${error ? 'text-red-600' : 'text-emerald-600'}`}>{error || notice}</p>}
      </div>

      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <div className="min-h-0 overflow-y-auto border-b border-gray-200 md:w-[360px] md:border-b-0 md:border-r dark:border-gray-700">
          {loading ? (
            <div className="flex items-center justify-center py-16 text-sm text-gray-500"><Loader2 size={18} className="mr-2 animate-spin" /> 加载中…</div>
          ) : items.length === 0 ? (
            <div className="px-4 py-16 text-center text-sm text-gray-500">当前筛选下没有捕获。按 ⌘⇧K 随时记录想法。</div>
          ) : items.map(item => (
            <button key={item.id} type="button" onClick={() => { setSelectedId(item.id); setTargetNoteId(item.targetNoteId ?? ''); }} className={`block w-full border-b border-gray-100 px-4 py-3 text-left hover:bg-orange-50/60 dark:border-gray-800 dark:hover:bg-gray-900 ${selectedId === item.id ? 'bg-orange-50 dark:bg-gray-900' : ''}`}>
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-sm font-medium text-gray-900 dark:text-gray-100">{item.rawText || item.url || item.attachments?.[0]?.name || '无文本捕获'}</span>
                {item.pending && <span className="shrink-0 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-700 dark:bg-amber-900/40 dark:text-amber-200">待同步</span>}
              </div>
              <p className="mt-1 line-clamp-2 text-xs text-gray-500 dark:text-gray-400">{item.rawText || item.url || '附件捕获'}</p>
              <div className="mt-2 flex items-center gap-2 text-[11px] text-gray-500"><span>{item.source}</span><span>·</span><span>{item.dailyDate || item.createdAt?.slice(0, 10) || '未知日期'}</span></div>
            </button>
          ))}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-4 md:p-6">
          {!selected ? (
            <div className="flex h-full flex-col items-center justify-center text-sm text-gray-500"><Inbox size={28} className="mb-2 text-orange-400" />选择左侧捕获查看详情</div>
          ) : (
            <div className="mx-auto max-w-3xl space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100">捕获详情</h2>
                  <p className="mt-1 text-xs text-gray-500">{selected.createdAt ? new Date(selected.createdAt).toLocaleString() : '等待同步'}</p>
                </div>
                {!selected.pending && (
                  <div className="flex flex-wrap gap-2">
                    <button type="button" onClick={process} disabled={!!busy || selected.status === 'filed' || selected.status === 'dismissed'} className="flex items-center gap-1 rounded-lg bg-orange-600 px-3 py-2 text-sm text-white hover:bg-orange-700 disabled:opacity-50"><Sparkles size={14} /> 处理</button>
                    <button type="button" onClick={dismiss} disabled={!!busy || selected.status === 'dismissed'} className="flex items-center gap-1 rounded-lg border border-gray-200 px-3 py-2 text-sm text-gray-600 hover:bg-gray-50 disabled:opacity-50 dark:border-gray-700 dark:text-gray-300 dark:hover:bg-gray-800"><X size={14} /> 忽略</button>
                  </div>
                )}
              </div>

              {selected.pending && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800 dark:border-amber-900/50 dark:bg-amber-900/20 dark:text-amber-200">
                  此捕获已安全保存在本机，联网后会按入队顺序自动上传。上传完成前不能处理或归档。
                  {selected.syncError && <p className="mt-1 text-xs">{selected.syncError}</p>}
                </div>
              )}

              <section className="rounded-xl border border-gray-200 bg-white p-4 dark:border-gray-700 dark:bg-gray-900">
                <h3 className="mb-2 text-sm font-semibold text-gray-800 dark:text-gray-200">原文</h3>
                <p className="whitespace-pre-wrap break-words text-sm leading-6 text-gray-700 dark:text-gray-300">{selected.rawText || '无文本'}</p>
                {selected.url && <a href={selected.url} target="_blank" rel="noreferrer" className="mt-3 inline-flex items-center gap-1 text-sm text-orange-600 hover:underline"><ExternalLink size={13} /> {selected.url}</a>}
                {selected.attachments?.map((attachment, index) => (
                  <a key={`${attachment.name}-${index}`} href={attachment.dataUrl} download={attachment.name} className="mt-3 flex items-center gap-1 text-sm text-orange-600 hover:underline"><Archive size={13} /> {attachment.name}</a>
                ))}
              </section>

              {selected.aiSuggestion != null && (
                <section className="rounded-xl border border-gray-200 bg-white p-4 dark:border-gray-700 dark:bg-gray-900">
                  <h3 className="mb-2 text-sm font-semibold text-gray-800 dark:text-gray-200">处理建议</h3>
                  <pre className="max-h-80 overflow-auto whitespace-pre-wrap text-xs leading-5 text-gray-600 dark:text-gray-300">{typeof selected.aiSuggestion === 'string' ? selected.aiSuggestion : JSON.stringify(selected.aiSuggestion, null, 2)}</pre>
                </section>
              )}

              {!selected.pending && selected.status !== 'dismissed' && selected.status !== 'filed' && (
                <section className="rounded-xl border border-gray-200 bg-white p-4 dark:border-gray-700 dark:bg-gray-900">
                  <h3 className="mb-2 text-sm font-semibold text-gray-800 dark:text-gray-200">归档到笔记</h3>
                  <div className="flex flex-wrap gap-2">
                    <input value={targetNoteId} onChange={event => setTargetNoteId(event.target.value)} placeholder="目标笔记 ID" className="min-w-0 flex-1 rounded-lg border border-gray-200 px-3 py-2 text-sm outline-none focus:border-orange-400 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100" />
                    <button type="button" onClick={() => file(false)} disabled={!!busy || !targetNoteId.trim()} className="flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-2 text-sm text-white hover:bg-emerald-700 disabled:opacity-50"><CheckSquare size={14} /> 归档</button>
                    <button type="button" onClick={() => file(true)} disabled={!!busy} className="rounded-lg border border-emerald-300 px-3 py-2 text-sm text-emerald-700 hover:bg-emerald-50 disabled:opacity-50 dark:border-emerald-800 dark:text-emerald-300">新建笔记并归档</button>
                  </div>
                  {selected.targetNoteId && <Link to={`/note/${selected.targetNoteId}`} className="mt-2 inline-block text-xs text-orange-600 hover:underline">打开建议归属笔记</Link>}
                </section>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default CaptureInbox;
