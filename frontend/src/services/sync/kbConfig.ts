/**
 * 本地同步配置 —— 客户端持久化（localStorage）。
 *
 * 为什么存客户端而不是数据库：
 * 本地目录授权（File System Access 句柄）本身就保存在本机 IndexedDB 里，
 * 「哪个笔记文件夹是哪个磁盘目录的映射」天然是 per-device 概念。
 * 放客户端可与本机绑定天然对齐，且不需要任何后端迁移。
 *
 * 单卡极简架构说明：
 * - 对外提供统一的「一个绑定目录 + 自动保持同步 + 可选高级范围/保护策略」视图；
 * - 底层完整保留 version: 2 的 `notes` / `kb` 存储槽位与历史迁移逻辑，
 *   让曾绑定过任一槽位的老用户零感知平滑衔接。
 */

/** 同步源标识（对应 IndexedDB 句柄槽位） */
export type SyncSourceKey = 'notes' | 'kb';

/** 同步策略：双向镜像（默认）或本地文件保护模式 */
export type SyncStrategy = 'two-way' | 'kb';

/** 单个同步源的配置 */
export interface SyncSourceConfig {
  /** 是否已启用同步 */
  enabled: boolean;
  /** 本机目录名镜像；句柄被浏览器回收时用于提示用户之前绑的是哪个目录 */
  localDirName: string;
  /** 笔记树侧作用域根文件夹 ID；null 表示整棵树 */
  rootFolderId: string | null;
  /** 作用域根文件夹名，删除/改名时用于提示 */
  rootFolderName: string;
  /** 相对作用域根的忽略清单：不扫描、不导入、不进报告 */
  ignore: string[];
  /** 相对作用域根的保护目录：可导入，但禁止写回、删除、重命名 */
  protect: string[];
}

/** 全部同步源配置（保持 version: 2 向后兼容） */
export interface SyncConfig {
  /** 结构版本号 */
  version: 2;
  /** 笔记树镜像源 */
  notes: SyncSourceConfig;
  /** 知识库源（兼容旧槽位与保护规则存储） */
  kb: SyncSourceConfig;
  /** 当前激活的句柄槽位（未显式设置时自动按历史绑定推断） */
  activeSource?: SyncSourceKey;
  /** 统一同步策略：默认 'two-way' */
  strategy?: SyncStrategy;
  /** 是否开启自动保持同步（绑定目录后默认开启） */
  autoSync?: boolean;
  /** 最近一次完成同步的时间（ISO 字符串） */
  lastSyncAt?: string;
  /** 最近一次同步的一句话摘要 */
  lastSummary?: string;
}

/** 单卡统一同步视图 */
export interface UnifiedSyncView {
  /** 当前使用的句柄槽位 */
  slot: SyncSourceKey;
  /** 同步策略 */
  strategy: SyncStrategy;
  /** 自动保持同步开关 */
  autoSync: boolean;
  /** 本机目录名镜像 */
  localDirName: string;
  /** 作用域根文件夹 ID（null = 全部笔记整棵目录树） */
  rootFolderId: string | null;
  /** 作用域根文件夹名 */
  rootFolderName: string;
  /** 忽略规则（保护模式下生效） */
  ignore: string[];
  /** 只读保护目录规则（保护模式下生效） */
  protect: string[];
  /** 上次同步时间 */
  lastSyncAt: string;
  /** 上次同步摘要 */
  lastSummary: string;
}

/** 知识库预设忽略清单：规则层 / 索引与日志 / 归档与模板 */
export const KB_PRESET_IGNORE: string[] = [
  'AGENTS.md',
  'CLAUDE.md',
  'MEMORY.md',
  'README.md',
  'index.md',
  'log.md',
  'archive',
  'templates',
];

/** 知识库预设保护目录：对齐知识库 AGENTS.md 第 2 节权限表 */
export const KB_PRESET_PROTECT: string[] = ['raw', 'templates'];

/** 知识库根文件夹的固定名称（由后端创建并标记为系统文件夹） */
export const KB_ROOT_FOLDER_NAME = '知识库';

/** 历史知识库默认目录名常量（仅保留导出兼容，不再强制锁定目录名） */
export const KB_LOCAL_DIR_NAME = 'KnowledgeBase';

/** 历史知识库路径提示常量（保留导出兼容） */
export const KB_LOCAL_PATH_HINT = '~/Documents/KnowledgeBase/';

/** 新配置的 localStorage 键（迁移前的全局键） */
const STORAGE_KEY = 'aidrivenote.sync.sources';
/** 按用户隔离的配置键前缀；同一浏览器多账号不能串同步配置 */
const STORAGE_KEY_PREFIX = 'aidrivenote.sync.sources';

/** 当前同步配置归属用户；由 AuthContext 在登录态变化时绑定 */
let currentOwnerId: string | null = null;

