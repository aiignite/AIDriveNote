import React, { Suspense, lazy, useEffect, useId, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  Activity,
  BookOpen,
  Bot,
  CalendarDays,
  ChevronDown,
  FileJson,
  FileText,
  Inbox,
  LayoutGrid,
  LogOut,
  Moon,
  Network,
  NotebookTabs,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Users,
  Tag,
  Zap,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useApp } from '../contexts/AppContext';
import { useIsMobile } from '../hooks/useMobile';
import { aiApi } from '../services/ai/ai';
import { knowledgeApi } from '../services/knowledge';
import { readList, readMemoryList } from '../services/offline/noteCache';
import { useAutoLocalSync } from '../services/sync/syncCoordinator';
import Logo from './Logo';
import NotificationBell from './NotificationBell';
import OfflineBanner from './OfflineBanner';
import InstallPrompt from './InstallPrompt';
import GuestBanner from './GuestBanner';

const AISidebar = lazy(() => import('../components/ai/AISidebar'));

const MODULE_TITLES: Record<string, string> = {
  '/today': '今日日志',
  '/notes': '全部笔记',
  '/inbox': '知识收件箱',
  '/insights': '智能建议',
  '/spaces': '协作空间',
  '/notebooks': '笔记本',
  '/agents': '后台 Agent',
  '/properties': '属性与视图',
  '/tags/health': '标签健康',
  '/graph': '知识图谱',
  '/canvas': '无限画布',
};

