import { api, buildQuery, isNetworkError } from '../client';
import type { Note } from './note';
import {
  enqueueCapture,
  listCaptures,
  removeCapture,
  updateCapture,
  type CaptureOutboxItem,
} from '../offline/offlineDb';

export type CaptureStatus = 'inbox' | 'suggested' | 'filed' | 'dismissed';

/** 附件以内联数据保存，离线队列与 JSON 捕获契约都能保留原文件。 */
export interface CaptureAttachment {
  name: string;
  mimeType: string;
  dataUrl: string;
}

export interface CaptureCreate {
  rawText?: string;
  url?: string;
  source: string;
  attachments?: CaptureAttachment[];
  dailyDate?: string;
}

export interface Capture {
  id: string;
  rawText?: string;
  url?: string;
  source: string;
  attachments?: CaptureAttachment[];
  dailyDate?: string;
  status: CaptureStatus;
  targetNoteId?: string | null;
  aiSuggestion?: unknown;
  createdAt?: string;
}

export interface DailyTask {
  id: string;
  noteId?: string;
  blockId?: string | null;
  text: string;
  done: boolean;
  dueAt?: string | null;
}

export interface CaptureFileRequest {
  targetNoteId?: string;
  createNote?: boolean;
}

export const CAPTURES_UPDATED_EVENT = 'aidrivenote:captures-updated';
const CAPTURE_LOCK = 'aidrivenote-capture-outbox';
let flushInFlight: { userId: string; task: Promise<CaptureFlushResult> } | null = null;

function notifyUpdated(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(CAPTURES_UPDATED_EVENT));
}

function localId(): string {
  const value = typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return `local-capture-${value}`;
}

export const captureApi = {
  create: (data: CaptureCreate) => api.post<Capture>('/captures', data),
  list: (status?: CaptureStatus | 'all') =>
    api.get<Capture[] | { items: Capture[]; total?: number }>(`/captures${buildQuery({ status: status === 'all' ? undefined : status })}`),
  process: (id: string) => api.post<Capture>(`/captures/${encodeURIComponent(id)}/process`, {}),
  file: (id: string, data: CaptureFileRequest) =>
    api.post<Capture | { capture?: Capture } | undefined>(`/captures/${encodeURIComponent(id)}/file`, data),
  dismiss: (id: string) => api.post<Capture | undefined>(`/captures/${encodeURIComponent(id)}/dismiss`, {}),
};

export type DailyPeriod = 'daily' | 'weekly' | 'monthly';

export interface DailyNote {
  id: string;
  date: string;
  period: DailyPeriod;
  noteId: string;
  templateId?: string | null;
  note: Note;
}

export const dailyApi = {
  /** POST 是幂等创建/获取；兼容 DailyNoteOut(note) 与直接 Note 响应。 */
  ensure: async (
    date: string,
    options: { period?: DailyPeriod; templateId?: string } = {},
  ): Promise<Note> => {
    const query = buildQuery({ period: options.period, template_id: options.templateId });
    const result = await api.post<Note | { note: Note; noteId: string }>(
      `/daily/${encodeURIComponent(date)}${query}`,
      {},
    );
    return 'note' in result ? result.note : result;
  },
  get: async (
    date: string,
    options: { period?: DailyPeriod; templateId?: string } = {},
  ): Promise<DailyNote> => {
    const query = buildQuery({ period: options.period, template_id: options.templateId });
    return api.post<DailyNote>(`/daily/${encodeURIComponent(date)}${query}`, {});
  },
  tasks: async (date: string): Promise<DailyTask[]> => {
    const result = await api.get<DailyTask[] | { items: DailyTask[] }>(`/daily/${encodeURIComponent(date)}/tasks`);
    return Array.isArray(result) ? result : result.items;
  },
  toggleTask: (id: string, done: boolean) =>
    api.post<DailyTask | undefined>(`/tasks/${encodeURIComponent(id)}/toggle`, { done }),
};