/**
 * 绑定当前用户并迁移旧全局配置。
 * 无归属的旧配置只迁给升级后首个登录本机的账号，之后按用户隔离。
 */
export function bindSyncOwner(userId: string | null): void {
  const next = userId?.trim() || null;
  if (currentOwnerId === next) return;
  currentOwnerId = next;
  if (next && typeof localStorage !== 'undefined') {
    try {
      const scoped = `${STORAGE_KEY_PREFIX}:${next}`;
      if (!localStorage.getItem(scoped)) {
        const legacy = localStorage.getItem(STORAGE_KEY);
        if (legacy) {
          localStorage.setItem(scoped, legacy);
        }
      }
      // 全局键只允许迁移一次，避免后续其他账号继承
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      /* 隐私模式写失败时仅丢失旧配置迁移 */
    }
  }
  notifyChanged();
}

function ownerStorageKey(): string | null {
  return currentOwnerId ? `${STORAGE_KEY_PREFIX}:${currentOwnerId}` : null;
}

/** 旧版（单根目录）配置键，仅用于一次性迁移 */
const LEGACY_KEY = 'aidrivenote.sync.kb';

/**
 * 迁移标记：旧版 IndexedDB 句柄应归到哪个同步源。
 * 由配置迁移写入，folderAccess 首次读取时消费并完成句柄搬迁。
 */
export const LEGACY_HANDLE_TARGET_KEY = 'aidrivenote.sync.legacyHandleTarget';

/** 配置变更事件：让笔记树等其它组件即时刷新状态 */
export const SYNC_CONFIG_EVENT = 'aidrivenote:sync-config-changed';

/** 应用内笔记/文件夹发生保存或增删改时的脏标记事件（驱动 8s 防抖自动落盘） */
export const LOCAL_SYNC_DIRTY_EVENT = 'aidrivenote:local-sync-dirty';

/** 广播配置变更 */
function notifyChanged(): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new Event(SYNC_CONFIG_EVENT));
  } catch {
    /* 忽略 */
  }
}

/** 通知本地同步守护：数据库侧有新变更可增量落盘 */
export function notifyLocalSyncDirty(): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new Event(LOCAL_SYNC_DIRTY_EVENT));
  } catch {
    /* 忽略 */
  }
}

/** 生成默认笔记同步源（不启用、无作用域、不设规则） */
export function defaultNotesSource(): SyncSourceConfig {
  return {
    enabled: false,
    localDirName: '',
    rootFolderId: null,
    rootFolderName: '',
    ignore: [],
    protect: [],
  };
}

/** 生成默认知识库同步源（不启用，规则填入知识库预设） */
export function defaultKbSource(): SyncSourceConfig {
  return {
    enabled: false,
    localDirName: '',
    rootFolderId: null,
    rootFolderName: '',
    ignore: [...KB_PRESET_IGNORE],
    protect: [...KB_PRESET_PROTECT],
  };
}

/** 生成默认配置 */
export function defaultSyncConfig(): SyncConfig {
  return {
    version: 2,
    notes: defaultNotesSource(),
    kb: defaultKbSource(),
    autoSync: true,
  };
}

/**
 * 规范化规则清单：去空白、统一斜杠、去尾斜杠、去重。
 * 保留首斜杠：`/AGENTS.md` 表示只匹配作用域根目录下的该文件。
 */
function normalizeList(list: unknown, fallback: string[]): string[] {
  if (!Array.isArray(list)) return [...fallback];
  const out: string[] = [];
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const value = item
      .trim()
      .replace(/\\/g, '/')
      .replace(/\/+$/, '');
    const anchored = value.startsWith('/') ? `/${value.replace(/^\/+/, '')}` : value;
    if (anchored && anchored !== '/' && !out.includes(anchored)) out.push(anchored);
  }
  return out;
}

/** 规范化单个同步源的配置 */
function normalizeSource(
  raw: Partial<SyncSourceConfig> | null | undefined,
  fallback: SyncSourceConfig,
): SyncSourceConfig {
  const value = raw && typeof raw === 'object' ? raw : {};
  return {
    enabled: value.enabled === true,
    localDirName: typeof value.localDirName === 'string' ? value.localDirName : '',
    rootFolderId:
      typeof value.rootFolderId === 'string' && value.rootFolderId ? value.rootFolderId : null,
    rootFolderName: typeof value.rootFolderName === 'string' ? value.rootFolderName : '',
    ignore: normalizeList(value.ignore, fallback.ignore),
    protect: normalizeList(value.protect, fallback.protect),
  };
}

/** 旧版配置结构 */
interface LegacyKbConfig {
  enabled?: boolean;
  rootFolderId?: string | null;
  rootFolderName?: string;
  ignore?: string[];
  protect?: string[];
}

