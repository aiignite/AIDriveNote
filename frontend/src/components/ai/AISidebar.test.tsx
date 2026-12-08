import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Note, NoteCreate } from '../../services/note/note';
import type { ChatMessage } from '../../hooks/useAIChat';
import AISidebar from './AISidebar';
import { buildAIReplyNote, createAIReplyNoteHandler } from './aiReplyNote';

const mocks = vi.hoisted(() => ({
  messages: [] as ChatMessage[],
  bumpNotesRefresh: vi.fn(),
}));

vi.mock('../../contexts/AppContext', () => ({
  useApp: () => ({
    aiOpen: true,
    closeAI: vi.fn(),
    pageAIContext: {
      pageName: 'notes',
      moduleName: 'note',
      selectedEntities: [{ type: 'note', id: 'source-note', name: '原始笔记' }],
    },
    bumpNotesRefresh: mocks.bumpNotesRefresh,
    theme: 'light',
    aiPreset: null,
    clearAIPreset: vi.fn(),
    sidebarWidth: 400,
    setSidebarWidth: vi.fn(),
  }),
}));

vi.mock('../../hooks/useMobile', () => ({ useIsMobile: () => false }));

vi.mock('../../hooks/useAIChat', () => ({
  useAIChat: () => ({
    messages: mocks.messages,
    loading: false,
    streamingContent: '',
    applyingIndex: null,
    streamingActivatedSkills: [],
    streamingThinking: '',
    streamingToolCalls: [],
    sendMessage: vi.fn(),
    handleApply: vi.fn(),
    handleApplyStreaming: vi.fn(),
    handleConfirmDelete: vi.fn(),
    handleDismiss: vi.fn(),
    loadMessagesFromHistory: vi.fn(),
    setMessages: vi.fn(),
    streamingPending: null,
    setStreamingPending: vi.fn(),
    stopGeneration: vi.fn(),
  }),
}));

vi.mock('./AIChatInput', () => ({
  default: () => null,
  createPendingAttachment: vi.fn(),
}));
vi.mock('./AIChatMarkdown', () => ({ default: ({ content }: { content: string }) => <p>{content}</p> }));
vi.mock('./MessageAttachmentGallery', () => ({ default: () => null }));

const createdNote: Note = {
  id: 'new-note',
  noteNo: 'N-1',
  title: 'AI 回复：如何优化笔记？',
  noteType: 'markdown',
  status: 'active',
  isPinned: false,
  isDeleted: false,
};

const source = {
  assistantName: '笔记助手',
  conversationId: 'conversation-1',
  sourceNote: { id: 'source-note', name: '原始笔记' },
};

function saveButton(html: string): string | undefined {
  return (html.match(/<button\b[^>]*>[\s\S]*?<\/button>/g) ?? [])
    .find(button => /存为 Markdown 笔记|保存中|已保存/.test(button));
}

function renderSidebar(): string {
  return renderToStaticMarkup(
    <MemoryRouter>
      <AISidebar />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  mocks.messages = [];
  mocks.bumpNotesRefresh.mockReset();
});

describe('AIReplyNote payload', () => {
  it('creates a separate Markdown note with source, question and answer', () => {
    const payload = buildAIReplyNote('  如何优化笔记？  ', '  先梳理结构。  ', source);

    expect(payload).toEqual({
      title: 'AI 回复：如何优化笔记？',
      noteType: 'markdown',
      content: {
        text: [
          '## 来源',
          '',
          '- AI 助手：笔记助手',
          '- 来源笔记：[原始笔记](/note/source-note)',
          '- 对话 ID：conversation-1',
          '',
          '## 问题',
          '',
          '如何优化笔记？',
          '',
          '## 回答',
          '',
          '先梳理结构。',
        ].join('\n'),
      },
    });
    expect(payload).not.toHaveProperty('folderId');
  });

  it('uses an explicit fallback when there is no source note or text question', () => {
    const payload = buildAIReplyNote('', '回答内容', {
      assistantName: '笔记助手',
    });

    expect(payload.content?.text).toContain('- 来源笔记：无（来自 AI 对话）');
    expect(payload.content?.text).toContain('（本条回复无对应文字问题）');
  });
});

