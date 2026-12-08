import React, { Suspense, lazy, useEffect, useId, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  Activity,
  BookOpen,
  Bot,
  CalendarDays,
  ChevronDown,
  FileJson,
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
import Logo from './Logo';
import NotificationBell from './NotificationBell';
import OfflineBanner from './OfflineBanner';
import InstallPrompt from './InstallPrompt';
import GuestBanner from './GuestBanner';

const AISidebar = lazy(() => import('../components/ai/AISidebar'));

const AppLayout: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, logout, isGuest } = useAuth();
  const { theme, toggleTheme, openAI, aiOpen, sidebarWidth, setSidebarWidth } = useApp();
  const location = useLocation();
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

  // AI 偏好对匿名同样可用（UserAISettings 按 user_id 隔离）
  useEffect(() => {
    void aiApi.getSettings().then(s => {
      if (s.sidebarWidth) setSidebarWidth(s.sidebarWidth);
    }).catch(() => {});
  }, [setSidebarWidth]);

  // 空闲时预取设置页 chunk：设置页是高频入口，提前把代码拉进本地缓存，
  // 点击「设置」时可直接渲染，省去一次跨机房往返（约 0.7s）。
  // 慢速网络（2g/3g/saveData）跳过，避免抢占首屏接口带宽。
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
      void import('../pages/settings/SettingsLayout');
      void import('../pages/settings/AIModelsPage');
      void import('../pages/settings/SyncSettingsPage');
    };
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(prefetch, { timeout: 3000 });
      return () => window.cancelIdleCallback(id);
    }
    const timer = setTimeout(prefetch, 800);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    // AI 快捷键：匿名账号同样可用（只能用自己创建的模型）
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
  const smartLinkClass = (active: boolean) => `flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm ${active
    ? 'bg-orange-50 text-orange-700 dark:bg-orange-950/50 dark:text-orange-300'
    : isDark ? 'text-gray-200 hover:bg-gray-700' : 'text-gray-700 hover:bg-gray-50'}`;
  const iconClass = 'shrink-0 text-orange-500';

  return (
    <div className={`app-viewport flex flex-col ${isDark ? 'dark bg-gray-900' : 'bg-gray-50'}`}>
      {/* 用 min-h-14 而非 h-14：safe-top 的内边距需要撑高头部，固定高度会把内容压扁 */}
      <header className={`min-h-14 shrink-0 flex items-center justify-between border-b safe-top safe-x ${isDark ? 'border-gray-700 bg-gray-800' : 'border-gray-200 bg-white'}`}>
        {/* pl-2：Logo 是裸图无按钮内距，补 8px 让它的可见内缩与右侧 p-2 图标按钮一致 */}
        <Link to="/today" className="flex items-center gap-2.5 shrink-0 pl-2" aria-label="AIDriveNote 今日日志">
          <Logo size={30} />
          <span className={`font-bold text-base tracking-tight hidden sm:inline ${isDark ? 'text-white' : 'text-gray-900'}`}>
            AIDriveNote
          </span>
        </Link>
        <div className="flex items-center gap-1 sm:gap-2">
          {/* AI 助手对匿名同样可用（只能用自己创建的模型） */}
          <NotificationBell isDark={isDark} userId={user?.id ?? null} />
          <button type="button" onClick={() => openAI()} className={`p-2 rounded-lg ${isDark ? 'hover:bg-gray-700' : 'hover:bg-gray-100'}`} title="AI 助手 (⌘J)" aria-label="AI 助手 (⌘J)">
            <Bot size={18} className="text-orange-500" />
          </button>
          <div ref={smartMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setSmartMenuOpen(open => !open)}
              className={`flex items-center gap-1 rounded-lg px-2 py-2 text-sm ${smartMenuOpen ? 'bg-orange-50 text-orange-700 dark:bg-orange-950/50 dark:text-orange-300' : isDark ? 'text-gray-200 hover:bg-gray-700' : 'text-gray-700 hover:bg-gray-100'}`}
              aria-label="智能笔记导航"
              aria-expanded={smartMenuOpen}
              aria-controls={smartMenuId}
              title="智能笔记"
            >
              <NotebookTabs size={18} />
              <span className="hidden sm:inline">智能笔记</span>
              <ChevronDown size={13} className={`transition-transform ${smartMenuOpen ? 'rotate-180' : ''}`} />
            </button>
            <nav
              id={smartMenuId}
              aria-label="智能笔记"
              className={`absolute right-0 top-full z-50 mt-1 max-h-[calc(100dvh-4.5rem)] w-[calc(100vw-1rem)] max-w-sm overflow-y-auto rounded-xl border p-2 shadow-xl ${smartMenuOpen ? 'block' : 'hidden'} ${isDark ? 'border-gray-700 bg-gray-800' : 'border-gray-200 bg-white'}`}
            >
              <p className={`px-3 pb-1 pt-2 text-[11px] font-semibold ${isDark ? 'text-gray-400' : 'text-gray-500'}`}>日常与收件</p>
              <Link to="/today" className={smartLinkClass(location.pathname === '/today')} onClick={() => setSmartMenuOpen(false)}>
                <CalendarDays size={17} className={iconClass} /> 今日日志
              </Link>
              <Link to="/inbox" className={smartLinkClass(isKnowledgeInbox)} onClick={() => setSmartMenuOpen(false)}>
                <Inbox size={17} className={iconClass} /> 知识卡审核
                {pendingKnowledge > 0 && (
                  <span className="ml-auto min-w-[20px] rounded-full bg-orange-500 px-1.5 text-center text-[10px] leading-5 text-white">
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

              <p className={`px-3 pb-1 pt-3 text-[11px] font-semibold ${isDark ? 'text-gray-400' : 'text-gray-500'}`}>知识与自动化</p>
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

              <p className={`px-3 pb-1 pt-3 text-[11px] font-semibold ${isDark ? 'text-gray-400' : 'text-gray-500'}`}>可视化</p>
              <Link to={graphPath} className={smartLinkClass(location.pathname === '/graph' || location.pathname.endsWith('/graph'))} onClick={() => setSmartMenuOpen(false)}>
                <Network size={17} className={iconClass} /> {currentNoteId ? '当前笔记图谱' : '知识图谱'}
              </Link>
              <Link to="/canvas" className={smartLinkClass(location.pathname === '/canvas' || location.pathname.startsWith('/canvas/'))} onClick={() => setSmartMenuOpen(false)}>
                <FileJson size={17} className={iconClass} /> 默认画布
              </Link>

              <div className={`my-2 border-t ${isDark ? 'border-gray-700' : 'border-gray-100'}`} />
              <Link to="/capture" className="flex items-center gap-2.5 rounded-lg bg-orange-600 px-3 py-2 text-sm font-medium text-white hover:bg-orange-700 dark:bg-orange-600 dark:text-white dark:hover:bg-orange-700" onClick={() => setSmartMenuOpen(false)}>
                <LayoutGrid size={17} /> 快速捕获 (⌘⇧K)
              </Link>
            </nav>
          </div>
          <Link to="/settings" className={`p-2 rounded-lg ${isDark ? 'hover:bg-gray-700' : 'hover:bg-gray-100'}`} title="设置" aria-label="设置">
            <Settings size={18} className={isDark ? 'text-gray-300' : 'text-gray-600'} />
          </Link>
          <button type="button" onClick={toggleTheme} className={`p-2 rounded-lg ${isDark ? 'hover:bg-gray-700' : 'hover:bg-gray-100'}`} aria-label={isDark ? '切换浅色主题' : '切换深色主题'} title={isDark ? '切换浅色主题' : '切换深色主题'}>
            {isDark ? <Sun size={18} /> : <Moon size={18} />}
          </button>
          <span className={`text-sm hidden sm:inline ${isDark ? 'text-gray-300' : 'text-gray-600'}`}>
            {user?.name}
            {isGuest && (
              <span className="ml-1.5 rounded-full bg-orange-100 px-1.5 py-0.5 text-[10px] font-medium text-orange-700 dark:bg-orange-950/60 dark:text-orange-300">
                匿名
              </span>
            )}
          </span>
          <button type="button" onClick={logout} className={`p-2 rounded-lg ${isDark ? 'hover:bg-gray-700' : 'hover:bg-gray-100'}`} title="退出" aria-label="退出">
            <LogOut size={18} />
          </button>
        </div>
      </header>
      <GuestBanner />
      <OfflineBanner />
      <InstallPrompt />
      <div className="flex flex-1 min-h-0" style={{ paddingRight: aiPadding }}>
        <main className="flex-1 min-w-0 min-h-0 flex flex-col">{children}</main>
        <Suspense fallback={null}>
          <AISidebar />
        </Suspense>
      </div>
    </div>
  );
};

export default AppLayout;
