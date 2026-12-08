import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import NoteListPanel, { type NoteListPanelProps } from './NoteListPanel';

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: () => ({
    getVirtualItems: () => [],
    getTotalSize: () => 0,
    measureElement: vi.fn(),
  }),
}));

function renderEmptyList(isMobile: boolean, onOpenDailyNote: () => void): string {
  const props: NoteListPanelProps = {
    notes: [],
    folders: [],
    selectedNoteId: null,
    onSelectNote: vi.fn(),
    onCreateNote: vi.fn(),
    onOpenDailyNote,
    onDeleteNote: vi.fn(),
    onDeleteNotes: vi.fn(),
    onMoveNote: vi.fn(),
    onCreateFolder: vi.fn(),
    onRenameFolder: vi.fn(),
    onDeleteFolder: vi.fn(),
    searchQuery: '',
    onSearchChange: vi.fn(),
    isMobile,
  };
  return renderToStaticMarkup(<NoteListPanel {...props} />);
}

describe('NoteListPanel daily entry', () => {
  it.each([false, true])('offers today note in the empty state (mobile=%s)', isMobile => {
    const html = renderEmptyList(isMobile, vi.fn());

    expect(html).toContain('还没有笔记');
    expect(html).toContain('今日笔记');
    expect(html).toContain('type="button"');
  });
});
