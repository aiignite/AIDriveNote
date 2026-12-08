import React from 'react';
import { readFileSync } from 'node:fs';
import { renderToReadableStream, renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, matchRoutes, useRoutes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { appRoutes } from './App';
import ProtectedRoute from './components/ProtectedRoute';

const auth = vi.hoisted(() => ({
  user: { id: 'user-1', name: '测试用户', role: 'user', isGuest: false } as {
    id: string;
    name: string;
    role: string;
    isGuest: boolean;
  } | null,
  isLoading: false,
}));

vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return {
    ...actual,
    // 服务端不执行 Navigate 的 effect；记录目标即可验证重定向契约。
    Navigate: ({ to }: { to: string; replace?: boolean }) => <span data-redirect={to} />,
  };
});

vi.mock('./contexts/AuthContext', () => ({
  AuthProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useAuth: () => ({
    ...auth,
    isGuest: auth.user?.isGuest === true,
    logout: vi.fn(),
  }),
}));

vi.mock('./contexts/AppContext', () => ({
  AppProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useApp: () => ({
    theme: 'light',
    toggleTheme: vi.fn(),
    openAI: vi.fn(),
    aiOpen: false,
    sidebarWidth: 400,
    setSidebarWidth: vi.fn(),
  }),
}));

vi.mock('./components/AppLayout', () => ({
  default: ({ children }: { children: React.ReactNode }) => <main data-app-layout="true">{children}</main>,
}));
vi.mock('./components/InstallPrompt', () => ({ default: () => null }));
vi.mock('./components/OfflineBanner', () => ({ default: () => null }));
vi.mock('./components/GuestBanner', () => ({ default: () => null }));
vi.mock('./components/ai/AISidebar', () => ({ default: () => null }));
vi.mock('./hooks/useMobile', () => ({ useIsMobile: () => false, useIsStandalone: () => false }));
vi.mock('./services/ai/ai', () => ({ aiApi: { getSettings: vi.fn().mockResolvedValue({}) } }));
vi.mock('./services/knowledge', () => ({ knowledgeApi: { stats: vi.fn().mockResolvedValue({ pendingReview: 0 }) } }));

vi.mock('./pages/NotesPage', () => ({ default: () => <div data-page="notes" /> }));
vi.mock('./pages/TodayPage', () => ({ default: () => <div data-page="today" /> }));
vi.mock('./pages/NotebooksPage', () => ({ default: () => <div data-page="notebooks" /> }));
vi.mock('./pages/AgentsPage', () => ({ default: () => <div data-page="agents" /> }));
vi.mock('./pages/PropertiesPage', () => ({ default: () => <div data-page="properties" /> }));
vi.mock('./pages/TagHealthPage', () => ({ default: () => <div data-page="tag-health" /> }));
vi.mock('./pages/NoteGraphPage', () => ({ default: () => <div data-page="graph" /> }));
vi.mock('./pages/NoteCanvasPage', () => ({ default: () => <div data-page="canvas" /> }));

const RouteHarness: React.FC = () => useRoutes(appRoutes);

async function renderPath(path: string): Promise<string> {
  const stream = await renderToReadableStream(
    <MemoryRouter initialEntries={[path]}>
      <RouteHarness />
    </MemoryRouter>,
  );
  await stream.allReady;
  return await new Response(stream).text();
}

function matchedLeaf(path: string) {
  const matches = matchRoutes(appRoutes, path);
  if (!matches?.length) throw new Error(`No route matched ${path}`);
  return matches[matches.length - 1].route;
}

function renderElement(element: React.ReactNode, path = '/settings/asr'): string {
  return renderToStaticMarkup(<MemoryRouter initialEntries={[path]}>{element}</MemoryRouter>);
}

function elementType(element: React.ReactNode) {
  return React.isValidElement(element) ? element.type : null;
}

beforeEach(() => {
  auth.user = { id: 'user-1', name: '测试用户', role: 'user', isGuest: false };
  auth.isLoading = false;
});

