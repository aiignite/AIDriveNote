import React, { Suspense, lazy } from 'react';
import { BrowserRouter, Navigate, useLocation, useRoutes, type RouteObject } from 'react-router-dom';
import { Toaster } from 'react-hot-toast';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { AppProvider } from './contexts/AppContext';
import ProtectedRoute from './components/ProtectedRoute';
import AdminRoute from './components/AdminRoute';
import PageLoader from './components/PageLoader';
import { GlobalQuickCapture } from './components/note/QuickCaptureDialog';

const LoginPage = lazy(() => import('./pages/LoginPage'));
const RegisterPage = lazy(() => import('./pages/RegisterPage'));
const AIModelsPage = lazy(() => import('./pages/settings/AIModelsPage'));
const AIAssistantsPage = lazy(() => import('./pages/settings/AIAssistantsPage'));
const AISkillsPage = lazy(() => import('./pages/settings/AISkillsPage'));
const ASRSettingsPage = lazy(() => import('./pages/settings/ASRSettingsPage'));
const CommonTermsPage = lazy(() => import('./pages/settings/CommonTermsPage'));
const UsersPage = lazy(() => import('./pages/settings/UsersPage'));
const GuestEventsPage = lazy(() => import('./pages/settings/GuestEventsPage'));
const SyncSettingsPage = lazy(() => import('./pages/settings/SyncSettingsPage'));
const KnowledgeSettingsPage = lazy(() => import('./pages/settings/KnowledgeSettingsPage'));
const OfflineSettingsPage = lazy(() => import('./pages/settings/OfflineSettingsPage'));
const ApiTokensPage = lazy(() => import('./pages/settings/ApiTokensPage'));
const McpSettingsPage = lazy(() => import('./pages/settings/McpSettingsPage'));
const PublicNotePage = lazy(() => import('./pages/PublicNotePage'));
const ShareTargetPage = lazy(() => import('./pages/ShareTargetPage'));

/** 动态 import 的模块类型 */
type LazyModule<P> = () => Promise<{ default: React.ComponentType<P> }>;

/**
 * 将「布局 + 页面」合并为单个懒加载边界。
 * 嵌套 React.lazy 时，React 必须先拿到布局 chunk 才能渲染其子节点，导致两个 chunk 串行下载；
 * 这里用 Promise.all 并行拉取，减少一次串行网络往返（跨机房约 0.7s）。
 * @param layout 外层布局组件（需接受 children）
 * @param page 内层页面组件
 */
const lazyComposed = (
  layout: LazyModule<{ children: React.ReactNode }>,
  page: LazyModule<Record<string, never>>,
) =>
  lazy(() =>
    Promise.all([layout(), page()]).then(([layoutModule, pageModule]) => {
      const Layout = layoutModule.default;
      const Page = pageModule.default;
      const Composed: React.FC = () => (
        <Layout>
          <Page />
        </Layout>
      );
      return { default: Composed };
    }),
  );

// 布局与页面并行下载，避免嵌套懒加载造成的 chunk 串行
const NotesRoute = lazyComposed(
  () => import('./components/AppLayout'),
  () => import('./pages/NotesPage'),
);
const TodayRoute = lazyComposed(
  () => import('./components/AppLayout'),
  () => import('./pages/TodayPage'),
);
const SettingsRoute = lazyComposed(
  () => import('./components/AppLayout'),
  () => import('./pages/settings/SettingsLayout'),
);
const KnowledgeInboxRoute = lazyComposed(
  () => import('./components/AppLayout'),
  () => import('./pages/KnowledgeInboxPage'),
);
const NotebooksRoute = lazyComposed(
  () => import('./components/AppLayout'),
  () => import('./pages/NotebooksPage'),
);
const AgentsRoute = lazyComposed(
  () => import('./components/AppLayout'),
  () => import('./pages/AgentsPage'),
);
const PropertiesRoute = lazyComposed(
  () => import('./components/AppLayout'),
  () => import('./pages/PropertiesPage'),
);
const TagHealthRoute = lazyComposed(
  () => import('./components/AppLayout'),
  () => import('./pages/TagHealthPage'),
);
const NoteGraphRoute = lazyComposed(
  () => import('./components/AppLayout'),
  () => import('./pages/NoteGraphPage'),
);
const NoteCanvasRoute = lazyComposed(
  () => import('./components/AppLayout'),
  () => import('./pages/NoteCanvasPage'),
);
const NoteInsightsRoute = lazyComposed(
  () => import('./components/AppLayout'),
  () => import('./pages/NoteInsightsPage'),
);
const SpacesRoute = lazyComposed(
  () => import('./components/AppLayout'),
  () => import('./pages/SpacesPage'),
);

