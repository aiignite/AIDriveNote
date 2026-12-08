import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProvider } from '../../contexts/AppContext';
import SyncSettingsPage from '../../pages/settings/SyncSettingsPage';
import type { SyncDirectoryHandle } from './folderAccess';
import {
  bindSyncOwner,
  defaultSyncConfig,
  notifyLocalSyncDirty,
  resolveUnifiedSyncView,
  saveSyncConfig,
  updateUnifiedSyncConfig,
} from './kbConfig';
import {
  AUTO_SYNC_DIRTY_DEBOUNCE_MS,
  AUTO_SYNC_FOCUS_THROTTLE_MS,
  formatSyncSummary,
  getSyncState,
  resetSyncCoordinatorForTests,
  runUnifiedSync,
  startAutoSyncDaemon,
} from './syncCoordinator';
import type { SyncReport } from './syncEngine';

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 'user-sync-1', email: 'dev@example.com', name: 'Dev', role: 'user' },
    isGuest: false,
    logout: vi.fn(),
  }),
}));

class MemoryStorage {
  private data = new Map<string, string>();
  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.data.set(key, value);
  }
  removeItem(key: string): void {
    this.data.delete(key);
  }
  clear(): void {
    this.data.clear();
  }
}

function makeEmptyReport(overrides: Partial<SyncReport> = {}): SyncReport {
  return {
    mode: 'apply',
    direction: 'two-way',
    downloaded: 0,
    uploaded: 0,
    conflicts: [],
    localDeleted: [],
    remoteDeleted: [],
    createdFolders: [],
    removedFolders: [],
    uploadedFolders: [],
    skippedOrphans: [],
    skippedLocalChanges: [],
    skippedEncrypted: 0,
    skippedDocuments: 0,
    hashDegraded: false,
    errors: [],
    durationMs: 12,
    imported: 0,
    unlinkedLocal: [],
    missingLocal: [],
    skippedRemoteChanges: [],
    blockedByProtection: [],
    skippedUnsupported: 0,
    ...overrides,
  };
}

function makeFakeHandle(
  name = 'MyArbitraryNotesFolder',
  permission: 'granted' | 'prompt' = 'granted',
): SyncDirectoryHandle & { requestCalls: number } {
  const handle = {
    kind: 'directory' as const,
    name,
    requestCalls: 0,
    queryPermission: vi.fn(async () => permission),
    requestPermission: vi.fn(async () => {
      handle.requestCalls += 1;
      return 'granted' as const;
    }),
    entries: async function* () {},
    resolve: async () => null,
    getDirectoryHandle: vi.fn(),
    getFileHandle: vi.fn(),
    removeEntry: vi.fn(),
    isSameEntry: vi.fn(async () => false),
    keys: async function* () {},
    values: async function* () {},
    [Symbol.asyncIterator]: async function* () {},
  };
  return handle as unknown as SyncDirectoryHandle & { requestCalls: number };
}

