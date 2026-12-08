/**
 * 本地同步设置页（/settings/sync）—— 单卡极简架构（ponytail ultra）。
 *
 * 核心体验：
 * 1. 只绑定一个任意本地文件夹（不锁目录名），即刻打通本机磁盘与数据库；
 * 2. 开启「自动保持同步」后：应用内保存 8 秒自动落盘，外部编辑器切回窗口 15 秒节流自动拉取；
 * 3. 状态区浓缩为单行摘要，仅在出现冲突、保护拦截或异常时按需展开路径清单；
 * 4. 低频需求（指定单文件夹范围、本地文件保护模式、只读差异检查）统一收入折叠「高级选项」。
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  FolderOpen,
  FolderSync,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Unplug,
} from 'lucide-react';
import toast from 'react-hot-toast';
import ConfirmDialog from '../../components/ConfirmDialog';
import { useApp } from '../../contexts/AppContext';
import { useAuth } from '../../contexts/AuthContext';
import { noteFolderApi, type NoteFolder } from '../../services/note';
import { buildFolderPath } from '../../utils/noteNativeExport';
import {
  ensurePermission,
  isSupported,
  pickDirectory,
  queryPermission,
  type SyncDirectoryHandle,
} from '../../services/sync/folderAccess';
import {
  KB_PRESET_IGNORE,
  KB_PRESET_PROTECT,
  SYNC_CONFIG_EVENT,
  loadSyncConfig,
  resolveUnifiedSyncView,
  updateUnifiedSyncConfig,
  type SyncStrategy,
  type UnifiedSyncView,
} from '../../services/sync/kbConfig';
import {
  bindUnifiedFolder,
  countSyncChanges,
  disconnectUnifiedFolder,
  loadActiveSyncHandle,
  runUnifiedSync,
  useUnifiedSyncState,
} from '../../services/sync/syncCoordinator';

function formatSyncTime(iso: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const diffSec = Math.floor((Date.now() - date.getTime()) / 1000);
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  const sameDay = date.toDateString() === new Date().toDateString();
  return sameDay
    ? date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
    : date.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function parseRuleLines(raw: string): string[] {
  return raw
    .split(/[\n,]+/)
    .map((line) => line.trim())
    .filter(Boolean);
}

const SyncSettingsPage: React.FC = () => {
  const { theme, bumpNotesRefresh } = useApp();
  const { user } = useAuth();
  const isDark = theme === 'dark';
  const supported = isSupported();
  const runtime = useUnifiedSyncState();

  const [view, setView] = useState<UnifiedSyncView>(() => resolveUnifiedSyncView());
  const [handle, setHandle] = useState<SyncDirectoryHandle | null>(null);
  const [permissionGranted, setPermissionGranted] = useState(false);
  const [checkingHandle, setCheckingHandle] = useState(true);
  const [folders, setFolders] = useState<NoteFolder[]>([]);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [ignoreDraft, setIgnoreDraft] = useState(() => view.ignore.join('\n'));
  const [protectDraft, setProtectDraft] = useState(() => view.protect.join('\n'));

  const refreshViewAndHandle = useCallback(async () => {
    const cfg = loadSyncConfig();
    const nextView = resolveUnifiedSyncView(cfg);
    setView(nextView);
    setIgnoreDraft(nextView.ignore.join('\n'));
    setProtectDraft(nextView.protect.join('\n'));

    if (!supported) {
      setCheckingHandle(false);
      return;
    }
    const { handle: activeHandle } = await loadActiveSyncHandle(cfg);
    setHandle(activeHandle);
    setPermissionGranted(activeHandle ? await queryPermission(activeHandle) : false);
    setCheckingHandle(false);
  }, [supported]);

  useEffect(() => {
    void refreshViewAndHandle();
    const onConfigChange = () => {
      const nextView = resolveUnifiedSyncView();
      setView(nextView);
    };
    window.addEventListener(SYNC_CONFIG_EVENT, onConfigChange);
    return () => window.removeEventListener(SYNC_CONFIG_EVENT, onConfigChange);
  }, [refreshViewAndHandle]);

  useEffect(() => {
    void noteFolderApi.list()
      .then((list) => setFolders(list.filter((f) => !f.isEncrypted)))
      .catch(() => { /* 文件夹列表拉取失败不阻塞主流程 */ });
  }, []);

  const folderOptions = useMemo(() => {
    return folders
      .map((folder) => ({
        id: folder.id,
        name: folder.name,
        path: buildFolderPath(folder.id, folders) || folder.name,
      }))
      .sort((a, b) => a.path.localeCompare(b.path, 'zh-CN'));
  }, [folders]);

  const triggerSyncNow = useCallback(async (mode: 'apply' | 'compare' = 'apply') => {
    if (!user?.id) {
      toast.error('未获取到当前用户信息，请重新登录后再试');
      return;
    }
    try {
      const report = await runUnifiedSync({
        userId: user.id,
        mode,
        trigger: 'manual',
        requestInGesture: true,
        onRemoteMutated: () => bumpNotesRefresh({ fromLocalSync: true }),
      });
      if (!report) return;
      setPermissionGranted(true);
      const changes = countSyncChanges(report);
      if (mode === 'compare') {
        toast.success(changes === 0 ? '本地与数据库完全一致' : `检查完成：发现 ${changes} 项差异`);
      } else if (report.errors.length > 0) {
        toast.error(`同步完成，但有 ${report.errors.length} 项提示需留意`);
      } else {
        toast.success(changes === 0 ? '已是最新，无需更新' : `同步完成：共处理 ${changes} 项`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '同步失败，请稍后重试');
    }
  }, [user?.id, bumpNotesRefresh]);

  const handleChooseFolder = useCallback(async () => {
    try {
      const picked = await pickDirectory('notes', 'documents');
      if (!picked) return;
      const granted = await ensurePermission(picked, { requestInGesture: true });
      await bindUnifiedFolder(picked);
      setHandle(picked);
      setPermissionGranted(granted);
      setView(resolveUnifiedSyncView());
      toast.success(`已连接本地文件夹「${picked.name}」`);
      if (granted && user?.id) {
        await triggerSyncNow('apply');
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '选择文件夹失败');
    }
  }, [user?.id, triggerSyncNow]);

  const handleReauthorize = useCallback(async () => {
    if (!handle) {
      await handleChooseFolder();
      return;
    }
    const granted = await ensurePermission(handle, { requestInGesture: true });
    setPermissionGranted(granted);
    if (!granted) {
      toast.error('未获得文件夹读写授权');
      return;
    }
    toast.success('已恢复读写授权');
    await triggerSyncNow('apply');
  }, [handle, handleChooseFolder, triggerSyncNow]);

  const handleDisconnect = useCallback(async () => {
    setConfirmDisconnect(false);
    await disconnectUnifiedFolder();
    setHandle(null);
    setPermissionGranted(false);
    setView(resolveUnifiedSyncView());
    toast.success('已断开本地文件夹连接');
  }, []);

  const handleToggleAutoSync = (checked: boolean) => {
    updateUnifiedSyncConfig({ autoSync: checked });
    setView(resolveUnifiedSyncView());
    toast.success(checked ? '已开启自动保持同步' : '已切换为仅手动同步');
  };

  const handleScopeChange = (folderId: string) => {
    if (!folderId) {
      updateUnifiedSyncConfig({ rootFolderId: null, rootFolderName: '' });
    } else {
      const target = folderOptions.find((f) => f.id === folderId);
      updateUnifiedSyncConfig({
        rootFolderId: folderId,
        rootFolderName: target?.path ?? target?.name ?? '',
      });
    }
    setView(resolveUnifiedSyncView());
  };

  const handleStrategyChange = (strategy: SyncStrategy) => {
    updateUnifiedSyncConfig({ strategy });
    setView(resolveUnifiedSyncView());
  };

  const commitRules = (nextIgnoreRaw: string, nextProtectRaw: string) => {
    updateUnifiedSyncConfig({
      ignore: parseRuleLines(nextIgnoreRaw),
      protect: parseRuleLines(nextProtectRaw),
    });
    setView(resolveUnifiedSyncView());
  };

  const handleResetRules = () => {
    const ig = KB_PRESET_IGNORE.join('\n');
    const pr = KB_PRESET_PROTECT.join('\n');
    setIgnoreDraft(ig);
    setProtectDraft(pr);
    commitRules(ig, pr);
    toast.success('已恢复默认忽略与保护规则');
  };

  const boundDirName = handle?.name || view.localDirName;
  const isBound = Boolean(boundDirName);
  const handleLost = !handle && Boolean(view.localDirName);
  const needsAuth = Boolean(handle) && (!permissionGranted || runtime.needsReauth);

  const report = runtime.lastReport;
  const issueItems = useMemo(() => {
    if (!report) return [];
    const items: { badge: string; tone: 'amber' | 'red'; text: string }[] = [];
    for (const err of report.errors) {
      items.push({ badge: '提示', tone: 'red', text: `${err.path}：${err.message}` });
    }
    for (const path of report.conflicts) {
      items.push({ badge: '冲突副本', tone: 'amber', text: `两端同时修改，本地版本已另存为 ${path}` });
    }
    for (const path of report.skippedLocalChanges) {
      items.push({ badge: '未覆盖', tone: 'amber', text: `首次对账发现同名差异文件，已跳过保护：${path}` });
    }
    for (const path of report.blockedByProtection) {
      items.push({ badge: '只读保护', tone: 'amber', text: `命中保护目录，未写回本地：${path}` });
    }
    return items;
  }, [report]);

  const effectiveLastSyncAt = runtime.lastSyncAt || view.lastSyncAt;
  const effectiveSummary = runtime.lastSummary || view.lastSummary;
  const formattedTime = formatSyncTime(effectiveLastSyncAt);

  return (
    <div className="h-full overflow-y-auto px-4 py-6 sm:px-8">
      <div className="mx-auto max-w-3xl space-y-5">
        {/* 页头 */}
        <div>
          <h2 className={`text-lg font-bold tracking-tight ${isDark ? 'text-white' : 'text-gray-900'}`}>
            本地文件夹同步
          </h2>
          <p className={`mt-1 text-sm ${isDark ? 'text-zinc-400' : 'text-gray-500'}`}>
            连接一个本机文件夹，让磁盘文件与数据库中的笔记目录保持自动双向同步。
          </p>
        </div>

        {/* 浏览器兼容性兜底 */}
        {!supported && (
          <div className={`rounded-2xl border p-4 text-sm ${
            isDark
              ? 'border-amber-900/60 bg-amber-950/30 text-amber-200'
              : 'border-amber-200 bg-amber-50 text-amber-900'
          }`}>
            <div className="flex items-start gap-2.5">
              <AlertTriangle size={18} className="mt-0.5 shrink-0 text-amber-500" />
              <div>
                <p className="font-medium">当前浏览器环境不支持直接读写本机文件夹</p>
                <p className="mt-1 text-xs opacity-85">
                  请使用桌面版 Chrome 或 Edge（需在 HTTPS 或 localhost 下访问）以启用本地文件夹同步。
                </p>
              </div>
            </div>
          </div>
        )}

        {/* 单卡核心容器 */}
        <section className={`rounded-2xl border shadow-sm ${
          isDark ? 'border-zinc-800 bg-zinc-900' : 'border-gray-200 bg-white'
        }`}>
          {/* 1. 连接主栏 */}
          <div className="p-5 sm:p-6">
            {checkingHandle ? (
              <div className={`flex items-center gap-2 text-sm ${isDark ? 'text-zinc-400' : 'text-gray-500'}`}>
                <Loader2 size={16} className="animate-spin text-orange-500" />
                正在读取本地目录连接状态…
              </div>
            ) : !isBound ? (
              <div className="flex flex-col items-start justify-between gap-4 sm:flex-row sm:items-center">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <FolderOpen size={19} className="text-orange-500" />
                    <span className={`text-base font-semibold ${isDark ? 'text-zinc-100' : 'text-gray-900'}`}>
                      尚未连接本地文件夹
                    </span>
                  </div>
                  <p className={`text-xs leading-relaxed ${isDark ? 'text-zinc-400' : 'text-gray-500'}`}>
                    可选择任意新建空目录或已有笔记目录（如 Obsidian / VS Code 工作区），自动同步 Markdown、富文本、导图与流程图。
                  </p>
                </div>
                <button
                  type="button"
                  disabled={!supported}
                  onClick={() => void handleChooseFolder()}
                  className="shrink-0 inline-flex items-center gap-2 rounded-xl bg-orange-600 px-4 py-2.5 text-sm font-medium text-white shadow-sm transition-colors hover:bg-orange-700 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <FolderOpen size={16} />
                  选择本地文件夹
                </button>
              </div>
            ) : (
              <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <FolderSync size={19} className="shrink-0 text-orange-500" />
                    <span className={`truncate font-mono text-base font-semibold ${isDark ? 'text-white' : 'text-gray-900'}`}>
                      {boundDirName}
                    </span>
                    {handleLost ? (
                      <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                        句柄已失效，需重新选择
                      </span>
                    ) : needsAuth ? (
                      <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                        待恢复读写授权
                      </span>
                    ) : (
                      <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                        已连接
                      </span>
                    )}
                    {view.rootFolderId && (
                      <span className={`rounded-full px-2 py-0.5 text-xs ${
                        isDark ? 'bg-zinc-800 text-zinc-300' : 'bg-gray-100 text-gray-600'
                      }`}>
                        范围：{view.rootFolderName || '指定文件夹'}
                      </span>
                    )}
                    {view.strategy === 'kb' && (
                      <span className="rounded-full bg-blue-50 px-2 py-0.5 text-xs text-blue-700 dark:bg-blue-950/50 dark:text-blue-300">
                        本地保护模式
                      </span>
                    )}
                  </div>
                  <p className={`text-xs ${isDark ? 'text-zinc-400' : 'text-gray-500'}`}>
                    {handleLost
                      ? '浏览器清理了站点句柄缓存，请重新指向该目录即可恢复增量基线。'
                      : needsAuth
                        ? '浏览器重启后需点击一次按钮确认读写权限，确认后本会话内自动静默同步。'
                        : '左侧笔记栏顶部的同步图标已联动启用，随时可一键触发或自动保持一致。'}
                  </p>
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  {handleLost ? (
                    <button
                      type="button"
                      disabled={!supported || runtime.busy}
                      onClick={() => void handleChooseFolder()}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-orange-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-orange-700 disabled:opacity-50"
                    >
                      <FolderOpen size={14} />
                      重新绑定目录
                    </button>
                  ) : needsAuth ? (
                    <button
                      type="button"
                      disabled={!supported || runtime.busy}
                      onClick={() => void handleReauthorize()}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-amber-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-amber-700 disabled:opacity-50"
                    >
                      <ShieldCheck size={14} />
                      恢复授权并同步
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={!supported || runtime.busy}
                      onClick={() => void triggerSyncNow('apply')}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-orange-600 px-4 py-2 text-xs font-medium text-white shadow-sm transition-colors hover:bg-orange-700 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {runtime.busy ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
                      {runtime.busy ? '同步中…' : '立即同步'}
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={!supported || runtime.busy}
                    onClick={() => void handleChooseFolder()}
                    className={`rounded-xl border px-3 py-2 text-xs font-medium transition-colors disabled:opacity-50 ${
                      isDark
                        ? 'border-zinc-700 text-zinc-200 hover:bg-zinc-800'
                        : 'border-gray-200 text-gray-700 hover:bg-gray-50'
                    }`}
                  >
                    更换
                  </button>
                  <button
                    type="button"
                    disabled={runtime.busy}
                    onClick={() => setConfirmDisconnect(true)}
                    title="断开本地文件夹连接"
                    className={`inline-flex items-center gap-1 rounded-xl border px-3 py-2 text-xs font-medium transition-colors disabled:opacity-50 ${
                      isDark
                        ? 'border-zinc-700 text-zinc-400 hover:border-red-900/60 hover:bg-red-950/30 hover:text-red-300'
                        : 'border-gray-200 text-gray-500 hover:border-red-200 hover:bg-red-50 hover:text-red-600'
                    }`}
                  >
                    <Unplug size={13} />
                    断开
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* 2. 自动保持同步开关（绑定后展示） */}
          {isBound && (
            <div className={`flex items-center justify-between gap-4 border-t px-5 py-4 sm:px-6 ${
              isDark ? 'border-zinc-800' : 'border-gray-100'
            }`}>
              <div className="min-w-0">
                <p className={`text-sm font-medium ${isDark ? 'text-zinc-100' : 'text-gray-900'}`}>
                  自动保持同步
                </p>
                <p className={`mt-0.5 text-xs ${isDark ? 'text-zinc-400' : 'text-gray-500'}`}>
                  笔记保存后 8 秒自动写入本地；在外部编辑器改完文件切回窗口时自动增量同步入库。
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={view.autoSync}
                aria-label="自动保持同步"
                onClick={() => handleToggleAutoSync(!view.autoSync)}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-150 ${
                  view.autoSync ? 'bg-orange-600' : (isDark ? 'bg-zinc-700' : 'bg-gray-200')
                }`}
              >
                <span
                  className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition duration-150 ${
                    view.autoSync ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>
          )}

          {/* 3. 单行实时状态摘要 + 仅在有冲突/异常时展开明细 */}
          {isBound && (
            <div className={`border-t px-5 py-3.5 sm:px-6 ${
              isDark ? 'border-zinc-800 bg-zinc-950/40' : 'border-gray-100 bg-gray-50/70'
            }`}>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex min-w-0 items-center gap-2">
                  {runtime.busy ? (
                    <>
                      <Loader2 size={14} className="shrink-0 animate-spin text-orange-500" />
                      <span className={isDark ? 'text-zinc-200' : 'text-gray-700'}>
                        {runtime.progress?.phase || '正在同步…'}
                        {runtime.progress && runtime.progress.total > 0
                          ? `（${runtime.progress.done}/${runtime.progress.total}）`
                          : ''}
                      </span>
                    </>
                  ) : runtime.lastError ? (
                    <>
                      <AlertTriangle size={14} className="shrink-0 text-red-500" />
                      <span className="text-red-600 dark:text-red-400">{runtime.lastError}</span>
                    </>
                  ) : (
                    <>
                      <CheckCircle2
                        size={14}
                        className={`shrink-0 ${
                          issueItems.length > 0 ? 'text-amber-500' : 'text-emerald-500'
                        }`}
                      />
                      <span className={isDark ? 'text-zinc-200' : 'text-gray-700'}>
                        {effectiveSummary || '已就绪，点击「立即同步」完成首次双向对账'}
                      </span>
                    </>
                  )}
                </div>

                {formattedTime && !runtime.busy && (
                  <span className={`tabular-nums shrink-0 ${isDark ? 'text-zinc-500' : 'text-gray-400'}`}>
                    上次同步：{formattedTime}
                  </span>
                )}
              </div>

              {issueItems.length > 0 && (
                <div className={`mt-3 space-y-1.5 rounded-xl border p-3 text-xs ${
                  isDark ? 'border-zinc-800 bg-zinc-900' : 'border-amber-200/80 bg-white'
                }`}>
                  {issueItems.slice(0, 12).map((item, idx) => (
                    <div key={`${item.badge}-${idx}`} className="flex items-start gap-2">
                      <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                        item.tone === 'red'
                          ? 'bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300'
                          : 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                      }`}>
                        {item.badge}
                      </span>
                      <span className={`break-all ${isDark ? 'text-zinc-300' : 'text-gray-700'}`}>
                        {item.text}
                      </span>
                    </div>
                  ))}
                  {issueItems.length > 12 && (
                    <p className={isDark ? 'text-zinc-500' : 'text-gray-400'}>
                      另有 {issueItems.length - 12} 条记录已省略
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          {/* 4. 折叠高级选项 */}
          <details className={`group border-t ${isDark ? 'border-zinc-800' : 'border-gray-100'}`}>
            <summary className={`flex cursor-pointer list-none items-center justify-between px-5 py-3.5 text-xs font-medium select-none sm:px-6 ${
              isDark ? 'text-zinc-400 hover:text-zinc-200' : 'text-gray-600 hover:text-gray-900'
            }`}>
              <span className="flex items-center gap-1.5">
                <ChevronRight size={14} className="transition-transform duration-150 group-open:rotate-90" />
                高级选项（同步范围、冲突与删除保护策略、只读差异检查）
              </span>
            </summary>

            <div className={`space-y-4 border-t px-5 py-4 text-xs sm:px-6 ${
              isDark ? 'border-zinc-800/80' : 'border-gray-100'
            }`}>
              {/* 同步范围 */}
              <div className="grid gap-1.5 sm:grid-cols-[140px_1fr] sm:items-center">
                <label htmlFor="sync-scope-select" className={`font-medium ${isDark ? 'text-zinc-300' : 'text-gray-700'}`}>
                  同步范围
                </label>
                <select
                  id="sync-scope-select"
                  value={view.rootFolderId ?? ''}
                  onChange={(e) => handleScopeChange(e.target.value)}
                  className={`w-full rounded-xl border px-3 py-2 text-xs outline-none focus:border-orange-500 ${
                    isDark ? 'border-zinc-700 bg-zinc-800 text-zinc-100' : 'border-gray-200 bg-white text-gray-800'
                  }`}
                >
                  <option value="">全部笔记（整棵目录树，默认）</option>
                  {folderOptions.map((f) => (
                    <option key={f.id} value={f.id}>
                      仅同步文件夹：{f.path}
                    </option>
                  ))}
                </select>
              </div>

              {/* 同步策略 */}
              <div className="grid gap-2 sm:grid-cols-[140px_1fr] sm:items-start">
                <span className={`pt-1 font-medium ${isDark ? 'text-zinc-300' : 'text-gray-700'}`}>
                  同步策略
                </span>
                <div className="grid gap-2 sm:grid-cols-2">
                  <button
                    type="button"
                    onClick={() => handleStrategyChange('two-way')}
                    className={`rounded-xl border p-3 text-left transition-colors ${
                      view.strategy === 'two-way'
                        ? (isDark ? 'border-orange-500 bg-orange-950/30' : 'border-orange-400 bg-orange-50/70')
                        : (isDark ? 'border-zinc-800 hover:border-zinc-700' : 'border-gray-200 hover:bg-gray-50')
                    }`}
                  >
                    <p className={`font-semibold ${isDark ? 'text-zinc-100' : 'text-gray-900'}`}>
                      双向镜像（推荐）
                    </p>
                    <p className={`mt-1 leading-relaxed ${isDark ? 'text-zinc-400' : 'text-gray-500'}`}>
                      增删改双向对齐；双端同改自动保留 <code className="font-mono">.conflict</code> 副本，删除移入 <code className="font-mono">.aidrivenote/trash/</code> 可随时找回。
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleStrategyChange('kb')}
                    className={`rounded-xl border p-3 text-left transition-colors ${
                      view.strategy === 'kb'
                        ? (isDark ? 'border-orange-500 bg-orange-950/30' : 'border-orange-400 bg-orange-50/70')
                        : (isDark ? 'border-zinc-800 hover:border-zinc-700' : 'border-gray-200 hover:bg-gray-50')
                    }`}
                  >
                    <p className={`font-semibold ${isDark ? 'text-zinc-100' : 'text-gray-900'}`}>
                      本地文件保护模式
                    </p>
                    <p className={`mt-1 leading-relaxed ${isDark ? 'text-zinc-400' : 'text-gray-500'}`}>
                      以本地磁盘为权威：永不删除或重命名本地文件，新 Markdown 自动入库，支持忽略清单与只读保护目录。
                    </p>
                  </button>
                </div>
              </div>

              {/* 保护模式专属规则编辑 */}
              {view.strategy === 'kb' && (
                <div className={`space-y-3 rounded-xl border p-3.5 ${
                  isDark ? 'border-zinc-800 bg-zinc-950/50' : 'border-gray-200 bg-gray-50/80'
                }`}>
                  <div className="flex items-center justify-between">
                    <span className={`font-medium ${isDark ? 'text-zinc-300' : 'text-gray-700'}`}>
                      忽略与保护目录规则（每行一条相对路径）
                    </span>
                    <button
                      type="button"
                      onClick={handleResetRules}
                      className="text-orange-600 hover:underline dark:text-orange-400"
                    >
                      恢复默认规则
                    </button>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label className={`mb-1 block text-[11px] ${isDark ? 'text-zinc-400' : 'text-gray-500'}`}>
                        忽略路径（不扫描、不导入，如 AGENTS.md、archive）
                      </label>
                      <textarea
                        rows={3}
                        value={ignoreDraft}
                        onChange={(e) => setIgnoreDraft(e.target.value)}
                        onBlur={() => commitRules(ignoreDraft, protectDraft)}
                        className={`w-full rounded-lg border p-2 font-mono text-xs outline-none focus:border-orange-500 ${
                          isDark ? 'border-zinc-700 bg-zinc-900 text-zinc-200' : 'border-gray-200 bg-white text-gray-800'
                        }`}
                      />
                    </div>
                    <div>
                      <label className={`mb-1 block text-[11px] ${isDark ? 'text-zinc-400' : 'text-gray-500'}`}>
                        只读保护目录（只导入入库、禁止反向写回，如 raw、templates）
                      </label>
                      <textarea
                        rows={3}
                        value={protectDraft}
                        onChange={(e) => setProtectDraft(e.target.value)}
                        onBlur={() => commitRules(ignoreDraft, protectDraft)}
                        className={`w-full rounded-lg border p-2 font-mono text-xs outline-none focus:border-orange-500 ${
                          isDark ? 'border-zinc-700 bg-zinc-900 text-zinc-200' : 'border-gray-200 bg-white text-gray-800'
                        }`}
                      />
                    </div>
                  </div>
                </div>
              )}

              {/* 只读差异预览与说明 */}
              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <p className={`text-[11px] leading-relaxed ${isDark ? 'text-zinc-500' : 'text-gray-400'}`}>
                  加密笔记出于安全原因不落盘明文；PDF / Office 原文档可直接拖入笔记列表或前往{' '}
                  <Link to="/inbox" className="text-orange-600 hover:underline dark:text-orange-400">
                    知识收件箱
                  </Link>{' '}
                  导入蒸馏。
                </p>
                {isBound && !handleLost && (
                  <button
                    type="button"
                    disabled={!supported || runtime.busy}
                    onClick={() => void triggerSyncNow('compare')}
                    className={`shrink-0 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-50 ${
                      isDark
                        ? 'border-zinc-700 text-zinc-300 hover:bg-zinc-800'
                        : 'border-gray-200 text-gray-600 hover:bg-gray-50'
                    }`}
                  >
                    只读检查差异
                  </button>
                )}
              </div>
            </div>
          </details>
        </section>
      </div>

      <ConfirmDialog
        isOpen={confirmDisconnect}
        onClose={() => setConfirmDisconnect(false)}
        onConfirm={() => { void handleDisconnect(); }}
        title="断开本地文件夹连接"
        message="断开后仅停止自动与手动同步，不会删除本机文件夹或数据库中的任何已有笔记，后续可随时重新连接。"
        confirmLabel="确认断开"
        variant="warning"
      />
    </div>
  );
};

export default SyncSettingsPage;
