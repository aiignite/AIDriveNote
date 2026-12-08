/**
 * NoteEditorPanel – 编辑器主面板
 *
 * 结构：
 * 顶部菜单栏（NoteMenuBar，面板命令 + 编辑器注册命令合并）
 *  → 标题行（类型徽标 / 编号 / 文件夹 / 收藏 / 标题 / 标签 / 描述）
 *  → 侧栏（反向引用 / 版本历史 / 分享）
 *  → 编辑区（编辑器容器 + 可选大纲侧栏）
 *  → 页脚（字数统计 + 更新时间）
 *
 * 同时承载：⌘S 手动保存、命令面板、文件导入、导出、移动到文件夹等面板级命令。
 */
import React, { useState, useEffect, useRef, useCallback, useMemo, useSyncExternalStore } from 'react';
import { Save, FileText, Code2, Brain, GitFork, Star, X, Plus, Tag, ChevronLeft, AlertCircle, Sparkles, Loader2, Check } from 'lucide-react';
import toast from 'react-hot-toast';
import NoteEditorContainer from './NoteEditorContainer';
import NoteMenuBar, { type NoteMenuEntry } from './NoteMenuBar';
import NoteCommandPalette from './NoteCommandPalette';
import NoteOutlinePanel from './NoteOutlinePanel';
import NoteEmailDialog from './NoteEmailDialog';
import ConfirmDialog from '../ConfirmDialog';
import PromptDialog from '../PromptDialog';
import AISelectionToolbar, { type SelectionAIAction } from './AISelectionToolbar';
import InlineDiffPreview from './InlineDiffPreview';
import NoteSidePanels, { type NoteSidePanelKind } from './NoteSidePanels';
import {
  MoveFolderModal,
  NoteLockedView,
  NoteOrganizeBanner,
  ShortcutsHelpModal,
} from './NoteEditorModals';
import { calcNoteStats, markdownTextToBlocks } from '../../utils/blocknoteContent';
import type { NoteRichTextEditorHandle } from './NoteRichTextEditor';
import type { NoteMarkdownEditorHandle } from './NoteMarkdownEditor';
import {
  applyInlineAI,
  streamInlineAI,
  type AIBlockSelection,
  type InlineAIAction,
  type InlineAIPatch,
} from '../../services/ai/inlineAI';
import { inlineSelectionStillMatches } from '../../utils/noteInlineAI';
import RevisionDiffDialog from './RevisionDiffDialog';
import ImageCaptureButton from '../media/ImageCaptureButton';
import { contentToPlainText, diffLines } from '../../utils/noteDiff';
import { useApp } from '../../contexts/AppContext';
import type { NoteMindMapEditorHandle } from './NoteMindMapEditor';
import {
  noteApi, noteTagApi, noteTemplateApi, noteTitleApi, noteLockApi,
  getUnlockToken, setUnlockToken,
  type Note, type NoteFolder, type NoteTag,
  type NoteBacklink, type NoteRevision, type NoteShare, type LockScope,
} from '../../services/note';
import { getExportOptions, type ExportFormat } from '../../utils/noteExportOptions';
import { formatBytes, pageUnit } from './document/documentLimits';
import type { RelatedNote, TagSuggestion } from '../../services/note/note';
import {
  NOTE_STATUSES,
  NOTE_STATUS_LABEL,
  normalizeNoteStatus,
  type NoteStatus,
} from '../../services/note/note';
import { knowledgeApi } from '../../services/knowledge';
import { useAuth } from '../../contexts/AuthContext';
import { cacheFullNote, readNote } from '../../services/offline/noteCache';
import { OUTBOX_SYNCED_EVENT, saveOfflineEdit } from '../../services/offline/offlineQueue';
import type { OutboxPayload } from '../../services/offline/offlineDb';
import { NoteSaveController, type NoteSaveSnapshot } from './NoteEditorPanel.saveState';
import { useNoteCollaboration } from '../../hooks/useNoteCollaboration';
import { collaborationApi } from '../../services/collab/collabApi';
import { audioOverviewApi, audioDataUrl } from '../../services/note/audioOverview';
import {
  canShowNoteOrganizePrompt,
  createNoteOrganizeDismissals,
  createNoteOrganizePrompt,
  getMissingNoteOrganizeItems,
  noteOrganizeKey,
} from './NoteEditorPanel.organizeCard';
import {
  MENU_GROUP_LABEL,
  MENU_GROUP_ORDER,
  mergeCommandMaps,
  type NoteCommand,
  type NoteEditorRegistry,
  type NoteMenuGroup,
  type NoteMenuGroupId,
  type NoteMenuItem,
  type NoteOutlineState,
} from '../../utils/noteCommands';