/** 在线直接提交；网络失败先持久化到独立 outbox，再通知调用方成功。 */
export async function submitCapture(data: CaptureCreate, userId: string): Promise<Capture | CaptureOutboxItem> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    const queued = await queueCapture(data, userId);
    notifyUpdated();
    return queued;
  }
  return withCaptureLock(async () => {
    // 恢复联网后的历史队列必须先清空；新捕获不能越过旧队首直接 POST。
    const pending = (await listCaptures()).filter(item => item.userId === userId);
    if (pending.length === 0) {
      try {
        const capture = await captureApi.create(data);
        notifyUpdated();
        return capture;
      } catch (error) {
        if (!isNetworkError(error)) throw error;
        const queued = await queueCapture(data, userId);
        notifyUpdated();
        return queued;
      }
    }
    const queued = await queueCapture(data, userId);
    notifyUpdated();
    const result = await flushLocked(userId);
    return result.synced.find(item => item.opId === queued.opId)?.capture ?? queued;
  });
}

export async function queueCapture(data: CaptureCreate, userId: string): Promise<CaptureOutboxItem> {
  const opId = localId();
  const createdAt = Date.now();
  const id = await enqueueCapture({ opId, userId, payload: data, createdAt, attempts: 0 });
  return { id, opId, userId, payload: data, createdAt, attempts: 0 };
}

export function normalizeCaptureList(result: Capture[] | { items: Capture[] }): Capture[] {
  return Array.isArray(result) ? result : result.items;
}

export interface CaptureFlushResult {
  uploaded: number;
  failed: number;
  message?: string;
  synced: { opId: string; capture: Capture }[];
}

async function withCaptureLock<T>(run: () => Promise<T>): Promise<T> {
  if (typeof navigator !== 'undefined' && navigator.locks) {
    return await navigator.locks.request(CAPTURE_LOCK, async () => run());
  }
  return await run();
}

async function flushLocked(userId: string): Promise<CaptureFlushResult> {
  const result: CaptureFlushResult = { uploaded: 0, failed: 0, synced: [] };
  const pending = (await listCaptures()).filter(item => item.userId === userId);
  for (const item of pending) {
    if (item.id === undefined) {
      result.failed += 1;
      result.message = '离线捕获记录无效，数据仍保留在原队列中';
      break;
    }
    try {
      const capture = await captureApi.create(item.payload);
      await removeCapture(item.id);
      result.uploaded += 1;
      result.synced.push({ opId: item.opId, capture });
      notifyUpdated();
    } catch (error) {
      const message = error instanceof Error ? error.message : '同步失败';
      await updateCapture({ ...item, attempts: item.attempts + 1, lastError: message });
      notifyUpdated();
      result.failed += 1;
      result.message = isNetworkError(error)
        ? '网络不可用，捕获仍安全保留在离线队列中'
        : `${message}；捕获仍保留在离线队列中`;
      // 队首失败即停止，后续捕获不得越过它，避免服务端顺序颠倒。
      break;
    }
  }
  return result;
}

/** 同一标签页 Promise 去重，Web Locks 同时阻止多标签页重复 POST 或乱序。 */
export function flushCaptureOutbox(userId: string): Promise<CaptureFlushResult> {
  if (flushInFlight?.userId === userId) return flushInFlight.task;
  const run = () => flushLocked(userId);
  const task = withCaptureLock(run);
  const entry = { userId, task };
  flushInFlight = entry;
  void task.finally(() => {
    if (flushInFlight === entry) flushInFlight = null;
  }).catch(() => { /* 调用方处理原始 task 的失败 */ });
  return task;
}

/** 监听恢复联网并尝试历史队列；业务失败只提示，绝不删除捕获。 */
export function startCaptureOutboxSync(userId: string): () => void {
  const sync = () => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    void flushCaptureOutbox(userId).then(result => {
      if (result.message) window.dispatchEvent(new CustomEvent('aidrivenote:capture-sync-error', { detail: result.message }));
    }).catch(() => { /* 队列保留，下次 online 或刷新继续 */ });
  };
  window.addEventListener('online', sync);
  sync();
  return () => window.removeEventListener('online', sync);
}
