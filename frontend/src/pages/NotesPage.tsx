/**
 * NotesPage – AIDriveNote 笔记管理（两栏布局）
 *
 * 左侧笔记列表面板（含文件夹树、分类筛选）+ 右侧编辑器面板
 * 支持可拖拽调整宽度、全屏模式、暗色主题、文件夹管理
 */
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  FileText,
  Code2, Brain, GitFork, PanelLeftOpen, Plus, Upload,
  Search, Zap, CalendarDays, BookTemplate, FileJson,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { useApp } from '../contexts/AppContext';
import { useAuth } from '../contexts/AuthContext';
import { useIsMobile } from '../hooks/useMobile';
import {
  clampNumber,
  usePersistentStateDebounced,
} from '../hooks/usePersistentState';
import { buildNoteQuickActions } from '../utils/noteAIActions';
import { isNetworkError } from '../services/client';
import {
  noteApi, noteDocumentApi, noteFolderApi, noteTemplateApi, noteTagApi, noteLockApi,
  setUnlockToken, clearUnlockToken,
  type Note, type NoteCreate, type NoteUpdate, type NoteFolder, type NoteTag, type LockScope,
} from '../services/note';
import {
  cacheList, cacheNoteMetas, dropCached, readAllNotes, readList, readMemoryList, readNote, stripCachedContent, syncMemoryList, toNote,
} from '../services/offline/noteCache';
import {
  createOfflineNote, deleteOfflineNote, saveOfflineEdit,
} from '../services/offline/offlineQueue';
import type { OutboxPayload } from '../services/offline/offlineDb';
import {
  createDailyReviewHandler, ensureDailyReview,
} from '../services/note/daily';
import {
  NOTE_STATUSES, NOTE_STATUS_LABEL, buildNoteListParams, matchesNoteStatus, normalizeNoteStatus,
  type NoteStatusFilter,
} from '../services/note/note';
import NoteListPanel, { type NoteCategory } from '../components/note/NoteListPanel';
import NoteEditorPanel from '../components/note/NoteEditorPanel';
import NoteTemplateGallery from '../components/note/NoteTemplateGallery';
import { NoteCreateMenu } from '../components/note/NoteCreateMenu';
import { DailyReviewButton } from '../components/note/DailyReviewButton';
import NoteQuickSwitcher from '../components/note/NoteQuickSwitcher';
import GlobalCommandPalette from '../components/note/GlobalCommandPalette';
import { OPEN_CAPTURE_EVENT } from '../components/note/QuickCaptureDialog';
import PasswordDialog, { type PasswordDialogMode } from '../components/note/PasswordDialog';
import ConfirmDialog from '../components/ConfirmDialog';
import { DailyTasksPanel } from './TodayPage';

/** 页面级确认框状态：替代原生 confirm()，避免样式不可控与被浏览器拦截 */
interface ConfirmState {
  title: string;
  message: string;
  confirmLabel?: string;
  variant?: 'danger' | 'warning' | 'info';
  action: () => void | Promise<void>;
}

/**
 * 加密文档对话框的上下文。
 * kind 决定调用笔记接口还是文件夹接口；tokenScope/tokenId 决定解锁票据挂到哪个保护域
 * （笔记自身加密时为 note，受文件夹保护时为空文件夹 ID）。
 */
interface LockDialogState {
  /** 操作对象类型：笔记 / 文件夹 */
  kind: 'note' | 'folder';
  /** 触发的操作 */
  action: 'encrypt' | 'unlock' | 'decrypt' | 'changePassword';
  /** 接口目标 ID（笔记 ID 或文件夹 ID） */
  targetId: string;
  /** 解锁票据的 scope */
  tokenScope: LockScope;
  /** 解锁票据的对象 ID */
  tokenId: string;
  /** 对话框标题 */
  title: string;
}

