/**
 * 统一本地同步协调器 —— 单实例并发互斥锁 + 自动保持同步守护 + 跨组件实时状态广播。
 *
 * 设计约束（ponytail ultra）：
 * 1. 绝不并发写 `.aidrivenote/sync.json`：手动同步（设置页 / 侧边栏按钮）与后台自动同步
 *    共用同一把单实例互斥锁；自动同步撞上执行中任务时只合并（coalesce）1 次尾随补偿。
 * 2. 后台自动同步严禁触发浏览器授权弹窗：仅通过 `queryPermission` 静默探测；
 *    若浏览器重启后权限回退为 `prompt`，只标记 `needsReauth = true` 等待用户手势恢复。
 * 3. 零回环风暴：同步引擎自身调用 `noteApi` / `noteFolderApi` 写库期间抑制脏事件监听。
 */
import { useEffect, useSyncExternalStore } from 'react';
import {
  clearHandleFromIndexedDB,
  ensurePermission,
  isSupported,
  loadHandleFromIndexedDB,
  queryPermission,
  saveHandleToIndexedDB,
  type SyncDirectoryHandle,
} from './folderAccess';
import {
  LOCAL_SYNC_DIRTY_EVENT,
  loadSyncConfig,
  resolveUnifiedSyncView,
  updateUnifiedSyncConfig,
  type SyncConfig,
  type SyncSourceKey,
} from './kbConfig';
import {
  runSync,
  type SyncMode,
  type SyncOptions,
  type SyncProgress,
  type SyncReport,
} from './syncEngine';

/** 应用内保存后自动落盘的防抖时间（8 秒） */
export const AUTO_SYNC_DIRTY_DEBOUNCE_MS = 8_000;
/** 从外部编辑器切回窗口自动拉取的节流间隔（15 秒） */
export const AUTO_SYNC_FOCUS_THROTTLE_MS = 15_000;
/** 页面可见时的静默兜底轮询间隔（3 分钟） */
export const AUTO_SYNC_VISIBLE_INTERVAL_MS = 180_000;

export interface SyncRuntimeState {
  busy: boolean;
  mode: SyncMode | null;
  trigger: 'manual' | 'auto' | null;
  progress: SyncProgress | null;
  lastReport: SyncReport | null;
  lastSyncAt: string;
  lastSummary: string;
  lastError: string | null;
  /** 句柄仍在但浏览器重启后需要一次点击恢复读写授权 */
  needsReauth: boolean;
}

const INITIAL_STATE: SyncRuntimeState = {
  busy: false,
  mode: null,
  trigger: null,
  progress: null,
  lastReport: null,
  lastSyncAt: '',
  lastSummary: '',
  lastError: null,
  needsReauth: false,
};

let state: SyncRuntimeState = { ...INITIAL_STATE };
const listeners = new Set<() => void>();

/** 当前正在执行的同步 Promise（单实例互斥锁） */
let inFlightPromise: Promise<SyncReport | null> | null = null;
let inFlightTrigger: 'manual' | 'auto' | null = null;
let inFlightMode: SyncMode | null = null;
/** 执行中收到的后台自动同步请求（最多合并保留 1 次尾随执行） */
let queuedAutoSync: { userId: string; onRemoteMutated?: () => void } | null = null;
/** 同步引擎正在执行写库时的重入计数，用于忽略自身引起的 dirty 事件 */
let executingDepth = 0;

function emitState(patch: Partial<SyncRuntimeState>): void {
  state = { ...state, ...patch };
  listeners.forEach((fn) => fn());
}

