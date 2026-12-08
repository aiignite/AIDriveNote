import type { Note, NoteUpdate } from '../../services/note';
import { isNetworkError } from '../../services/client';
import type { OutboxPayload } from '../../services/offline/offlineDb';

export type NoteSaveStatus = 'idle' | 'saving' | 'saved' | 'offline' | 'error';
export type NoteSaveField = 'title' | 'description' | 'content';
export type NoteSaveSource = 'auto' | 'manual';

export interface NoteSaveValues {
  title: string;
  description: string;
  content: unknown;
}

export interface NoteSaveSnapshot {
  noteId: string;
  status: NoteSaveStatus;
  pending: OutboxPayload;
  values: NoteSaveValues;
}

interface SaveSession extends Omit<NoteSaveSnapshot, 'noteId'> {
  id: string;
  revisions: Record<NoteSaveField, number>;
  timers: Partial<Record<NoteSaveField, ReturnType<typeof setTimeout>>>;
  active: number;
  queued: number;
  offline: boolean;
  offlineFields: OutboxPayload;
  failed: OutboxPayload | null;
  unlockToken: string | null;
  tail: Promise<void>;
}

interface SaveControllerOptions {
  update: (id: string, data: NoteUpdate, unlockToken: string | null) => Promise<Note>;
  persistOffline: (id: string, payload: OutboxPayload) => Promise<boolean>;
  onSaved: (id: string, note: Note, fields: OutboxPayload, source: NoteSaveSource) => void;
  onOffline: (id: string) => void;
  onError: (id: string) => void;
}

const SAVE_FIELDS: NoteSaveField[] = ['title', 'description', 'content'];

function statusOf(session: SaveSession): NoteSaveStatus {
  if (session.failed) return 'error';
  if (session.active > 0 || session.queued > 0) return 'saving';
  if (Object.keys(session.pending).length > 0) return 'idle';
  if (session.offline) return 'offline';
  return 'saved';
}

/**
 * 编辑器专属保存状态机。每篇笔记独立排队，切笔记只刷新旧笔记的待存项，
 * 旧请求仍可完成，但不会再修改当前笔记的界面或触发父组件更新。
 */
export class NoteSaveController {
  private sessions = new Map<string, SaveSession>();
  private currentId: string;
  private listeners = new Set<() => void>();
  private snapshot: NoteSaveSnapshot;
  private options: SaveControllerOptions;

  constructor(id: string, values: NoteSaveValues, options: SaveControllerOptions) {
    this.currentId = id;
    this.options = options;
    this.sessions.set(id, this.createSession(id, values));
    this.snapshot = this.makeSnapshot(this.sessions.get(id)!);
  }

  private createSession(id: string, values: NoteSaveValues): SaveSession {
    return {
      id,
      values: { ...values },
      pending: {},
      revisions: { title: 0, description: 0, content: 0 },
      timers: {},
      active: 0,
      queued: 0,
      offline: false,
      offlineFields: {},
      failed: null,
      unlockToken: null,
      tail: Promise.resolve(),
      status: 'saved',
    };
  }

  private makeSnapshot(session: SaveSession): NoteSaveSnapshot {
    return {
      noteId: session.id,
      status: statusOf(session),
      pending: { ...session.pending },
      values: { ...session.values },
    };
  }

  private publish(session: SaveSession): void {
    session.status = statusOf(session);
    if (session.id === this.currentId) this.snapshot = this.makeSnapshot(session);
    for (const listener of this.listeners) listener();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): NoteSaveSnapshot => this.snapshot;

  getCurrentId = (): string => this.currentId;

  hasPending = (id = this.currentId, field?: NoteSaveField): boolean => {
    const session = this.sessions.get(id);
    if (!session) return false;
    if (field) {
      return field in session.pending
        || Boolean(session.failed && field in session.failed)
        || field in session.offlineFields;
    }
    return Object.keys(session.pending).length > 0
      || Boolean(session.failed)
      || Object.keys(session.offlineFields).length > 0;
  };

  selectNote(id: string, values: NoteSaveValues, unlockToken: string | null = null): NoteSaveSnapshot {
    if (id !== this.currentId) this.flush(this.currentId, unlockToken);
    this.currentId = id;
    let session = this.sessions.get(id);
    if (!session) {
      session = this.createSession(id, values);
      this.sessions.set(id, session);
    }
    this.snapshot = this.makeSnapshot(session);
    for (const listener of this.listeners) listener();
    return this.snapshot;
  }

  edit(field: NoteSaveField, value: NoteSaveValues[NoteSaveField], delay: number, unlockToken: string | null = null): void {
    const session = this.sessions.get(this.currentId)!;
    session.unlockToken = unlockToken;
    if (field === 'title') session.values.title = value as string;
    else if (field === 'description') session.values.description = value as string;
    else session.values.content = value;
    session.pending[field] = value as never;
    session.revisions[field] += 1;
    if (session.timers[field]) clearTimeout(session.timers[field]);
    // 空标题保持“未保存”，不发送注定被服务端拒绝的请求。
    if (field === 'title' && !String(value).trim()) {
      delete session.timers[field];
      this.publish(session);
      return;
    }
    session.timers[field] = setTimeout(() => {
      delete session.timers[field];
      this.saveFields(session.id, { [field]: value } as OutboxPayload, unlockToken, 'auto');
    }, delay);
    this.publish(session);
  }

  setRemoteValue(field: NoteSaveField, value: NoteSaveValues[NoteSaveField]): void {
    const session = this.sessions.get(this.currentId);
    if (!session || this.hasPending(session.id, field)) return;
    if (field === 'title') session.values.title = value as string;
    else if (field === 'description') session.values.description = value as string;
    else session.values.content = value;
    this.publish(session);
  }