describe('syncCoordinator mutex, auto-sync & single-card SyncSettingsPage', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', new MemoryStorage());
    if (typeof window === 'undefined') {
      const target = new EventTarget();
      vi.stubGlobal('window', Object.assign(target, {
        isSecureContext: true,
        showDirectoryPicker: vi.fn(),
        matchMedia: () => ({ matches: false }),
      }));
    }
    bindSyncOwner('user-sync-1');
    resetSyncCoordinatorForTests();
  });

  afterEach(() => {
    vi.useRealTimers();
    resetSyncCoordinatorForTests();
  });

  it('serializes concurrent sync calls with a single-instance mutex and coalesces rapid auto-syncs', async () => {
    const handle = makeFakeHandle('ObsidianVault', 'granted');
    let active = 0;
    let maxConcurrent = 0;
    let totalRuns = 0;
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    let markRunnerEntered!: () => void;
    const runnerEntered = new Promise<void>((resolve) => {
      markRunnerEntered = resolve;
    });

    const runner = vi.fn(async () => {
      totalRuns += 1;
      active += 1;
      maxConcurrent = Math.max(maxConcurrent, active);
      if (totalRuns === 1) {
        markRunnerEntered();
        await firstGate;
      }
      active -= 1;
      return makeEmptyReport({ downloaded: totalRuns === 1 ? 2 : 0, uploaded: totalRuns === 2 ? 1 : 0 });
    });

    const loader = async () => ({ handle, slot: 'notes' as const });

    const first = runUnifiedSync({
      userId: 'user-sync-1',
      mode: 'apply',
      trigger: 'manual',
      requestInGesture: true,
      runner,
      handleLoader: loader,
    });

    await runnerEntered;

    // 在第一轮正读写磁盘时连续触发 3 次后台自动同步：不得并发执行，且最多合并为 1 次尾随补偿
    const auto1 = await runUnifiedSync({ userId: 'user-sync-1', trigger: 'auto', runner, handleLoader: loader });
    const auto2 = await runUnifiedSync({ userId: 'user-sync-1', trigger: 'auto', runner, handleLoader: loader });
    const auto3 = await runUnifiedSync({ userId: 'user-sync-1', trigger: 'auto', runner, handleLoader: loader });
    expect(auto1).toBeNull();
    expect(auto2).toBeNull();
    expect(auto3).toBeNull();
    expect(maxConcurrent).toBe(1);

    releaseFirst();
    await first;
    // 等待尾随合并的唯一一次自动同步收尾
    await new Promise((r) => setTimeout(r, 20));

    expect(maxConcurrent).toBe(1);
    expect(totalRuns).toBe(2);
    expect(getSyncState().lastSummary).toBe('同步入库 1 篇');
  });

  it('never prompts browser permission dialog during background auto-sync when permission is prompt', async () => {
    const handle = makeFakeHandle('WorkNotes', 'prompt');
    const runner = vi.fn(async () => makeEmptyReport());

    const result = await runUnifiedSync({
      userId: 'user-sync-1',
      trigger: 'auto',
      runner,
      handleLoader: async () => ({ handle, slot: 'notes' }),
    });

    expect(result).toBeNull();
    expect(handle.requestCalls).toBe(0);
    expect(runner).not.toHaveBeenCalled();
    expect(getSyncState().needsReauth).toBe(true);
  });

  it('triggers onRemoteMutated only when local disk changes mutate database records', async () => {
    const handle = makeFakeHandle('AnyFolderName', 'granted');
    const onRemoteMutated = vi.fn();

    // 仅从数据库下载到本地磁盘：无需回刷列表
    await runUnifiedSync({
      userId: 'user-sync-1',
      trigger: 'auto',
      onRemoteMutated,
      handleLoader: async () => ({ handle, slot: 'notes' }),
      runner: async () => makeEmptyReport({ downloaded: 3 }),
    });
    expect(onRemoteMutated).not.toHaveBeenCalled();

    // 外部编辑器改了文件上传入库：立即通知刷新左侧树与当前视图
    await runUnifiedSync({
      userId: 'user-sync-1',
      trigger: 'auto',
      onRemoteMutated,
      handleLoader: async () => ({ handle, slot: 'notes' }),
      runner: async () => makeEmptyReport({ uploaded: 1 }),
    });
    expect(onRemoteMutated).toHaveBeenCalledTimes(1);
  });

  it('debounces in-app save dirty events (8s) and throttles window focus return events (15s)', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-08T10:00:00Z'));
    const triggerSync = vi.fn(async () => null);

    const stop = startAutoSyncDaemon({
      userId: 'user-sync-1',
      triggerSync,
      intervalMs: 0,
    });

    // 连续编辑保存 4 次，8 秒内不应触发，满 8 秒只跑 1 次
    notifyLocalSyncDirty();
    vi.advanceTimersByTime(3_000);
    notifyLocalSyncDirty();
    vi.advanceTimersByTime(3_000);
    notifyLocalSyncDirty();
    expect(triggerSync).toHaveBeenCalledTimes(0);

    vi.advanceTimersByTime(AUTO_SYNC_DIRTY_DEBOUNCE_MS);
    expect(triggerSync).toHaveBeenCalledTimes(1);

    // 从外部编辑器切回窗口：首次立即触发，15 秒内重复切回被节流跳过
    vi.setSystemTime(new Date('2026-12-08T10:01:00Z'));
    window.dispatchEvent(new Event('focus'));
    expect(triggerSync).toHaveBeenCalledTimes(2);

    vi.setSystemTime(new Date('2026-12-08T10:01:05Z'));
    window.dispatchEvent(new Event('focus'));
    expect(triggerSync).toHaveBeenCalledTimes(2);

    vi.setSystemTime(new Date('2026-12-08T10:01:00Z').getTime() + AUTO_SYNC_FOCUS_THROTTLE_MS + 100);
    window.dispatchEvent(new Event('focus'));
    expect(triggerSync).toHaveBeenCalledTimes(3);

    stop();
  });

  it('preserves legacy kb-only config and allows any arbitrary directory name', () => {
    const legacyKb = defaultSyncConfig();
    legacyKb.kb.enabled = true;
    legacyKb.kb.localDirName = 'CustomVaultName';
    legacyKb.kb.rootFolderId = 'folder-kb';
    legacyKb.kb.rootFolderName = '知识库';
    saveSyncConfig(legacyKb);

    const view = resolveUnifiedSyncView();
    expect(view.slot).toBe('kb');
    expect(view.strategy).toBe('kb');
    expect(view.localDirName).toBe('CustomVaultName');
    expect(view.rootFolderId).toBe('folder-kb');
    expect(view.autoSync).toBe(true);

    expect(formatSyncSummary(makeEmptyReport())).toBe('已是最新');
    expect(formatSyncSummary(makeEmptyReport({ mode: 'compare' }))).toBe('检查完成：本地与数据库完全一致');
  });

  it('renders single-card minimalist SyncSettingsPage without dual cards or duplicate uploader noise', () => {
    updateUnifiedSyncConfig({
      localDirName: 'MyWorkspaceNotes',
      enabled: true,
      autoSync: true,
      lastSummary: '已是最新',
    });

    const html = renderToStaticMarkup(
      <MemoryRouter>
        <AppProvider>
          <SyncSettingsPage />
        </AppProvider>
      </MemoryRouter>,
    );

    expect(html).toContain('本地文件夹同步');
    expect(html).toContain('高级选项');
    // 已彻底移除旧版令人困惑的双卡片标题、一键同步复选框与重复文档登记面板
    expect(html).not.toContain('参与侧栏「一键同步」');
    expect(html).not.toContain('知识库资产（PDF / Office 登记转笔记）');
    expect(html).not.toContain('必须是 ~/Documents/KnowledgeBase/');
  });
});