const NotesPage: React.FC = () => {
  const { theme, setPageAIContext, bumpNotesRefresh, notesRefreshToken, openAI } = useApp();
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const isDark = theme === 'dark';
  // 移动端：窄屏自动切换为单列布局（列表与编辑器互斥全宽显示）
  const isMobile = useIsMobile();

  // 首屏/切页秒开：若内存中已有当前用户的列表快照，首帧 0ms 直接渲染，后台静默校验
  const initialSnapshot = userId ? readMemoryList(userId) : null;
  const [notes, setNotes] = useState<Note[]>(() => (initialSnapshot ? initialSnapshot.items.map(toNote) : []));
  const [folders, setFolders] = useState<NoteFolder[]>(() => initialSnapshot?.folders ?? []);
  const hasHydratedListRef = useRef(Boolean(initialSnapshot));
  /** 首屏 / 空列表加载：只有本地既无内存快照也无 IndexedDB 快照时才展示 spinner */
  const [loading, setLoading] = useState(() => !initialSnapshot);
  /** 后台静默刷新：列表保持常驻，只在头部转小圈 */
  const [refreshing, setRefreshing] = useState(() => Boolean(initialSnapshot));
  /** 请求序号：并发刷新时丢弃过期响应，避免旧数据覆盖新数据 */
  const fetchSeqRef = useRef(0);
  /** 标记服务端首轮响应是否已落地，防止慢速 IndexedDB 覆盖更新的服务端结果 */
  const networkSettledRef = useRef(false);
  // 搜索与筛选只在本次页面会话内有效：刷新后回到完整列表，
  // 避免用户看到被上一次筛选隐藏的笔记后误以为文件丢失。
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [filterType, setFilterType] = useState<string>('all');
  const [filterStatus, setFilterStatus] = useState<NoteStatusFilter>('all');
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>([]);
  const [allTags, setAllTags] = useState<NoteTag[]>(() => initialSnapshot?.tags ?? []);
  const [notesTotal, setNotesTotal] = useState(() => (initialSnapshot ? initialSnapshot.items.length : 0));
  const [selectedNote, setSelectedNote] = useState<Note | null>(null);
  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null);

  /* ────── 路由 ↔ 笔记深链 ──────
   *
   * /note/:noteId 是笔记的唯一地址：可收藏、可多标签页、可被 AI 引用跳转。
   * 打开笔记的动作显式调用 openNote 写 URL；刷新 / 直达 / 前进后退只由
   * 「URL → 选中笔记」反推。
   *
   * 不要再加「选中 → URL」的自动 effect：浏览器返回只改 URL，而选中态仍是
   * 上一篇笔记，自动推 URL 会把返回顶回去，与反推 effect 形成 push/replace
   * 死循环，最终 React 抛 Maximum update depth exceeded 卸载整页（白屏）。
   */
  const navigate = useNavigate();
  const { noteId: routeNoteId } = useParams<{ noteId: string }>();
  const [searchParams] = useSearchParams();
  /** AI 引用跳转携带的块 id（/note/:id?chunk=...） */
  const citationChunkId = searchParams.get('chunk');
  const requestedDailyDate = searchParams.get('daily');
  const dailyDate = requestedDailyDate && /^\d{4}-\d{2}-\d{2}$/.test(requestedDailyDate)
    ? requestedDailyDate
    : null;
  /** 当前打开笔记 id 镜像，供路由同步与异步回调读取最新值 */
  const selectedNoteIdRef = useRef<string | null>(null);
  selectedNoteIdRef.current = selectedNote?.id ?? null;
  /** 笔记列表镜像，供路由同步按 id 查找笔记 */
  const notesRef = useRef<Note[]>(notes);
  notesRef.current = notes;

  /** URL → 选中笔记：支持深链与前进/后退；不在当前筛选结果里时按 id 补拉 */
  useEffect(() => {
    if (!routeNoteId) {
      if (selectedNoteIdRef.current) setSelectedNote(null);
      return;
    }
    if (selectedNoteIdRef.current === routeNoteId) return;

    const target = notesRef.current.find(n => n.id === routeNoteId);
    if (target) {
      setSelectedNote(target);
      localStorage.setItem('note_last_opened_id', target.id);
      return;
    }

    let cancelled = false;
    void (async () => {
      const cached = await readNote(routeNoteId);
      let resolved: Note | null = cached ? toNote(cached) : null;
      if (!resolved) {
        try {
          resolved = await noteApi.get(routeNoteId);
        } catch {
          resolved = null;
        }
      }
      if (cancelled) return;
      if (resolved) {
        setSelectedNote(resolved);
        localStorage.setItem('note_last_opened_id', resolved.id);
      } else {
        toast.error('笔记不存在或已被删除');
        navigate('/notes', { replace: true });
      }
    })();
    return () => { cancelled = true; };
  }, [routeNoteId, notes.length, navigate]);

  /** 打开笔记：选中并同步地址；已有笔记地址时 replace，避免历史里堆积一长串笔记 */
  const openNote = useCallback((note: Note) => {
    setSelectedNote(note);
    localStorage.setItem('note_last_opened_id', note.id);
    navigate(`/note/${note.id}`, { replace: Boolean(routeNoteId) });
  }, [navigate, routeNoteId]);

  /** 异步回调读取最新导航函数，避免每日操作处理器随路由变化重建而丢失同日去重状态。 */
  const openNoteRef = useRef(openNote);
  openNoteRef.current = openNote;
  const bumpNotesRefreshRef = useRef(bumpNotesRefresh);
  bumpNotesRefreshRef.current = bumpNotesRefresh;
  const [dailyReviewPending, setDailyReviewPending] = useState(false);
  const [dailyReviewError, setDailyReviewError] = useState<string | null>(null);
  const [generateDailyReview] = useState(() => createDailyReviewHandler({
    ensureReview: ensureDailyReview,
    openNote: note => openNoteRef.current(note),
    onLoadingChange: setDailyReviewPending,
    onSuccess: result => {
      setDailyReviewError(null);
      bumpNotesRefreshRef.current();
      toast.success(result.reused
        ? '已打开今日回顾'
        : result.review?.model ? '今日回顾已生成' : '今日回顾已生成（规则摘要）');
    },
    onError: error => {
      const message = isNetworkError(error) ? '当前离线，请联网后重试' : '生成回顾失败，请重试';
      setDailyReviewError(message);
      toast.error(message, { id: 'daily-review-failed' });
    },
  }));
  const handleGenerateDailyReview = useCallback(() => {
    setDailyReviewError(null);
    void generateDailyReview();
  }, [generateDailyReview]);

  const handleOpenDailyNote = useCallback(() => {
    navigate('/today');
  }, [navigate]);

  /** 关闭当前笔记：回到独立列表工作台 /notes，避免跳 / 被重定向回 /today 形成死循环 */
  const handleCloseNote = useCallback(() => {
    setSelectedNote(null);
    if (routeNoteId) navigate('/notes', { replace: true });
  }, [navigate, routeNoteId]);

  const [isFullscreen, setIsFullscreen] = useState(false);
  const [editorRefreshTrigger, setEditorRefreshTrigger] = useState(0);
  const [showNewNotePopover, setShowNewNotePopover] = useState(false);
  /** 快速切换器（⌘P）开关：与命令面板（⌘K）职责分离，一个定位笔记，一个执行命令 */
  const [showQuickSwitcher, setShowQuickSwitcher] = useState(false);
  /** 统一 ⌘K 面板：笔记检索 + 最近笔记 + 全局操作 */
  const [showCommandPalette, setShowCommandPalette] = useState(false);
  const [showTemplateGallery, setShowTemplateGallery] = useState(false);
  /** 加密/解锁/取消加密/改密 对话框上下文；null 表示关闭 */
  const [lockDialog, setLockDialog] = useState<LockDialogState | null>(null);
  // 分类页签不持久化：刷新后回到「全部笔记」，
  // 避免停留在置顶/收藏/回收站等视图导致用户误以为文件丢失。
  const [selectedCategory, setSelectedCategory] = useState<NoteCategory>({ type: 'all' });
  const searchInputRef = useRef<HTMLInputElement>(null);

  // 侧栏宽度可调区间（拖拽与持久化共用，避免两处写死不同数字）
  const MIN_LEFT_WIDTH = 240;
  const MAX_LEFT_WIDTH = 600;

  // Sidebar width (draggable) —— 持久化，刷新后保持用户调好的宽度
  const [storedLeftWidth, setLeftWidth] = usePersistentStateDebounced<number>('note_sidebar_width', 320, 300);
  // 持久化的宽度可能来自旧版本或被手工改坏，统一夹到合法区间后再用于渲染
  const leftWidth = clampNumber(storedLeftWidth, MIN_LEFT_WIDTH, MAX_LEFT_WIDTH, 320);
  // 拖拽过程中直接改 DOM 宽度，避免每帧 setState 触发列表+编辑器整体重渲染
  const leftPanelRef = useRef<HTMLDivElement>(null);
  const isDraggingRef = useRef(false);
  const [isDragging, setIsDragging] = useState(false);
  /** 拖拽起点 X：只在 mousedown 写一次 */
  const dragStartXRef = useRef(0);
  /** 拖拽起始宽度：只在 mousedown 写一次，作为整个拖拽过程的计算基准 */
  const dragStartWidthRef = useRef(0);
  /** 拖拽过程中的实时宽度：每帧更新，松手时提交给 state */
  const currentWidthRef = useRef(leftWidth);

  // 左侧列表面板折叠状态，持久化到本地，刷新后保持
  const [leftCollapsed, setLeftCollapsed] = useState(
    () => localStorage.getItem('note_sidebar_collapsed') === '1',
  );

  /**
   * 切换左侧列表面板折叠状态并持久化。
   * @param collapsed 是否折叠
   */
  const toggleLeftCollapsed = useCallback((collapsed: boolean) => {
    setLeftCollapsed(collapsed);
    localStorage.setItem('note_sidebar_collapsed', collapsed ? '1' : '0');
  }, []);

  // Debounce search input
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(searchQuery), 300);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const activeFolderId =
    selectedCategory.type === 'folder' ? selectedCategory.folderId : undefined;

  /**
   * 从本地离线缓存构造列表数据。
   * 断网时列表页不能白屏，必须能读到上次联网时缓存的笔记与文件夹。
   * @returns 列表数据；本地无任何缓存时返回 null
   */
  const buildOfflineList = useCallback(async () => {
    const snapshot = await readList();
    const cached = await readAllNotes();
    if (!snapshot && cached.length === 0) return null;

    let items = cached.map(toNote);

    // 回收站内容不做离线缓存，离线时视为空
    if (selectedCategory.type === 'trash') items = [];

    if (filterType !== 'all') items = items.filter(n => n.noteType === filterType);
    if (selectedCategory.type !== 'trash') {
      items = items.filter(n => matchesNoteStatus(n.status, filterStatus));
    }
    if (activeFolderId) items = items.filter(n => n.folderId === activeFolderId);
    if (selectedCategory.type === 'pinned') items = items.filter(n => n.isPinned);
    if (selectedCategory.type === 'favorites') items = items.filter(n => n.isFavorite);
    if (selectedTagIds.length > 0) {
      items = items.filter(n => n.tags?.some(t => selectedTagIds.includes(t.id)));
    }
    if (debouncedSearch) {
      const q = debouncedSearch.toLowerCase();
      items = items.filter(n =>
        `${n.title} ${n.previewText ?? ''} ${n.description ?? ''}`.toLowerCase().includes(q),
      );
    }
    items.sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));

    return {
      notes: items,
      total: items.length,
      folders: snapshot?.folders ?? [],
      tags: snapshot?.tags ?? [],
    };
  }, [selectedCategory.type, filterType, filterStatus, activeFolderId, selectedTagIds, debouncedSearch]);

  const isDefaultAllView =
    selectedCategory.type === 'all'
    && !debouncedSearch
    && filterType === 'all'
    && filterStatus === 'all'
    && selectedTagIds.length === 0
    && !activeFolderId;

  // 硬刷新首屏水合（Stale-While-Revalidate）：若内存快照尚未命中，立即从 IndexedDB（<10ms）
  // 先行渲染左侧文件夹树与笔记列表，不等网络往返结束，消除左侧菜单长时间转圈
  useEffect(() => {
    if (hasHydratedListRef.current || !userId || !isDefaultAllView) return;
    let cancelled = false;
    void readList(userId).then((snapshot) => {
      if (cancelled || networkSettledRef.current || !snapshot) return;
      hasHydratedListRef.current = true;
      setNotes(snapshot.items.map(toNote));
      setNotesTotal(snapshot.items.length);
      setFolders(snapshot.folders);
      setAllTags(snapshot.tags);
      setLoading(false);
      setRefreshing(true);
    });
    return () => { cancelled = true; };
  }, [userId, isDefaultAllView]);

  // 本地增删改后同步内存快照，保证切到今日/设置再切回笔记时 0ms 呈现最新结构
  useEffect(() => {
    if (!userId || loading || !networkSettledRef.current || !isDefaultAllView) return;
    syncMemoryList(notes, folders, allTags, userId);
  }, [notes, folders, allTags, userId, loading, isDefaultAllView]);

  // Fetch notes & folders
  const fetchNotes = useCallback(async (options?: { background?: boolean }) => {
    const seq = ++fetchSeqRef.current;
    if (options?.background || (isDefaultAllView && hasHydratedListRef.current)) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    try {
      const listParams = buildNoteListParams({
        search: debouncedSearch,
        noteType: filterType !== 'all' ? filterType : undefined,
        folderId: activeFolderId,
        status: filterStatus,
        tagIds: selectedTagIds,
        category: selectedCategory.type,
      });

      const fetchList = selectedCategory.type === 'trash'
        ? noteApi.listTrash({ search: debouncedSearch || undefined, limit: 500 })
        : noteApi.list(listParams);
      const foldersPromise = noteFolderApi.list();
      const tagsPromise = noteTagApi.list();

      // 全新冷浏览器无本地缓存时：文件夹与标签接口极轻量，先返回即先上屏，不被 500 条笔记阻塞
      if (!hasHydratedListRef.current) {
        void foldersPromise.then((data) => {
          if (seq === fetchSeqRef.current && !networkSettledRef.current) setFolders(data);
        }).catch(() => {});
        void tagsPromise.then((data) => {
          if (seq === fetchSeqRef.current && !networkSettledRef.current) setAllTags(data);
        }).catch(() => {});
      }

      const [notesRes, foldersData, tagsData] = await Promise.all([
        fetchList,
        foldersPromise,
        tagsPromise,
      ]);
      if (seq !== fetchSeqRef.current) return;
      networkSettledRef.current = true;
      hasHydratedListRef.current = true;
      setNotes(notesRes.items);
      setNotesTotal(notesRes.total);
      setFolders(foldersData);
      setAllTags(tagsData);
      // 仅在无筛选的默认全量视图下覆盖主列表快照，防止把某次局部筛选结果误存为全量列表
      if (userId) {
        if (isDefaultAllView) void cacheList(notesRes.items, foldersData, tagsData, userId);
        else void cacheNoteMetas(notesRes.items, userId);
      }
    } catch (err) {
      if (seq !== fetchSeqRef.current) return;
      // 网络不可达时回退到本地缓存，避免整页空白
      const fallback = await buildOfflineList();
      if (seq !== fetchSeqRef.current) return;
      if (fallback) {
        hasHydratedListRef.current = true;
        setNotes(fallback.notes);
        setNotesTotal(fallback.total);
        setFolders(fallback.folders);
        setAllTags(fallback.tags);
      } else if (isNetworkError(err)) {
        toast.error('当前处于离线状态，本地暂无可用缓存');
      } else {
        toast.error('加载笔记失败');
      }
    } finally {
      if (seq === fetchSeqRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [debouncedSearch, filterType, filterStatus, selectedTagIds, activeFolderId, selectedCategory.type, userId, isDefaultAllView, buildOfflineList]);

  useEffect(() => {
    fetchNotes();
  }, [fetchNotes]);

  // 空闲时预加载常用编辑器 chunk，减少首次打开延迟；
  // 慢速网络（2g/3g/saveData）跳过，避免抢占文件树接口带宽
  useEffect(() => {
    const isSlowNetwork = () => {
      const nav = navigator as Navigator & {
        connection?: { effectiveType?: string; saveData?: boolean };
      };
      if (nav.connection?.saveData) return true;
      const et = nav.connection?.effectiveType;
      return et === '2g' || et === '3g' || et === 'slow-2g';
    };
    if (isSlowNetwork()) return;
    const prefetch = () => {
      void import('../components/note/NoteRichTextEditor');
      void import('../components/note/NoteMarkdownEditor');
    };
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(prefetch, { timeout: 3000 });
      return () => window.cancelIdleCallback(id);
    }
    const timer = setTimeout(prefetch, 800);
    return () => clearTimeout(timer);
  }, []);

  // Refresh list when AI sidebar or other consumers bump the global token
  // 外部改动触发的是后台刷新：列表保持常驻，不整棵替换成 spinner
  useEffect(() => {
    if (notesRefreshToken === 0) return;
    fetchNotes({ background: true });
  }, [notesRefreshToken, fetchNotes]);

  // Sync selected note after global refresh
  useEffect(() => {
    if (!selectedNote || notesRefreshToken === 0) return;
    const updated = notes.find(n => n.id === selectedNote.id);
    if (updated) setSelectedNote(updated);
  }, [notes, notesRefreshToken, selectedNote?.id]);

  /**
   * 索引中：只轮询当前这一篇笔记的状态。
   * 原先每 5 秒重拉整份列表（最多 500 条 + 文件夹 + 标签），
   * 既慢又会与用户操作抢带宽、覆盖本地刚打的补丁。
   */
  useEffect(() => {
    const noteId = selectedNote?.id;
    if (!noteId || selectedNote?.indexStatus !== 'pending' || selectedNote.isLocked) return;
    let cancelled = false;
    let failures = 0;
    const timer = window.setInterval(async () => {
      try {
        const fresh = await noteApi.get(noteId);
        if (cancelled) return;
        failures = 0;
        if (fresh.indexStatus === 'pending') return;
        setNotes(prev => prev.map(n => (n.id === noteId ? { ...n, indexStatus: fresh.indexStatus } : n)));
        setSelectedNote(prev => (prev && prev.id === noteId ? { ...prev, indexStatus: fresh.indexStatus } : prev));
      } catch {
        // 单篇查询失败不打扰用户；连续失败则放弃这一轮轮询
        failures += 1;
        if (failures >= 3) window.clearInterval(timer);
      }
    }, 5000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [selectedNote?.id, selectedNote?.indexStatus, selectedNote?.isLocked]);

  useEffect(() => {
    if (!routeNoteId) return;
    const fresh = notes.find(n => n.id === routeNoteId);
    if (fresh && selectedNote && fresh.indexStatus !== selectedNote.indexStatus) {
      setSelectedNote(fresh);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notes, routeNoteId]);

  // Ctrl+N / Cmd+Shift+F shortcuts
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'n') {
        e.preventDefault();
        setShowNewNotePopover(v => !v);
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'p' && !e.shiftKey) {
        // 拦截浏览器原生的「打印」快捷键，改为打开快速切换器
        e.preventDefault();
        setShowQuickSwitcher(true);
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && !e.shiftKey) {
        // 统一入口：笔记搜索 + 全局操作（编辑器命令用本面板内的入口）
        // 捕获阶段拦下并阻止继续传播：Markdown 编辑器自身也把 Ctrl+K 绑定为插入图片
        e.preventDefault();
        e.stopPropagation();
        setShowCommandPalette(true);
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        e.stopPropagation();
        window.dispatchEvent(new Event(OPEN_CAPTURE_EVENT));
      }
      if (e.key === 'Escape') setShowNewNotePopover(false);
    };
    document.addEventListener('keydown', handler, true);
    return () => document.removeEventListener('keydown', handler, true);
  }, []);

  // Provide page context to AI sidebar
  useEffect(() => {
    const categoryLabel =
      selectedCategory.type === 'all' ? '全部笔记'
      : selectedCategory.type === 'recent' ? '最近'
      : selectedCategory.type === 'pinned' ? '置顶'
      : selectedCategory.type === 'favorites' ? '收藏'
      : selectedCategory.type === 'trash' ? '回收站'
      : folders.find(f => f.id === selectedCategory.folderId)?.name ?? '文件夹';

    const contextHint = selectedNote
      ? `当前分类: ${categoryLabel}。当前打开的笔记: 「${selectedNote.title}」(ID: ${selectedNote.id}, 类型: ${selectedNote.noteType})`
      : `当前分类: ${categoryLabel}。当前未选中任何笔记`;

    setPageAIContext({
      pageName: 'notes',
      moduleName: 'note',
      // 思维导图/流程图笔记默认推荐对应的专用设计助手
      recommendedAssistant: selectedNote?.noteType === 'mindmap'
        ? '思维导图设计助手'
        : selectedNote?.noteType === 'flowchart'
          ? '流程图设计助手'
          : '笔记助手',
      noteType: selectedNote?.noteType,
      contextHint,
      quickActions: selectedNote
        ? buildNoteQuickActions(selectedNote.noteType, selectedNote.title)
        : buildNoteQuickActions(undefined, ''),
      selectedEntities: selectedNote
        ? [{ type: 'note', id: selectedNote.id, name: selectedNote.title }]
        : undefined,
    });
    return () => setPageAIContext(null);
  }, [setPageAIContext, selectedNote, selectedCategory, folders]);

  /**
   * 把一个字段修改排队到离线队列，联网后自动回传服务端。
   * @param noteId 笔记 ID
   * @param payload 修改载荷
   * @returns 是否成功入队；本地无该笔记缓存时返回 false
   */
  const queueOfflineEdit = useCallback(async (noteId: string, payload: OutboxPayload) => {
    const cached = await readNote(noteId);
    if (!cached) return false;
    await saveOfflineEdit({ note: cached, payload });
    return true;
  }, []);

  /**
   * 统一处理「离线且该操作无法排队回传」的场景。
   * 这类操作（收藏、分享、版本、文件夹变更）没有幂等保证，离线时只提示不执行。
   * @param err 捕获到的异常
   * @returns 是否已按离线场景处理（调用方据此提前返回）
   */
  const notifyIfOffline = useCallback((err: unknown) => {
    if (isNetworkError(err)) {
      toast.error('当前处于离线状态，该操作需联网后使用');
      return true;
    }
    return false;
  }, []);

  /* ────── 本地打补丁 ──────
   * 所有写接口都会返回更新后的对象，增删改用返回值就地合并即可，
   * 不再每次全量重取「笔记列表 + 文件夹 + 标签」——那会把整棵树卸载重建。
   * 只有外部改动（AI 侧栏、同步、筛选切换）才重新拉取。 */

  /**
   * 当前列表视图（分类 / 类型 / 状态 / 文件夹 / 标签 / 搜索）是否应包含该笔记。
   * 口径与 fetchNotes 传给服务端的筛选参数保持一致。
   */
  const noteMatchesCurrentView = useCallback((note: Note): boolean => {
    const inTrashView = selectedCategory.type === 'trash';
    if (inTrashView) {
      if (!note.isDeleted) return false;
    } else {
      if (note.isDeleted) return false;
      if (filterType !== 'all' && note.noteType !== filterType) return false;
      if (!matchesNoteStatus(note.status, filterStatus)) return false;
      if (activeFolderId && note.folderId !== activeFolderId) return false;
      if (selectedCategory.type === 'pinned' && !note.isPinned) return false;
      if (selectedCategory.type === 'favorites' && !note.isFavorite) return false;
      if (selectedTagIds.length > 0 && !(note.tags ?? []).some(t => selectedTagIds.includes(t.id))) return false;
    }
    if (debouncedSearch) {
      const q = debouncedSearch.toLowerCase();
      const hay = `${note.title ?? ''} ${note.previewText ?? ''} ${note.description ?? ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  }, [selectedCategory.type, filterType, filterStatus, activeFolderId, selectedTagIds, debouncedSearch]);

  /** 用接口返回的最新对象替换列表里的同一条；不再匹配当前筛选时移出列表 */
  const applyNoteUpdate = useCallback((updated: Note) => {
    const existed = notesRef.current.some(n => n.id === updated.id);
    const matches = noteMatchesCurrentView(updated);
    setNotes(prev => {
      const idx = prev.findIndex(n => n.id === updated.id);
      if (idx === -1) return prev;
      if (!matches) return prev.filter(n => n.id !== updated.id);
      const next = prev.slice();
      next[idx] = updated;
      return next;
    });
    if (existed && !matches) setNotesTotal(t => Math.max(0, t - 1));
    setSelectedNote(prev => (prev && prev.id === updated.id ? updated : prev));
  }, [noteMatchesCurrentView]);

  /** 新建成功后插入列表；不匹配当前筛选（如置顶视图里新建普通笔记）时不插入 */
  const insertNote = useCallback((note: Note) => {
    if (noteMatchesCurrentView(note)) {
      setNotes(prev => [note, ...prev]);
      setNotesTotal(t => t + 1);
    }
    openNote(note);
  }, [noteMatchesCurrentView, openNote]);

  /** 删除成功后从列表移除并校正总数 */
  const removeNotes = useCallback((ids: string[]) => {
    if (!ids.length) return;
    const idSet = new Set(ids);
    const removed = notesRef.current.reduce((acc, n) => (idSet.has(n.id) ? acc + 1 : acc), 0);
    setNotes(prev => prev.filter(n => !idSet.has(n.id)));
    if (removed > 0) setNotesTotal(t => Math.max(0, t - removed));
  }, []);

  /**
   * 解析新建笔记的落位文件夹，优先级自高到低：
   * 1. 当前选中笔记所在的文件夹 —— 新笔记与选中文件同级；
   * 2. 当前选中的文件夹视图；
   * 3. 以上都不满足则落到根目录（folderId 留空）。
   *
   * 回收站里的笔记处于已删除状态，不作为落位依据，直接按后两级处理。
   * 选中笔记的文件夹可能已被删除或离线缓存过期，需确认它仍然存在再使用。
   */
  const resolveCreateFolderId = useCallback((): string | undefined => {
    if (selectedCategory.type !== 'trash') {
      const noteFolderId = selectedNote?.folderId;
      if (noteFolderId && folders.some(f => f.id === noteFolderId)) return noteFolderId;
    }
    if (selectedCategory.type === 'folder') return selectedCategory.folderId;
    return undefined;
  }, [selectedCategory, selectedNote, folders]);

  const handleCreateNote = useCallback(async (noteType: string, folderId?: string) => {
    const targetFolderId = folderId || resolveCreateFolderId();
    try {
      const data: NoteCreate = {
        title: '无标题笔记',
        noteType: noteType as NoteCreate['noteType'],
        folderId: targetFolderId,
      };
      const newNote = await noteApi.create(data);
      insertNote(newNote);
      toast.success('笔记已创建');
      if (userId) void cacheNoteMetas([newNote], userId);
    } catch (err) {
      // 离线新建：先落本地，联网后由队列自动回传服务端
      if (isNetworkError(err) && userId) {
        const local = await createOfflineNote({
          userId,
          title: '无标题笔记',
          noteType: noteType as Note['noteType'],
          folderId: targetFolderId,
        });
        const note = toNote(local);
        insertNote(note);
        toast.success('已离线创建，联网后将自动同步');
        return;
      }
      toast.error('创建失败');
    }
  }, [resolveCreateFolderId, userId, insertNote]);

  const documentInputRef = useRef<HTMLInputElement | null>(null);
  const dragCounterRef = useRef(0);
  const [docDragOver, setDocDragOver] = useState(false);
  const MAX_DOCUMENT_BYTES = 25 * 1024 * 1024;
  const DOCUMENT_ACCEPT = '.pdf,.docx,.xlsx,.pptx,.html,.htm,.doc,.xls,.ppt';

  const handleImportDocument = useCallback(() => {
    const input = documentInputRef.current;
    if (!input) return;
    input.value = '';
    input.click();
  }, []);

  const importDocuments = useCallback(async (files: File[]) => {
    const candidates = files
      .filter(file => /\.(pdf|docx?|xlsx?|pptx?|html?)$/i.test(file.name))
      .slice(0, 5);
    if (candidates.length === 0) {
      toast.error('请选择 PDF / Word / Excel / PPT / HTML 文件');
      return;
    }
    let imported = 0;
    for (const file of candidates) {
      if (file.size > MAX_DOCUMENT_BYTES) {
        toast.error(`${file.name} 超过 25MB，已跳过`);
        continue;
      }
      try {
        const newNote = await noteDocumentApi.upload(file, {
          folderId: resolveCreateFolderId(),
        });
        insertNote(newNote);
        if (userId) void cacheNoteMetas([newNote], userId);
        imported += 1;
      } catch (err) {
        toast.error(`${file.name}: ${err instanceof Error ? err.message : '导入失败'}`);
      }
    }
    if (imported > 0) toast.success(`已导入 ${imported} 个文档；解析成功的正文会自动蒸馏进知识收件箱`);
  }, [resolveCreateFolderId, userId, insertNote]);

  const handleDocumentDrop = useCallback((event: React.DragEvent) => {
    event.preventDefault();
    dragCounterRef.current = 0;
    setDocDragOver(false);
    const files = Array.from(event.dataTransfer.files || []);
    if (files.length > 0) void importDocuments(files);
  }, [importDocuments]);

  const handleDocumentDragEnter = useCallback((event: React.DragEvent) => {
    if (!Array.from(event.dataTransfer.types || []).includes('Files')) return;
    event.preventDefault();
    dragCounterRef.current += 1;
    setDocDragOver(true);
  }, []);

  const handleDocumentDragLeave = useCallback((event: React.DragEvent) => {
    if (!Array.from(event.dataTransfer.types || []).includes('Files')) return;
    dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
    if (dragCounterRef.current === 0) setDocDragOver(false);
  }, []);

  // Create note from template
  const handleCreateFromTemplate = useCallback(async (templateId: string) => {
    try {
      const newNote = await noteTemplateApi.createNoteFrom(templateId, {
        folderId: resolveCreateFolderId(),
      });
      insertNote(newNote);
      toast.success('笔记已从模板创建');
    } catch (err) {
      if (notifyIfOffline(err)) return;
      toast.error('从模板创建失败');
    }
  }, [resolveCreateFolderId, notifyIfOffline, insertNote]);

  // Delete note
  const deleteNoteNow = useCallback(async (id: string) => {
    const isTrash = selectedCategory.type === 'trash';
    try {
      if (isTrash) {
        await noteApi.permanentDelete(id);
        toast.success('笔记已永久删除');
      } else {
        await noteApi.delete(id);
        toast.success('笔记已移入回收站');
      }
      void dropCached([id]);
      if (selectedNote?.id === id) handleCloseNote();
      removeNotes([id]);
    } catch (err) {
      // 离线删除：本地立即移除，服务端删除排队等待回传
      if (isNetworkError(err) && !isTrash) {
        const cached = await readNote(id);
        if (cached) {
          await deleteOfflineNote(cached);
          if (selectedNote?.id === id) handleCloseNote();
          removeNotes([id]);
          toast.success('已离线删除，联网后将自动同步');
          return;
        }
      }
      toast.error('删除失败');
    }
  }, [selectedNote, removeNotes, selectedCategory.type, handleCloseNote]);

  const handleDeleteNote = useCallback((id: string) => {
    const isTrash = selectedCategory.type === 'trash';
    setConfirmState({
      title: isTrash ? '永久删除笔记' : '删除笔记',
      message: isTrash
        ? '确定永久删除这条笔记吗？此操作无法恢复。'
        : '删除后笔记会移入回收站，可随时恢复。',
      confirmLabel: isTrash ? '永久删除' : '移入回收站',
      variant: isTrash ? 'danger' : 'warning',
      action: () => deleteNoteNow(id),
    });
  }, [selectedCategory.type, deleteNoteNow]);

  /** 批量删除：一次确认、一次刷新；单篇失败不影响其余笔记 */
  const deleteNotesNow = useCallback(async (ids: string[]) => {
    const isTrash = selectedCategory.type === 'trash';
    const results = await Promise.allSettled(
      ids.map(id => (isTrash ? noteApi.permanentDelete(id) : noteApi.delete(id))),
    );
    const deleted: string[] = [];
    let offlineQueued = 0;
    for (let i = 0; i < results.length; i += 1) {
      const result = results[i];
      if (result.status === 'fulfilled') {
        deleted.push(ids[i]);
        continue;
      }
      // 离线删除：本地立即移除，服务端删除排队等待回传
      if (!isTrash && isNetworkError(result.reason)) {
        const cached = await readNote(ids[i]);
        if (cached) {
          await deleteOfflineNote(cached);
          deleted.push(ids[i]);
          offlineQueued += 1;
        }
      }
    }
    if (deleted.length === 0) {
      toast.error('删除失败');
      return;
    }
    void dropCached(deleted);
    if (selectedNote && deleted.includes(selectedNote.id)) handleCloseNote();
    removeNotes(deleted);
    const failed = ids.length - deleted.length;
    if (failed > 0) toast.error(`已删除 ${deleted.length} 篇，${failed} 篇删除失败`);
    else if (offlineQueued > 0) toast.success(`已离线删除 ${deleted.length} 篇，联网后将自动同步`);
    else toast.success(isTrash ? `已永久删除 ${deleted.length} 篇笔记` : `已删除 ${deleted.length} 篇笔记，可在回收站恢复`);
  }, [selectedNote, removeNotes, selectedCategory.type, handleCloseNote]);

  const handleDeleteNotes = useCallback((ids: string[]) => {
    if (!ids.length) return;
    const isTrash = selectedCategory.type === 'trash';
    setConfirmState({
      title: isTrash ? '永久删除笔记' : '删除笔记',
      message: isTrash
        ? `确定永久删除选中的 ${ids.length} 篇笔记吗？此操作无法恢复。`
        : `确定删除选中的 ${ids.length} 篇笔记吗？删除后可在回收站恢复。`,
      confirmLabel: isTrash ? '永久删除' : '移入回收站',
      variant: isTrash ? 'danger' : 'warning',
      action: () => deleteNotesNow(ids),
    });
  }, [selectedCategory.type, deleteNotesNow]);

  const handleRestoreNote = useCallback(async (id: string) => {
    try {
      const restored = await noteApi.restore(id);
      toast.success('笔记已恢复');
      // 回收站视图里恢复即离开：直接移除，不必重取整棵列表
      removeNotes([id]);
      openNote(restored);
    } catch (err) {
      if (notifyIfOffline(err)) return;
      toast.error('恢复失败');
    }
  }, [removeNotes, notifyIfOffline, openNote]);

  const permanentDeleteNoteNow = useCallback(async (id: string) => {
    try {
      await noteApi.permanentDelete(id);
      toast.success('笔记已永久删除');
      if (selectedNote?.id === id) handleCloseNote();
      removeNotes([id]);
    } catch (err) {
      if (notifyIfOffline(err)) return;
      toast.error('删除失败');
    }
  }, [selectedNote, removeNotes, notifyIfOffline, handleCloseNote]);

  const handlePermanentDeleteNote = useCallback((id: string) => {
    setConfirmState({
      title: '永久删除笔记',
      message: '确定永久删除这条笔记吗？此操作无法恢复。',
      confirmLabel: '永久删除',
      variant: 'danger',
      action: () => permanentDeleteNoteNow(id),
    });
  }, [permanentDeleteNoteNow]);

  const handleToggleFavorite = useCallback(async (id: string, favorited: boolean) => {
    try {
      if (favorited) {
        await noteApi.removeFavorite(id);
        toast.success('已取消收藏');
      } else {
        await noteApi.addFavorite(id);
        toast.success('已收藏');
      }
      const current = notesRef.current.find(n => n.id === id);
      if (current) applyNoteUpdate({ ...current, isFavorite: !favorited });
    } catch (err) {
      if (notifyIfOffline(err)) return;
      toast.error('操作失败');
    }
  }, [applyNoteUpdate, notifyIfOffline]);

  const handleDuplicateNote = useCallback(async (id: string) => {
    try {
      const copied = await noteApi.duplicate(id);
      toast.success('笔记已复制');
      insertNote(copied);
    } catch (err) {
      if (notifyIfOffline(err)) return;
      toast.error('复制失败');
    }
  }, [insertNote, notifyIfOffline]);

  const handlePinNote = useCallback(async (id: string, pinned: boolean) => {
    try {
      const updated = await noteApi.update(id, { isPinned: pinned } as NoteUpdate);
      toast.success(pinned ? '笔记已置顶' : '已取消置顶');
      applyNoteUpdate(updated);
    } catch (err) {
      // 置顶属于字段修改，可安全排队到联网后回传
      if (isNetworkError(err) && (await queueOfflineEdit(id, { isPinned: pinned }))) {
        const current = notesRef.current.find(n => n.id === id);
        if (current) applyNoteUpdate({ ...current, isPinned: pinned });
        toast.success(pinned ? '已置顶，联网后同步' : '已取消置顶，联网后同步');
        return;
      }
      toast.error('操作失败');
    }
  }, [applyNoteUpdate, queueOfflineEdit]);

  // Move note to folder
  const handleMoveNote = useCallback(async (noteId: string, folderId: string | null) => {
    try {
      // 移到根目录必须显式传 null：undefined 会被序列化时丢弃，服务端视为「未修改」
      const updated = await noteApi.update(noteId, { folderId });
      toast.success('笔记已移动');
      applyNoteUpdate(updated);
    } catch (err) {
      if (isNetworkError(err) && (await queueOfflineEdit(noteId, { folderId }))) {
        const current = notesRef.current.find(n => n.id === noteId);
        if (current) applyNoteUpdate({ ...current, folderId: folderId ?? undefined });
        toast.success('已移动，联网后同步');
        return;
      }
      toast.error('移动失败');
    }
  }, [applyNoteUpdate, queueOfflineEdit]);

  // Folder CRUD
  const handleCreateFolder = useCallback(async (name: string, parentId?: string) => {
    try {
      const folder = await noteFolderApi.create({ name, parentId });
      toast.success('文件夹已创建');
      setFolders(prev => [...prev, folder]);
    } catch (err) {
      if (notifyIfOffline(err)) return;
      toast.error('创建文件夹失败');
    }
  }, [notifyIfOffline]);

  const handleRenameFolder = useCallback(async (id: string, name: string) => {
    try {
      const updated = await noteFolderApi.update(id, { name });
      toast.success('文件夹已重命名');
      setFolders(prev => prev.map(f => (f.id === id ? updated : f)));
    } catch (err) {
      if (notifyIfOffline(err)) return;
      toast.error('重命名失败');
    }
  }, [notifyIfOffline]);

  const deleteFolderNow = useCallback(async (id: string) => {
    try {
      await noteFolderApi.delete(id);
      toast.success('文件夹已删除');
      // 后端会连同子孙文件夹一起软删，并把其中的笔记移到根目录，这里同口径本地同步
      const removedIds = new Set<string>([id]);
      let grew = true;
      while (grew) {
        grew = false;
        for (const f of folders) {
          if (f.parentId && removedIds.has(f.parentId) && !removedIds.has(f.id)) {
            removedIds.add(f.id);
            grew = true;
          }
        }
      }
      setFolders(prev => prev.filter(f => !removedIds.has(f.id)));
      setNotes(prev => prev.map(n => (
        n.folderId && removedIds.has(n.folderId) ? { ...n, folderId: undefined } : n
      )));
      if (selectedCategory.type === 'folder' && removedIds.has(selectedCategory.folderId)) {
        setSelectedCategory({ type: 'all' });
      }
    } catch (err) {
      if (notifyIfOffline(err)) return;
      toast.error('删除文件夹失败');
    }
  }, [folders, notifyIfOffline, selectedCategory, setSelectedCategory]);

  const handleDeleteFolder = useCallback((id: string) => {
    setConfirmState({
      title: '删除文件夹',
      message: '确定删除该文件夹吗？其中的笔记将移至根目录。',
      confirmLabel: '删除文件夹',
      variant: 'warning',
      action: () => deleteFolderNow(id),
    });
  }, [deleteFolderNow]);

  // Note updated from editor panel
  const handleNoteUpdated = useCallback((updated: Note) => {
    const previous = notesRef.current.find(n => n.id === updated.id);
    // 状态变化可能使当前笔记不再属于筛选结果；移出列表但保留已打开的编辑器。
    if (previous && normalizeNoteStatus(previous.status) !== normalizeNoteStatus(updated.status)) {
      applyNoteUpdate(updated);
      return;
    }
    setNotes(prev => prev.map(n => n.id === updated.id ? updated : n));
    setSelectedNote(updated);
  }, [applyNoteUpdate]);

  const handleEditorTagsChanged = useCallback(() => {
    bumpNotesRefresh();
  }, [bumpNotesRefresh]);

  /* ────── 加密文档 / 加密文件夹 ────── */

  /** 打开笔记级加解密对话框；解锁时需带上真实保护域（可能来自文件夹） */
  const handleNoteLockAction = useCallback((
    action: 'encrypt' | 'unlock' | 'decrypt' | 'changePassword',
    noteId: string,
  ) => {
    const note = notes.find(n => n.id === noteId);
    const tokenScope: LockScope = action === 'unlock'
      ? ((note?.lockedScope ?? 'note') as LockScope)
      : 'note';
    const tokenId = action === 'unlock' ? (note?.lockedId ?? noteId) : noteId;
    const titleMap: Record<typeof action, string> = {
      encrypt: '加密文档',
      unlock: '解锁文档',
      decrypt: '取消文档加密',
      changePassword: '修改文档密码',
    };
    setLockDialog({ kind: 'note', action, targetId: noteId, tokenScope, tokenId, title: titleMap[action] });
  }, [notes]);

  /** 打开文件夹级加解密对话框 */
  const handleFolderLockAction = useCallback((
    action: 'encrypt' | 'unlock' | 'decrypt',
    folderId: string,
  ) => {
    const titleMap: Record<typeof action, string> = {
      encrypt: '加密文件夹',
      unlock: '解锁文件夹',
      decrypt: '取消文件夹加密',
    };
    setLockDialog({
      kind: 'folder', action, targetId: folderId,
      tokenScope: 'folder', tokenId: folderId, title: titleMap[action],
    });
  }, []);

  /**
   * 清除某文件夹（含全部子文件夹）内已缓存笔记的正文。
   * 文件夹加密后本地若仍留有这些笔记的明文，会形成绕过密码读取的漏洞。
   * @param rootId 根文件夹 ID
   */
  const stripFolderPlaintext = useCallback(async (rootId: string) => {
    const ids = new Set<string>([rootId]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const f of folders) {
        if (f.parentId && ids.has(f.parentId) && !ids.has(f.id)) {
          ids.add(f.id);
          changed = true;
        }
      }
    }
    const cached = await readAllNotes();
    await stripCachedContent(cached.filter(n => n.folderId && ids.has(n.folderId)).map(n => n.id));
  }, [folders]);

  /**
   * 提交密码对话框：按上下文调用对应接口并落地解锁票据。
   * 抛出的异常交给 PasswordDialog 展示，保持对话框不关闭。
   */
  const handleLockSubmit = useCallback(async (password: string, newPassword?: string) => {
    if (!lockDialog) return;
    const { kind, action, targetId, tokenScope, tokenId } = lockDialog;
    let updatedNote: Note | null = null;

    if (kind === 'note') {
      if (action === 'encrypt') {
        const res = await noteLockApi.encrypt(targetId, password);
        setUnlockToken('note', targetId, res.unlockToken ?? null);
        updatedNote = res.note;
        toast.success('文档已加密');
      } else if (action === 'unlock') {
        const res = await noteLockApi.unlock(targetId, password);
        setUnlockToken(tokenScope, tokenId, res.unlockToken ?? null);
        updatedNote = res.note;
        toast.success('已解锁');
      } else if (action === 'decrypt') {
        const res = await noteLockApi.decrypt(targetId, password);
        clearUnlockToken('note', targetId);
        updatedNote = res.note;
        toast.success('已取消加密');
      } else {
        const res = await noteLockApi.changePassword(targetId, password, newPassword ?? '');
        setUnlockToken('note', targetId, res.unlockToken ?? null);
        updatedNote = res.note;
        toast.success('密码已修改');
      }
    } else if (action === 'encrypt') {
      const res = await noteFolderApi.encrypt(targetId, password);
      setUnlockToken('folder', targetId, res.unlockToken ?? null);
      toast.success(res.affected > 0 ? `文件夹已加密（${res.affected} 篇文档）` : '文件夹已加密');
    } else if (action === 'unlock') {
      const res = await noteFolderApi.unlock(targetId, password);
      setUnlockToken('folder', targetId, res.unlockToken ?? null);
      toast.success('文件夹已解锁');
    } else {
      const res = await noteFolderApi.decrypt(targetId, password);
      clearUnlockToken('folder', targetId);
      toast.success(res.affected > 0 ? `已取消加密（${res.affected} 篇文档）` : '已取消加密');
    }

    // 加解密会改动整棵子树的锁定标记，接口只返回受影响数量，
    // 这里做一次后台刷新同步标记，但列表保持常驻、不闪白
    fetchNotes({ background: true });
    if (updatedNote && selectedNote?.id === updatedNote.id) handleNoteUpdated(updatedNote);

    // 加密成功后清除本地缓存的明文副本
    if (action === 'encrypt') {
      if (kind === 'note') void stripCachedContent([targetId]);
      else void stripFolderPlaintext(targetId);
    }
  }, [lockDialog, fetchNotes, selectedNote, handleNoteUpdated, stripFolderPlaintext]);

  /**
   * 快速切换器选中笔记：目标可能不在当前筛选结果里（如在回收站视图切到一篇正常笔记），
   * 因此先重置为「全部笔记」，再打开，保证目标在列表中可见。
   */
  const handleQuickSwitch = useCallback((note: Note) => {
    setSelectedCategory({ type: 'all' });
    setFilterType('all');
    setFilterStatus('all');
    setSelectedTagIds([]);
    setSearchQuery('');
    openNote(note);
  }, [openNote, setFilterType, setFilterStatus, setSelectedTagIds, setSearchQuery]);

  useEffect(() => {
    // 移动端默认停留在列表页，不自动跳进上次打开的笔记
    if (isMobile) return;
    // 深链（/note/:id）优先，不能再用"上次打开"覆盖它
    if (routeNoteId) return;
    if (notes.length === 0) return;
    const lastId = localStorage.getItem('note_last_opened_id');
    if (lastId && !selectedNote) {
      const found = notes.find(n => n.id === lastId);
      if (found) openNote(found);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notes, routeNoteId]);

  // Resize drag handlers
  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    setIsDragging(true);
    isDraggingRef.current = true;
    dragStartXRef.current = e.clientX;
    // 以「当前真实 DOM 宽度」而非 state 作为基准：拖拽中途 DOM 已被直接改写，
    // state 还是旧值，若用它做基准会导致第一次移动就跳一段。
    const domWidth = leftPanelRef.current?.getBoundingClientRect().width;
    const base = domWidth && domWidth > 0 ? domWidth : leftWidth;
    dragStartWidthRef.current = base;
    currentWidthRef.current = base;
  }, [leftWidth]);

  useEffect(() => {
    if (!isDragging) return;
    const handleMouseMove = (e: MouseEvent) => {
      // 基准只在 mousedown 时记录一次；这里始终以它为原点做增量计算，
      // 不能把上一帧的结果再累加回去，否则拖拽会「越拖越跑」。
      const diff = e.clientX - dragStartXRef.current;
      const newWidth = Math.min(MAX_LEFT_WIDTH, Math.max(MIN_LEFT_WIDTH, dragStartWidthRef.current + diff));
      // 拖拽中只改 DOM 宽度：避免每个 mousemove 都触发 React 重渲染，
      // 那会让列表（已虚拟化）与编辑器一起重建，得不偿失。
      if (leftPanelRef.current) leftPanelRef.current.style.width = `${newWidth}px`;
      currentWidthRef.current = newWidth;
    };
    const handleMouseUp = () => {
      const finalWidth = currentWidthRef.current;
      setIsDragging(false);
      isDraggingRef.current = false;
      // 松手时才提交到 state 并持久化
      setLeftWidth(finalWidth);
    };
    document.addEventListener('mousemove', handleMouseMove);
    document.addEventListener('mouseup', handleMouseUp);
    return () => {
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
    };
  }, [isDragging, setLeftWidth]);

  // 非拖拽状态下把 state 宽度同步到 DOM（折叠/展开、持久化回填都走这里）。
  // 拖拽中必须跳过，否则每次重渲染都会把刚拖出来的宽度又覆盖回旧值。
  useEffect(() => {
    if (isDraggingRef.current) return;
    if (leftPanelRef.current) leftPanelRef.current.style.width = `${leftWidth}px`;
  }, [leftWidth]);

  const combinedRefreshTrigger = editorRefreshTrigger + notesRefreshToken;

  /** 切到移动端时退出全屏：移动端不显示全屏按钮，否则会无法退出 */
  useEffect(() => {
    if (isMobile && isFullscreen) setIsFullscreen(false);
  }, [isMobile, isFullscreen]);

  /** 左侧笔记列表面板：移动端与桌面端共用；折叠 / 全屏为桌面专属能力，移动端不传 */
  const noteListPanelEl = (
    <div className="h-full min-h-0 flex flex-col">
      <div className={`flex flex-wrap items-center gap-2 px-[var(--app-gutter)] py-2 border-b shrink-0 ${
        isDark ? 'border-gray-700 bg-gray-800 text-gray-300' : 'border-gray-200 bg-white text-gray-600'
      }`}>
        <label htmlFor="note-status-filter" className="text-xs font-medium shrink-0">状态</label>
        <select
          id="note-status-filter"
          aria-label="按笔记状态筛选"
          value={filterStatus}
          disabled={selectedCategory.type === 'trash'}
          onChange={event => setFilterStatus(event.target.value as NoteStatusFilter)}
          title={selectedCategory.type === 'trash' ? '回收站不按笔记状态筛选' : '归档不会删除笔记，仍可搜索和打开'}
          className={`rounded-md border px-2 py-1 text-xs outline-none focus:border-orange-500 disabled:opacity-60 ${
            isDark ? 'border-gray-600 bg-gray-900 text-gray-300' : 'border-gray-200 bg-gray-50 text-gray-700'
          }`}
        >
          <option value="all">全部状态</option>
          {NOTE_STATUSES.map(status => (
            <option key={status} value={status}>{NOTE_STATUS_LABEL[status]}</option>
          ))}
        </select>
        {filterStatus === 'Archived' && selectedCategory.type !== 'trash' && (
          <span className={`text-[11px] ${isDark ? 'text-gray-500' : 'text-gray-400'}`}>
            归档不删除，仍可搜索/打开
          </span>
        )}
        {selectedCategory.type !== 'trash' && (
          <DailyReviewButton
            isDark={isDark}
            pending={dailyReviewPending}
            error={dailyReviewError}
            onClick={handleGenerateDailyReview}
          />
        )}
      </div>
      <div className="flex-1 min-h-0">
        <NoteListPanel
          notes={notes}
          folders={folders}
          allTags={allTags}
          notesTotal={notesTotal}
          selectedNoteId={selectedNote?.id || null}
          onSelectNote={openNote}
          onCreateNote={handleCreateNote}
          onOpenDailyNote={() => void handleOpenDailyNote()}
          onImportDocument={handleImportDocument}
          onDeleteNote={handleDeleteNote}
          onDeleteNotes={handleDeleteNotes}
          onRestoreNote={handleRestoreNote}
          onPermanentDeleteNote={handlePermanentDeleteNote}
          onDuplicateNote={handleDuplicateNote}
          onPinNote={handlePinNote}
          onToggleFavorite={handleToggleFavorite}
          onMoveNote={handleMoveNote}
          onCreateFolder={handleCreateFolder}
          onRenameFolder={handleRenameFolder}
          onDeleteFolder={handleDeleteFolder}
          onNoteLockAction={handleNoteLockAction}
          onFolderLockAction={handleFolderLockAction}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          filterType={filterType}
          onFilterTypeChange={setFilterType}
          selectedTagIds={selectedTagIds}
          onSelectedTagIdsChange={setSelectedTagIds}
          onOpenTemplateGallery={() => setShowTemplateGallery(true)}
          selectedCategory={selectedCategory}
          onCategoryChange={category => {
            setSelectedCategory(category);
            if (category.type === 'trash') setFilterStatus('all');
          }}
          searchInputRef={searchInputRef}
          // 只有「列表本身为空」时才允许整块换成 spinner；有数据时一律常驻
          loading={loading && notes.length === 0}
          refreshing={refreshing || loading}
          isDark={isDark}
          onRefresh={fetchNotes}
          isMobile={isMobile}
          isFullscreen={isFullscreen}
          onToggleFullscreen={isMobile ? undefined : () => setIsFullscreen(f => !f)}
          onToggleCollapse={isMobile ? undefined : () => toggleLeftCollapsed(true)}
          userId={userId}
        />
      </div>
    </div>
  );

  /** 编辑器面板：移动端传入 onBack 以支持返回列表，桌面端不显示返回按钮 */
  const editorPanelEl = selectedNote ? (
    <NoteEditorPanel
      note={selectedNote}
      folders={folders}
      allTags={allTags}
      onNoteUpdated={handleNoteUpdated}
      onTagsChanged={handleEditorTagsChanged}
      onDuplicateNote={handleDuplicateNote}
      onDeleteNote={handleDeleteNote}
      onMoveNote={handleMoveNote}
      onToggleFullscreen={() => setIsFullscreen(f => !f)}
      isFullscreen={isFullscreen}
      isDark={isDark}
      refreshTrigger={combinedRefreshTrigger}
      onBack={isMobile ? handleCloseNote : undefined}
      onOpenRelated={(id) => {
        const target = notes.find(n => n.id === id);
        if (target) openNote(target);
        else navigate(`/note/${id}`);
      }}
      onImportDocument={handleImportDocument}
      highlightChunkId={citationChunkId}
      onDismissCitation={() => {
        if (routeNoteId) navigate(`/note/${routeNoteId}`, { replace: true });
      }}
    />
  ) : (
    <div className={`h-full flex flex-col items-center justify-center px-6 ${isDark ? 'bg-zinc-950' : 'bg-slate-50/70'}`}>
      <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-orange-500/15 to-amber-500/10 flex items-center justify-center mb-4 border border-orange-500/15">
        <FileText size={26} className="text-orange-500" />
      </div>
      <h3 className={`text-lg font-semibold tracking-tight mb-1 ${isDark ? 'text-zinc-200' : 'text-gray-800'}`}>
        选择一篇笔记，或开启新的创作
      </h3>
      <p className={`text-xs mb-6 ${isDark ? 'text-zinc-500' : 'text-gray-400'}`}>
        支持按 ⌘K 呼出全局搜索与命令，按 ⌘⇧K 随时快速捕获灵感
      </p>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 w-full max-w-xl">
        {[
          { type: 'rich_text', label: '富文本', icon: <FileText size={19} />, color: 'from-orange-500 to-orange-600' },
          { type: 'markdown', label: 'Markdown', icon: <Code2 size={19} />, color: 'from-emerald-500 to-teal-600' },
          { type: 'mindmap', label: '思维导图', icon: <Brain size={19} />, color: 'from-violet-500 to-purple-600' },
          { type: 'flowchart', label: '流程图', icon: <GitFork size={19} />, color: 'from-amber-500 to-orange-600' },
        ].map(item => (
          <button
            key={item.type}
            type="button"
            onClick={() => handleCreateNote(item.type)}
            className={`flex flex-col items-center gap-2.5 px-4 py-4 rounded-xl border transition-colors transition-shadow duration-150 hover:shadow-sm ${
              isDark
                ? 'border-zinc-800 bg-zinc-900 hover:border-orange-500/50 text-zinc-200'
                : 'border-gray-200 bg-white hover:border-orange-300 text-gray-700'
            }`}
          >
            <div className={`w-9 h-9 rounded-lg bg-gradient-to-br ${item.color} flex items-center justify-center text-white shadow-sm`}>
              {item.icon}
            </div>
            <span className="text-xs font-medium">{item.label}</span>
          </button>
        ))}
      </div>
      <div className="mt-4 flex flex-wrap items-center justify-center gap-2 max-w-xl">
        <button
          type="button"
          onClick={handleOpenDailyNote}
          className={`inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-medium transition-colors ${
            isDark
              ? 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-700 hover:bg-zinc-800'
              : 'border-gray-200 bg-white text-gray-600 hover:border-gray-300 hover:bg-gray-50'
          }`}
        >
          <CalendarDays size={14} className="text-orange-500" />
          今日日志
        </button>
        <button
          type="button"
          onClick={() => setShowTemplateGallery(true)}
          className={`inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-medium transition-colors ${
            isDark
              ? 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-700 hover:bg-zinc-800'
              : 'border-gray-200 bg-white text-gray-600 hover:border-gray-300 hover:bg-gray-50'
          }`}
        >
          <BookTemplate size={14} className="text-orange-500" />
          从模板创建
        </button>
        <button
          type="button"
          onClick={() => navigate('/canvas')}
          className={`inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-medium transition-colors ${
            isDark
              ? 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-700 hover:bg-zinc-800'
              : 'border-gray-200 bg-white text-gray-600 hover:border-gray-300 hover:bg-gray-50'
          }`}
        >
          <FileJson size={14} className="text-orange-500" />
          无限画布
        </button>
        <button
          type="button"
          onClick={handleImportDocument}
          className={`inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-medium transition-colors ${
            isDark
              ? 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-700 hover:bg-zinc-800'
              : 'border-gray-200 bg-white text-gray-600 hover:border-gray-300 hover:bg-gray-50'
          }`}
        >
          <Upload size={14} className="text-orange-500" />
          导入文档
        </button>
      </div>
    </div>
  );

  const editorWithTasksEl = (
    <div className="flex h-full min-h-0 flex-col">
      {dailyDate && <DailyTasksPanel key={dailyDate} date={dailyDate} />}
      <div className="min-h-0 flex-1">{editorPanelEl}</div>
    </div>
  );

  /** 文档拖拽只绑定在笔记列表区域，避免抢占编辑器内的图片拖放 */
  const listDropProps = {
    onDragEnter: handleDocumentDragEnter,
    onDragOver: (event: React.DragEvent) => {
      if (Array.from(event.dataTransfer.types || []).includes('Files')) event.preventDefault();
    },
    onDragLeave: handleDocumentDragLeave,
    onDrop: handleDocumentDrop,
  };

  return (
    <div
      className={`h-full flex overflow-hidden ${isMobile ? 'pb-14' : ''} ${isFullscreen ? 'fixed inset-0 z-50' : ''} ${isDark ? 'bg-gray-900' : 'bg-gray-50'}`}
    >
      {docDragOver && (
        <div className="pointer-events-none fixed inset-0 z-[9998] flex flex-col items-center justify-center gap-3 border-4 border-dashed border-orange-500 bg-orange-500/10">
          <Upload size={44} className="text-orange-600" />
          <div className="rounded-lg bg-white px-4 py-2 text-sm font-medium text-orange-600 shadow-lg dark:bg-gray-800">
            松开以导入文档（PDF / Word / Excel / PPT / HTML）
          </div>
        </div>
      )}
      {isMobile ? (
        /* 移动端：单列前进 / 返回。未选中显示列表，选中显示全屏编辑器（顶部带返回按钮） */
        <div className="flex-1 min-w-0 h-full min-h-0">
          {selectedNote ? (
            editorWithTasksEl
          ) : (
            <div className="h-full min-h-0" {...listDropProps}>{noteListPanelEl}</div>
          )}
        </div>
      ) : leftCollapsed ? (
        /* 桌面端 · 折叠态：收成窄条，仅保留展开按钮 */
        <div className={`w-9 shrink-0 flex flex-col items-center pt-3 border-r ${isDark ? 'border-zinc-800 bg-zinc-900' : 'border-gray-200 bg-white'}`}>
          <button
            onClick={() => toggleLeftCollapsed(false)}
            className={`p-1.5 rounded-md transition-colors ${isDark ? 'text-gray-400 hover:text-white hover:bg-gray-700' : 'text-gray-500 hover:text-gray-700 hover:bg-gray-100'}`}
            title="展开侧栏"
          >
            <PanelLeftOpen size={16} />
          </button>
        </div>
      ) : (
        /* 桌面端 · 展开态：笔记列表 + 可拖拽分隔条 */
        <>
          <div
            ref={leftPanelRef}
            className={`shrink-0 border-r ${isDark ? 'border-gray-700' : 'border-gray-200'}`}
            style={{ width: leftWidth }}
          >
            <div className="h-full min-h-0" {...listDropProps}>{noteListPanelEl}</div>
          </div>

          {/* Resize handle */}
          <div
            onMouseDown={handleMouseDown}
            className={`w-1 cursor-col-resize hover:bg-orange-500/50 transition-colors shrink-0 ${isDragging ? 'bg-orange-500/50' : ''}`}
          />
        </>
      )}

      {/* 桌面端 · 右侧编辑器面板（移动端已在上方单列渲染） */}
      {!isMobile && (
        <div className="flex-1 min-w-0 h-full min-h-0">
          {editorWithTasksEl}
        </div>
      )}

      {/* ⌘P 快速切换笔记：定位用，与 ⌘K 命令面板分工 */}
      <NoteQuickSwitcher
        open={showQuickSwitcher}
        onClose={() => setShowQuickSwitcher(false)}
        notes={notes}
        selectedNoteId={selectedNote?.id ?? null}
        onSelect={handleQuickSwitch}
        isDark={isDark}
      />

      {/* ⌘K 统一面板：笔记检索（服务端高亮）+ 全局操作 */}
      <GlobalCommandPalette
        open={showCommandPalette}
        onClose={() => setShowCommandPalette(false)}
        notes={notes}
        selectedNoteId={selectedNote?.id ?? null}
        onSelectNote={handleQuickSwitch}
        isDark={isDark}
        actions={[
          { id: 'note.new.rich', label: '新建富文本笔记', hint: '⌘N', keywords: 'new note', run: () => { void handleCreateNote('rich_text'); } },
          { id: 'note.capture', label: '统一捕获…', hint: '⌘⇧K', keywords: 'capture inbox 速记 随手记', run: () => window.dispatchEvent(new Event(OPEN_CAPTURE_EVENT)) },
          { id: 'note.new.markdown', label: '新建 Markdown 笔记', keywords: 'new md', run: () => { void handleCreateNote('markdown'); } },
          { id: 'note.new.mindmap', label: '新建思维导图', keywords: 'mindmap', run: () => { void handleCreateNote('mindmap'); } },
          { id: 'note.new.flowchart', label: '新建流程图', keywords: 'drawio flowchart', run: () => { void handleCreateNote('flowchart'); } },
          { id: 'daily.today', label: '今日笔记', keywords: 'daily journal 日记 今日', run: () => { void handleOpenDailyNote(); } },
          { id: 'daily.review', label: '生成今日回顾', keywords: 'review daily 回顾 AI', run: handleGenerateDailyReview },
          { id: 'note.template', label: '从模板新建', keywords: 'template 模板', run: () => setShowTemplateGallery(true) },
          { id: 'editor.commands', label: '打开编辑器命令…', keywords: 'palette 命令', run: () => window.dispatchEvent(new Event('aidrivenote:open-command-palette')) },
          { id: 'ai.open', label: '打开 AI 助手', hint: '⌘J', keywords: 'ai chat 助手', run: () => openAI() },
          { id: 'nav.sync', label: '本地同步 / 知识库设置', keywords: 'sync kb 知识库', run: () => navigate('/settings/sync') },
          { id: 'nav.settings', label: '打开设置', keywords: 'settings', run: () => navigate('/settings/models') },
        ]}
      />

      {/* 移动端底部导航：列表 / 搜索 / 新建 / 速记 / AI（无重叠悬浮钮，带 safe-bottom 安全区） */}
      {isMobile && (
        <nav
          aria-label="移动端主导航"
          className={`fixed inset-x-0 bottom-0 z-40 flex min-h-14 items-center justify-around border-t text-[11px] backdrop-blur safe-bottom ${
            isDark ? 'border-zinc-800 bg-zinc-900/95 text-zinc-300' : 'border-gray-200 bg-white/95 text-gray-600'
          }`}
        >
          <button
            type="button"
            onClick={handleCloseNote}
            className={`flex flex-1 flex-col items-center gap-0.5 py-1.5 ${!selectedNote ? 'text-orange-600 dark:text-orange-400 font-medium' : ''}`}
          >
            <FileText size={17} />
            列表
          </button>
          <button
            type="button"
            onClick={() => {
              if (selectedNote) handleCloseNote();
              window.setTimeout(() => searchInputRef.current?.focus(), 0);
            }}
            className="flex flex-1 flex-col items-center gap-0.5 py-1.5"
          >
            <Search size={17} />
            搜索
          </button>
          <button
            type="button"
            onClick={() => setShowNewNotePopover(true)}
            className="flex flex-1 flex-col items-center gap-0.5 py-1.5 text-orange-600 dark:text-orange-400 font-medium"
          >
            <Plus size={19} />
            新建
          </button>
          <button
            type="button"
            onClick={() => window.dispatchEvent(new Event(OPEN_CAPTURE_EVENT))}
            className="flex flex-1 flex-col items-center gap-0.5 py-1.5"
          >
            <Zap size={17} />
            速记
          </button>
          <button
            type="button"
            onClick={() => openAI()}
            className="flex flex-1 flex-col items-center gap-0.5 py-1.5"
          >
            <Brain size={17} />
            AI
          </button>
        </nav>
      )}

      <ConfirmDialog
        isOpen={confirmState !== null}
        onClose={() => setConfirmState(null)}
        onConfirm={() => {
          const pending = confirmState;
          setConfirmState(null);
          if (pending) void pending.action();
        }}
        title={confirmState?.title ?? ''}
        message={confirmState?.message ?? ''}
        confirmLabel={confirmState?.confirmLabel ?? '确定'}
        cancelLabel="取消"
        variant={confirmState?.variant ?? 'warning'}
      />

      {/* Ctrl+N new note popover */}
      <input
        ref={documentInputRef}
        type="file"
        accept={DOCUMENT_ACCEPT}
        multiple
        className="hidden"
        onChange={event => {
          const files = Array.from(event.target.files || []);
          if (files.length > 0) void importDocuments(files);
        }}
      />
      {showNewNotePopover && (
        <NoteCreateMenu
          isDark={isDark}
          isMobile={isMobile}
          onClose={() => setShowNewNotePopover(false)}
          onCreateNote={noteType => { void handleCreateNote(noteType); }}
          onOpenDailyNote={() => void handleOpenDailyNote()}
          onImportDocument={handleImportDocument}
          onOpenTemplateGallery={() => setShowTemplateGallery(true)}
        />
      )}

      {/* Template Gallery */}
      <NoteTemplateGallery
        visible={showTemplateGallery}
        onClose={() => setShowTemplateGallery(false)}
        onSelectTemplate={handleCreateFromTemplate}
        isDark={isDark}
      />

      {/* 加密文档 / 加密文件夹密码对话框 */}
      <PasswordDialog
        open={Boolean(lockDialog)}
        mode={(({
          encrypt: 'set',
          unlock: 'unlock',
          decrypt: 'decrypt',
          changePassword: 'change',
        }) as Record<LockDialogState['action'], PasswordDialogMode>)[lockDialog?.action ?? 'unlock']}
        title={lockDialog?.title ?? ''}
        description={
          lockDialog?.kind === 'folder' && lockDialog.action === 'encrypt'
            ? '文件夹内所有文档将使用该密码加密，打开时需输入密码'
            : lockDialog?.kind === 'folder' && lockDialog.action === 'decrypt'
              ? '将解除文件夹内所有文档的加密，恢复为明文存储'
              : undefined
        }
        isDark={isDark}
        onClose={() => setLockDialog(null)}
        onSubmit={handleLockSubmit}
      />
    </div>
  );
};

export default NotesPage;