/** 把旧版「单一根目录 + 知识库模式开关」迁移为 version: 2 配置 */
function migrateLegacy(legacy: LegacyKbConfig): SyncConfig {
  const config = defaultSyncConfig();
  const isKb = legacy.enabled === true && typeof legacy.rootFolderId === 'string' && !!legacy.rootFolderId;

  if (isKb) {
    config.activeSource = 'kb';
    config.strategy = 'kb';
    config.kb = normalizeSource(
      {
        enabled: true,
        rootFolderId: legacy.rootFolderId,
        rootFolderName: legacy.rootFolderName,
        ignore: legacy.ignore,
        protect: legacy.protect,
      },
      defaultKbSource(),
    );
  } else {
    config.activeSource = 'notes';
    config.strategy = 'two-way';
    config.notes = {
      ...defaultNotesSource(),
      enabled: legacy.enabled === true,
    };
  }

  saveSyncConfig(config);
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(LEGACY_HANDLE_TARGET_KEY, isKb ? 'kb' : 'notes');
      if (localStorage.getItem(STORAGE_KEY)) localStorage.removeItem(LEGACY_KEY);
    } catch {
      /* 隐私模式下写入失败时忽略 */
    }
  }
  return config;
}

/** 读取同步配置 */
export function loadSyncConfig(): SyncConfig {
  if (typeof localStorage === 'undefined') return defaultSyncConfig();
  const scopedKey = ownerStorageKey();
  if (!scopedKey) return defaultSyncConfig();
  try {
    const raw = localStorage.getItem(scopedKey);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<SyncConfig> | null;
      if (parsed && typeof parsed === 'object') {
        const notes = normalizeSource(parsed.notes, defaultNotesSource());
        const kb = normalizeSource(parsed.kb, defaultKbSource());
        const activeSource: SyncSourceKey | undefined =
          parsed.activeSource === 'kb' || parsed.activeSource === 'notes'
            ? parsed.activeSource
            : undefined;
        const strategy: SyncStrategy | undefined =
          parsed.strategy === 'kb' || parsed.strategy === 'two-way'
            ? parsed.strategy
            : undefined;
        return {
          version: 2,
          notes,
          kb,
          activeSource,
          strategy,
          autoSync: typeof parsed.autoSync === 'boolean' ? parsed.autoSync : true,
          lastSyncAt: typeof parsed.lastSyncAt === 'string' ? parsed.lastSyncAt : '',
          lastSummary: typeof parsed.lastSummary === 'string' ? parsed.lastSummary : '',
        };
      }
    }

    const legacyRaw = localStorage.getItem(LEGACY_KEY);
    if (legacyRaw) {
      const legacy = JSON.parse(legacyRaw) as LegacyKbConfig | null;
      if (legacy && typeof legacy === 'object') return migrateLegacy(legacy);
    }
    return defaultSyncConfig();
  } catch {
    return defaultSyncConfig();
  }
}

/** 保存同步配置 */
export function saveSyncConfig(config: SyncConfig): void {
  if (typeof localStorage === 'undefined') return;
  const scopedKey = ownerStorageKey();
  if (!scopedKey) return;
  try {
    localStorage.setItem(
      scopedKey,
      JSON.stringify({
        version: 2,
        activeSource: config.activeSource,
        strategy: config.strategy,
        autoSync: typeof config.autoSync === 'boolean' ? config.autoSync : true,
        lastSyncAt: config.lastSyncAt ?? '',
        lastSummary: config.lastSummary ?? '',
        notes: {
          ...config.notes,
          ignore: normalizeList(config.notes.ignore, []),
          protect: normalizeList(config.notes.protect, []),
        },
        kb: {
          ...config.kb,
          ignore: normalizeList(config.kb.ignore, KB_PRESET_IGNORE),
          protect: normalizeList(config.kb.protect, KB_PRESET_PROTECT),
        },
      }),
    );
    notifyChanged();
  } catch {
    /* 隐私模式下写入可能失败，不影响主流程 */
  }
}

/**
 * 从底层配置解析单卡极简视图（自动兼容老版仅启用 kb 槽位的用户）。
 */