export function subscribeSyncState(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getSyncState(): SyncRuntimeState {
  return state;
}

export function useUnifiedSyncState(): SyncRuntimeState {
  return useSyncExternalStore(subscribeSyncState, getSyncState, getSyncState);
}

/** 当前是否正处于同步执行中（供脏事件守卫判断） */
export function isSyncExecuting(): boolean {
  return executingDepth > 0;
}

/**
 * 读取当前生效的本地目录句柄（自动兼容旧版绑定在 `notes` 或 `kb` 槽位的句柄）。
 */
export async function loadActiveSyncHandle(
  config: SyncConfig = loadSyncConfig(),
): Promise<{ handle: SyncDirectoryHandle | null; slot: SyncSourceKey }> {
  const view = resolveUnifiedSyncView(config);
  const primary = await loadHandleFromIndexedDB(view.slot);
  if (primary) {
    if (view.localDirName !== primary.name || config.activeSource !== view.slot) {
      updateUnifiedSyncConfig({ slot: view.slot, localDirName: primary.name, enabled: true });
    }
    return { handle: primary, slot: view.slot };
  }

  const fallbackSlot: SyncSourceKey = view.slot === 'notes' ? 'kb' : 'notes';
  const fallback = await loadHandleFromIndexedDB(fallbackSlot);
  if (fallback) {
    updateUnifiedSyncConfig({ slot: fallbackSlot, localDirName: fallback.name, enabled: true });
    return { handle: fallback, slot: fallbackSlot };
  }
  return { handle: null, slot: view.slot };
}

/**
 * 绑定新的本地同步文件夹（支持任意目录名，默认开启自动同步）。
 */
export async function bindUnifiedFolder(handle: SyncDirectoryHandle): Promise<void> {
  await saveHandleToIndexedDB('notes', handle);
  await clearHandleFromIndexedDB('kb');
  updateUnifiedSyncConfig({
    slot: 'notes',
    enabled: true,
    localDirName: handle.name,
    autoSync: true,
  });
  emitState({ needsReauth: false, lastError: null });
}

/**
 * 断开本地文件夹绑定（不改动磁盘与数据库中的已有文件）。
 */
export async function disconnectUnifiedFolder(): Promise<void> {
  await Promise.all([
    clearHandleFromIndexedDB('notes'),
    clearHandleFromIndexedDB('kb'),
  ]);
  updateUnifiedSyncConfig({
    slot: 'notes',
    enabled: false,
    localDirName: '',
    lastSummary: '',
  });
  emitState({
    lastReport: null,
    lastSummary: '',
    lastError: null,
    needsReauth: false,
  });
}

/** 判断本次同步是否把本地磁盘的变更写进了数据库（决定是否刷新左侧列表与打开的笔记） */
export function didSyncMutateDatabase(report: SyncReport): boolean {
  if (report.mode !== 'apply') return false;
  return (
    report.uploaded > 0 ||
    report.imported > 0 ||
    report.localDeleted.length > 0 ||
    report.uploadedFolders.length > 0
  );
}

/** 计算本次同步涉及的总变更项数 */
export function countSyncChanges(report: SyncReport): number {
  return (
    report.downloaded +
    report.uploaded +
    report.imported +
    report.localDeleted.length +
    report.remoteDeleted.length +
    report.createdFolders.length +
    report.uploadedFolders.length +
    report.removedFolders.length +
    report.conflicts.length
  );
}

/** 把冗长的同步报告浓缩为一行人话摘要 */
export function formatSyncSummary(report: SyncReport): string {
  const isCompare = report.mode === 'compare';
  const parts: string[] = [];
  if (report.downloaded > 0) {
    parts.push(`${isCompare ? '待写入本地' : '写入本地'} ${report.downloaded} 篇`);
  }
  if (report.uploaded > 0) {
    parts.push(`${isCompare ? '待同步入库' : '同步入库'} ${report.uploaded} 篇`);
  }
  if (report.imported > 0) {
    parts.push(`${isCompare ? '待新导入' : '新导入'} ${report.imported} 篇`);
  }
  const deletedCount = report.localDeleted.length + report.remoteDeleted.length + report.removedFolders.length;
  if (deletedCount > 0) {
    parts.push(`${isCompare ? '待移入回收站' : '移入回收站'} ${deletedCount} 项`);
  }
  const folderCount = report.createdFolders.length + report.uploadedFolders.length;
  if (folderCount > 0) {
    parts.push(`${isCompare ? '待建目录' : '新建目录'} ${folderCount} 个`);
  }
  if (report.conflicts.length > 0) {
    parts.push(`冲突副本 ${report.conflicts.length} 份`);
  }
  if (report.errors.length > 0) {
    parts.push(`异常 ${report.errors.length} 项`);
  }

  if (parts.length === 0) {
    return isCompare ? '检查完成：本地与数据库完全一致' : '已是最新';
  }
  return `${isCompare ? '差异预览：' : ''}${parts.join(' · ')}`;
}

export interface RunUnifiedSyncParams {
  userId: string;
  mode?: SyncMode;
  trigger?: 'manual' | 'auto';
  /** 是否处于用户点击手势中（仅手动触发时允许调用 requestPermission） */
  requestInGesture?: boolean;
  /** 本地变更写回数据库后的刷新回调 */
  onRemoteMutated?: () => void;
  /** 测试注入点：替换底层 runSync */
  runner?: (root: SyncDirectoryHandle, opts: SyncOptions) => Promise<SyncReport>;
  /** 测试注入点：替换句柄加载器 */
  handleLoader?: () => Promise<{ handle: SyncDirectoryHandle | null; slot: SyncSourceKey }>;
}

/**
 * 在单实例互斥锁保护下执行同步。
 */
export async function runUnifiedSync(params: RunUnifiedSyncParams): Promise<SyncReport | null> {
  const mode: SyncMode = params.mode ?? 'apply';
  const trigger = params.trigger ?? 'manual';

  if (!params.userId) {
    if (trigger === 'manual') throw new Error('未获取到当前登录用户，请重新登录后再试');
    return null;
  }

  // 并发互斥：若已有同步在跑
  if (inFlightPromise) {
    if (trigger === 'auto') {
      // 自动同步绝不并发，合并记录 1 次尾随补偿即可
      queuedAutoSync = { userId: params.userId, onRemoteMutated: params.onRemoteMutated };
      return null;
    }
    // 手动连续点击同一模式：直接复用当前执行中的 Promise，防止重复写盘
    if (inFlightTrigger === 'manual' && inFlightMode === mode) {
      return inFlightPromise;
    }
    // 当前正在跑后台自动同步，用户主动点了手动同步/检查：等待当前轮安全收尾后再立即执行手动请求
    if (mode === 'apply') queuedAutoSync = null;
    try {
      await inFlightPromise;
    } catch {
      /* 前序自动同步异常不阻塞用户随后的手动操作 */
    }
  }

  const executeOnce = async (): Promise<SyncReport | null> => {
    const cfg = loadSyncConfig();
    const view = resolveUnifiedSyncView(cfg);

    if (trigger === 'auto' && !view.autoSync) return null;
    if (!params.handleLoader && !isSupported()) {
      if (trigger === 'manual') {
        throw new Error('当前浏览器不支持本地文件夹访问，请使用 Chrome 或 Edge 桌面版');
      }
      return null;
    }

    const loader = params.handleLoader ?? (() => loadActiveSyncHandle(cfg));
    const { handle } = await loader();
    if (!handle) {
      if (trigger === 'manual') {
        throw new Error('请先选择要同步的本地文件夹');
      }
      return null;
    }

    const granted = trigger === 'manual' && params.requestInGesture
      ? await ensurePermission(handle, { requestInGesture: true })
      : await queryPermission(handle);

    if (!granted) {
      emitState({ needsReauth: true });
      if (trigger === 'manual') {
        throw new Error('需要恢复该文件夹的读写权限，请点击「恢复授权」或重新同步');
      }
      return null;
    }

    emitState({
      busy: true,
      mode,
      trigger,
      progress: { phase: '准备同步…', done: 0, total: 0 },
      lastError: null,
      needsReauth: false,
    });

    const execRunner = params.runner ?? runSync;
    executingDepth += 1;
    try {
      const report = await execRunner(handle, {
        mode,
        userId: params.userId,
        direction: view.strategy,
        rootFolderId: view.rootFolderId,
        rootFolderName: view.rootFolderName,
        includeSystemFolders: true,
        kb: view.strategy === 'kb'
          ? {
              rootFolderId: view.rootFolderId,
              rootFolderName: view.rootFolderName,
              ignore: view.ignore,
              protect: view.protect,
            }
          : undefined,
        onProgress: (p) => emitState({ progress: p }),
      });

      const summary = formatSyncSummary(report);
      const nowIso = mode === 'apply' ? new Date().toISOString() : (state.lastSyncAt || view.lastSyncAt);
      if (mode === 'apply') {
        updateUnifiedSyncConfig({
          localDirName: handle.name,
          enabled: true,
          lastSyncAt: nowIso,
          lastSummary: summary,
        });
      }

      emitState({
        lastReport: report,
        lastSyncAt: nowIso,
        lastSummary: summary,
        lastError: null,
      });

      if (didSyncMutateDatabase(report)) {
        params.onRemoteMutated?.();
      }
      return report;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      emitState({ lastError: message });
      if (trigger === 'manual') throw err;
      return null;
    } finally {
      executingDepth = Math.max(0, executingDepth - 1);
      emitState({
        busy: false,
        mode: null,
        trigger: null,
        progress: null,
      });
    }
  };

  inFlightTrigger = trigger;
  inFlightMode = mode;
  const currentRun = executeOnce().finally(() => {
    if (inFlightPromise === currentRun) {
      inFlightPromise = null;
      inFlightTrigger = null;
      inFlightMode = null;
    }
  });
  inFlightPromise = currentRun;

  const result = await currentRun;

  // 若执行期间积压了自动同步请求，紧接着串行跑完唯一一次合并补偿
  if (queuedAutoSync && !inFlightPromise) {
    const trailing = queuedAutoSync;
    queuedAutoSync = null;
    void runUnifiedSync({
      userId: trailing.userId,
      mode: 'apply',
      trigger: 'auto',
      onRemoteMutated: trailing.onRemoteMutated,
      runner: params.runner,
      handleLoader: params.handleLoader,
    });
  }

  return result;
}

export interface AutoSyncDaemonOptions {
  userId: string;
  onRemoteMutated?: () => void;
  dirtyDebounceMs?: number;
  focusThrottleMs?: number;
  intervalMs?: number;
  triggerSync?: () => Promise<unknown>;
}

/**
 * 启动自动保持同步守护（纯函数，返回清理回调，便于单测使用假时钟精确验证）。
 *
 * 三条静默触发链路：
 * 1. 应用内笔记/文件夹保存后防抖 8 秒 → 增量写入本地文件夹；
 * 2. 从外部编辑器切回窗口（focus / visibilitychange）15 秒节流 → 增量拉取入库；
 * 3. 标签页处于前台时每 3 分钟兜底巡检一次。
 */
export function startAutoSyncDaemon(opts: AutoSyncDaemonOptions): () => void {
  if (typeof window === 'undefined') return () => {};
  const dirtyDebounceMs = opts.dirtyDebounceMs ?? AUTO_SYNC_DIRTY_DEBOUNCE_MS;
  const focusThrottleMs = opts.focusThrottleMs ?? AUTO_SYNC_FOCUS_THROTTLE_MS;
  const intervalMs = opts.intervalMs ?? AUTO_SYNC_VISIBLE_INTERVAL_MS;

  const runSilent = opts.triggerSync ?? (() =>
    runUnifiedSync({
      userId: opts.userId,
      mode: 'apply',
      trigger: 'auto',
      onRemoteMutated: opts.onRemoteMutated,
    })
  );

  let dirtyTimer: ReturnType<typeof setTimeout> | null = null;
  let lastFocusRunAt = 0;

  const onDirty = () => {
    // 忽略同步引擎自身写库引发的脏通知，防止回环
    if (isSyncExecuting()) return;
    if (dirtyTimer !== null) clearTimeout(dirtyTimer);
    dirtyTimer = setTimeout(() => {
      dirtyTimer = null;
      void runSilent();
    }, dirtyDebounceMs);
  };

  const maybeRunOnReturn = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    const now = Date.now();
    if (now - lastFocusRunAt < focusThrottleMs) return;
    lastFocusRunAt = now;
    if (dirtyTimer !== null) {
      clearTimeout(dirtyTimer);
      dirtyTimer = null;
    }
    void runSilent();
  };

  const onVisibilityChange = () => {
    if (document.visibilityState === 'visible') {
      maybeRunOnReturn();
    }
  };

  window.addEventListener(LOCAL_SYNC_DIRTY_EVENT, onDirty);
  window.addEventListener('focus', maybeRunOnReturn);
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }

  const intervalId = intervalMs > 0
    ? setInterval(() => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
        void runSilent();
      }, intervalMs)
    : null;

  return () => {
    if (dirtyTimer !== null) clearTimeout(dirtyTimer);
    if (intervalId !== null) clearInterval(intervalId);
    window.removeEventListener(LOCAL_SYNC_DIRTY_EVENT, onDirty);
    window.removeEventListener('focus', maybeRunOnReturn);
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
  };
}

/** 全局布局挂载钩子：用户登录期间持续守护本地目录与数据库同步 */
export function useAutoLocalSync(
  userId: string | null | undefined,
  onRemoteMutated?: () => void,
): void {
  useEffect(() => {
    if (!userId) return undefined;
    // 初始化回填持久化的最近一次同步摘要
    const view = resolveUnifiedSyncView();
    if (view.lastSyncAt && !state.lastSyncAt) {
      emitState({
        lastSyncAt: view.lastSyncAt,
        lastSummary: view.lastSummary || '已是最新',
      });
    }
    return startAutoSyncDaemon({ userId, onRemoteMutated });
  }, [userId, onRemoteMutated]);
}

/** 仅供单元测试重置协调器内部状态 */
export function resetSyncCoordinatorForTests(): void {
  inFlightPromise = null;
  inFlightTrigger = null;
  inFlightMode = null;
  queuedAutoSync = null;
  executingDepth = 0;
  state = { ...INITIAL_STATE };
  listeners.clear();
}