/** 各笔记类型的展示元信息 */
const TYPE_META: Record<string, { icon: React.ReactNode; label: string; badgeColor: string }> = {
  rich_text: { icon: <FileText size={14} />, label: '富文本', badgeColor: 'bg-orange-100 text-orange-600 dark:bg-orange-900/30 dark:text-orange-400' },
  markdown: { icon: <Code2 size={14} />, label: 'Markdown', badgeColor: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400' },
  mindmap: { icon: <Brain size={14} />, label: '思维导图', badgeColor: 'bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-400' },
  flowchart: { icon: <GitFork size={14} />, label: '流程图', badgeColor: 'bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-400' },
  document: { icon: <FileText size={14} />, label: '文档', badgeColor: 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400' },
};

/** 编辑器注册信息的封装：附带注册时的笔记类型，便于在渲染期判定是否过期 */
interface RegistrySlot {
  type: string;
  registry: NoteEditorRegistry;
}

/** 大纲上报的封装：附带上报时的笔记类型 */
interface OutlineSlot {
  type: string;
  state: NoteOutlineState | null;
}

interface InlineAIRequestState {
  noteId: string;
  selection: AIBlockSelection;
  action: InlineAIAction;
  instruction?: string;
  contextNoteIds: string[];
  targetLanguage?: string;
}

/**
 * 把命令数组转成 id → 命令 的字典
 * @param commands 命令数组
 * @returns 命令字典
 */
function toCommandMap(commands: NoteCommand[]): Record<string, NoteCommand> {
  const map: Record<string, NoteCommand> = {};
  for (const cmd of commands) map[cmd.id] = cmd;
  return map;
}

interface NoteEditorPanelProps {
  note: Note;
  folders?: NoteFolder[];
  allTags?: NoteTag[];
  onNoteUpdated?: (note: Note) => void;
  onTagsChanged?: () => void;
  onDuplicateNote?: (id: string) => void;
  onDeleteNote?: (id: string) => void;
  onMoveNote?: (id: string, folderId: string | null) => void;
  onToggleFullscreen?: () => void;
  isFullscreen?: boolean;
  isDark?: boolean;
  refreshTrigger?: number;
  /** 移动端返回列表：传入后在顶部菜单栏显示返回按钮 */
  onBack?: () => void;
  /** 打开相关笔记 / 反向引用来源 */
  onOpenRelated?: (noteId: string) => void;
  /** 打开文档导入（选择文件后创建新的文档笔记） */
  onImportDocument?: () => void;
  /** AI 引用跳转携带的块 id */
  highlightChunkId?: string | null;
  /** 关闭引用定位横幅（同时清掉 URL 上的 chunk 参数） */
  onDismissCitation?: () => void;
}

const NoteEditorPanel: React.FC<NoteEditorPanelProps> = ({
  note,
  folders = [],
  allTags = [],
  onNoteUpdated,
  onTagsChanged,
  onDuplicateNote,
  onDeleteNote,
  onMoveNote,
  onToggleFullscreen,
  isFullscreen = false,
  isDark = false,
  refreshTrigger,
  onBack,
  onOpenRelated,
  onImportDocument,
  highlightChunkId,
  onDismissCitation,
}) => {
  const { openAI } = useApp();
  const editorAreaRef = useRef<HTMLDivElement>(null);
  /** Markdown 编辑器注册的「上传并插入图片」能力，供顶部拍照按钮调用 */
  const imageInsertRef = useRef<((file: File) => Promise<void>) | null>(null);
  const richTextEditorRef = useRef<NoteRichTextEditorHandle>(null);
  const markdownEditorRef = useRef<NoteMarkdownEditorHandle>(null);
  const markdownSelectionRectRef = useRef<(() => DOMRect | null) | null>(null);
  const registerMarkdownInline = useCallback((handle: NoteMarkdownEditorHandle | null) => {
    markdownEditorRef.current = handle;
  }, []);
  const registerMarkdownSelectionRect = useCallback((getRect: (() => DOMRect | null) | null) => {
    markdownSelectionRectRef.current = getRect;
  }, []);
  const getMarkdownSelectionRect = useCallback(() => markdownSelectionRectRef.current?.() ?? null, []);
  const [title, setTitle] = useState(note.title);
  const [noteStatusState, setNoteStatusState] = useState(() => ({
    noteId: note.id,
    value: normalizeNoteStatus(note.status),
    saving: false,
  }));
  const noteStatus = noteStatusState.noteId === note.id
    ? noteStatusState.value
    : normalizeNoteStatus(note.status);
  const statusSaving = noteStatusState.noteId === note.id && noteStatusState.saving;
  /** 保存响应可能先于状态请求返回；合并最新已确认状态，避免旧响应把界面回退。 */
  const noteStatusRef = useRef(noteStatus);
  const confirmedNoteStatusRef = useRef(noteStatus);
  const statusSavingRef = useRef(statusSaving);
  statusSavingRef.current = statusSaving;
  const noteStatusStateRef = useRef(noteStatusState);
  noteStatusStateRef.current = noteStatusState;
  const syncRemoteNoteStatus = useCallback((id: string, status: unknown) => {
    const current = noteStatusStateRef.current;
    if (current.noteId === id && current.saving) return;
    const value = normalizeNoteStatus(status);
    noteStatusRef.current = value;
    confirmedNoteStatusRef.current = value;
    setNoteStatusState({ noteId: id, value, saving: false });
  }, []);
  const [noteTags, setNoteTags] = useState<NoteTag[]>(note.tags ?? []);
  const [tagInput, setTagInput] = useState('');
  const [backlinks, setBacklinks] = useState<NoteBacklink[]>([]);
  const [revisions, setRevisions] = useState<NoteRevision[]>([]);
  const [shares, setShares] = useState<NoteShare[]>([]);
  const [publicLinkToken, setPublicLinkToken] = useState<string | null>(null);
  const [showSidePanel, setShowSidePanel] = useState<NoteSidePanelKind>('none');
  const [relatedNotes, setRelatedNotes] = useState<RelatedNote[]>([]);
  const [relatedLoading, setRelatedLoading] = useState(false);
  const [tagSuggestions, setTagSuggestions] = useState<TagSuggestion[]>([]);
  const [tagSuggestionsLoading, setTagSuggestionsLoading] = useState(false);
  const [showTagPopover, setShowTagPopover] = useState(false);
  const [showDescField, setShowDescField] = useState(Boolean(note.description));
  const descriptionInputRef = useRef<HTMLInputElement>(null);
  const tagPopoverRef = useRef<HTMLDivElement>(null);
  const tagInputRef = useRef<HTMLInputElement>(null);
  const [content, setContent] = useState<unknown>(note.content ?? null);
  const [contentLoaded, setContentLoaded] = useState(
    Boolean(note.content) || note.noteType === 'document',
  );
  const [contentResetKey, setContentResetKey] = useState(0);
  /** Inline AI 事务：请求、patch 和状态一起持有，切笔记 / 原文变化时整体作废。 */
  const [inlineRequest, setInlineRequest] = useState<InlineAIRequestState | null>(null);
  const [inlinePatch, setInlinePatch] = useState<InlineAIPatch | null>(null);
  const [inlineLoading, setInlineLoading] = useState(false);
  const [inlineApplying, setInlineApplying] = useState(false);
  const [inlineError, setInlineError] = useState<string | null>(null);
  const inlineAbortRef = useRef<AbortController | null>(null);
  const inlineRunIdRef = useRef(0);

  const clearInlineAI = useCallback(() => {
    inlineRunIdRef.current += 1;
    inlineAbortRef.current?.abort();
    inlineAbortRef.current = null;
    setInlineRequest(null);
    setInlinePatch(null);
    setInlineLoading(false);
    setInlineApplying(false);
    setInlineError(null);
  }, []);

  useEffect(() => {
    clearInlineAI();
  }, [note.id, clearInlineAI]);

  useEffect(() => () => {
    inlineAbortRef.current?.abort();
  }, []);
  const [description, setDescription] = useState(note.description ?? '');
  /**
   * 当前笔记的保护域（加密来源）。null 表示未加密。
   * 即便已解锁，仍需保留该信息以便后续保存请求带上 X-Note-Unlock 票据。
   */
  const [lockTarget, setLockTarget] = useState<{ scope: LockScope; id: string } | null>(
    note.lockedScope ? { scope: note.lockedScope as LockScope, id: note.lockedId ?? note.id } : null,
  );
  /** 是否处于锁定态（未持有有效票据）；锁定时渲染解锁页而非编辑器 */
  const [locked, setLocked] = useState<boolean>(() => {
    if (!note.lockedScope) return false;
    return !getUnlockToken(note.lockedScope as LockScope, note.lockedId ?? note.id);
  });
  /** lockTarget 的 ref 镜像，供异步回调读取最新值 */
  const lockTargetRef = useRef(lockTarget);
  lockTargetRef.current = lockTarget;
  /** 每篇笔记的保护域独立记录，旧笔记的离线失败不能读到新笔记的加密状态。 */
  const lockTargetsRef = useRef(new Map<string, { scope: LockScope; id: string } | null>());
  const lockPropNoteIdRef = useRef(note.id);
  if (lockPropNoteIdRef.current !== note.id) {
    lockTargetsRef.current.set(note.id, null);
    lockPropNoteIdRef.current = note.id;
  }
  if (note.lockedScope) {
    lockTargetsRef.current.set(note.id, { scope: note.lockedScope as LockScope, id: note.lockedId ?? note.id });
  }
  /** 是否显示解锁对话框 */
  const [showUnlockDialog, setShowUnlockDialog] = useState(false);

  /**
   * 取当前笔记应携带的解锁票据。
   * 未加密（lockTarget 为空）或尚未解锁时返回 null。
   */
  const currentUnlockToken = useCallback((): string | null => {
    const info = lockTargetsRef.current.has(note.id)
      ? lockTargetsRef.current.get(note.id)
      : lockTargetRef.current;
    if (!info) return null;
    return getUnlockToken(info.scope, info.id);
  }, [note.id]);
  /* ────── 命令体系相关状态 ────── */
  /** 编辑器注册的命令与菜单（附注册时的笔记类型） */
  const [registrySlot, setRegistrySlot] = useState<RegistrySlot | null>(null);
  /** 编辑器上报的大纲数据 */
  const [outlineSlot, setOutlineSlot] = useState<OutlineSlot | null>(null);
  /** 是否显示大纲侧栏 */
  const [showOutline, setShowOutline] = useState(false);
  /** 是否打开录音转写面板（仅富文本） */
  /** 命令面板开关 */
  const [paletteOpen, setPaletteOpen] = useState(false);
  /** 快捷键帮助弹窗 */
  const [showShortcuts, setShowShortcuts] = useState(false);
  /** 移动到文件夹弹窗 */
  const [showMoveDialog, setShowMoveDialog] = useState(false);
  /** 「发送到邮箱」弹窗（文件菜单触发） */
  const [showEmailDialog, setShowEmailDialog] = useState(false);
  /** 移动目标文件夹（空串表示根目录） */
  const [moveFolderId, setMoveFolderId] = useState('');
  const importInputRef = useRef<HTMLInputElement>(null);

  const contentLoadAtRef = useRef(0);
  const syncedContentNoteIdRef = useRef(note.id);
  const noteIdRef = useRef(note.id);
  // 渲染阶段即标记新笔记，避免 passive effect 前返回的旧请求污染新笔记。
  noteIdRef.current = note.id;
  const noteTypeRef = useRef(note.noteType);
  noteTypeRef.current = note.noteType;
  const lastRefreshTriggerRef = useRef(refreshTrigger);
  const mindMapEditorRef = useRef<NoteMindMapEditorHandle>(null);

  const { user, isGuest } = useAuth();
  const userId = user?.id ?? null;
  const saveContextRef = useRef({ onNoteUpdated, userId });
  saveContextRef.current = { onNoteUpdated, userId };
  /** 只保存当前已触发提示的正文版本；缺失项始终从现有编辑状态推导。 */
  const [organizePromptKey, setOrganizePromptKey] = useState<string | null>(null);
  const [organizeDismissals] = useState(createNoteOrganizeDismissals);

  /**
   * 离线保存：把本次修改写入本地缓存与待同步队列。
   * 仅在网络异常时调用，缓存中不存在该笔记时返回 false（调用方回退为普通失败提示）。
   * @param payload 本次修改的字段
   * @returns 是否成功入队
   */
  const persistOffline = useCallback(async (id: string, payload: OutboxPayload): Promise<boolean> => {
    // 加密文档不支持离线暂存：本地不缓存明文，队列也无法携带解锁票据回传，
    // 因此直接返回失败，由调用方提示「保存失败」并让用户联网后重试。
    if (lockTargetsRef.current.get(id)) return false;
    const cached = await readNote(id);
    if (!cached) return false;
    await saveOfflineEdit({ note: cached, payload });
    return true;
  }, []);

  const [saveController] = useState(() => new NoteSaveController(note.id, {
    title: note.title,
    description: note.description ?? '',
    content: note.content ?? null,
  }, {
    update: (id, data, unlockToken) => noteApi.update(id, data, unlockToken),
    persistOffline,
    onSaved: (id, updated, fields) => {
      if (noteIdRef.current !== id) return;
      const current = { ...updated, status: confirmedNoteStatusRef.current };
      if ('content' in fields) {
        const key = createNoteOrganizePrompt(current, fields);
        setOrganizePromptKey(key && !organizeDismissals.isDismissed(key) ? key : null);
      }
      saveContextRef.current.onNoteUpdated?.(current);
      const currentUserId = saveContextRef.current.userId;
      if (currentUserId && !lockTargetsRef.current.get(id)) void cacheFullNote(current, currentUserId);
    },
    onOffline: id => {
      if (noteIdRef.current === id) toast.success('已离线保存，联网后同步', { id: 'offline-save' });
    },
    onError: id => {
      if (noteIdRef.current === id) toast.error('保存失败，内容已保留，请重试', { id: 'save-failed' });
    },
  }));
  const saveSnapshot = useSyncExternalStore(saveController.subscribe, saveController.getSnapshot);
  const saveSnapshotRef = useRef<NoteSaveSnapshot>(saveSnapshot);
  saveSnapshotRef.current = saveSnapshot;

  /** 协作开关的本地版本号：切换后驱动 Hook 重读状态。 */
  const [collabBusy, setCollabBusy] = useState(false);
  const [collabToggleVersion, setCollabToggleVersion] = useState(0);

  /** 协作正文只在 CRDT 内更新；REST 仅保留标题/描述等非正文字段。 */
  const collaboration = useNoteCollaboration({
    noteId: note.id,
    noteType: note.noteType,
    isEncrypted: Boolean(note.isEncrypted),
    isLocked: locked,
    createdBy: note.createdBy,
    userId,
    userName: user?.name,
    content: (content ?? null) as Record<string, unknown> | null,
    refreshKey: collabToggleVersion,
    onContentChange: next => {
      if (noteIdRef.current !== note.id) return;
      setContent(next);
      saveController.setRemoteValue('content', next);
    },
  });
  const collaborationReadOnly = collaboration.collaborating && collaboration.readOnly;
  const editorCollaboration = useMemo(() => (
    collaboration.collaborating && collaboration.provider
      ? {
          provider: collaboration.provider,
          user: collaboration.user,
          readOnly: collaboration.readOnly,
        }
      : null
  ), [collaboration.collaborating, collaboration.provider, collaboration.user, collaboration.readOnly]);

  useEffect(() => {
    const handleOutboxSynced = (event: Event) => {
      const detail = (event as CustomEvent<{ noteId: string; payload: OutboxPayload }>).detail;
      if (detail) saveController.acknowledgeOffline(detail.noteId, detail.payload);
    };
    window.addEventListener(OUTBOX_SYNCED_EVENT, handleOutboxSynced);
    return () => window.removeEventListener(OUTBOX_SYNCED_EVENT, handleOutboxSynced);
  }, [saveController]);

  /**
   * 依据服务端返回同步锁定状态（保护域 + 是否锁定）。
   * 已解锁时 lockedScope/lockedId 仍会返回，因此保存请求能继续带上票据。
   * @param full 服务端返回的笔记
   * @returns 是否处于锁定态
   */
  const syncLockState = useCallback((full: Note): boolean => {
    const target = full.lockedScope
      ? { scope: full.lockedScope as LockScope, id: full.lockedId ?? full.id }
      : null;
    setLockTarget(target);
    lockTargetsRef.current.set(full.id, target);
    const isLocked = Boolean(full.isLocked);
    setLocked(isLocked);
    return isLocked;
  }, []);

  // 切换笔记：先即时恢复该笔记的本地草稿，并把旧笔记防抖中的修改补存。
  useEffect(() => {
    const previousId = saveController.getCurrentId();
    const previousLock = lockTargetsRef.current.get(previousId);
    const previousToken = previousLock ? getUnlockToken(previousLock.scope, previousLock.id) : null;
    const snapshot = saveController.selectNote(note.id, {
      title: note.title,
      description: note.description ?? '',
      content: note.content ?? null,
    }, previousToken);

    syncedContentNoteIdRef.current = note.id;
    noteIdRef.current = note.id;
    syncRemoteNoteStatus(note.id, note.status);
    setTitle(snapshot.values.title);
    setNoteTags(note.tags ?? []);
    setDescription(snapshot.values.description);
    setShowDescField(Boolean(snapshot.values.description));
    setShowTagPopover(false);
    setOrganizePromptKey(null);
    setContent(snapshot.values.content);
    setContentLoaded(Boolean(snapshot.values.content) || note.noteType === 'document');
    contentLoadAtRef.current = Date.now();

    noteApi.get(note.id, currentUnlockToken()).then(full => {
      if (noteIdRef.current !== note.id || saveController.hasPending(note.id, 'content')) return;
      // 锁定态：不写入正文、不落缓存，交由解锁页处理
      if (syncLockState(full)) {
        setContent(null);
        return;
      }
      // 加密文档的明文由 noteCache 统一剥离，不会落盘
      if (userId) void cacheFullNote(full, userId);
      setContent(full.content ?? null);
      saveController.setRemoteValue('content', full.content ?? null);
      setContentLoaded(true);
      syncRemoteNoteStatus(full.id, full.status);
      setNoteTags(full.tags ?? []);
    }).catch(async () => {
      // 离线：加密文档本地无明文可回退，保持锁定态并提示解锁
      if (lockTargetRef.current) {
        if (noteIdRef.current === note.id) { setLocked(true); setContentLoaded(false); }
        return;
      }
      // 离线：回退本地缓存正文，保证断网时仍可查看与编辑
      const cached = await readNote(note.id);
      if (!cached || noteIdRef.current !== note.id || saveController.hasPending(note.id, 'content')) return;
      setContent(cached.content ?? null);
      saveController.setRemoteValue('content', cached.content ?? null);
      setContentLoaded(true);
      syncRemoteNoteStatus(note.id, cached.status);
    });
  }, [note.id, userId, currentUnlockToken, syncLockState, saveController, syncRemoteNoteStatus]);

  // 离开页面前拦截：有未落库的内容时让浏览器弹确认框。
  // 防抖保存最长有 2s 延迟，直接关标签页/刷新会让这段输入无处可寻。
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      const status = saveSnapshotRef.current.status;
      const hasLocalDraft = Object.keys(saveSnapshotRef.current.pending).length > 0;
      if (!statusSavingRef.current && !hasLocalDraft && (status === 'saved' || status === 'offline')) return;
      e.preventDefault();
      // 兼容旧浏览器；现代浏览器会显示自定义文案
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, []);

  // 同笔记元数据更新（保存后列表同步）
  useEffect(() => {
    if (noteIdRef.current !== note.id) return;
    if (!saveController.hasPending(note.id, 'title')) setTitle(note.title);
    setNoteTags(note.tags ?? []);
    if (!saveController.hasPending(note.id, 'description')) setDescription(note.description ?? '');
    syncRemoteNoteStatus(note.id, note.status);
  }, [note.id, note.title, note.tags, note.description, note.status, saveController, syncRemoteNoteStatus]);

  // AI / 全局刷新：先补存草稿；仍有未保存字段时不拿旧远端内容覆盖编辑器。
  useEffect(() => {
    if (lastRefreshTriggerRef.current === refreshTrigger) return;
    lastRefreshTriggerRef.current = refreshTrigger;
    clearInlineAI();
    let cancelled = false;

    void saveController.flush(note.id, currentUnlockToken()).then(() => {
      if (cancelled) return null;
      return noteApi.get(note.id, currentUnlockToken());
    }).then(full => {
      if (!full || cancelled || noteIdRef.current !== note.id || saveController.hasPending(note.id)) return;
      if (syncLockState(full)) {
        setContent(null);
        setContentResetKey(k => k + 1);
        return;
      }
      if (userId) void cacheFullNote(full, userId);
      saveController.setRemoteValue('title', full.title);
      saveController.setRemoteValue('description', full.description ?? '');
      saveController.setRemoteValue('content', full.content ?? null);
      setContent(full.content ?? null);
      setContentLoaded(true);
      setNoteTags(full.tags ?? []);
      setTitle(full.title);
      setDescription(full.description ?? '');
      syncRemoteNoteStatus(full.id, full.status);
      setContentResetKey(k => k + 1);
      contentLoadAtRef.current = Date.now();
      }).catch(async () => {
      // 离线：加密文档刷新失败时同样保持锁定态，避免空白编辑器
      if (lockTargetRef.current) {
        if (!cancelled && noteIdRef.current === note.id) { setLocked(true); setContentLoaded(false); }
        return;
      }
      // 离线：刷新失败时回退本地缓存，避免编辑器被清空
      const cached = await readNote(note.id);
      if (!cached || cancelled || noteIdRef.current !== note.id || saveController.hasPending(note.id)) return;
      saveController.setRemoteValue('title', cached.title);
      saveController.setRemoteValue('description', cached.description ?? '');
      saveController.setRemoteValue('content', cached.content ?? null);
      setContent(cached.content ?? null);
      setContentLoaded(true);
      setNoteTags(cached.tags ?? []);
      setTitle(cached.title);
      setDescription(cached.description ?? '');
      syncRemoteNoteStatus(note.id, cached.status);
      setContentResetKey(k => k + 1);
      contentLoadAtRef.current = Date.now();
      });
    return () => { cancelled = true; };
  }, [refreshTrigger, note.id, userId, currentUnlockToken, syncLockState, saveController, syncRemoteNoteStatus, clearInlineAI]);

  useEffect(() => {
    const load = () => {
      noteApi.getBacklinks(note.id).then(setBacklinks).catch(() => setBacklinks([]));
    };
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(load, { timeout: 2000 });
      return () => window.cancelIdleCallback(id);
    }
    const timer = window.setTimeout(load, 150);
    return () => window.clearTimeout(timer);
  }, [note.id, refreshTrigger]);

  const loadRevisions = useCallback(async () => {
    try {
      const revs = await noteApi.listRevisions(note.id);
      setRevisions(revs);
    } catch {
      setRevisions([]);
    }
  }, [note.id]);

  const loadShares = useCallback(async () => {
    try {
      const data = await noteApi.listShares(note.id);
      setShares(data);
    } catch {
      setShares([]);
    }
  }, [note.id]);

  const handleAddTag = useCallback(async (tagName: string) => {
    const name = tagName.trim();
    if (!name) return;
    try {
      let tag = allTags.find(t => t.name === name);
      if (!tag) {
        tag = await noteTagApi.create({ name });
      }
      await noteTagApi.addToNote(note.id, tag.id);
      setNoteTags(prev => prev.some(t => t.id === tag!.id) ? prev : [...prev, tag!]);
      setTagInput('');
      setShowTagPopover(false);
      onTagsChanged?.();
      toast.success('标签已添加');
    } catch {
      toast.error('添加标签失败');
    }
  }, [allTags, note.id, onTagsChanged]);

  const handleRemoveTag = useCallback(async (tagId: string) => {
    try {
      await noteTagApi.removeFromNote(note.id, tagId);
      setNoteTags(prev => prev.filter(t => t.id !== tagId));
      onTagsChanged?.();
    } catch {
      toast.error('移除标签失败');
    }
  }, [note.id, onTagsChanged]);

  const [restoreTarget, setRestoreTarget] = useState<string | null>(null);
  const [diffRevision, setDiffRevision] = useState<NoteRevision | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [findHint, setFindHint] = useState('');
  const findInputRef = useRef<HTMLInputElement>(null);
  const [citationChunk, setCitationChunk] = useState<{ headingPath?: string | null; content: string; title: string } | null>(null);
  const [templateDialogOpen, setTemplateDialogOpen] = useState(false);
  const [templateName, setTemplateName] = useState('');

  const restoreRevisionNow = useCallback(async (revisionId: string) => {
    const targetId = note.id;
    try {
      await saveController.flush(targetId, currentUnlockToken());
      if (saveController.hasPending(targetId)) {
        toast.error('请先解决当前修改的保存问题，再恢复版本');
        return;
      }
      const updated = await noteApi.restoreRevision(targetId, revisionId);
      if (noteIdRef.current !== targetId) return;
      saveController.setRemoteValue('content', updated.content ?? null);
      saveController.setRemoteValue('title', updated.title);
      saveController.setRemoteValue('description', updated.description ?? '');
      onNoteUpdated?.(updated);
      setContent(updated.content ?? null);
      setTitle(updated.title);
      setDescription(updated.description ?? '');
      setContentResetKey(k => k + 1);
      contentLoadAtRef.current = Date.now();
        toast.success('已恢复到选定版本');
      loadRevisions();
    } catch {
      toast.error('恢复失败');
    }
  }, [note.id, onNoteUpdated, loadRevisions, saveController]);

  const handleRestoreRevision = useCallback((revisionId: string) => {
    setRestoreTarget(revisionId);
  }, []);

  const loadRelated = useCallback(async () => {
    setRelatedLoading(true);
    try {
      setRelatedNotes(await noteApi.related(note.id, 6));
    } catch {
      toast.error('加载相关笔记失败');
    } finally {
      setRelatedLoading(false);
    }
  }, [note.id]);

  const handleInsertRelatedLink = useCallback(async (target: RelatedNote) => {
    const targetId = note.id;
    try {
      await noteApi.linkRelated(targetId, target.id);
      const refreshed = await noteApi.get(targetId);
      if (noteIdRef.current !== targetId) return;
      saveController.setRemoteValue('content', refreshed.content ?? null);
      onNoteUpdated?.(refreshed);
      setContent(refreshed.content ?? null);
      setContentResetKey(k => k + 1);
      toast.success(`已插入 [[${target.title}]]`);
      await loadRelated();
    } catch {
      toast.error('插入链接失败');
    }
  }, [note.id, onNoteUpdated, loadRelated, saveController]);

  const loadTagSuggestions = useCallback(async () => {
    setTagSuggestionsLoading(true);
    try {
      setTagSuggestions(await noteApi.tagSuggestions(note.id, 5));
    } catch {
      toast.error('获取标签建议失败');
    } finally {
      setTagSuggestionsLoading(false);
    }
  }, [note.id]);

  useEffect(() => {
    if (!highlightChunkId) {
      setCitationChunk(null);
      return undefined;
    }
    let cancelled = false;
    void noteApi.getChunk(note.id, highlightChunkId)
      .then(chunk => { if (!cancelled) setCitationChunk(chunk); })
      .catch(() => { if (!cancelled) toast.error('引用原文已不可用'); });
    return () => { cancelled = true; };
  }, [note.id, highlightChunkId]);

  const locateCitation = useCallback((chunk: { content: string; headingPath?: string | null }) => {
    const finder = (window as unknown as {
      find?: (text: string, caseSensitive: boolean, backwards: boolean, wrap: boolean) => boolean;
    }).find;
    if (!finder) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    const probes = [
      chunk.content.trim().slice(0, 24),
      (chunk.headingPath || '').split('>').pop()?.trim() || '',
    ].filter(Boolean);
    for (const probe of probes) {
      if (finder(probe, false, false, true)) return;
    }
    toast('引用原文可能已被修改，已展示引用片段', { icon: 'ℹ️' });
  }, []);

  useEffect(() => {
    if (!citationChunk || !contentLoaded) return undefined;
    const timer = window.setTimeout(() => locateCitation(citationChunk), 600);
    return () => window.clearTimeout(timer);
  }, [citationChunk, contentLoaded, locateCitation]);

  useEffect(() => {
    if (showSidePanel === 'related') void loadRelated();
  }, [showSidePanel, loadRelated]);

  const runFind = useCallback((backwards = false) => {
    const query = findQuery.trim();
    if (!query) return;
    // Markdown 编辑态是 textarea：直接在源码里定位，而不是依赖 window.find
    const textarea = editorAreaRef.current?.querySelector('textarea');
    if (textarea) {
      const haystack = textarea.value;
      const needle = query.toLowerCase();
      const from = backwards
        ? Math.max(0, (textarea.selectionStart ?? 0) - needle.length - 1)
        : (textarea.selectionEnd ?? 0);
      let index = haystack.toLowerCase().indexOf(needle, from);
      if (index < 0) index = haystack.toLowerCase().indexOf(needle); // 回绕
      if (index < 0) {
        setFindHint('未找到');
        return;
      }
      textarea.focus();
      textarea.setSelectionRange(index, index + query.length);
      setFindHint('');
      return;
    }
    const finder = (window as unknown as {
      find?: (text: string, caseSensitive: boolean, backwards: boolean, wrap: boolean) => boolean;
    }).find;
    if (!finder) {
      setFindHint('当前浏览器不支持页内查找');
      return;
    }
    const found = finder(query, false, backwards, true);
    setFindHint(found ? '' : '未找到');
  }, [findQuery]);

  useEffect(() => {
    if (findOpen) {
      const timer = window.setTimeout(() => findInputRef.current?.focus(), 0);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [findOpen]);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f' && !event.shiftKey) {
        event.preventDefault();
        setFindOpen(true);
      }
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, []);

  /** 开启/关闭实时协作：仅负责人可操作，失败时保留原状态并提示。 */
  const toggleCollaboration = useCallback(async (nextEnabled: boolean) => {
    if (collabBusy) return;
    setCollabBusy(true);
    try {
      const status = nextEnabled
        ? await collaborationApi.enable(note.id)
        : await collaborationApi.disable(note.id);
      toast.success(status.enabled ? '已开启实时协作' : '已关闭实时协作');
      setCollabToggleVersion(version => version + 1);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '切换协作失败');
    } finally {
      setCollabBusy(false);
    }
  }, [collabBusy, note.id]);

  /** 音频概览：先生成口播稿，再调用语音合成；端点缺失时给出明确提示。 */
  const [overviewBusy, setOverviewBusy] = useState(false);
  const [overviewScript, setOverviewScript] = useState('');
  const [overviewAudioUrl, setOverviewAudioUrl] = useState('');
  const handleAudioOverview = useCallback(async () => {
    if (overviewBusy) return;
    setOverviewBusy(true);
    setOverviewAudioUrl('');
    try {
      const script = await audioOverviewApi.script(note.id);
      setOverviewScript(script.script);
      const audio = await audioOverviewApi.audio(note.id);
      setOverviewAudioUrl(audioDataUrl(audio));
      toast.success('音频概览已生成');
    } catch (error) {
      const message = error instanceof Error ? error.message : '生成音频概览失败';
      toast.error(message.includes('tts_unavailable') ? '当前模型没有语音合成端点' : message);
    } finally {
      setOverviewBusy(false);
    }
  }, [note.id, overviewBusy]);

  const handleRemoveShare = useCallback(async (userId: string) => {
    try {
      await noteApi.removeShare(note.id, userId);
      loadShares();
    } catch {
      toast.error('移除分享失败');
    }
  }, [note.id, loadShares]);

  const handleCreatePublicLink = useCallback(async () => {
    try {
      const link = await noteApi.createPublicLink(note.id);
      setPublicLinkToken(link.token);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '创建公开链接失败');
    }
  }, [note.id]);

  const handleCopyPublicLink = useCallback(async () => {
    if (!publicLinkToken) return;
    const url = new URL(`${import.meta.env.BASE_URL}p/${publicLinkToken}`, window.location.origin).toString();
    try {
      await navigator.clipboard.writeText(url);
      toast.success('公开链接已复制');
    } catch {
      toast.error('复制失败，请手动复制');
    }
  }, [publicLinkToken]);

  const handleRevokePublicLink = useCallback(async () => {
    try {
      await noteApi.revokePublicLink(note.id);
      setPublicLinkToken(null);
      toast.success('公开链接已撤销');
    } catch {
      toast.error('撤销失败');
    }
  }, [note.id]);

  // Auto-save title (debounce 1s)
  const handleTitleChange = useCallback((newTitle: string) => {
    setTitle(newTitle);
    saveController.edit('title', newTitle, 1000, currentUnlockToken());
  }, [saveController, currentUnlockToken]);

  /** 状态是独立字段，立即保存；归档不会删除笔记或影响正文自动保存。 */
  const handleNoteStatusChange = useCallback(async (nextStatus: NoteStatus) => {
    const id = note.id;
    if (statusSaving || nextStatus === noteStatusRef.current) return;
    const previousStatus = noteStatusRef.current;
    const unlockToken = currentUnlockToken();
    noteStatusRef.current = nextStatus;
    setNoteStatusState({ noteId: id, value: nextStatus, saving: true });
    try {
      const updated = await noteApi.update(id, { status: nextStatus }, unlockToken);
      if (noteIdRef.current !== id) return;
      const current = { ...updated, status: nextStatus };
      noteStatusRef.current = nextStatus;
      confirmedNoteStatusRef.current = nextStatus;
      setNoteStatusState({ noteId: id, value: nextStatus, saving: false });
      saveContextRef.current.onNoteUpdated?.(current);
      const currentUserId = saveContextRef.current.userId;
      if (currentUserId && !lockTargetsRef.current.get(id)) void cacheFullNote(current, currentUserId);
      toast.success(`已设为${NOTE_STATUS_LABEL[nextStatus]}`);
    } catch {
      if (noteIdRef.current !== id) return;
      noteStatusRef.current = previousStatus;
      confirmedNoteStatusRef.current = previousStatus;
      setNoteStatusState({ noteId: id, value: previousStatus, saving: false });
      toast.error('状态更新失败，请重试', { id: 'note-status-save-failed' });
    }
  }, [note.id, statusSaving, currentUnlockToken]);

  /* ── AI 标题 ──────────────────────────────────────
   * 与自动推导分工：后端在保存内容时会用「中心主题 / 首行 / 首节点」填充占位标题；
   * 这里处理正文没有显式标题的情况，由模型概括一个。生成结果先落在输入框里由用户确认，
   * 不直接静默写入。 */

  /** AI 正在生成标题 */
  const [aiTitleLoading, setAiTitleLoading] = useState(false);
  /** AI 标题建议（待用户确认） */
  const [aiTitleSuggestion, setAiTitleSuggestion] = useState<string | null>(null);

  // 切换笔记时清掉上一篇的建议，避免误应用到新笔记
  useEffect(() => {
    setAiTitleSuggestion(null);
    setAiTitleLoading(false);
  }, [note.id]);

  /** 请求 AI 生成标题建议（不写入，仅供确认） */
  const handleGenerateAiTitle = useCallback(async () => {
    if (aiTitleLoading) return;
    setAiTitleLoading(true);
    try {
      const result = await noteTitleApi.generate(note.id);
      if (!result.title) {
        toast.error('未能生成标题，请确认笔记内容不为空');
        return;
      }
      setAiTitleSuggestion(result.title);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'AI 标题生成失败');
    } finally {
      setAiTitleLoading(false);
    }
  }, [note.id, aiTitleLoading]);

  /** 从内容推导标题（不调模型，即时返回） */
  const handleDeriveTitle = useCallback(async () => {
    try {
      const result = await noteTitleApi.derive(note.id);
      if (!result.title) {
        toast.error('内容中没有可用的标题信息');
        return;
      }
      setAiTitleSuggestion(result.title);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '标题提取失败');
    }
  }, [note.id]);

  /** 采纳建议：填入输入框并沿用既有的自动保存流程 */
  const applyAiTitle = useCallback(() => {
    if (!aiTitleSuggestion) return;
    handleTitleChange(aiTitleSuggestion);
    setAiTitleSuggestion(null);
    toast.success('标题已更新');
  }, [aiTitleSuggestion, handleTitleChange]);

  // Auto-save description (debounce 1s)
  const handleDescriptionChange = useCallback((newDesc: string) => {
    setDescription(newDesc);
    saveController.edit('description', newDesc, 1000, currentUnlockToken());
  }, [saveController, currentUnlockToken]);

  const handleOpenDescription = useCallback(() => {
    setShowDescField(true);
    window.setTimeout(() => descriptionInputRef.current?.focus(), 0);
  }, []);

  const handleDismissOrganizeCard = useCallback(() => {
    if (!organizePromptKey) return;
    organizeDismissals.dismiss(organizePromptKey);
    setOrganizePromptKey(null);
  }, [organizePromptKey, organizeDismissals]);

  const handleMuteAllOrganizeCard = useCallback(() => {
    organizeDismissals.dismissAll();
    setOrganizePromptKey(null);
    toast.success('已关闭自动保存整理提示');
  }, [organizeDismissals]);

  // Click outside to close tag menu
  useEffect(() => {
    const h = (e: MouseEvent) => {
      if (tagPopoverRef.current && !tagPopoverRef.current.contains(e.target as Node)) {
        setShowTagPopover(false);
      }
    };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, []);

  useEffect(() => {
    if (showTagPopover) {
      setTimeout(() => tagInputRef.current?.focus(), 0);
    }
  }, [showTagPopover]);

  // Auto-save content (debounce 2s) — AI 刷新后 1.5s 内忽略编辑器初始化 onChange
  const handleContentChange = useCallback((newContent: unknown) => {
    // 任一正文编辑都会让基于旧原文的 patch 失效，同时取消仍在生成的请求。
    clearInlineAI();
    if (note.noteType === 'document') return;
    if (Date.now() - contentLoadAtRef.current < 1500) return;
    setContent(newContent);
    // 协作笔记以 Yjs 为唯一正文事实源，禁止再向 REST 提交 content。
    if (!collaboration.collaborating) {
      saveController.edit('content', newContent, 2000, currentUnlockToken());
    }
  }, [saveController, note.noteType, currentUnlockToken, clearInlineAI, collaboration.collaborating]);

  /** 当前编辑器（富文本或 Markdown）的块/选区读取，供预览和接受前校验。 */
  const currentEditorHandle = useCallback(() => (
    note.noteType === 'rich_text' ? richTextEditorRef.current : markdownEditorRef.current
  ), [note.noteType]);
  const readEditorBlockText = useCallback((blockId: string): string | null => (
    currentEditorHandle()?.getBlockText(blockId) ?? null
  ), [currentEditorHandle]);

  /** 执行一次 Inline AI 请求；runId + AbortController 共同防止过期响应落地。 */
  const runInlineAI = useCallback(async (request: InlineAIRequestState) => {
    const { noteId, selection } = request;
    const runId = ++inlineRunIdRef.current;
    inlineAbortRef.current?.abort();
    const blockText = readEditorBlockText(selection.blockId);
    if (noteIdRef.current !== noteId || blockText === null || blockText === undefined
      || !inlineSelectionStillMatches(selection, blockText)) {
      clearInlineAI();
      return;
    }

    setInlineRequest(request);
    setInlinePatch(null);
    setInlineError(null);
    setInlineLoading(true);
    const controller = new AbortController();
    inlineAbortRef.current = controller;
    let receivedPatch: InlineAIPatch | null = null;

    try {
      // expected_text 必须对应服务端已保存的原文；有防抖草稿时先立即落库。
      if (saveController.hasPending(noteId, 'content')) {
        const saved = await saveController.saveContentNow(content, currentUnlockToken());
        if (!saved) throw new Error('原文尚未保存，请重试');
      }
      if (runId !== inlineRunIdRef.current || noteIdRef.current !== noteId) return;

      for await (const event of streamInlineAI({
        noteId,
        selection,
        action: request.action,
        instruction: request.instruction,
        contextNoteIds: request.contextNoteIds,
        targetLanguage: request.targetLanguage,
        signal: controller.signal,
        unlockToken: currentUnlockToken(),
      })) {
        if (runId !== inlineRunIdRef.current || noteIdRef.current !== noteId) return;
        if (event.type === 'patch') {
          if (event.patch.blockId !== selection.blockId || event.patch.expectedText !== selection.text) {
            throw new Error('AI 返回的改写与当前选区不匹配，请重试');
          }
          receivedPatch = event.patch;
          setInlinePatch(event.patch);
        }
      }
      if (runId !== inlineRunIdRef.current || noteIdRef.current !== noteId) return;
      if (!receivedPatch) throw new Error('AI 未返回改写内容，请重试');
      setInlineLoading(false);
    } catch (error) {
      if (runId !== inlineRunIdRef.current || noteIdRef.current !== noteId) return;
      if (error instanceof DOMException && error.name === 'AbortError') return;
      setInlineLoading(false);
      setInlineError(error instanceof Error ? error.message : 'AI 生成失败，请重试');
    } finally {
      if (inlineAbortRef.current === controller) inlineAbortRef.current = null;
    }
  }, [saveController, content, currentUnlockToken, clearInlineAI, readEditorBlockText]);

  const startInlineAI = useCallback((
    action: InlineAIAction,
    instruction: string,
    selection: AIBlockSelection,
    contextNoteIds: string[] = [],
    targetLanguage?: string,
  ) => {
    if (!['rich_text', 'markdown'].includes(note.noteType) || note.isEncrypted) {
      toast.error('Inline AI 仅支持未加密的富文本或 Markdown 笔记');
      return;
    }
    void runInlineAI({
      noteId: note.id,
      selection,
      action,
      instruction,
      contextNoteIds,
      targetLanguage,
    });
  }, [note.noteType, note.isEncrypted, note.id, runInlineAI]);

  const handleSelectionAIAction = useCallback((
    selection: AIBlockSelection,
    action: SelectionAIAction,
    prompt: string,
  ) => {
    if (action === 'ask') {
      openAI({ presetMessage: prompt, selectionText: selection.text });
      return;
    }
    startInlineAI(action, prompt, selection);
  }, [openAI, startInlineAI]);

  const getToolbarBlockSelection = useCallback((): AIBlockSelection | null => {
    if (note.noteType === 'rich_text') return richTextEditorRef.current?.getBlockSelection() ?? null;
    if (note.noteType === 'markdown') return markdownEditorRef.current?.getBlockSelection() ?? null;
    // 非块编辑器保留原有「问 AI」入口，但不允许把无块锚点的选区送入 inline apply。
    const text = window.getSelection()?.toString() ?? '';
    return text.trim() ? { blockId: '', text, from: 0, to: text.length } : null;
  }, [note.noteType]);

  const handleInlineMenuRun = useCallback((
    action: InlineAIAction,
    instruction: string,
    selection: AIBlockSelection,
    contextNoteIds: string[],
    targetLanguage?: string,
  ) => {
    startInlineAI(action, instruction, selection, contextNoteIds, targetLanguage);
  }, [startInlineAI]);

  const handleAcceptInlineAI = useCallback(async () => {
    if (!inlineRequest || !inlinePatch || inlineLoading || inlineApplying) return;
    const { noteId, selection, action } = inlineRequest;
    const runId = inlineRunIdRef.current;
    const blockText = readEditorBlockText(selection.blockId);
    if (noteIdRef.current !== noteId || blockText === null || blockText === undefined
      || !inlineSelectionStillMatches(selection, blockText)) {
      setInlineError('原文已变化，请放弃后重新生成');
      return;
    }
    setInlineApplying(true);
    setInlineError(null);
    try {
      const updated = await applyInlineAI({
        noteId,
        patch: inlinePatch,
        action,
        unlockToken: currentUnlockToken(),
      });
      // apply 请求期间若切笔记、重新生成或继续编辑原文，旧事务已作废，不能用响应覆盖新内容。
      if (noteIdRef.current !== noteId || runId !== inlineRunIdRef.current) return;
      const nextContent = updated.content ?? (note.noteType === 'markdown' ? { text: '' } : { blocks: [] });
      // apply 已落库并创建修订；以返回正文作为权威值同步编辑器、缓存和保存状态。
      currentEditorHandle()?.applyContent(nextContent);
      setContent(nextContent);
      saveController.setRemoteValue('content', nextContent);
      clearInlineAI();
      const current = { ...updated, status: confirmedNoteStatusRef.current };
      saveContextRef.current.onNoteUpdated?.(current);
      if (userId && !lockTargetsRef.current.get(noteId)) void cacheFullNote(current, userId);
      toast.success('AI 改写已接受并保存');
    } catch (error) {
      if (noteIdRef.current === noteId && runId === inlineRunIdRef.current) {
        setInlineError(error instanceof Error ? error.message : '应用 AI 改写失败，请重试');
      }
    } finally {
      if (noteIdRef.current === noteId && runId === inlineRunIdRef.current) setInlineApplying(false);
    }
  }, [inlineRequest, inlinePatch, inlineLoading, inlineApplying, currentUnlockToken, saveController, clearInlineAI, userId]);
  const handleManualSave = useCallback(async () => {
    const saved = await saveController.saveManual(
      note.noteType !== 'document' && !collaboration.collaborating,
      true,
      currentUnlockToken(),
    );
    if (saved) toast.success('已保存');
  }, [saveController, note.noteType, currentUnlockToken, collaboration.collaborating]);

  const handleSaveAsTemplate = useCallback(() => {
    setTemplateName(`${title || '无标题'} 模板`);
    setTemplateDialogOpen(true);
  }, [title]);

  const handleSaveAsTemplateConfirmed = useCallback(async () => {
    const name = templateName.trim();
    if (!name) return;
    try {
      await noteTemplateApi.create({
        name,
        noteType: note.noteType,
        description: description || undefined,
        content: content != null ? (content as Record<string, unknown>) : undefined,
      });
      toast.success('已另存为模板');
    } catch {
      toast.error('保存模板失败');
    }
  }, [templateName, description, content, note.noteType]);

  /* ────── 面板级命令实现 ────── */

  /**
   * 导出笔记为指定格式（重型依赖按需动态加载）。
   * @param format 导出格式
   */
  const handleExport = useCallback(async (format: ExportFormat) => {
    try {
      const { exportNote } = await import('../../utils/noteExport');
      await exportNote(
        note.noteType,
        format,
        title,
        content,
        note.noteType === 'mindmap' ? mindMapEditorRef : undefined,
      );
      toast.success(`已导出 ${format.toUpperCase()}`);
    } catch (err) {
      console.error('Export failed:', err);
      toast.error('导出失败，请重试');
    }
  }, [note.noteType, title, content]);

  /**
   * 直接把一份新内容写入服务端（供导入使用），离线时入队。
   * @param next 新的内容载荷
   */
  const persistImportedContent = useCallback(async (next: unknown) => {
    setContent(next);
    const saved = await saveController.saveContentNow(next, currentUnlockToken());
    if (saved) toast.success('导入完成');
  }, [saveController, currentUnlockToken]);

  /**
   * 触发导入：思维导图 / 流程图交给各自编辑器的导入命令，其余类型走隐藏文件输入。
   * @param editorCommandMap 合并后的命令字典
   */
  const handleImport = useCallback((editorCommandMap: Record<string, NoteCommand>) => {
    if (note.noteType === 'document') return;
    const delegateId = note.noteType === 'mindmap'
      ? 'mindmap.import'
      : note.noteType === 'flowchart' ? 'flowchart.import' : null;
    if (delegateId && editorCommandMap[delegateId]) {
      void editorCommandMap[delegateId].run();
      return;
    }
    const input = importInputRef.current;
    if (!input) return;
    input.value = '';
    input.click();
  }, [note.noteType]);

  /**
   * 读取导入文件并替换正文。
   * @param file 用户选择的文件
   */
  const handleImportFile = useCallback(async (file: File) => {
    if (note.noteType === 'document') return;
    if (file.size > 2 * 1024 * 1024) {
      toast.error('文件过大，导入上限 2MB');
      return;
    }
    let text: string;
    try {
      text = await file.text();
    } catch {
      toast.error('文件读取失败');
      return;
    }
    if (note.noteType === 'markdown') {
      await persistImportedContent({ text });
    } else if (note.noteType === 'rich_text') {
      await persistImportedContent({ blocks: markdownTextToBlocks(text) });
    }
    contentLoadAtRef.current = Date.now();
    setContentResetKey(k => k + 1);
  }, [note.noteType, persistImportedContent]);

  /** 执行移动到文件夹 */
  const handleConfirmMove = useCallback(() => {
    setShowMoveDialog(false);
    onMoveNote?.(note.id, moveFolderId || null);
  }, [note.id, moveFolderId, onMoveNote]);

  /**
   * 提交解锁密码：校验通过后落地票据并载入明文正文。
   * 异常由 PasswordDialog 内部展示，对话框保持打开。
   * @param password 用户输入的密码
   */
  const handleUnlockSubmit = useCallback(async (password: string) => {
    const res = await noteLockApi.unlock(note.id, password);
    const scope = (res.note.lockedScope ?? lockTargetRef.current?.scope ?? 'note') as LockScope;
    const id = res.note.lockedId ?? lockTargetRef.current?.id ?? note.id;
    setUnlockToken(scope, id, res.unlockToken ?? null);
    setLockTarget({ scope, id });
    lockTargetsRef.current.set(note.id, { scope, id });
    setLocked(false);
    saveController.setRemoteValue('title', res.note.title);
    saveController.setRemoteValue('description', res.note.description ?? '');
    saveController.setRemoteValue('content', res.note.content ?? null);
    setTitle(res.note.title);
    setNoteTags(res.note.tags ?? []);
    setDescription(res.note.description ?? '');
    setContent(res.note.content ?? null);
    setContentLoaded(true);
    setContentResetKey(k => k + 1);
    contentLoadAtRef.current = Date.now();
    onNoteUpdated?.(res.note);
    toast.success('已解锁');
  }, [note.id, onNoteUpdated, saveController]);

  /* ────── 命令与菜单装配 ────── */

  /** 编辑器上报的注册信息（按笔记类型过滤掉过期的注册） */
  const registry = registrySlot && registrySlot.type === note.noteType ? registrySlot.registry : null;
  /** 大纲状态（按笔记类型过滤） */
  const outlineState = outlineSlot && outlineSlot.type === note.noteType ? outlineSlot.state : null;
  /** 当前笔记是否有大纲能力 */
  const outlineAvailable = Boolean(outlineState);

  /** 面板级命令（文件 / 视图 / 帮助） */
  const panelCommands = useMemo<NoteCommand[]>(() => {
    const isDocument = note.noteType === 'document';
    const exportOptions = isDocument ? [] : getExportOptions(note.noteType);
    const commands: NoteCommand[] = [
      { id: 'file.save', label: isDocument ? '保存标题/描述' : '保存笔记', shortcut: 'Mod+S', keywords: 'save 保存', run: handleManualSave },
      ...(isDocument ? [] : [{
        id: 'file.import',
        label: '导入文件…',
        keywords: 'import 导入 打开',
        run: () => handleImport(currentCommandMapRef.current),
      }]),
      ...(onImportDocument ? [{
        id: 'file.importDocument',
        label: '导入文档为新笔记…',
        keywords: 'import document pdf word excel ppt html 导入 文档',
        run: onImportDocument,
      }] : []),
      ...exportOptions.map(opt => ({
        id: `file.export.${opt.format}`,
        label: opt.label,
        keywords: `export 导出 ${opt.format}`,
        run: () => handleExport(opt.format),
      })),
      ...(isDocument ? [] : [
        { id: 'file.saveAsTemplate', label: '另存为模板…', keywords: 'template 模板', run: handleSaveAsTemplate },
        ...(isGuest ? [] : [{
          id: 'file.sendEmail',
          label: '发送到邮箱…',
          keywords: 'email mail 邮件 发信 发送',
          run: () => setShowEmailDialog(true),
        }]),
      ]),
      {
        id: 'file.duplicate',
        label: '复制笔记',
        keywords: 'duplicate copy 复制',
        run: () => onDuplicateNote?.(note.id),
        isEnabled: () => Boolean(onDuplicateNote),
      },
      {
        id: 'file.move',
        label: '移动到文件夹…',
        keywords: 'move folder 移动 文件夹',
        run: () => { setMoveFolderId(note.folderId ?? ''); setShowMoveDialog(true); },
        isEnabled: () => Boolean(onMoveNote),
      },
      {
        id: 'file.delete',
        label: '删除笔记',
        keywords: 'delete 删除 回收站',
        danger: true,
        run: () => onDeleteNote?.(note.id),
        isEnabled: () => Boolean(onDeleteNote),
      },
      { id: 'view.palette', label: '命令面板', shortcut: 'Mod+Shift+K', keywords: 'command palette 命令', run: () => setPaletteOpen(true) },
      { id: 'view.outline', label: '显示大纲', keywords: 'outline toc 大纲 目录', run: () => setShowOutline(v => !v), isEnabled: () => outlineAvailable, isChecked: () => showOutline },
      { id: 'view.fullscreen', label: isFullscreen ? '退出全屏' : '全屏编辑', keywords: 'fullscreen 全屏', run: () => onToggleFullscreen?.(), isEnabled: () => Boolean(onToggleFullscreen), isChecked: () => isFullscreen },
      { id: 'view.backlinks', label: '反向引用', keywords: 'backlink 反向引用 链接', run: () => setShowSidePanel(v => (v === 'backlinks' ? 'none' : 'backlinks')), isChecked: () => showSidePanel === 'backlinks' },
      { id: 'view.related', label: '相关笔记', keywords: 'related 相关 建议链接 语义', run: () => setShowSidePanel(v => (v === 'related' ? 'none' : 'related')), isChecked: () => showSidePanel === 'related' },
      ...(note.isEncrypted ? [] : [{
        id: 'view.comments',
        label: '评论',
        keywords: 'comment 评论 讨论 回复 提及',
        run: () => setShowSidePanel(v => (v === 'comments' ? 'none' : 'comments')),
        isChecked: () => showSidePanel === 'comments',
      }, {
        id: 'view.references',
        label: '引用与别名',
        keywords: 'reference backlink block alias 引用 反链 块 别名 未链接',
        run: () => setShowSidePanel(v => (v === 'references' ? 'none' : 'references')),
        isChecked: () => showSidePanel === 'references',
      }, {
        id: 'view.insights',
        label: '智能建议',
        keywords: 'insight review stale duplicate folder 回顾 过期 重复 文件夹',
        run: () => setShowSidePanel(v => (v === 'insights' ? 'none' : 'insights')),
        isChecked: () => showSidePanel === 'insights',
      }]),
      ...(isDocument ? [] : [{
        id: 'view.history',
        label: '版本历史',
        keywords: 'history revision 版本 历史',
        run: () => { void loadRevisions(); setShowSidePanel(v => (v === 'history' ? 'none' : 'history')); },
        isChecked: () => showSidePanel === 'history',
      }]),
      ...(isGuest ? [] : [{ id: 'view.share', label: '分享笔记', keywords: 'share 分享', run: () => { void loadShares(); setShowSidePanel(v => (v === 'share' ? 'none' : 'share')); }, isChecked: () => showSidePanel === 'share' }]),
      { id: 'view.tags', label: '管理标签', keywords: 'tag 标签', run: () => setShowTagPopover(v => !v) },
      {
        id: 'knowledge.distill',
        label: '抽取知识',
        keywords: 'knowledge distill 知识 蒸馏 抽取 知识库',
        run: () => { void knowledgeApi.distillNote(note.id).then((res) => toast.success(res.duplicate ? '已抽取过，未重复生成知识卡' : '已送入知识收件箱，审核后生成知识笔记')).catch((err: unknown) => toast.error(err instanceof Error ? err.message : '抽取知识失败')); },
      },
      {
        id: 'ai.audioOverview',
        label: '生成音频概览',
        keywords: 'audio tts 音频 概览 播报 朗读',
        run: () => { void handleAudioOverview(); },
      },
      { id: 'help.shortcuts', label: '快捷键说明', keywords: 'shortcut help 快捷键 帮助', run: () => setShowShortcuts(true) },
      { id: 'help.about', label: '关于笔记编辑器', keywords: 'about 关于', run: () => toast(`AIDriveNote · ${TYPE_META[note.noteType]?.label ?? note.noteType} 编辑器\n点击「命令」可搜索全部命令`, { icon: 'ℹ️' }) },
    ];
    return commands;
  }, [
    note.noteType, note.id, note.folderId, handleManualSave, handleImport, handleExport,
    handleSaveAsTemplate, onDuplicateNote, onDeleteNote, onMoveNote, onToggleFullscreen,
    outlineAvailable, showOutline, isFullscreen, showSidePanel, loadRevisions, loadShares,
    onImportDocument, isGuest,
  ]);

  /** 面板命令字典（编辑器命令的合并基准） */
  const panelCommandMap = useMemo(() => toCommandMap(panelCommands), [panelCommands]);

  /** 合并后的命令字典：面板优先 */
  const commandMap = useMemo(
    () => mergeCommandMaps(registry ? toCommandMap(registry.commands) : undefined, panelCommandMap),
    [registry, panelCommandMap],
  );

  /** 供命令闭包读取最新命令字典（避免循环依赖） */
  const currentCommandMapRef = useRef<Record<string, NoteCommand>>(commandMap);
  currentCommandMapRef.current = commandMap;

  /** 面板菜单组 */
  const panelGroups = useMemo<NoteMenuGroup[]>(() => {
    const isDocument = note.noteType === 'document';
    const exportItems: NoteMenuItem[] = isDocument
      ? []
      : getExportOptions(note.noteType).map(opt => ({ commandId: `file.export.${opt.format}` }));

    return [
      {
        id: 'file',
        items: [
          { commandId: 'file.save' },
          ...(isDocument ? [] : [
            { commandId: 'file.import', separatorBefore: true },
            ...(exportItems.length > 0 ? [{ children: exportItems, labelOverride: '导出为…' }] : []),
            { commandId: 'file.saveAsTemplate', separatorBefore: true },
          ]),
          ...(onImportDocument ? [{ commandId: 'file.importDocument' }] : []),
          { commandId: 'knowledge.distill', separatorBefore: true },
          { commandId: 'ai.audioOverview' },
          { commandId: 'file.duplicate' },
          { commandId: 'file.move' },
          { commandId: 'file.delete', separatorBefore: true },
        ],
      },
      {
        id: 'view',
        items: [
          ...(outlineAvailable ? [{ commandId: 'view.outline' }] : []),
          { commandId: 'view.fullscreen' },
          { commandId: 'view.palette' },
          { commandId: 'view.backlinks', separatorBefore: true },
          ...(isDocument ? [] : [
            { commandId: 'view.related' },
            ...(note.isEncrypted ? [] : [
              { commandId: 'view.comments' },
              { commandId: 'view.references' },
              { commandId: 'view.insights' },
            ]),
          ]),
          ...(isDocument ? [] : [{ commandId: 'view.history' }]),
          { commandId: 'view.share' },
          { commandId: 'view.tags' },
        ],
      },
      {
        id: 'help',
        items: [
          { commandId: 'help.shortcuts' },
          { commandId: 'help.about' },
        ],
      },
    ];
  }, [note.noteType, outlineAvailable, onImportDocument]);

  /** 最终菜单：面板组与编辑器组按 id 合并 */
  const menus = useMemo<NoteMenuEntry[]>(() => {
    const byId = new Map<NoteMenuGroupId, NoteMenuItem[]>();
    for (const group of panelGroups) byId.set(group.id, [...group.items]);
    for (const group of (registry?.groups ?? [])) {
      const existing = byId.get(group.id) ?? [];
      const appended = group.items.map((item, index) =>
        (index === 0 && existing.length > 0 ? { ...item, separatorBefore: true } : item));
      byId.set(group.id, [...existing, ...appended]);
    }
    return MENU_GROUP_ORDER
      .map(id => ({
        group: { id, label: MENU_GROUP_LABEL[id], items: byId.get(id) ?? [] } as NoteMenuGroup,
        commands: commandMap,
      }))
      .filter(entry => entry.group.items.length > 0);
  }, [panelGroups, registry, commandMap]);

  /** 命令面板可选命令：面板命令 + 编辑器全部命令（去重） */
  const paletteCommands = useMemo<NoteCommand[]>(() => {
    const seen = new Set<string>();
    const list: NoteCommand[] = [];
    for (const cmd of [...panelCommands, ...(registry?.commands ?? [])]) {
      if (seen.has(cmd.id)) continue;
      seen.add(cmd.id);
      list.push(cmd);
    }
    return list;
  }, [panelCommands, registry]);

  /**
   * 编辑器的注册回调（稳定引用，通过 ref 读取当前笔记类型）。
   * 兜底防环：registry 引用未变时返回原 state，避免「上报 → 父组件重渲染 →
   * 子编辑器 registry 重算 → 再上报」形成无限更新循环导致页面崩溃。
   */
  const handleRegistryChange = useCallback((next: NoteEditorRegistry) => {
    const type = noteTypeRef.current;
    setRegistrySlot(prev => (
      prev && prev.type === type && prev.registry === next ? prev : { type, registry: next }
    ));
  }, []);

  /** 编辑器的大纲上报回调（稳定引用） */
  const handleOutlineChange = useCallback((next: NoteOutlineState | null) => {
    setOutlineSlot({ type: noteTypeRef.current, state: next });
  }, []);

  /** Markdown 编辑器把图片插入能力注册到外层工具栏 */
  const handleRegisterImageInsert = useCallback(
    (handler: ((file: File) => Promise<void>) | null) => {
      imageInsertRef.current = handler;
    },
    [],
  );

  /** 命令面板关闭 */
  const handlePaletteClose = useCallback(() => setPaletteOpen(false), []);

  // 关闭编辑器时补存所有笔记的防抖草稿；旧笔记请求仍按其 ID 独立完成。
  useEffect(() => () => saveController.dispose(), [saveController]);

  // Ctrl+S 保存（⌘⇧K 已全局分配给统一捕获）
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 's') {
        e.preventDefault();
        handleManualSave();
      }
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [handleManualSave]);

  // 统一 ⌘K 面板里的「打开编辑器命令」入口
  useEffect(() => {
    const openPalette = () => setPaletteOpen(true);
    window.addEventListener('aidrivenote:open-command-palette', openPalette);
    return () => window.removeEventListener('aidrivenote:open-command-palette', openPalette);
  }, []);

  const typeMeta = TYPE_META[note.noteType] || TYPE_META.rich_text;
  const saveStatus = saveSnapshot.noteId === note.id ? saveSnapshot.status : 'saved';
  const currentOrganizeKey = useMemo(
    () => noteOrganizeKey(note.id),
    [note.id],
  );
  const currentOrganizeNote = { title, tags: noteTags, description };
  const showOrganizeCard = canShowNoteOrganizePrompt(
    organizePromptKey,
    currentOrganizeKey,
    saveStatus,
    currentOrganizeNote,
    organizeDismissals,
  );
  const organizeMissing = getMissingNoteOrganizeItems(currentOrganizeNote);

  // 锁定态：不渲染编辑器，只展示解锁页（标题可见、正文不可见）
  if (locked) {
    return (
      <NoteLockedView
        title={note.title}
        lockedByFolder={lockTarget?.scope === 'folder'}
        isDark={isDark}
        showUnlockDialog={showUnlockDialog}
        onBack={onBack}
        onOpenUnlockDialog={() => setShowUnlockDialog(true)}
        onCloseUnlockDialog={() => setShowUnlockDialog(false)}
        onUnlockSubmit={handleUnlockSubmit}
      />
    );
  }

  // content state 在 useEffect 中更新会滞后一帧；切换笔记时先用 prop 缓存
  const contentForEditor = syncedContentNoteIdRef.current !== note.id
    ? (note.content ?? null)
    : content;

  /** 大纲侧栏是否真正可见 */
  const outlineVisible = showOutline && Boolean(outlineState);
  const inlineBlockText = inlineRequest
    ? (readEditorBlockText(inlineRequest.selection.blockId) ?? inlineRequest.selection.text)
    : '';

  return (
    <div className={`h-full flex flex-col ${isDark ? 'bg-zinc-950' : 'bg-white'}`}>
      {/* 菜单栏 + 静默保存状态（自动保存为主，去掉抢眼实心橙色大按钮，降低顶栏视觉压迫） */}
      <div className={`flex items-center justify-between gap-2 py-1 border-b shrink-0 safe-x ${isDark ? 'border-zinc-800 bg-zinc-900' : 'border-gray-200 bg-white'}`}>
        <div className="flex items-center gap-2 min-w-0">
          {onBack ? (
            <button
              type="button"
              onClick={onBack}
              className={`shrink-0 p-1 -ml-1 rounded-md transition-colors ${isDark ? 'text-zinc-300 hover:bg-zinc-800' : 'text-gray-600 hover:bg-gray-100'}`}
              title="返回列表"
              aria-label="返回列表"
            >
              <ChevronLeft size={18} />
            </button>
          ) : null}
          <NoteMenuBar menus={menus} isDark={isDark} />
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {saveStatus === 'error' ? (
            <button
              type="button"
              onClick={() => void saveController.retry(currentUnlockToken())}
              className={`flex items-center gap-1 text-xs px-2 py-1 rounded-md border transition-colors ${
                isDark
                  ? 'border-red-900/60 bg-red-950/30 text-red-400 hover:bg-red-950/50'
                  : 'border-red-200 bg-red-50 text-red-600 hover:bg-red-100'
              }`}
              title="修改未保存，点击重试"
            >
              <AlertCircle size={12} /> 保存失败，重试
            </button>
          ) : (
            <button
              type="button"
              onClick={handleManualSave}
              disabled={saveStatus === 'saving'}
              role="status"
              aria-live="polite"
              title="自动保存已开启（点击或按 ⌘S 立即保存）"
              className={`flex items-center gap-1 rounded-md px-2 py-1 text-xs transition-colors disabled:opacity-60 ${
                saveStatus === 'offline'
                  ? 'text-amber-500 hover:bg-amber-500/10'
                  : saveStatus === 'idle'
                    ? 'border border-orange-300 bg-orange-50 text-orange-700 hover:bg-orange-100 dark:border-orange-800 dark:bg-orange-950/40 dark:text-orange-300'
                    : saveStatus === 'saved'
                      ? (isDark ? 'text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200' : 'text-gray-400 hover:bg-gray-100 hover:text-gray-600')
                      : (isDark ? 'text-zinc-400' : 'text-gray-500')
              }`}
            >
              {saveStatus === 'saving' && <Loader2 size={12} className="animate-spin text-orange-500" />}
              {saveStatus === 'saved' && <Check size={12} className="text-emerald-500" />}
              {saveStatus === 'idle' && <Save size={12} />}
              {saveStatus === 'idle' && '立即保存'}
              {saveStatus === 'saving' && '保存中…'}
              {saveStatus === 'saved' && '已自动保存'}
              {saveStatus === 'offline' && '离线待同步'}
            </button>
          )}
          {note.indexStatus === 'pending' && (
            <span className={`text-[11px] ${isDark ? 'text-zinc-500' : 'text-gray-400'}`} title="正在建立语义索引，完成后可被 AI 检索">
              索引中…
            </span>
          )}
          {note.indexStatus === 'failed' && (
            <span className="text-[11px] text-red-500" title="语义索引失败：保存一次可重试，或运行回填脚本">
              索引失败
            </span>
          )}
          <button
            type="button"
            onClick={() => setPaletteOpen(true)}
            className={`hidden sm:inline-flex items-center gap-1 px-2 py-1 text-[11px] rounded-md border transition-colors ${
              isDark
                ? 'border-zinc-700 text-zinc-400 hover:bg-zinc-800'
                : 'border-gray-200 text-gray-500 hover:bg-gray-100'
            }`}
            title="打开编辑器命令面板"
          >
            命令
          </button>
        </div>
      </div>

      {/* Title row — 紧凑留白，低频编号下移到页脚，把横向空间让给标题 */}
      <div className={`px-[var(--app-gutter)] py-1.5 border-b ${isDark ? 'border-zinc-800 bg-zinc-900/50' : 'border-gray-100 bg-white'}`}>
        <div className="flex items-center gap-2 min-w-0">
          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium shrink-0 ${typeMeta.badgeColor}`}>
            {typeMeta.icon} {typeMeta.label}
          </span>
          <select
            aria-label="笔记状态"
            value={noteStatus}
            disabled={statusSaving}
            onChange={event => void handleNoteStatusChange(event.target.value as NoteStatus)}
            title="归档不会删除笔记，仍可搜索和打开"
            className={`shrink-0 max-w-[120px] rounded-md border px-1.5 py-0.5 text-xs outline-none transition-colors disabled:opacity-60 ${
              isDark
                ? 'border-zinc-700 bg-zinc-800 text-zinc-300 focus:border-orange-500'
                : 'border-gray-200 bg-white text-gray-600 focus:border-orange-500'
            }`}
          >
            {NOTE_STATUSES.map(status => (
              <option key={status} value={status}>{NOTE_STATUS_LABEL[status]}</option>
            ))}
          </select>
          {note.folderId && folders.length > 0 && (() => {
            const folder = folders.find(f => f.id === note.folderId);
            return folder ? (
              <span className={`text-xs hidden md:flex items-center gap-1 shrink-0 ${isDark ? 'text-zinc-500' : 'text-gray-400'}`}>
                <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V7z" /></svg>
                {folder.name}
              </span>
            ) : null;
          })()}
          {note.isFavorite && (
            <Star size={14} className="text-amber-400 fill-amber-400 shrink-0" />
          )}
          <input
            value={title}
            onChange={e => handleTitleChange(e.target.value)}
            placeholder="输入标题..."
            className={`flex-1 min-w-0 text-lg font-semibold tracking-tight outline-none bg-transparent ${
              isDark ? 'text-white placeholder-zinc-600' : 'text-gray-900 placeholder-gray-300'
            }`}
          />
          {/* AI 标题：生成建议 → 用户确认后才写入 */}
          <div className="shrink-0 flex items-center gap-1">
            {aiTitleSuggestion ? (
              <>
                <span className={`hidden md:inline text-xs max-w-[180px] truncate ${
                  isDark ? 'text-gray-400' : 'text-gray-500'
                }`} title={aiTitleSuggestion}>
                  {aiTitleSuggestion}
                </span>
                <button
                  type="button"
                  onClick={applyAiTitle}
                  title="采纳该标题"
                  className="p-1 rounded-md bg-orange-600 text-white hover:bg-orange-700 transition-colors"
                >
                  <Check size={14} />
                </button>
                <button
                  type="button"
                  onClick={() => setAiTitleSuggestion(null)}
                  title="忽略"
                  className={`p-1 rounded-md transition-colors ${
                    isDark ? 'text-gray-400 hover:bg-gray-700' : 'text-gray-500 hover:bg-gray-100'
                  }`}
                >
                  <X size={14} />
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => void handleDeriveTitle()}
                  title="从内容提取标题（中心主题 / 首行 / 首个节点）"
                  className={`p-1 rounded-md transition-colors ${
                    isDark ? 'text-gray-400 hover:bg-gray-700' : 'text-gray-500 hover:bg-gray-100'
                  }`}
                >
                  <FileText size={14} />
                </button>
                {/* AI 生成标题会真实调用大模型；匿名账号可用（只能用自己创建的模型） */}
                <button
                  type="button"
                  onClick={() => void handleGenerateAiTitle()}
                  disabled={aiTitleLoading}
                  title="AI 生成标题"
                  className={`p-1 rounded-md transition-colors disabled:opacity-50 ${
                    isDark ? 'text-gray-400 hover:bg-gray-700' : 'text-gray-500 hover:bg-gray-100'
                  }`}
                >
                  {aiTitleLoading ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />}
                </button>
              </>
            )}
          </div>
          {/* Inline tag chips (compact) */}
          <div className="hidden sm:flex items-center gap-1 shrink-0 max-w-[30%] overflow-hidden">
            {noteTags.slice(0, 2).map(tag => (
              <span
                key={tag.id}
                className="inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 rounded-full truncate max-w-[72px]"
                style={{ backgroundColor: `${tag.color}20`, color: tag.color }}
                title={tag.name}
              >
                {tag.name}
                <button type="button" onClick={() => handleRemoveTag(tag.id)} className="hover:opacity-70 shrink-0">
                  <X size={9} />
                </button>
              </span>
            ))}
            {noteTags.length > 2 && (
              <span className={`text-[10px] ${isDark ? 'text-gray-500' : 'text-gray-400'}`}>+{noteTags.length - 2}</span>
            )}
          </div>
          {/* 拍照录入：Markdown 编辑器注册插入能力，图标放在顶部操作行 */}
          {note.noteType === 'markdown' && (
            <ImageCaptureButton
              title="拍照录入"
              size={13}
              onCaptured={(file) => imageInsertRef.current?.(file) ?? Promise.resolve()}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs transition-colors ${
                isDark ? 'text-gray-400 hover:bg-gray-700 hover:text-gray-200' : 'text-gray-500 hover:bg-gray-100 hover:text-gray-700'
              }`}
            />
          )}
          {/* Related notes trigger */}
          <button
            type="button"
            onClick={() => setShowSidePanel(v => (v === 'related' ? 'none' : 'related'))}
            className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs transition-colors ${
              showSidePanel === 'related'
                ? (isDark ? 'bg-orange-900/40 text-orange-300' : 'bg-orange-50 text-orange-600')
                : (isDark ? 'text-gray-400 hover:bg-gray-700 hover:text-gray-200' : 'text-gray-500 hover:bg-gray-100 hover:text-gray-700')
            }`}
            title="相关笔记 / 建议链接"
          >
            <Sparkles size={13} />
          </button>
          {/* Tag popover trigger */}
          <div className="relative shrink-0" ref={tagPopoverRef}>
            <button
              type="button"
              onClick={() => setShowTagPopover(v => !v)}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs transition-colors ${
                showTagPopover
                  ? (isDark ? 'bg-orange-900/40 text-orange-300' : 'bg-orange-50 text-orange-600')
                  : (isDark ? 'text-gray-400 hover:bg-gray-700 hover:text-gray-200' : 'text-gray-500 hover:bg-gray-100 hover:text-gray-700')
              }`}
              title="管理标签"
            >
              <Tag size={13} />
              {noteTags.length > 0 && <span>{noteTags.length}</span>}
            </button>
            {showTagPopover && (
              <div
                className={`absolute right-0 top-full mt-1 z-50 w-56 rounded-lg border shadow-xl p-2 ${
                  isDark ? 'bg-gray-800 border-gray-700' : 'bg-white border-gray-200'
                }`}
              >
                <p className={`text-[10px] font-medium mb-1.5 ${isDark ? 'text-gray-400' : 'text-gray-500'}`}>标签</p>
                {noteTags.length > 0 && (
                  <div className="flex flex-wrap gap-1 mb-2">
                    {noteTags.map(tag => (
                      <span
                        key={tag.id}
                        className="inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 rounded-full"
                        style={{ backgroundColor: `${tag.color}20`, color: tag.color }}
                      >
                        {tag.name}
                        <button type="button" onClick={() => handleRemoveTag(tag.id)} className="hover:opacity-70">
                          <X size={9} />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
                <div className="flex items-center gap-1">
                  <input
                    ref={tagInputRef}
                    value={tagInput}
                    onChange={e => setTagInput(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter') { e.preventDefault(); void handleAddTag(tagInput); }
                      if (e.key === 'Escape') setShowTagPopover(false);
                    }}
                    placeholder="输入标签名..."
                    className={`flex-1 text-xs px-2 py-1 rounded border outline-none ${
                      isDark ? 'bg-gray-900 border-gray-600 text-gray-200' : 'bg-gray-50 border-gray-200'
                    }`}
                  />
                  <button
                    type="button"
                    onClick={() => void handleAddTag(tagInput)}
                    className="p-1 rounded bg-orange-600 text-white hover:bg-orange-700"
                  >
                    <Plus size={12} />
                  </button>
                </div>
                <div className="mt-2 pt-2 border-t" style={{ borderColor: isDark ? '#374151' : '#e5e7eb' }}>
                  <button
                    type="button"
                    onClick={() => void loadTagSuggestions()}
                    disabled={tagSuggestionsLoading}
                    className="text-[10px] text-orange-600 hover:underline disabled:opacity-50 dark:text-orange-400"
                  >
                    {tagSuggestionsLoading ? '分析中…' : '✨ 建议标签'}
                  </button>
                  {tagSuggestions.length > 0 && (
                    <div className="flex flex-wrap gap-1 mt-1">
                      {tagSuggestions.map(suggestion => (
                        <button
                          key={suggestion.name}
                          type="button"
                          onClick={() => {
                            void handleAddTag(suggestion.name);
                            setTagSuggestions(prev => prev.filter(item => item.name !== suggestion.name));
                          }}
                          className="text-[10px] px-1.5 py-0.5 rounded-full border border-orange-200 text-orange-600 hover:bg-orange-50 dark:border-orange-800 dark:text-orange-300 dark:hover:bg-orange-900/30"
                          title={suggestion.existing ? '已有标签，正文中出现' : '从正文提取的新标签'}
                        >
                          + {suggestion.name}{suggestion.existing ? ' ·已有' : ''}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                {allTags.filter(t => !noteTags.some(nt => nt.id === t.id)).length > 0 && (
                  <div className="mt-2 pt-2 border-t border-dashed flex flex-wrap gap-1 max-h-24 overflow-y-auto"
                    style={{ borderColor: isDark ? '#374151' : '#e5e7eb' }}
                  >
                    {allTags
                      .filter(t => !noteTags.some(nt => nt.id === t.id))
                      .map(tag => (
                        <button
                          key={tag.id}
                          type="button"
                          onClick={() => void handleAddTag(tag.name)}
                          className="text-[10px] px-1.5 py-0.5 rounded-full border transition-colors hover:opacity-80"
                          style={{ borderColor: `${tag.color}40`, color: tag.color }}
                        >
                          + {tag.name}
                        </button>
                      ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
        {/* Description — expand on demand */}
        {showDescField || description ? (
          <input
            ref={descriptionInputRef}
            value={description}
            onChange={e => handleDescriptionChange(e.target.value)}
            placeholder="添加描述..."
            className={`w-full text-xs mt-1 outline-none bg-transparent ${
              isDark ? 'text-gray-400 placeholder-gray-600' : 'text-gray-500 placeholder-gray-400'
            }`}
          />
        ) : (
          <button
            type="button"
            onClick={handleOpenDescription}
            className={`text-[11px] mt-0.5 ${isDark ? 'text-gray-600 hover:text-gray-400' : 'text-gray-400 hover:text-gray-600'}`}
          >
            + 添加描述
          </button>
        )}
      </div>



      {/* Audio overview strip */}
      {(overviewScript || overviewAudioUrl) && (
        <div className={`shrink-0 border-b px-5 py-2 ${isDark ? 'border-zinc-800 bg-zinc-900/60' : 'border-gray-200 bg-orange-50/40'}`}>
          <div className="flex items-center justify-between gap-2">
            <span className={`text-xs font-semibold ${isDark ? 'text-zinc-200' : 'text-gray-700'}`}>音频概览</span>
            <button type="button" onClick={() => { setOverviewScript(''); setOverviewAudioUrl(''); }} className="text-[11px] text-gray-500 hover:underline">关闭</button>
          </div>
          {overviewScript && <p className={`mt-1 max-h-20 overflow-y-auto whitespace-pre-wrap text-[11px] ${isDark ? 'text-zinc-300' : 'text-gray-600'}`}>{overviewScript}</p>}
          {overviewAudioUrl ? <audio controls src={overviewAudioUrl} className="mt-1 w-full" /> : null}
        </div>
      )}

      {/* Editor + outline + 右侧并排辅助抽屉 */}
      <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
        {citationChunk && (
          <div className={`flex shrink-0 items-start gap-2 border-b px-3 py-2 text-xs ${
            isDark ? 'border-emerald-900 bg-emerald-950/30 text-emerald-200' : 'border-emerald-200 bg-emerald-50 text-emerald-800'
          }`}>
            <div className="min-w-0 flex-1">
              <p className="font-medium">
                来自 AI 引用{citationChunk.headingPath ? ` · ${citationChunk.headingPath}` : ''}
              </p>
              <p className="truncate opacity-80">“{citationChunk.content.slice(0, 160)}”</p>
            </div>
            <button type="button" onClick={() => locateCitation(citationChunk)} className="shrink-0 underline underline-offset-2">
              定位
            </button>
            <button
              type="button"
              onClick={() => { setCitationChunk(null); onDismissCitation?.(); }}
              className="shrink-0 opacity-70 hover:opacity-100"
              aria-label="关闭引用定位"
            >
              <X size={13} />
            </button>
          </div>
        )}
        {findOpen && (
          <div className={`flex shrink-0 items-center gap-2 border-b px-3 py-1.5 ${isDark ? 'border-gray-700 bg-gray-800' : 'border-gray-200 bg-gray-50'}`}>
            <input
              ref={findInputRef}
              value={findQuery}
              onChange={event => { setFindQuery(event.target.value); setFindHint(''); }}
              onKeyDown={event => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  runFind(event.shiftKey);
                } else if (event.key === 'Escape') {
                  event.preventDefault();
                  setFindOpen(false);
                  setFindHint('');
                }
              }}
              placeholder="在笔记内查找…（Enter 下一个，Shift+Enter 上一个）"
              className={`w-64 rounded-md border px-2 py-1 text-xs outline-none ${isDark ? 'bg-gray-900 border-gray-600 text-gray-100' : 'bg-white border-gray-200'}`}
            />
            <button type="button" onClick={() => runFind(false)} className="text-[11px] text-orange-600 hover:underline">下一个</button>
            <button type="button" onClick={() => runFind(true)} className="text-[11px] text-orange-600 hover:underline">上一个</button>
            {findHint && <span className="text-[11px] text-red-500">{findHint}</span>}
            <button type="button" onClick={() => { setFindOpen(false); setFindHint(''); }} className="ml-auto text-[11px] text-gray-500 hover:underline">关闭</button>
          </div>
        )}
        <div className="flex-1 min-h-0 flex overflow-hidden">
        <div ref={editorAreaRef} className="relative flex-1 min-w-0 min-h-0 overflow-hidden">
          {showOrganizeCard && (
            <NoteOrganizeBanner
              isDark={isDark}
              missing={organizeMissing}
              onDismiss={handleDismissOrganizeCard}
              onMuteAll={handleMuteAllOrganizeCard}
              onDeriveTitle={() => void handleDeriveTitle()}
              onOpenTags={() => setShowTagPopover(true)}
              onOpenDescription={handleOpenDescription}
            />
          )}
          {!contentLoaded && content == null ? (
            <div className={`flex flex-col items-center justify-center h-full ${isDark ? 'text-gray-500' : 'text-gray-400'}`}>
              <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-orange-600 mb-2" />
              <span className="text-xs">加载内容中…</span>
            </div>
          ) : (
            <NoteEditorContainer
              ref={note.noteType === 'mindmap' ? mindMapEditorRef : note.noteType === 'rich_text' ? richTextEditorRef : undefined}
              key={note.id}
              noteId={note.id}
              noteType={note.noteType}
              content={contentForEditor}
              document={note.document}
              contentResetKey={contentResetKey}
              collaborationKey={collaboration.collaborating ? collaboration.providerKey : null}
              collaboration={editorCollaboration}
              inlineDiff={inlineRequest && inlinePatch ? {
                selection: inlineRequest.selection,
                blockText: readEditorBlockText(inlineRequest.selection.blockId) ?? inlineRequest.selection.text,
                replacement: inlinePatch.replacement,
              } : (inlineRequest && inlineLoading ? {
                selection: inlineRequest.selection,
                blockText: readEditorBlockText(inlineRequest.selection.blockId) ?? inlineRequest.selection.text,
                replacement: null,
              } : null)}
              readOnly={collaborationReadOnly}
              onChange={handleContentChange}
              isDark={isDark}
              unlockToken={currentUnlockToken()}
              onRegistryChange={handleRegistryChange}
              onOutlineChange={handleOutlineChange}
              onRegisterImageInsert={handleRegisterImageInsert}
              onRegisterInlineHandle={registerMarkdownInline}
              onRegisterSelectionRect={registerMarkdownSelectionRect}
              onInlineRun={handleInlineMenuRun}
            />
          )}
        </div>
        {outlineVisible && outlineState && (
          <NoteOutlinePanel
            items={outlineState.items}
            activeId={outlineState.activeId}
            onSelect={outlineState.onSelect}
            onClose={() => setShowOutline(false)}
            isDark={isDark}
          />
        )}
        <NoteSidePanels
          panel={showSidePanel}
          note={note}
          userId={userId}
          isGuest={isGuest}
          isDark={isDark}
          collaborationReadOnly={collaborationReadOnly}
          collaborating={collaboration.collaborating}
          collaborationPending={Boolean(collaboration.pending)}
          collabBusy={collabBusy}
          backlinks={backlinks}
          relatedNotes={relatedNotes}
          relatedLoading={relatedLoading}
          revisions={revisions}
          shares={shares}
          publicLinkToken={publicLinkToken}
          onClose={() => setShowSidePanel('none')}
          onOpenRelated={onOpenRelated}
          onMoveNote={onMoveNote}
          onInsertRelatedLink={handleInsertRelatedLink}
          onRestoreRevision={handleRestoreRevision}
          onDiffRevision={setDiffRevision}
          onToggleCollaboration={toggleCollaboration}
          onSharesChanged={() => void loadShares()}
          onRemoveShare={handleRemoveShare}
          onCreatePublicLink={handleCreatePublicLink}
          onCopyPublicLink={handleCopyPublicLink}
          onRevokePublicLink={handleRevokePublicLink}
        />
        </div>
      </div>

      {/* Footer: noteNo + stats + last save hint */}
      <div className={`tabular-nums flex items-center justify-between py-1.5 border-t shrink-0 safe-bottom safe-x ${isDark ? 'border-zinc-800 bg-zinc-900/60' : 'border-gray-100 bg-gray-50'}`}>
        <span className={`text-xs ${isDark ? 'text-zinc-500' : 'text-gray-400'}`}>
          {note.noteNo ? `${note.noteNo} · ` : ''}
          {note.noteType === 'document' && note.document
            ? [
                formatBytes(note.document.sizeBytes),
                note.document.pageCount ? `${note.document.pageCount}${pageUnit(note.document.ext)}` : '',
                note.document.extractStatus === 'failed' ? '正文抽取失败' : '',
              ].filter(Boolean).join(' · ')
            : calcNoteStats(note.noteType, content)}
        </span>
        <span className={`text-xs hidden sm:inline ${isDark ? 'text-zinc-500' : 'text-gray-400'}`}>
          {note.updatedAt ? `更新于 ${new Date(note.updatedAt).toLocaleString('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}` : ''}
        </span>
      </div>

      {/* 隐藏的导入文件输入（文档笔记不支持覆盖正文） */}
      {note.noteType !== 'document' && (
      <input
        ref={importInputRef}
        type="file"
        accept={note.noteType === 'markdown' || note.noteType === 'rich_text'
          ? '.md,.markdown,.txt,text/plain,text/markdown'
          : '.json,.smm,.xml,.drawio'}
        className="hidden"
        onChange={e => {
          const file = e.target.files?.[0];
          if (file) void handleImportFile(file);
        }}
      />
      )}

      {/* 命令面板 */}
      <NoteCommandPalette
        open={paletteOpen}
        onClose={handlePaletteClose}
        commands={paletteCommands}
        isDark={isDark}
      />

      {/* 发送到邮箱弹窗 */}
      {showEmailDialog && (
        <NoteEmailDialog
          note={note}
          isDark={isDark}
          onClose={() => setShowEmailDialog(false)}
        />
      )}

      <MoveFolderModal
        open={showMoveDialog}
        folders={folders}
        moveFolderId={moveFolderId}
        isDark={isDark}
        onChangeFolderId={setMoveFolderId}
        onClose={() => setShowMoveDialog(false)}
        onConfirm={handleConfirmMove}
      />

      <ShortcutsHelpModal
        open={showShortcuts}
        isDark={isDark}
        onClose={() => setShowShortcuts(false)}
      />

      <RevisionDiffDialog
        open={diffRevision !== null}
        isDark={isDark}
        title={diffRevision?.title ?? ''}
        lines={diffRevision
          ? diffLines(
              contentToPlainText(note.noteType, diffRevision.contentSnapshot),
              contentToPlainText(note.noteType, content),
            )
          : []}
        onClose={() => setDiffRevision(null)}
      />

      <AISelectionToolbar
        containerRef={editorAreaRef}
        isDark={isDark}
        getBlockSelection={getToolbarBlockSelection}
        getSelectionRect={getMarkdownSelectionRect}
        onAction={handleSelectionAIAction}
      />

      {inlineRequest && (
        <InlineDiffPreview
          selection={inlineRequest.selection}
          blockText={inlineBlockText}
          patch={inlinePatch}
          loading={inlineLoading}
          applying={inlineApplying}
          error={inlineError}
          isDark={isDark}
          onAccept={() => void handleAcceptInlineAI()}
          onDiscard={clearInlineAI}
          onRetry={() => void runInlineAI(inlineRequest)}
        />
      )}

      <ConfirmDialog
        isOpen={restoreTarget !== null}
        onClose={() => setRestoreTarget(null)}
        onConfirm={() => {
          const revisionId = restoreTarget;
          setRestoreTarget(null);
          if (revisionId) void restoreRevisionNow(revisionId);
        }}
        title="恢复到历史版本"
        message="当前内容会先保存为一条历史版本，然后恢复到所选版本。"
        confirmLabel="恢复"
        cancelLabel="取消"
        variant="warning"
      />

      <PromptDialog
        isOpen={templateDialogOpen}
        title="另存为模板"
        label="模板名称"
        value={templateName}
        onChange={setTemplateName}
        onCancel={() => setTemplateDialogOpen(false)}
        onConfirm={() => {
          setTemplateDialogOpen(false);
          void handleSaveAsTemplateConfirmed();
        }}
        confirmLabel="保存模板"
      />
    </div>
  );
};

export default NoteEditorPanel;