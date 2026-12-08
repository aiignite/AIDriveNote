import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Note } from '../note';

const mocks = vi.hoisted(() => ({
  fetchWithAuth: vi.fn(),
  post: vi.fn(),
}));

vi.mock('../client', () => ({
  fetchWithAuth: mocks.fetchWithAuth,
  api: { post: mocks.post },
}));

import { applyInlineAI, streamInlineAI } from './inlineAI';

const selection = { blockId: 'block-1', text: '原文', from: 2, to: 4 };

function sseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const bytes = chunks.map(chunk => encoder.encode(chunk));
  return new Response(new ReadableStream({
    start(controller) {
      for (const chunk of bytes) controller.enqueue(chunk);
      controller.close();
    },
  }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

beforeEach(() => {
  mocks.fetchWithAuth.mockReset();
  mocks.post.mockReset();
});

describe('streamInlineAI', () => {
  it('sends the snake_case contract and parses split SSE patch/done events', async () => {
    mocks.fetchWithAuth.mockResolvedValue(sseResponse([
      'data: {"type":"patch","patch":{"block_id":"block-1","expected_text":"原文","replacement":"改写","format":"text"}}\r\n\r',
      '\ndata: {"type":"done"}\n\n',
    ]));
    const controller = new AbortController();

    const events = [];
    for await (const event of streamInlineAI({
      noteId: 'note-1',
      selection,
      action: 'polish',
      instruction: '更简洁',
      contextNoteIds: ['ctx-1'],
      targetLanguage: 'zh',
      signal: controller.signal,
      unlockToken: 'unlock',
    })) events.push(event);

    expect(mocks.fetchWithAuth).toHaveBeenCalledWith('/ai/inline', expect.objectContaining({
      method: 'POST',
      signal: controller.signal,
      headers: expect.objectContaining({
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        'X-Note-Unlock': 'unlock',
      }),
    }));
    const body = JSON.parse(mocks.fetchWithAuth.mock.calls[0][1].body);
    expect(body).toEqual({
      note_id: 'note-1',
      block_id: 'block-1',
      action: 'polish',
      text: '原文',
      instruction: '更简洁',
      context_note_ids: ['ctx-1'],
      target_language: 'zh',
    });
    expect(events).toEqual([
      { type: 'patch', patch: { blockId: 'block-1', expectedText: '原文', replacement: '改写', format: 'text' } },
      { type: 'done' },
    ]);
  });

  it('rejects patches with missing contract fields', async () => {
    mocks.fetchWithAuth.mockResolvedValue(sseResponse([
      'data: {"type":"patch","patch":{"block_id":"block-1","expected_text":"原文","replacement":"改写"}}\n\n',
    ]));
    const consume = async () => {
      for await (const event of streamInlineAI({ noteId: 'note-1', selection, action: 'polish' })) void event;
    };
    await expect(consume()).rejects.toThrow('AI 返回了无效的改写内容');
  });

  it('surfaces SSE error messages', async () => {
    mocks.fetchWithAuth.mockResolvedValue(sseResponse(['data: {"type":"error","message":"模型不可用"}\n\n']));
    const consume = async () => {
      for await (const event of streamInlineAI({ noteId: 'note-1', selection, action: 'translate' })) void event;
    };
    await expect(consume()).rejects.toThrow('模型不可用');
  });

  it('surfaces HTTP error detail', async () => {
    mocks.fetchWithAuth.mockResolvedValue(new Response(JSON.stringify({ detail: '没有权限' }), { status: 403 }));
    const consume = async () => {
      for await (const event of streamInlineAI({ noteId: 'note-1', selection, action: 'custom' })) void event;
    };
    await expect(consume()).rejects.toThrow('没有权限');
  });

  it('propagates cancellation from the event stream', async () => {
    const controller = new AbortController();
    mocks.fetchWithAuth.mockResolvedValue(new Response(new ReadableStream({
      start(streamController) {
        controller.signal.addEventListener('abort', () => {
          streamController.error(new DOMException('Aborted', 'AbortError'));
        }, { once: true });
      },
    }), { status: 200 }));

    const pending = (async () => {
      for await (const event of streamInlineAI({
        noteId: 'note-1', selection, action: 'continue', signal: controller.signal,
      })) void event;
    })();
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('applyInlineAI', () => {
  it('posts expected_text and returns the updated note', async () => {
    const note: Note = {
      id: 'note-1',
      noteNo: 'N-1',
      title: '测试笔记',
      noteType: 'rich_text',
      content: { blocks: [] },
      status: 'Active',
      isPinned: false,
      isDeleted: false,
    };
    mocks.post.mockResolvedValue(note);
    const patch = { blockId: 'block-1', expectedText: '原文', replacement: '改写', format: 'text' };

    await expect(applyInlineAI({ noteId: 'note-1', patch, action: 'polish', unlockToken: 'unlock' })).resolves.toBe(note);
    expect(mocks.post).toHaveBeenCalledWith('/ai/inline/apply', {
      note_id: 'note-1',
      block_id: 'block-1',
      expected_text: '原文',
      replacement: '改写',
      format: 'text',
      action: 'polish',
    }, { 'X-Note-Unlock': 'unlock' });
  });
});
