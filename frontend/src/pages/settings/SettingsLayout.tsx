import React, { useEffect, useMemo, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import {
  Activity,
  ArrowLeft,
  Bot,
  Brain,
  BookOpen,
  ChevronDown,
  CloudOff,
  FolderSync,
  Inbox,
  KeyRound,
  Mic,
  Plug,
  Save,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Users,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { useApp } from '../../contexts/AppContext';
import { useAuth } from '../../contexts/AuthContext';
import { aiApi, type AIModel } from '../../services/ai/ai';

const aiNavItems = [
  { to: '/settings/models', label: '模型', icon: Brain, accent: 'orange' as const },
  { to: '/settings/assistants', label: '助手', icon: Bot, accent: 'orange' as const },
  { to: '/settings/skills', label: '技能', icon: Sparkles, accent: 'orange' as const },
  { to: '/settings/asr', label: '语音转写', icon: Mic, accent: 'orange' as const },
  { to: '/settings/common-terms', label: '常用词库', icon: BookOpen, accent: 'orange' as const },
  { to: '/settings/sync', label: '本地同步', icon: FolderSync, accent: 'orange' as const },
  { to: '/settings/knowledge', label: '知识入库', icon: Inbox, accent: 'orange' as const },
  { to: '/settings/offline', label: '离线缓存', icon: CloudOff, accent: 'orange' as const },
  { to: '/settings/tokens', label: '访问令牌', icon: KeyRound, accent: 'orange' as const },
  { to: '/settings/mcp', label: 'MCP 工具', icon: Plug, accent: 'orange' as const },
];

const guestHiddenPaths = new Set([
  '/settings/tokens',
  '/settings/mcp',
  '/settings/asr',
  '/settings/common-terms',
]);

const adminNavItems = [
  { to: '/settings/users', label: '用户管理', icon: Users, accent: 'indigo' as const },
  { to: '/settings/guest-events', label: '匿名事件', icon: Activity, accent: 'indigo' as const },
];

const navLinkClass = (
  isActive: boolean,
  isDark: boolean,
  accent: 'orange' | 'indigo',
) => {
  if (isActive) {
    if (accent === 'indigo') {
      return isDark
        ? 'bg-indigo-950/60 text-indigo-300'
        : 'bg-indigo-50 text-indigo-700';
    }
    return isDark ? 'bg-orange-950/60 text-orange-300' : 'bg-orange-50 text-orange-700';
  }
  return isDark
    ? 'text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200'
    : 'text-gray-600 hover:bg-gray-50 hover:text-gray-900';
};

const SettingsLayout: React.FC = () => {
  const { theme, setSidebarWidth: setGlobalSidebarWidth } = useApp();
  const { user, isGuest } = useAuth();
  const location = useLocation();
  const isDark = theme === 'dark';
  const [models, setModels] = useState<AIModel[]>([]);
  const [defaultModelName, setDefaultModelName] = useState('');
  const [sidebarWidth, setSidebarWidth] = useState(400);
  const [saving, setSaving] = useState(false);
  const [mobilePrefOpen, setMobilePrefOpen] = useState(false);

  const showPreferences = !location.pathname.includes('/settings/users');

  const navItems = useMemo(() => {
    const visibleAiItems = isGuest
      ? aiNavItems.filter(item => !guestHiddenPaths.has(item.to))
      : aiNavItems;
    return [...visibleAiItems, ...(user?.role === 'admin' ? adminNavItems : [])];
  }, [user?.role, isGuest]);

  useEffect(() => {
    void (async () => {
      try {
        const [settings, modelList] = await Promise.all([
          aiApi.getSettings(),
          aiApi.listModels(),
        ]);
        setModels(modelList);
        setDefaultModelName(settings.defaultModelName ?? '');
        setSidebarWidth(settings.sidebarWidth ?? 400);
      } catch {
        toast.error('加载 AI 偏好失败');
      }
    })();
  }, []);

  const handleSavePreferences = async () => {
    const clampedWidth = Math.min(600, Math.max(320, Number(sidebarWidth) || 400));
    setSidebarWidth(clampedWidth);
    setSaving(true);
    try {
      await aiApi.updateSettings({
        defaultModelName: defaultModelName || null,
        sidebarWidth: clampedWidth,
      });
      setGlobalSidebarWidth(clampedWidth);
      toast.success('偏好已保存并立即生效');
      setMobilePrefOpen(false);
    } catch {
      toast.error('保存失败');
    } finally {
      setSaving(false);
    }
  };

  const preferenceFields = (
    <div className="space-y-3">
      <div>
        <label className={`block text-xs mb-1 ${isDark ? 'text-zinc-400' : 'text-gray-500'}`}>
          默认模型
        </label>
        <select
          value={defaultModelName}
          onChange={(e) => setDefaultModelName(e.target.value)}
          className={`w-full rounded-lg border px-2 py-1.5 text-xs ${
            isDark ? 'bg-zinc-800 border-zinc-700 text-zinc-200' : 'bg-white border-gray-200'
          }`}
        >
          <option value="">跟随助手</option>
          {models.map((m) => (
            <option key={m.id} value={m.name}>
              {m.name}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label className={`block text-xs mb-1 ${isDark ? 'text-zinc-400' : 'text-gray-500'}`}>
          AI 侧栏宽度（320–600px）
        </label>
        <input
          type="number"
          min={320}
          max={600}
          value={sidebarWidth}
          onChange={(e) => setSidebarWidth(Number(e.target.value))}
          className={`tabular-nums w-full rounded-lg border px-2 py-1.5 text-xs ${
            isDark ? 'bg-zinc-800 border-zinc-700 text-zinc-200' : 'bg-white border-gray-200'
          }`}
        />
      </div>
      <button
        type="button"
        onClick={() => void handleSavePreferences()}
        disabled={saving}
        className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-orange-600 px-3 py-2 text-xs font-medium text-white disabled:opacity-50 hover:bg-orange-700 transition-colors"
      >
        <Save size={12} />
        {saving ? '保存中…' : '保存偏好'}
      </button>
    </div>
  );

  return (
    <div className={`h-full min-h-0 flex flex-col md:flex-row ${isDark ? 'bg-zinc-950' : 'bg-slate-50'}`}>
      {/* 移动端顶部紧凑横滑导航：释放 100% 屏幕宽度给设置表单 */}
      <div className={`md:hidden shrink-0 border-b ${isDark ? 'border-zinc-800 bg-zinc-900' : 'border-gray-200 bg-white'}`}>
        <div className="flex items-center justify-between px-3 pt-2.5 pb-1.5">
          <div className="flex items-center gap-2">
            <Link
              to="/notes"
              className={`p-1.5 rounded-lg transition-colors ${
                isDark ? 'text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200' : 'text-gray-500 hover:bg-gray-100'
              }`}
              title="返回笔记工作台"
              aria-label="返回笔记工作台"
            >
              <ArrowLeft size={16} />
            </Link>
            <Settings size={16} className="text-orange-500" />
            <h1 className={`text-sm font-bold ${isDark ? 'text-white' : 'text-gray-900'}`}>设置</h1>
          </div>
          {showPreferences && (
            <button
              type="button"
              onClick={() => setMobilePrefOpen(open => !open)}
              aria-expanded={mobilePrefOpen}
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors ${
                mobilePrefOpen
                  ? 'border-orange-300 bg-orange-50 text-orange-700 dark:border-orange-800 dark:bg-orange-950/50 dark:text-orange-300'
                  : isDark ? 'border-zinc-700 text-zinc-300' : 'border-gray-200 text-gray-600'
              }`}
            >
              <SlidersHorizontal size={12} />
              AI 偏好
              <ChevronDown size={12} className={`transition-transform duration-150 ${mobilePrefOpen ? 'rotate-180' : ''}`} />
            </button>
          )}
        </div>
        <nav aria-label="设置分类导航" className="no-scrollbar flex items-center gap-1 overflow-x-auto px-3 pb-2.5">
          {navItems.map(({ to, label, icon: Icon, accent }) => (
            <NavLink
              key={to}
              to={to}
              className={({ isActive }) =>
                `shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium transition-colors ${navLinkClass(isActive, isDark, accent)}`
              }
            >
              <Icon size={13} className="shrink-0" />
              {label}
            </NavLink>
          ))}
        </nav>
        {showPreferences && mobilePrefOpen && (
          <div className={`border-t px-4 py-3 ${isDark ? 'border-zinc-800 bg-zinc-900/95' : 'border-gray-100 bg-gray-50'}`}>
            {preferenceFields}
          </div>
        )}
      </div>

      {/* 桌面端左侧固定导航栏 */}
      <aside
        className={`hidden md:flex md:w-56 shrink-0 flex-col border-r overflow-y-auto ${
          isDark ? 'border-zinc-800 bg-zinc-900' : 'border-gray-200 bg-white'
        }`}
      >
        <div className={`p-4 border-b ${isDark ? 'border-zinc-800' : 'border-gray-100'}`}>
          <div className="flex items-center gap-2 mb-1">
            <Link
              to="/notes"
              className={`p-1.5 rounded-lg transition-colors ${
                isDark ? 'text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200' : 'text-gray-500 hover:bg-gray-100'
              }`}
              title="返回笔记工作台"
            >
              <ArrowLeft size={16} />
            </Link>
            <Settings size={18} className="text-orange-500" />
            <h1 className={`text-sm font-bold ${isDark ? 'text-white' : 'text-gray-900'}`}>设置</h1>
          </div>
          <p className={`text-xs pl-8 ${isDark ? 'text-zinc-500' : 'text-gray-400'}`}>
            AI 配置与用户管理
          </p>
        </div>

        <nav className="flex-1 p-3 space-y-1">
          {navItems.map(({ to, label, icon: Icon, accent }) => (
            <NavLink
              key={to}
              to={to}
              className={({ isActive }) =>
                `flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-sm font-medium transition-colors ${navLinkClass(isActive, isDark, accent)}`
              }
            >
              <Icon size={16} className="shrink-0" />
              {label}
            </NavLink>
          ))}
        </nav>

        {isGuest && (
          <div className="mx-3 mb-3 rounded-xl border border-orange-200 bg-orange-50 p-3 text-[11px] leading-relaxed text-orange-800 dark:border-orange-900/60 dark:bg-orange-950/30 dark:text-orange-300">
            <p className="font-semibold">匿名体验</p>
            <p className="mt-1">数据闲置后自动清除；文档与知识库合计 100MB。</p>
            <p className="mt-1">访问令牌、MCP、语音设置与常用词库需登录后使用。</p>
          </div>
        )}

        {showPreferences && (
          <div className={`p-4 border-t space-y-3 ${isDark ? 'border-zinc-800' : 'border-gray-100'}`}>
            <p className={`text-xs font-medium ${isDark ? 'text-zinc-500' : 'text-gray-400'}`}>
              AI 偏好
            </p>
            {preferenceFields}
          </div>
        )}
      </aside>

      <div className="flex-1 min-w-0 min-h-0 overflow-hidden">
        <Outlet />
      </div>
    </div>
  );
};

export default SettingsLayout;