describe('AIReplyNote save handler', () => {
  it('creates the note, reports success and opens the new note', async () => {
    const createNote = vi.fn<(data: NoteCreate) => Promise<Note>>().mockResolvedValue(createdNote);
    const openNote = vi.fn();
    const onSavingChange = vi.fn();
    const onSaved = vi.fn();
    const onError = vi.fn();
    const { save } = createAIReplyNoteHandler({ createNote, openNote, onSavingChange, onSaved, onError });

    await save(2, '如何优化笔记？', '先梳理结构。', source);

    expect(createNote).toHaveBeenCalledWith(buildAIReplyNote('如何优化笔记？', '先梳理结构。', source));
    expect(onSavingChange.mock.calls).toEqual([[2], [null]]);
    expect(onSaved).toHaveBeenCalledWith(2);
    expect(openNote).toHaveBeenCalledWith(createdNote);
    expect(onError).not.toHaveBeenCalled();
  });

  it('blocks concurrent clicks and repeat saves after success', async () => {
    let resolveCreate!: (note: Note) => void;
    const createNote = vi.fn(() => new Promise<Note>(resolve => { resolveCreate = resolve; }));
    const { save } = createAIReplyNoteHandler({
      createNote,
      openNote: vi.fn(),
      onSavingChange: vi.fn(),
      onSaved: vi.fn(),
      onError: vi.fn(),
    });

    const first = save(2, '问题', '回答', source);
    const duplicate = save(2, '问题', '回答', source);
    expect(createNote).toHaveBeenCalledTimes(1);
    resolveCreate(createdNote);
    await Promise.all([first, duplicate]);
    await save(2, '问题', '回答', source);

    expect(createNote).toHaveBeenCalledTimes(1);
  });

  it('resets saved message indexes when switching conversations', async () => {
    const createNote = vi.fn<(data: NoteCreate) => Promise<Note>>().mockResolvedValue(createdNote);
    const handler = createAIReplyNoteHandler({
      createNote,
      openNote: vi.fn(),
      onSavingChange: vi.fn(),
      onSaved: vi.fn(),
      onError: vi.fn(),
    });

    await handler.save(1, '旧问题', '旧回答', source);
    handler.reset();
    await handler.save(1, '新问题', '新回答', source);

    expect(createNote).toHaveBeenCalledTimes(2);
  });

  it('shows a clear failure and permits retry after a rejected request', async () => {
    const createNote = vi.fn<(data: NoteCreate) => Promise<Note>>()
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce(createdNote);
    const openNote = vi.fn();
    const onSavingChange = vi.fn();
    const onError = vi.fn();
    const { save } = createAIReplyNoteHandler({
      createNote,
      openNote,
      onSavingChange,
      onSaved: vi.fn(),
      onError,
    });

    await save(2, '问题', '回答', source);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(openNote).not.toHaveBeenCalled();
    expect(onSavingChange.mock.calls).toEqual([[2], [null]]);

    await save(2, '问题', '回答', source);
    expect(createNote).toHaveBeenCalledTimes(2);
    expect(openNote).toHaveBeenCalledWith(createdNote);
  });

  it('does not create a note for an empty reply', async () => {
    const createNote = vi.fn();
    const { save } = createAIReplyNoteHandler({
      createNote,
      openNote: vi.fn(),
      onSavingChange: vi.fn(),
      onSaved: vi.fn(),
      onError: vi.fn(),
    });

    await save(2, '问题', '   ', source);

    expect(createNote).not.toHaveBeenCalled();
  });
});

describe('AISidebar ordinary reply action', () => {
  it('offers the action for a normal text reply', () => {
    mocks.messages = [
      { role: 'user', content: '如何优化笔记？' },
      { role: 'assistant', content: '先梳理结构。' },
    ];

    expect(saveButton(renderSidebar())).not.toContain('disabled=""');
  });

  it('disables the action for an empty reply', () => {
    mocks.messages = [{ role: 'assistant', content: '   ' }];

    expect(saveButton(renderSidebar())).toContain('disabled=""');
    expect(saveButton(renderSidebar())).toContain('回复为空，无法保存');
  });

  it('does not add an adoption action to tool-writing or confirmation replies', () => {
    mocks.messages = [
      { role: 'assistant', content: '工具回复', toolCalls: [{ name: 'create_note', status: 'success' }] },
      {
        role: 'assistant',
        content: '等待确认',
        notePendingChange: {
          noteId: 'source-note',
          noteTitle: '原始笔记',
          noteType: 'markdown',
          changeType: 'append',
          proposedContent: {},
          previewText: '待写入内容',
        },
      },
    ];

    const html = renderSidebar();
    expect(saveButton(html)).toBeUndefined();
    expect(html).toContain('应用到笔记');
  });
});