describe('smart note routes', () => {
  it.each([
    ['/today', 'today'],
    ['/notebooks', 'notebooks'],
    ['/agents', 'agents'],
    ['/properties', 'properties'],
    ['/tags/health', 'tag-health'],
    ['/graph', 'graph'],
    ['/graph?noteId=note-1', 'graph'],
    ['/note/note-1', 'notes'],
    ['/note/note-1/graph', 'graph'],
    ['/notes/note-1/graph', 'graph'],
    ['/canvas', 'canvas'],
    ['/canvas/team', 'canvas'],
    ['/spaces', 'spaces'],
    ['/insights', 'insights'],
  ])('renders %s inside ProtectedRoute and AppLayout', async (path, page) => {
    const match = matchRoutes(appRoutes, path)?.[0];
    expect(elementType(match?.route.element)).toBe(ProtectedRoute);

    const html = await renderPath(path);
    expect(html).toContain('data-app-layout="true"');
    expect(html).toContain(`data-page="${page}"`);
  });

  it('keeps the knowledge inbox and its existing capture tab', async () => {
    const knowledgeHtml = await renderPath('/inbox');
    expect(knowledgeHtml).toContain('data-app-layout="true"');
    expect(knowledgeHtml).toContain('知识收件箱');

    const captureHtml = await renderPath('/inbox?view=captures');
    expect(captureHtml).toContain('data-app-layout="true"');
    expect(captureHtml).toContain('>收件箱<');
    expect(captureHtml).toContain('知识卡审核');
    expect(captureHtml).toContain('/inbox?view=captures');
  });

  it('redirects the root to today without dropping capture parameters', () => {
    expect(matchedLeaf('/').id).toBe('today-redirect');
    expect(renderElement(matchedLeaf('/').element, '/')).toContain('data-redirect="/today"');
    expect(renderElement(matchedLeaf('/').element, '/?capture=1&text=hello&url=https%3A%2F%2Fexample.com'))
      .toContain('data-redirect="/today?capture=1&amp;text=hello&amp;url=https%3A%2F%2Fexample.com"');
  });

  it('exposes /capture using the query contract supported by QuickCaptureDialog', () => {
    expect(matchedLeaf('/capture').id).toBe('quick-capture');
    expect(renderElement(matchedLeaf('/capture').element, '/capture'))
      .toContain('data-redirect="/today?capture=1"');
    expect(renderElement(matchedLeaf('/capture').element, '/capture?text=hello&url=https%3A%2F%2Fexample.com'))
      .toContain('data-redirect="/today?capture=1&amp;text=hello&amp;url=https%3A%2F%2Fexample.com"');
  });

  it('requires authentication for every smart note entry', async () => {
    auth.user = null;
    const html = await renderPath('/notebooks');
    expect(html).toContain('data-redirect="/login"');
    expect(html).not.toContain('data-page="notebooks"');
    expect(html).not.toContain('data-app-layout="true"');
  });

  it('preserves anonymous-accessible settings and guest-disabled guards', () => {
    expect(matchedLeaf('/settings/models').id).toBe('settings-models');
    expect(elementType(matchRoutes(appRoutes, '/settings/models')?.[0].route.element)).toBe(ProtectedRoute);

    for (const path of ['/settings/asr', '/settings/common-terms', '/settings/tokens', '/settings/mcp']) {
      auth.user = { ...auth.user!, isGuest: true };
      expect(renderElement(matchedLeaf(path).element, path)).toContain('data-redirect="/settings/models"');
    }
  });

  it('uses base-relative PWA entries for today and quick capture', () => {
    const manifest = JSON.parse(readFileSync(new URL('../public/site.webmanifest', import.meta.url), 'utf8')) as {
      start_url: string;
      scope: string;
      shortcuts: { url: string }[];
    };
    expect(manifest.start_url).toBe('./today/');
    expect(manifest.scope).toBe('./');
    expect(manifest.shortcuts.map(shortcut => shortcut.url)).toEqual(['./today/', './capture?capture=1']);
  });
});

describe('AppLayout smart note navigation', () => {
  it('exposes all smart pages on desktop and mobile from a note', async () => {
    const { default: AppLayout } = await vi.importActual<typeof import('./components/AppLayout')>('./components/AppLayout');
    const html = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/note/note%201']}>
        <AppLayout><div>note editor</div></AppLayout>
      </MemoryRouter>,
    );

    for (const href of [
      '/today',
      '/inbox',
      '/inbox?view=captures',
      '/notebooks',
      '/agents',
      '/properties',
      '/tags/health',
      '/note/note%201/graph',
      '/canvas',
      '/capture',
      '/settings',
    ]) {
      expect(html).toContain(`href="${href}"`);
    }
    expect(html).toContain('aria-label="智能笔记导航"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('hidden sm:inline');
    expect(html).toContain('w-[calc(100vw-1rem)]');
    expect(html).toContain('note editor');
  });

  it('offers the global graph prompt when no note is open', async () => {
    const { default: AppLayout } = await vi.importActual<typeof import('./components/AppLayout')>('./components/AppLayout');
    const html = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/notebooks']}>
        <AppLayout><div>notebooks</div></AppLayout>
      </MemoryRouter>,
    );
    expect(html).toContain('href="/graph"');
    expect(html).toContain('知识图谱');
    expect(html).toContain('href="/canvas"');
  });
});
