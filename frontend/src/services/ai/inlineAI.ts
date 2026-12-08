import { api, fetchWithAuth } from '../client';
import { keysToCamel } from '../../utils/caseConverter';
import type { Note } from '../note';

export type InlineAIAction = 'polish' | 'translate' | 'summarize' | 'continue' | 'list' | 'table' | 'custom';

export interface AIBlockSelection {
  blockId: string;
  text: string;
  from: number;
  to: number;
}

export interface InlineAIRequest {
  noteId: string;
  selection: AIBlockSelection;
  action: InlineAIAction;
  instruction?: string;
  contextNoteIds?: string[];
  targetLanguage?: string;
  signal?: AbortSignal;
  unlockToken?: string | null;
}

export interface InlineAIPatch {
  blockId: string;
  expectedText: string;
  replacement: string;
  format: string;
}

export type InlineAIEvent =
  | { type: 'patch'; patch: InlineAIPatch }
  | { type: 'done' }
  | { type: 'error'; message: string };

export interface InlineAIApplyRequest {
  noteId: string;
  patch: InlineAIPatch;
  action: InlineAIAction;
  unlockToken?: string | null;
}

async function responseError(response: Response): Promise<Error> {
  const text = await response.text().catch(() => '');
  try {
    const detail = JSON.parse(text)?.detail;
    if (typeof detail === 'string') return new Error(detail);
  } catch {
    // 非 JSON 错误直接展示服务端文本。
  }
  return new Error(text || `AI 请求失败（${response.status}）`);
}

/** 按 SSE 规范累积 data 行，兼容跨网络分片、CRLF 和末尾没有空行的事件。 */
async function* readSSEData(response: Response): AsyncGenerator<string> {
  if (!response.body) throw new Error('AI 服务未返回事件流');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let dataLines: string[] = [];

  const dispatch = (): string | null => {
    if (dataLines.length === 0) return null;
    const data = dataLines.join('\n');
    dataLines = [];
    return data;
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline: number;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        let line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (line.endsWith('\r')) line = line.slice(0, -1);
        if (line === '') {
          const data = dispatch();
          if (data !== null) yield data;
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).replace(/^ /, ''));
        }
      }
    }
    buffer += decoder.decode();
    if (buffer.endsWith('\r')) buffer = buffer.slice(0, -1);
    if (buffer.startsWith('data:')) dataLines.push(buffer.slice(5).replace(/^ /, ''));
    const data = dispatch();
    if (data !== null) yield data;
  } finally {
    try {
      await reader.cancel();
    } catch {
      // 请求取消或流自然结束后 reader 可能已关闭。
    }
    reader.releaseLock();
  }
}

/** 请求块级 AI patch；调用方可在切笔记、编辑原文或放弃时 abort。 */
export async function* streamInlineAI(params: InlineAIRequest): AsyncGenerator<InlineAIEvent> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
  };
  if (params.unlockToken) headers['X-Note-Unlock'] = params.unlockToken;

  const response = await fetchWithAuth('/ai/inline', {
    method: 'POST',
    headers,
    signal: params.signal,
    body: JSON.stringify({
      note_id: params.noteId,
      block_id: params.selection.blockId,
      action: params.action,
      text: params.selection.text,
      instruction: params.instruction,
      context_note_ids: params.contextNoteIds,
      target_language: params.targetLanguage,
    }),
  });
  if (!response.ok) throw await responseError(response);

  for await (const data of readSSEData(response)) {
    if (data === '[DONE]') {
      yield { type: 'done' };
      return;
    }
    let event: InlineAIEvent;
    try {
      event = keysToCamel<InlineAIEvent>(JSON.parse(data));
    } catch {
      throw new Error('AI 返回了无法解析的事件');
    }
    if (event.type === 'patch') {
      if (!event.patch
        || typeof event.patch.blockId !== 'string'
        || typeof event.patch.expectedText !== 'string'
        || typeof event.patch.replacement !== 'string'
        || typeof event.patch.format !== 'string') {
        throw new Error('AI 返回了无效的改写内容');
      }
      yield event;
    } else if (event.type === 'error') {
      throw new Error(event.message || 'AI 生成失败');
    } else if (event.type === 'done') {
      yield event;
      return;
    }
  }
}

/** 接受预览时应用服务端 patch；返回的 Note 是已落库的权威正文。 */
export function applyInlineAI(params: InlineAIApplyRequest): Promise<Note> {
  return api.post<Note>('/ai/inline/apply', {
    note_id: params.noteId,
    block_id: params.patch.blockId,
    expected_text: params.patch.expectedText,
    replacement: params.patch.replacement,
    format: params.patch.format,
    action: params.action,
  }, params.unlockToken ? { 'X-Note-Unlock': params.unlockToken } : undefined);
}