export function resolveUnifiedSyncView(config: SyncConfig = loadSyncConfig()): UnifiedSyncView {
  const inferredSlot: SyncSourceKey = config.activeSource
    ?? (!config.notes.enabled && !config.notes.localDirName && (config.kb.enabled || Boolean(config.kb.localDirName))
      ? 'kb'
      : 'notes');
  const strategy: SyncStrategy = config.strategy ?? (inferredSlot === 'kb' ? 'kb' : 'two-way');
  const source = inferredSlot === 'kb' ? config.kb : config.notes;
  const ruleSource = config.kb;

  return {
    slot: inferredSlot,
    strategy,
    autoSync: config.autoSync !== false,
    localDirName: source.localDirName || (inferredSlot === 'notes' ? config.kb.localDirName : config.notes.localDirName),
    rootFolderId: source.rootFolderId,
    rootFolderName: source.rootFolderName,
    ignore: ruleSource.ignore.length > 0 || strategy === 'kb' ? ruleSource.ignore : [...KB_PRESET_IGNORE],
    protect: ruleSource.protect.length > 0 || strategy === 'kb' ? ruleSource.protect : [...KB_PRESET_PROTECT],
    lastSyncAt: config.lastSyncAt ?? '',
    lastSummary: config.lastSummary ?? '',
  };
}

/**
 * 更新单卡统一配置，并同步回写底层槽位以兼容侧栏徽标与旧模块读取。
 */
export function updateUnifiedSyncConfig(patch: Partial<{
  slot: SyncSourceKey;
  enabled: boolean;
  strategy: SyncStrategy;
  autoSync: boolean;
  localDirName: string;
  rootFolderId: string | null;
  rootFolderName: string;
  ignore: string[];
  protect: string[];
  lastSyncAt: string;
  lastSummary: string;
}>): SyncConfig {
  const current = loadSyncConfig();
  const view = resolveUnifiedSyncView(current);
  const slot = patch.slot ?? view.slot;
  const strategy = patch.strategy ?? view.strategy;
  const rootFolderId = patch.rootFolderId !== undefined ? patch.rootFolderId : view.rootFolderId;
  const rootFolderName = patch.rootFolderName !== undefined ? patch.rootFolderName : view.rootFolderName;
  const localDirName = patch.localDirName !== undefined ? patch.localDirName : view.localDirName;
  const enabled = patch.enabled !== undefined ? patch.enabled : Boolean(localDirName);
  const ignore = patch.ignore !== undefined ? patch.ignore : view.ignore;
  const protect = patch.protect !== undefined ? patch.protect : view.protect;

  const targetSource: SyncSourceConfig = {
    enabled,
    localDirName,
    rootFolderId,
    rootFolderName,
    ignore: strategy === 'kb' ? ignore : current[slot].ignore,
    protect: strategy === 'kb' ? protect : current[slot].protect,
  };

  const next: SyncConfig = {
    ...current,
    version: 2,
    activeSource: slot,
    strategy,
    autoSync: patch.autoSync !== undefined ? patch.autoSync : view.autoSync,
    lastSyncAt: patch.lastSyncAt !== undefined ? patch.lastSyncAt : view.lastSyncAt,
    lastSummary: patch.lastSummary !== undefined ? patch.lastSummary : view.lastSummary,
    notes: slot === 'notes'
      ? targetSource
      : { ...current.notes, enabled: false },
    kb: {
      ...(slot === 'kb' ? targetSource : { ...current.kb, enabled: false }),
      rootFolderId: strategy === 'kb' ? rootFolderId : null,
      rootFolderName: strategy === 'kb' ? rootFolderName : '',
      ignore,
      protect,
    },
  };
  saveSyncConfig(next);
  return next;
}

/**
 * 判断相对路径是否命中规则清单。
 *
 * 匹配语义（三种写法）：
 * - `/AGENTS.md` —— 带首斜杠，**只匹配根目录**下的该路径（子树同理：`/raw/old`）；
 * - `archive/2025` —— 含斜杠，按相对路径前缀匹配该子树；
 * - `templates` —— 不含斜杠，匹配**任意层级**上的同名文件或目录。
 */
export function matchRules(relPath: string, rules: string[]): boolean {
  if (!rules || rules.length === 0) return false;
  const path = relPath.replace(/\\/g, '/').replace(/^\.?\/+/, '');
  if (!path) return false;
  const parts = path.split('/').filter(Boolean);

  for (const raw of rules) {
    const rule = (raw ?? '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
    if (!rule) continue;

    if (rule.startsWith('/')) {
      const anchored = rule.slice(1);
      if (!anchored) continue;
      if (path === anchored || path.startsWith(`${anchored}/`)) return true;
      continue;
    }
    if (rule.includes('/')) {
      if (path === rule || path.startsWith(`${rule}/`)) return true;
      for (let i = 1; i < parts.length; i += 1) {
        const tail = parts.slice(i).join('/');
        if (tail === rule || tail.startsWith(`${rule}/`)) return true;
      }
      continue;
    }
    if (parts.includes(rule)) return true;
  }
  return false;
}

/** 判断相对路径是否在忽略清单内 */
export function isIgnored(relPath: string, ignore: string[]): boolean {
  return matchRules(relPath, ignore);
}

/** 判断相对路径是否在保护目录内 */
export function isProtected(relPath: string, protect: string[]): boolean {
  return matchRules(relPath, protect);
}