const AppLayout: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, logout, isGuest } = useAuth();
  const { theme, toggleTheme, openAI, aiOpen, sidebarWidth, setSidebarWidth, bumpNotesRefresh } = useApp();
  const location = useLocation();

  const handleRemoteMutated = React.useCallback(() => {
    bumpNotesRefresh({ fromLocalSync: true });
  }, [bumpNotesRefresh]);
  useAutoLocalSync(user?.id ?? null, handleRemoteMutated);
  const [pendingKnowledge, setPendingKnowledge] = useState(0);
  const [smartMenuOpen, setSmartMenuOpen] = useState(false);
  const smartMenuRef = useRef<HTMLDivElement>(null);
  const smartMenuId = useId();
  const isDark = theme === 'dark';
  const isMobile = useIsMobile();

  useEffect(() => {
    setSmartMenuOpen(false);
  }, [location.pathname, location.search]);

  useEffect(() => {
    if (!smartMenuOpen) return;
    const closeOnOutsideClick = (event: PointerEvent) => {
      if (!smartMenuRef.current?.contains(event.target as Node)) setSmartMenuOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSmartMenuOpen(false);
    };
    document.addEventListener('pointerdown', closeOnOutsideClick);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsideClick);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [smartMenuOpen]);

  useEffect(() => {
    let alive = true;
    const refresh = () => {
      void knowledgeApi.stats()
        .then((stats) => { if (alive) setPendingKnowledge(stats.pendingReview); })
        .catch(() => { /* 收件箱徽标失败不影响主界面 */ });
    };
    refresh();
    window.addEventListener('knowledge:updated', refresh);
    return () => {
      alive = false;
      window.removeEventListener('knowledge:updated', refresh);
    };
  }, [location.pathname]);

  useEffect(() => {
    void aiApi.getSettings().then(s => {
      if (s.sidebarWidth) setSidebarWidth(s.sidebarWidth);
    }).catch(() => {});
  }, [setSidebarWidth]);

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
      void import('../pages/NotesPage');
      if (user?.id && !readMemoryList(user.id)) {
        void readList(user.id);
      }
      void import('../pages/settings/SettingsLayout');
      void import('../pages/settings/AIModelsPage');
      void import('../pages/settings/SyncSettingsPage');
    };
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(prefetch, { timeout: 2000 });
      return () => window.cancelIdleCallback(id);
    }
    const timer = setTimeout(prefetch, 500);
    return () => clearTimeout(timer);
  }, [user?.id]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        openAI();
      }
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [openAI]);

  const aiPadding = isMobile ? 0 : (aiOpen ? sidebarWidth : 0);
  const noteMatch = location.pathname.match(/^\/note\/([^/]+)\/?$/);
  const currentNoteId = noteMatch?.[1] ? decodeURIComponent(noteMatch[1]) : '';
  const graphPath = currentNoteId ? `/note/${encodeURIComponent(currentNoteId)}/graph` : '/graph';
  const isCaptureInbox = location.pathname === '/inbox' && new URLSearchParams(location.search).get('view') === 'captures';
  const isKnowledgeInbox = location.pathname === '/inbox' && !isCaptureInbox;
  const isNotesWorkspace = location.pathname === '/notes' || (Boolean(noteMatch) && !location.search.includes('daily='));
  const isTodayActive = location.pathname === '/today' || (Boolean(noteMatch) && location.search.includes('daily='));

  const currentModuleTitle = isCaptureInbox
    ? '短捕获整理'
    : location.pathname.startsWith('/settings')
      ? '设置'
      : location.pathname.startsWith('/canvas')
        ? '无限画布'
        : location.pathname.endsWith('/graph')
          ? '知识图谱'
          : MODULE_TITLES[location.pathname] ?? '';

  const topTabClass = (active: boolean) =>
    `inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors ${
      active
        ? 'bg-orange-50 text-orange-700 dark:bg-orange-950/60 dark:text-orange-300'
        : isDark
          ? 'text-zinc-300 hover:bg-zinc-800 hover:text-white'
          : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900'
    }`;

  const smartLinkClass = (active: boolean) => `flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm ${active
    ? 'bg-orange-50 text-orange-700 dark:bg-orange-950/50 dark:text-orange-300'
    : isDark ? 'text-zinc-200 hover:bg-zinc-800' : 'text-gray-700 hover:bg-gray-50'}`;
  const iconClass = 'shrink-0 text-orange-500';

  return (
    <div className={`app-viewport flex flex-col ${isDark ? 'dark bg-zinc-950' : 'bg-slate-50'}`}>
      <header className={`min-h-14 shrink-0 flex items-center justify-between border-b safe-top safe-x ${isDark ? 'border-zinc-800 bg-zinc-900' : 'border-gray-200 bg-white'}`}>
        <div className="flex items-center gap-3 min-w-0">
          <Link to="/notes" className="flex items-center gap-2.5 shrink-0 pl-2" aria-label="AIDriveNote 笔记工作台">
            <Logo size={30} />
            <span className={`font-bold text-base tracking-tight hidden sm:inline ${isDark ? 'text-white' : 'text-gray-900'}`}>
              AIDriveNote
            </span>
          </Link>

          {/* 桌面宽屏直达一级导航：消除每次切页都要点开下拉框的高频摩擦 */}
          <nav aria-label="核心工作区导航" className="hidden lg:flex items-center gap-1 ml-2">
            <Link to="/today" className={topTabClass(isTodayActive)}>
              <CalendarDays size={14} className="text-orange-500" />
              今日
            </Link>
            <Link to="/notes" className={topTabClass(isNotesWorkspace)}>
              <FileText size={14} className="text-orange-500" />
              笔记
            </Link>
            <Link to="/inbox" className={topTabClass(location.pathname === '/inbox')}>
              <Inbox size={14} className="text-orange-500" />
              收件箱
              {pendingKnowledge > 0 && (
                <span className="tabular-nums min-w-[18px] rounded-full bg-orange-500 px-1 text-center text-[10px] leading-4 text-white">
                  {pendingKnowledge > 99 ? '99+' : pendingKnowledge}
                </span>
              )}
            </Link>
            <Link to="/notebooks" className={topTabClass(location.pathname === '/notebooks')}>
              <BookOpen size={14} className="text-orange-500" />
              笔记本
            </Link>
          </nav>

          {/* 中小屏当前位置轻提示 */}
          {currentModuleTitle && (
            <span className={`lg:hidden truncate rounded-md px-2 py-0.5 text-xs font-medium ${
              isDark ? 'bg-zinc-800 text-zinc-300' : 'bg-gray-100 text-gray-600'
            }`}>
              {currentModuleTitle}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1 sm:gap-1.5">
          <NotificationBell isDark={isDark} userId={user?.id ?? null} />
          <button
            type="button"
            onClick={() => openAI()}
            className={`p-2 rounded-lg transition-colors ${
              aiOpen
                ? 'bg-orange-50 text-orange-600 dark:bg-orange-950/60 dark:text-orange-300'
                : isDark ? 'hover:bg-zinc-800' : 'hover:bg-gray-100'
            }`}
            title="AI 助手 (⌘J)"
            aria-label="AI 助手 (⌘J)"
          >
            <Bot size={18} className="text-orange-500" />
          </button>
          <div ref={smartMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setSmartMenuOpen(open => !open)}
              className={`relative flex items-center gap-1 rounded-lg px-2 py-2 text-sm transition-colors ${smartMenuOpen ? 'bg-orange-50 text-orange-700 dark:bg-orange-950/50 dark:text-orange-300' : isDark ? 'text-zinc-200 hover:bg-zinc-800' : 'text-gray-700 hover:bg-gray-100'}`}
              aria-label="智能笔记导航"
              aria-expanded={smartMenuOpen}
              aria-controls={smartMenuId}
              title="智能笔记与工具"
            >
              <NotebookTabs size={18} />
              <span className="hidden sm:inline">智能笔记</span>
              {pendingKnowledge > 0 && (
                <span
                  aria-label={`有 ${pendingKnowledge} 张知识卡待审`}
                  className="lg:hidden h-2 w-2 rounded-full bg-orange-500"
                />
              )}
              <ChevronDown size={13} className={`transition-transform duration-150 ${smartMenuOpen ? 'rotate-180' : ''}`} />
            </button>
            <nav
              id={smartMenuId}
              aria-label="智能笔记"
              className={`absolute right-0 top-full z-50 mt-1 max-h-[calc(100dvh-4.5rem)] w-[calc(100vw-1rem)] max-w-sm overflow-y-auto rounded-xl border p-2 shadow-xl ${smartMenuOpen ? 'block' : 'hidden'} ${isDark ? 'border-zinc-700 bg-zinc-900' : 'border-gray-200 bg-white'}`}
            >
              <p className={`px-3 pb-1 pt-2 text-[11px] font-semibold ${isDark ? 'text-zinc-400' : 'text-gray-500'}`}>日常与收件</p>
              <Link to="/notes" className={smartLinkClass(isNotesWorkspace)} onClick={() => setSmartMenuOpen(false)}>
                <FileText size={17} className={iconClass} /> 全部笔记
              </Link>
              <Link to="/today" className={smartLinkClass(isTodayActive)} onClick={() => setSmartMenuOpen(false)}>
                <CalendarDays size={17} className={iconClass} /> 今日日志
              </Link>
              <Link to="/inbox" className={smartLinkClass(isKnowledgeInbox)} onClick={() => setSmartMenuOpen(false)}>
                <Inbox size={17} className={iconClass} /> 知识卡审核
                {pendingKnowledge > 0 && (
                  <span className="tabular-nums ml-auto min-w-[20px] rounded-full bg-orange-500 px-1.5 text-center text-[10px] leading-5 text-white">
                    {pendingKnowledge > 99 ? '99+' : pendingKnowledge}
                  </span>
                )}
              </Link>
              <Link to="/inbox?view=captures" className={smartLinkClass(isCaptureInbox)} onClick={() => setSmartMenuOpen(false)}>
                <Zap size={17} className={iconClass} /> 短捕获整理
              </Link>
              <Link to="/insights" className={smartLinkClass(location.pathname === '/insights')} onClick={() => setSmartMenuOpen(false)}>
                <Sparkles size={17} className={iconClass} /> 智能建议
              </Link>
              <Link to="/spaces" className={smartLinkClass(location.pathname === '/spaces')} onClick={() => setSmartMenuOpen(false)}>
                <Users size={17} className={iconClass} /> 协作空间
              </Link>

              <p className={`px-3 pb-1 pt-3 text-[11px] font-semibold ${isDark ? 'text-zinc-400' : 'text-gray-500'}`}>知识与自动化</p>
              <Link to="/notebooks" className={smartLinkClass(location.pathname === '/notebooks')} onClick={() => setSmartMenuOpen(false)}>
                <BookOpen size={17} className={iconClass} /> 笔记本
              </Link>
              <Link to="/agents" className={smartLinkClass(location.pathname === '/agents')} onClick={() => setSmartMenuOpen(false)}>
                <Activity size={17} className={iconClass} /> 后台 Agent
              </Link>
              <Link to="/properties" className={smartLinkClass(location.pathname === '/properties')} onClick={() => setSmartMenuOpen(false)}>
                <SlidersHorizontal size={17} className={iconClass} /> 属性与视图
              </Link>
              <Link to="/tags/health" className={smartLinkClass(location.pathname === '/tags/health')} onClick={() => setSmartMenuOpen(false)}>
                <Tag size={17} className={iconClass} /> 标签健康
              </Link>

              <p className={`px-3 pb-1 pt-3 text-[11px] font-semibold ${isDark ? 'text-zinc-400' : 'text-gray-500'}`}>可视化</p>
              <Link to={graphPath} className={smartLinkClass(location.pathname === '/graph' || location.pathname.endsWith('/graph'))} onClick={() => setSmartMenuOpen(false)}>
                <Network size={17} className={iconClass} /> {currentNoteId ? '当前笔记图谱' : '知识图谱'}
              </Link>
              <Link to="/canvas" className={smartLinkClass(location.pathname === '/canvas' || location.pathname.startsWith('/canvas/'))} onClick={() => setSmartMenuOpen(false)}>
                <FileJson size={17} className={iconClass} /> 默认画布
              </Link>

              <div className={`my-2 border-t ${isDark ? 'border-zinc-800' : 'border-gray-100'}`} />
              <Link to="/capture" className="flex items-center gap-2.5 rounded-lg bg-orange-600 px-3 py-2 text-sm font-medium text-white hover:bg-orange-700 dark:bg-orange-600 dark:text-white dark:hover:bg-orange-700" onClick={() => setSmartMenuOpen(false)}>
                <LayoutGrid size={17} /> 快速捕获 (⌘⇧K)
              </Link>
            </nav>
          </div>
          <Link
            to="/settings"
            className={`p-2 rounded-lg transition-colors ${
              location.pathname.startsWith('/settings')
                ? 'bg-orange-50 text-orange-600 dark:bg-orange-950/60 dark:text-orange-300'
                : isDark ? 'hover:bg-zinc-800 text-zinc-300' : 'hover:bg-gray-100 text-gray-600'
            }`}
            title="设置"
            aria-label="设置"
          >
            <Settings size={18} />
          </Link>
          <button type="button" onClick={toggleTheme} className={`p-2 rounded-lg transition-colors ${isDark ? 'text-zinc-300 hover:bg-zinc-800' : 'text-gray-600 hover:bg-gray-100'}`} aria-label={isDark ? '切换浅色主题' : '切换深色主题'} title={isDark ? '切换浅色主题' : '切换深色主题'}>
            {isDark ? <Sun size={18} /> : <Moon size={18} />}
          </button>
          <span className={`text-sm hidden sm:inline ${isDark ? 'text-zinc-300' : 'text-gray-600'}`}>
            {user?.name}
            {isGuest && (
              <span className="ml-1.5 rounded-full bg-orange-100 px-1.5 py-0.5 text-[10px] font-medium text-orange-700 dark:bg-orange-950/60 dark:text-orange-300">
                匿名
              </span>
            )}
          </span>
          <button type="button" onClick={logout} className={`p-2 rounded-lg transition-colors ${isDark ? 'text-zinc-300 hover:bg-zinc-800' : 'text-gray-600 hover:bg-gray-100'}`} title="退出" aria-label="退出">
            <LogOut size={18} />
          </button>
        </div>
      </header>
      <GuestBanner />
      <OfflineBanner />
      <InstallPrompt />
      {/* 仅在 >= 1280px (xl) 宽屏时并排挤出 AI 侧栏空间；平板/分屏 (768px-1279px) 改为浮层覆盖，防止中央编辑区被挤碎 */}
      <div
        className="flex flex-1 min-h-0 xl:pr-[var(--ai-sidebar-pad,0px)]"
        style={{ '--ai-sidebar-pad': `${aiPadding}px` } as React.CSSProperties}
      >
        <main className="flex-1 min-w-0 min-h-0 flex flex-col">{children}</main>
        <Suspense fallback={null}>
          <AISidebar />
        </Suspense>
      </div>
    </div>
  );
};

export default AppLayout;