const withSuspense = (node: React.ReactNode) => (
  <Suspense fallback={<PageLoader />}>{node}</Suspense>
);

/**
 * 设置首页重定向：默认进「模型」。
 * 匿名账号同样可用 AI 模型（只能用自己创建的），无需特殊处理。
 */
const SettingsIndexRedirect: React.FC = () => <Navigate to="models" replace />;

/**
 * 匿名账号禁用的设置子路由守卫：直连 URL 时统一退回「模型」。
 * 覆盖访问令牌 / MCP / 语音转写 / 常用词库——与后端 require_not_guest 呼应，
 * 避免前端先渲染再报 403。本地同步与知识入库已对匿名开放。
 */
const GuestDisabledRoute: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { isGuest, isLoading } = useAuth();
  if (isLoading) return null;
  if (isGuest) return <Navigate to="/settings/models" replace />;
  return <>{children}</>;
};

/** 根入口保留捕获查询参数，避免旧快捷方式在重定向后丢失预填内容。 */
const RootRedirect: React.FC = () => {
  const location = useLocation();
  return <Navigate to={`/today${location.search}${location.hash}`} replace />;
};

/** QuickCaptureDialog 通过 capture=1 打开，text/url 为可选的预填参数。 */
const QuickCaptureRedirect: React.FC = () => {
  const location = useLocation();
  const params = new URLSearchParams({ capture: '1' });
  new URLSearchParams(location.search).forEach((value, key) => {
    if (key !== 'capture') params.append(key, value);
  });
  return <Navigate to={`/today?${params.toString()}${location.hash}`} replace />;
};

