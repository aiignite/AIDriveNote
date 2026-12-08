import React from 'react';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, matchRoutes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { appRoutes } from './App';
import { resolveInitialTheme } from './contexts/AppContext';
import ConfirmDialog from './components/ConfirmDialog';
import NoteSidePanels from './components/note/NoteSidePanels';
import NoteListPanel from './components/note/NoteListPanel';
import SpacesPage from './pages/SpacesPage';
import PropertiesPage from './pages/PropertiesPage';
import type { Note } from './services/note';

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: () => ({
    getVirtualItems: () => [],
    getTotalSize: () => 0,
    measureElement: vi.fn(),
  }),
}));

vi.mock('./contexts/AuthContext', () => ({
  AuthProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useAuth: () => ({
    user: { id: 'u-1', name: '测试成员', email: 'test@example.com', role: 'user' },
    isGuest: false,
    isLoading: false,
    login: vi.fn(),
    guestLogin: vi.fn(),
    register: vi.fn(),
    logout: vi.fn(),
  }),
}));

vi.mock('./contexts/AppContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./contexts/AppContext')>();
  return {
    ...actual,
    useApp: () => ({
      theme: 'dark',
      toggleTheme: vi.fn(),
      aiOpen: true,
      openAI: vi.fn(),
      closeAI: vi.fn(),
      sidebarWidth: 420,
      setSidebarWidth: vi.fn(),
      bumpNotesRefresh: vi.fn(),
      notesRefreshToken: 0,
      pageAIContext: null,
      setPageAIContext: vi.fn(),
      aiPreset: null,
      clearAIPreset: vi.fn(),
      aiContextHint: '',
      setAiContextHint: vi.fn(),
    }),
  };
});

const sampleNote: Note = {
  id: 'note-1',
  noteNo: 'N-0001',
  title: '架构设计规范',
  noteType: 'rich_text',
  status: 'active',
  isPinned: false,
  isDeleted: false,
  createdBy: 'u-1',
};

describe('Frontend UI/UX Audit Hardening (Items 1-15)', () => {
  it('configures Tailwind v4 class-based dark variant, reading measure, tabular-nums, and reduced-motion in index.css', () => {
    const css = readFileSync(new URL('./index.css', import.meta.url), 'utf8');
    expect(css).toContain('@custom-variant dark (&:where(.dark, .dark *));');
    expect(css).toContain('.note-reading-column .bn-editor');
    expect(css).toContain('font-variant-numeric: tabular-nums');
    expect(css).toContain('prefers-reduced-motion: reduce');
  });

  it('resolves initial theme from explicit preference or system color-scheme fallback', () => {
    expect(resolveInitialTheme('dark', false)).toBe('dark');
    expect(resolveInitialTheme('light', true)).toBe('light');
    expect(resolveInitialTheme(null, true)).toBe('dark');
    expect(resolveInitialTheme(undefined, false)).toBe('light');
  });

  it('registers /notes as a direct workspace route independent of /today redirect loop', () => {
    const matches = matchRoutes(appRoutes, '/notes');
    expect(matches?.[matches.length - 1]?.route.id).toBe('notes-workspace');
  });

  it('renders ConfirmDialog with Chinese defaults and accessible dialog attributes', () => {
    const html = renderToStaticMarkup(
      <ConfirmDialog
        isOpen
        onClose={vi.fn()}
        onConfirm={vi.fn()}
        title="删除确认"
        message="此操作不可撤销"
      />,
    );
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('>确定<');
    expect(html).toContain('>取消<');
    expect(html).not.toContain('>Delete<');
    expect(html).not.toContain('>Cancel<');
  });

  it('renders NoteSidePanels as a right-side drawer with header title and explicit close button', () => {
    const html = renderToStaticMarkup(
      <NoteSidePanels
        panel="share"
        note={sampleNote}
        userId="u-1"
        isGuest={false}
        isDark
        collaborationReadOnly={false}
        collaborating={false}
        collaborationPending={false}
        collabBusy={false}
        backlinks={[]}
        relatedNotes={[]}
        relatedLoading={false}
        revisions={[]}
        shares={[]}
        publicLinkToken={null}
        onClose={vi.fn()}
        onInsertRelatedLink={vi.fn()}
        onRestoreRevision={vi.fn()}
        onDiffRevision={vi.fn()}
        onToggleCollaboration={vi.fn()}
        onSharesChanged={vi.fn()}
        onRemoveShare={vi.fn()}
        onCreatePublicLink={vi.fn()}
        onCopyPublicLink={vi.fn()}
        onRevokePublicLink={vi.fn()}
      />,
    );
    expect(html).toContain('<aside');
    expect(html).toContain('md:w-80');
    expect(html).toContain('协作与分享');
    expect(html).toContain('aria-label="关闭协作与分享面板"');
  });

  it('renders NoteListPanel with active category title, active pill label, distinct format filter, and search clear button', () => {
    const html = renderToStaticMarkup(
      <NoteListPanel
        notes={[sampleNote]}
        folders={[]}
        notesTotal={12}
        selectedNoteId="note-1"
        selectedCategory={{ type: 'favorites' }}
        onSelectNote={vi.fn()}
        onCreateNote={vi.fn()}
        onDeleteNote={vi.fn()}
        onDeleteNotes={vi.fn()}
        onMoveNote={vi.fn()}
        onCreateFolder={vi.fn()}
        onRenameFolder={vi.fn()}
        onDeleteFolder={vi.fn()}
        searchQuery="架构"
        onSearchChange={vi.fn()}
        isDark
      />,
    );
    expect(html).toContain('收藏');
    expect(html).toContain('>12<');
    expect(html).toContain('aria-label="清空搜索词"');
    expect(html).toContain('aria-label="全部格式"');
    expect(html).not.toContain('#15232a');
  });

  it('renders SpacesPage and PropertiesPage without raw UUID/JSON-only friction', () => {
    const propsHtml = renderToStaticMarkup(
      <MemoryRouter>
        <PropertiesPage />
      </MemoryRouter>,
    );
    expect(propsHtml).toContain('标签属性模板');
    expect(propsHtml).toContain('高级 JSON');
    expect(propsHtml).toContain('href="/notes"');

    const spacesHtml = renderToStaticMarkup(
      <MemoryRouter>
        <SpacesPage />
      </MemoryRouter>,
    );
    expect(spacesHtml).toContain('按姓名或邮箱邀请团队成员');
    expect(spacesHtml).toContain('href="/notes"');
  });
});