  acknowledgeOffline(id: string, syncedPayload: OutboxPayload): void {
    const session = this.sessions.get(id);
    if (!session) return;
    let changed = false;
    for (const field of SAVE_FIELDS) {
      if (!(field in syncedPayload) || !(field in session.offlineFields)) continue;
      if (JSON.stringify(session.offlineFields[field]) !== JSON.stringify(syncedPayload[field])) continue;
      delete session.offlineFields[field];
      changed = true;
    }
    if (Object.keys(session.offlineFields).length === 0 && session.offline) {
      session.offline = false;
      changed = true;
    }
    if (changed) this.publish(session);
  }

  flush(id = this.currentId, unlockToken: string | null = null): Promise<void> {
    const session = this.sessions.get(id);
    if (!session) return Promise.resolve();
    for (const field of SAVE_FIELDS) {
      if (session.timers[field]) clearTimeout(session.timers[field]);
      delete session.timers[field];
    }
    const payload = { ...session.pending };
    if (Object.keys(payload).length === 0) return session.tail;
    if (unlockToken !== null) session.unlockToken = unlockToken;
    void this.saveFields(id, payload, session.unlockToken, 'auto');
    return session.tail;
  }

  retry(unlockToken: string | null): Promise<void> {
    return this.flush(this.currentId, unlockToken);
  }

  saveManual(
    includeContent: boolean,
    includeTitle: boolean,
    unlockToken: string | null,
  ): Promise<boolean> {
    const session = this.sessions.get(this.currentId)!;
    if (unlockToken !== null) session.unlockToken = unlockToken;
    const payload: OutboxPayload = {};
    if (includeContent && session.values.content !== null) {
      payload.content = session.values.content as Record<string, unknown>;
    }
    if (includeTitle && session.values.title.trim()) payload.title = session.values.title;
    payload.description = session.values.description;
    for (const field of SAVE_FIELDS) {
      if (!(field in payload)) continue;
      if (session.timers[field]) clearTimeout(session.timers[field]);
      delete session.timers[field];
      session.revisions[field] += 1;
      session.pending[field] = payload[field] as never;
    }
    return this.saveFields(session.id, payload, unlockToken, 'manual');
  }

  saveContentNow(content: unknown, unlockToken: string | null): Promise<boolean> {
    const session = this.sessions.get(this.currentId)!;
    if (unlockToken !== null) session.unlockToken = unlockToken;
    session.values.content = content;
    session.pending.content = content as Record<string, unknown>;
    session.revisions.content += 1;
    if (session.timers.content) clearTimeout(session.timers.content);
    delete session.timers.content;
    return this.saveFields(session.id, { content: content as Record<string, unknown> }, unlockToken, 'auto');
  }

  private currentFields(
    session: SaveSession,
    payload: OutboxPayload,
    revisions: Record<NoteSaveField, number>,
  ): OutboxPayload {
    const current: OutboxPayload = {};
    for (const field of SAVE_FIELDS) {
      if (field in payload && revisions[field] === session.revisions[field]) {
        current[field] = payload[field] as never;
      }
    }
    return current;
  }

  private saveFields(
    id: string,
    payload: OutboxPayload,
    unlockToken: string | null,
    source: NoteSaveSource,
  ): Promise<boolean> {
    const session = this.sessions.get(id)!;
    const revisions = { ...session.revisions };
    session.queued += 1;
    this.publish(session);
    const task = session.tail.then(async () => {
      session.queued -= 1;
      session.active += 1;
      for (const field of SAVE_FIELDS) {
        if (field in payload && session.failed) delete session.failed[field];
      }
      if (session.failed && Object.keys(session.failed).length === 0) session.failed = null;
      this.publish(session);
      try {
        const updated = await this.options.update(id, payload, unlockToken);
        const saved = this.currentFields(session, payload, revisions);
        for (const field of SAVE_FIELDS) {
          if (!(field in saved)) continue;
          delete session.pending[field];
          if (session.failed) delete session.failed[field];
        }
        if (session.failed && Object.keys(session.failed).length === 0) session.failed = null;
        if (id === this.currentId && Object.keys(saved).length > 0) {
          this.options.onSaved(id, updated, saved, source);
        }
        return true;
      } catch (error) {
        const failed = this.currentFields(session, payload, revisions);
        let queuedOffline = false;
        if (Object.keys(failed).length > 0 && isNetworkError(error)) {
          try {
            queuedOffline = await this.options.persistOffline(id, failed);
          } catch {
            queuedOffline = false;
          }
        }
        if (queuedOffline) {
          session.offline = true;
          session.offlineFields = { ...session.offlineFields, ...failed };
          for (const field of SAVE_FIELDS) {
            if (!(field in failed)) continue;
            delete session.pending[field];
            if (session.failed) delete session.failed[field];
          }
          if (session.failed && Object.keys(session.failed).length === 0) session.failed = null;
          if (id === this.currentId) this.options.onOffline(id);
        } else if (Object.keys(failed).length > 0) {
          session.failed = { ...(session.failed ?? {}), ...failed };
          if (id === this.currentId) this.options.onError(id);
        }
        return false;
      } finally {
        session.active -= 1;
        this.publish(session);
      }
    });
    session.tail = task.then(() => undefined);
    return task;
  }

  dispose(): void {
    for (const session of this.sessions.values()) void this.flush(session.id);
    this.listeners.clear();
  }
}