/** 集中声明路由，既供应用渲染，也便于直接核查受保护页面与参数契约。 */
export const appRoutes: RouteObject[] = [
  { id: 'login', path: '/login', element: withSuspense(<LoginPage />) },
  { id: 'register', path: '/register', element: withSuspense(<RegisterPage />) },
  { id: 'public-note', path: '/p/:token', element: withSuspense(<PublicNotePage />) },
  {
    id: 'today-redirect',
    path: '/',
    element: <ProtectedRoute><RootRedirect /></ProtectedRoute>,
  },
  {
    id: 'today',
    path: '/today',
    element: <ProtectedRoute>{withSuspense(<TodayRoute />)}</ProtectedRoute>,
  },
  {
    id: 'quick-capture',
    path: '/capture',
    element: <ProtectedRoute><QuickCaptureRedirect /></ProtectedRoute>,
  },
  {
    id: 'notes-workspace',
    path: '/notes',
    element: <ProtectedRoute>{withSuspense(<NotesRoute />)}</ProtectedRoute>,
  },
  {
    id: 'note',
    path: '/note/:noteId',
    element: <ProtectedRoute>{withSuspense(<NotesRoute />)}</ProtectedRoute>,
  },
  {
    id: 'note-graph',
    path: '/note/:noteId/graph',
    element: <ProtectedRoute>{withSuspense(<NoteGraphRoute />)}</ProtectedRoute>,
  },
  {
    id: 'legacy-note-graph',
    path: '/notes/:noteId/graph',
    element: <ProtectedRoute>{withSuspense(<NoteGraphRoute />)}</ProtectedRoute>,
  },
  {
    id: 'graph',
    path: '/graph',
    element: <ProtectedRoute>{withSuspense(<NoteGraphRoute />)}</ProtectedRoute>,
  },
  {
    id: 'canvas',
    path: '/canvas',
    element: <ProtectedRoute>{withSuspense(<NoteCanvasRoute />)}</ProtectedRoute>,
  },
  {
    id: 'named-canvas',
    path: '/canvas/:canvasId',
    element: <ProtectedRoute>{withSuspense(<NoteCanvasRoute />)}</ProtectedRoute>,
  },
  {
    id: 'notebooks',
    path: '/notebooks',
    element: <ProtectedRoute>{withSuspense(<NotebooksRoute />)}</ProtectedRoute>,
  },
  {
    id: 'spaces',
    path: '/spaces',
    element: <ProtectedRoute>{withSuspense(<SpacesRoute />)}</ProtectedRoute>,
  },
  {
    id: 'insights',
    path: '/insights',
    element: <ProtectedRoute>{withSuspense(<NoteInsightsRoute />)}</ProtectedRoute>,
  },
  {
    id: 'agents',
    path: '/agents',
    element: <ProtectedRoute>{withSuspense(<AgentsRoute />)}</ProtectedRoute>,
  },
  {
    id: 'properties',
    path: '/properties',
    element: <ProtectedRoute>{withSuspense(<PropertiesRoute />)}</ProtectedRoute>,
  },
  {
    id: 'tag-health',
    path: '/tags/health',
    element: <ProtectedRoute>{withSuspense(<TagHealthRoute />)}</ProtectedRoute>,
  },
  {
    id: 'share',
    path: '/share',
    element: <ProtectedRoute>{withSuspense(<ShareTargetPage />)}</ProtectedRoute>,
  },
  {
    id: 'inbox',
    path: '/inbox',
    element: <ProtectedRoute>{withSuspense(<KnowledgeInboxRoute />)}</ProtectedRoute>,
  },
  {
    id: 'settings',
    path: '/settings',
    element: <ProtectedRoute>{withSuspense(<SettingsRoute />)}</ProtectedRoute>,
    children: [
      { id: 'settings-index', index: true, element: <SettingsIndexRedirect /> },
      // 模型 / 助手 / 技能 / 本地同步 / 知识入库：匿名可用，后端按归属隔离
      { id: 'settings-models', path: 'models', element: withSuspense(<AIModelsPage />) },
      { id: 'settings-assistants', path: 'assistants', element: withSuspense(<AIAssistantsPage />) },
      { id: 'settings-skills', path: 'skills', element: withSuspense(<AISkillsPage />) },
      { id: 'settings-sync', path: 'sync', element: withSuspense(<SyncSettingsPage />) },
      { id: 'settings-knowledge', path: 'knowledge', element: withSuspense(<KnowledgeSettingsPage />) },
      { id: 'settings-offline', path: 'offline', element: withSuspense(<OfflineSettingsPage />) },
      // 以下四项匿名禁用：全局配置、长期凭据或高权限集成
      { id: 'guest-disabled-asr', path: 'asr', element: <GuestDisabledRoute>{withSuspense(<ASRSettingsPage />)}</GuestDisabledRoute> },
      { id: 'guest-disabled-common-terms', path: 'common-terms', element: <GuestDisabledRoute>{withSuspense(<CommonTermsPage />)}</GuestDisabledRoute> },
      { id: 'guest-disabled-tokens', path: 'tokens', element: <GuestDisabledRoute>{withSuspense(<ApiTokensPage />)}</GuestDisabledRoute> },
      { id: 'guest-disabled-mcp', path: 'mcp', element: <GuestDisabledRoute>{withSuspense(<McpSettingsPage />)}</GuestDisabledRoute> },
      {
        id: 'settings-users',
        path: 'users',
        element: <AdminRoute redirectTo="/settings/models">{withSuspense(<UsersPage />)}</AdminRoute>,
      },
      {
        id: 'settings-guest-events',
        path: 'guest-events',
        element: <AdminRoute redirectTo="/settings/models">{withSuspense(<GuestEventsPage />)}</AdminRoute>,
      },
    ],
  },
  /* 兼容旧路径 */
  { id: 'legacy-ai-models', path: '/settings/ai/models', element: <Navigate to="/settings/models" replace /> },
  { id: 'legacy-ai-assistants', path: '/settings/ai/assistants', element: <Navigate to="/settings/assistants" replace /> },
  { id: 'legacy-ai-skills', path: '/settings/ai/skills', element: <Navigate to="/settings/skills" replace /> },
  { id: 'legacy-ai', path: '/settings/ai', element: <Navigate to="/settings/models" replace /> },
  { id: 'legacy-admin-users', path: '/admin/users', element: <Navigate to="/settings/users" replace /> },
  { id: 'fallback', path: '*', element: <Navigate to="/today" replace /> },
];

const AppRoutes: React.FC = () => useRoutes(appRoutes);

const basename = (import.meta.env.VITE_BASE_PATH || '/').replace(/\/$/, '') || undefined;

const App: React.FC = () => (
  <BrowserRouter basename={basename}>
    <AuthProvider>
      <AppProvider>
        <Toaster position="top-center" />
        <GlobalQuickCapture />
        <AppRoutes />
      </AppProvider>
    </AuthProvider>
  </BrowserRouter>
);

export default App;