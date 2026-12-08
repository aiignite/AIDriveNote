import * as Y from 'yjs';
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { messageYjsSyncStep2, readSyncMessage, writeSyncStep1, writeUpdate } from 'y-protocols/sync';
import { createDecoder, readVarUint, readVarUint8Array } from 'lib0/decoding';
import { createEncoder, length, toUint8Array, writeVarUint, writeVarUint8Array } from 'lib0/encoding';
import { IndexeddbPersistence } from 'y-indexeddb';

import { API_BASE, getToken } from '../client';

export type CollaborationStatus = 'connecting' | 'online' | 'offline' | 'disconnected';
export type CollaborationContent = Record<string, unknown>;
export type CollabToken = string | (() => string | null) | null;

export interface CollaborationCloseEvent {
  code: number;
  reason: string;
  wasClean: boolean;
}

export interface YjsProviderOptions {
  noteId: string;
  readOnly?: boolean;
  token?: CollabToken;
  /** Explicit URL is useful for tests and gateway deployments. */
  websocketUrl?: string;
  /** Dependency seam for native/browser-compatible WebSocket implementations. */
  websocketFactory?: typeof WebSocket;
  /** Set false in tests or environments where IndexedDB must not be used. */
  offline?: boolean;
  reconnect?: boolean;
  /** Namespace IndexedDB so two accounts in one browser cannot read each other's Yjs data. */
  storageUserId?: string | null;
  user?: { id?: string; name: string; color: string };
  /** Used only when the local/server document has no state yet. */
  initialContent?: CollaborationContent | null;
  /** Read the latest REST snapshot at seed time (it may still be loading). */
  getInitialContent?: () => CollaborationContent | null | undefined;
  onStatus?: (status: CollaborationStatus) => void;
  onError?: (error: Error) => void;
  onUpdate?: (content: CollaborationContent) => void;
  onReady?: () => void;
  onFirstSync?: () => void;
  onClose?: (event: CollaborationCloseEvent) => void;
}

const CONTENT_KEY = 'content';
const MESSAGE_SYNC = 0;
const MESSAGE_AWARENESS = 1;

/** Resolve relative API bases against the current origin without losing a base path. */
export function buildCollaborationUrl(
  noteId: string,
  apiBase: string = API_BASE,
  origin: string = typeof window === 'undefined' ? 'http://localhost' : window.location.origin,
): string {
  const base = /^https?:\/\//i.test(apiBase)
    ? apiBase
    : `${origin}${apiBase.startsWith('/') ? apiBase : `/${apiBase}`}`;
  const url = new URL(`${base.replace(/\/+$/, '')}/notes/${encodeURIComponent(noteId)}/collab`);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.toString();
}

export function collaborationStorageName(noteId: string, userId?: string | null): string {
  return `aidrivenote:yjs:${encodeURIComponent(userId || 'anonymous')}:${encodeURIComponent(noteId)}`;
}

function toShared(value: unknown): unknown {
  if (Array.isArray(value)) return new Y.Array<unknown>();
  if (value !== null && typeof value === 'object') return new Y.Map<unknown>();
  return value;
}

function populate(target: Y.Array<unknown> | Y.Map<unknown>, value: unknown): void {
  if (Array.isArray(value) && target instanceof Y.Array) {
    value.forEach((child, index) => {
      target.insert(index, [toShared(child)]);
      if (child !== null && typeof child === 'object') populate(target.get(index) as Y.Array<unknown> | Y.Map<unknown>, child);
    });
  } else if (value !== null && typeof value === 'object' && !Array.isArray(value) && target instanceof Y.Map) {
    for (const [key, child] of Object.entries(value)) {
      target.set(key, toShared(child));
      if (child !== null && typeof child === 'object') populate(target.get(key) as Y.Array<unknown> | Y.Map<unknown>, child);
    }
  }
}

/** Replace a JSON value inside the existing Yjs tree, preserving compatible shared types. */
function replaceValue(target: unknown, value: unknown): unknown {
  if (Array.isArray(value) && target instanceof Y.Array) {
    const common = Math.min(target.length, value.length);
    for (let index = 0; index < common; index += 1) {
      const current = target.get(index);
      const child = value[index];
      if ((child !== null && typeof child === 'object') !== (current instanceof Y.Array || current instanceof Y.Map)) {
        target.delete(index, 1);
        target.insert(index, [toShared(child)]);
        if (child !== null && typeof child === 'object') populate(target.get(index) as Y.Array<unknown> | Y.Map<unknown>, child);
      } else if (child !== null && typeof child === 'object') {
        replaceValue(current, child);
      } else if (!Object.is(current, child)) {
        target.delete(index, 1);
        target.insert(index, [child]);
      }
    }
    if (target.length > common) target.delete(common, target.length - common);
    value.slice(common).forEach((child, offset) => {
      const index = common + offset;
      target.insert(index, [toShared(child)]);
      if (child !== null && typeof child === 'object') populate(target.get(index) as Y.Array<unknown> | Y.Map<unknown>, child);
    });
    return target;
  }
  if (value !== null && typeof value === 'object' && !Array.isArray(value) && target instanceof Y.Map) {
    for (const key of Array.from(target.keys())) {
      if (!Object.prototype.hasOwnProperty.call(value, key)) target.delete(key);
    }
    for (const [key, child] of Object.entries(value)) {
      const current = target.get(key);
      const childIsContainer = child !== null && typeof child === 'object';
      const currentIsContainer = current instanceof Y.Array || current instanceof Y.Map;
      const sameContainerType = Array.isArray(child)
        ? current instanceof Y.Array
        : childIsContainer && current instanceof Y.Map;
      if (!currentIsContainer || !sameContainerType) {
        target.set(key, toShared(child));
        if (childIsContainer) populate(target.get(key) as Y.Array<unknown> | Y.Map<unknown>, child);
      } else if (childIsContainer) {
        replaceValue(current, child);
      } else if (!Object.is(current, child)) {
        target.set(key, child);
      }
    }
    return target;
  }
  return toShared(value);
}

function contentMap(doc: Y.Doc): Y.Map<unknown> {
  return doc.getMap<unknown>(CONTENT_KEY);
}

function normalizeContent(content: CollaborationContent | null | undefined): CollaborationContent {
  return content && typeof content === 'object' && !Array.isArray(content) ? content : {};
}

function asBytes(data: ArrayBuffer | Uint8Array | string): Uint8Array {
  if (typeof data === 'string') return new TextEncoder().encode(data);
  return data instanceof Uint8Array ? data : new Uint8Array(data);
}

/**
 * Browser Yjs provider with IndexedDB persistence and a raw y-protocols socket.
 * Read-only providers accept awareness only; document sync is never applied or sent.
 */
export class YjsProvider {
  readonly doc: Y.Doc;
  readonly awareness: Awareness;
  readonly readOnly: boolean;
  readonly ready: Promise<void>;

  private readonly options: YjsProviderOptions;
  private socket: WebSocket | null = null;
  private persistence: IndexeddbPersistence | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private intentionalClose = false;
  private destroyed = false;
  private connecting: Promise<void> | null = null;
  private receivedRemoteSync = false;
  private contentSignature = '{}';
  private readonly observers = new Set<(content: CollaborationContent) => void>();
  private resolveReady!: () => void;

  constructor(options: YjsProviderOptions) {
    this.options = options;
    this.readOnly = options.readOnly === true;
    this.doc = new Y.Doc();
    this.awareness = new Awareness(this.doc);
    this.awareness.setLocalStateField('user', options.user ?? { name: '', color: '#999999' });
    this.doc.on('update', this.handleDocumentUpdate);
    this.ready = new Promise(resolve => { this.resolveReady = resolve; });
  }

  get connected(): boolean {
    return !this.destroyed && this.socket?.readyState === WebSocket.OPEN;
  }

  /** True once IndexedDB has merged (or been skipped), before the socket is opened. */
  get isReady(): boolean {
    return this.doc.store.clients.size > 0 || this.persistence !== null || this.destroyed;
  }

  hasDocumentState(): boolean {
    return this.doc.share.size > 0;
  }

  async connect(): Promise<void> {
    if (this.destroyed) return;
    if (this.connecting) return this.connecting;
    if (this.socket) return;
    this.intentionalClose = false;
    this.connecting = this.startConnection();
    try {
      await this.connecting;
    } finally {
      this.connecting = null;
    }
  }

  private async startConnection(): Promise<void> {
    this.options.onStatus?.('connecting');
    if (this.options.offline !== false && !this.persistence) {
      try {
        this.persistence = new IndexeddbPersistence(
          collaborationStorageName(this.options.noteId, this.options.storageUserId),
          this.doc,
        );
        await this.persistence.whenSynced;
      } catch (error) {
        this.persistence?.destroy();
        this.persistence = null;
        this.options.onError?.(error instanceof Error ? error : new Error(String(error)));
      }
    }
    if (this.destroyed) return;

    // View connections intentionally receive no document bytes. Their local Yjs
    // document is a persisted snapshot, seeded from REST only when no local state exists.
    if (this.readOnly) this.seedSnapshot(this.options.getInitialContent?.() ?? this.options.initialContent);
    else if (typeof navigator !== 'undefined' && navigator.onLine === false) this.seedSnapshot(this.options.getInitialContent?.() ?? this.options.initialContent);

    this.resolveReady();
    this.options.onReady?.();
    if (this.destroyed) return;
    this.openSocket();
  }

  private openSocket(): void {
    if (this.destroyed || this.socket) return;
    try {
      const token = typeof this.options.token === 'function'
        ? this.options.token()
        : this.options.token === undefined ? getToken() : this.options.token;
      const protocols = token ? [`bearer.${token}`] : undefined;
      const Factory = this.options.websocketFactory ?? WebSocket;
      const url = this.options.websocketUrl ?? buildCollaborationUrl(this.options.noteId);
      const socket = protocols ? new Factory(url, protocols) : new Factory(url);
      this.socket = socket;
      socket.binaryType = 'arraybuffer';
      socket.onopen = () => {
        if (this.destroyed || this.socket !== socket) return;
        this.reconnectAttempt = 0;
        this.options.onStatus?.('online');
        this.send(encodeAwarenessFrame(encodeAwarenessUpdate(this.awareness, [this.doc.clientID])));
        if (!this.readOnly) this.send(encodeSyncStep1(this.doc));
      };
      socket.onmessage = (event: MessageEvent) => {
        if (!this.destroyed && this.socket === socket) this.receive(asBytes(event.data));
      };
      socket.onerror = () => {
        if (!this.destroyed && this.socket === socket) this.options.onError?.(new Error('Yjs WebSocket error'));
      };
      socket.onclose = event => {
        if (this.socket === socket) this.handleSocketClose(event);
      };
    } catch (error) {
      this.options.onError?.(error instanceof Error ? error : new Error(String(error)));
      this.handleSocketClose({ code: 1006, reason: '', wasClean: false });
    }
  }

  disconnect(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.intentionalClose = true;
    if (this.reconnectTimer !== null) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.onclose = null;
      socket.close(1000, 'Provider disconnected');
    }
    this.resolveReady();
    this.persistence?.destroy();
    this.persistence = null;
    this.awareness.destroy();
    this.doc.off('update', this.handleDocumentUpdate);
    this.observers.clear();
    this.doc.destroy();
    this.options.onStatus?.('disconnected');
  }

  /** Restore a revision as a normal CRDT transaction; never replace the Y.Doc. */
  applyRevision(content: CollaborationContent | null | undefined, origin?: unknown): void {
    if (this.destroyed || this.readOnly) return;
    const normalized = normalizeContent(content);
    this.doc.transact(() => replaceValue(contentMap(this.doc), normalized), origin);
  }

  /** Seed a read-only/offline snapshot without ever overwriting persisted or synced state. */
  seedSnapshot(content: CollaborationContent | null | undefined): void {
    if (this.destroyed || this.hasDocumentState()) return;
    const normalized = normalizeContent(content);
    if (Object.keys(normalized).length === 0) return;
    this.doc.transact(() => replaceValue(contentMap(this.doc), normalized), this);
  }

  /** Execute bridge work in the same Yjs transaction, optionally suppressing an echo. */
  transact(transaction: () => void, origin?: unknown): void {
    if (this.destroyed) return;
    this.doc.transact(transaction, origin);
  }

  /** Apply a bridge-generated update; remote origins are not echoed to the socket. */
  applyUpdate(update: Uint8Array, origin?: unknown): void {
    if (this.destroyed) return;
    Y.applyUpdate(this.doc, update, origin);
  }

  isRemoteOrigin(origin: unknown): boolean {
    return origin === this;
  }

  derivedContent(): CollaborationContent {
    const content = this.doc.get(CONTENT_KEY);
    return content instanceof Y.Map ? content.toJSON() as CollaborationContent : {};
  }

  private readonly handleDocumentUpdate = (update: Uint8Array, origin: unknown) => {
    const content = this.derivedContent();
    const signature = JSON.stringify(content);
    if (signature !== this.contentSignature) {
      this.contentSignature = signature;
      for (const observer of Array.from(this.observers)) observer(content);
      this.options.onUpdate?.(content);
    }
    if (this.readOnly || origin === this || this.socket?.readyState !== WebSocket.OPEN) return;
    this.send(encodeSyncUpdate(update));
  };

  private receive(data: Uint8Array): void {
    try {
      const decoder = createDecoder(data);
      const messageType = readVarUint(decoder);
      if (messageType === MESSAGE_AWARENESS) {
        applyAwarenessUpdate(this.awareness, readVarUint8Array(decoder), this);
        return;
      }
      // View users are awareness-only. Dropping the entire sync message is
      // essential: applying only step 2 while ignoring step 1 still leaks state.
      if (this.readOnly || messageType !== MESSAGE_SYNC) return;
      const probe = createDecoder(data);
      readVarUint(probe);
      const syncStep = readVarUint(probe);
      const encoder = createEncoder();
      writeVarUint(encoder, MESSAGE_SYNC);
      readSyncMessage(decoder, encoder, this.doc, this, error => {
        throw error;
      });
      if (length(encoder) > 1) this.send(toUint8Array(encoder));
      if (syncStep === messageYjsSyncStep2 && !this.receivedRemoteSync) {
        this.receivedRemoteSync = true;
        // A newly-created collaborative note has no canonical map yet. Only in
        // that case may the REST snapshot seed it; an existing server doc always wins.
        this.seedSnapshot(this.options.getInitialContent?.() ?? this.options.initialContent);
        this.options.onFirstSync?.();
      }
    } catch (error) {
      this.options.onError?.(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private send(message: Uint8Array): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(message);
  }

  private handleSocketClose(event: CollaborationCloseEvent): void {
    this.socket = null;
    if (this.intentionalClose || this.destroyed) return;
    this.options.onClose?.({ ...event });

    const permissionOrPolicyClose = event.reason === 'Write permission revoked'
      || event.reason === 'Collaboration disabled'
      || event.code === 1008;
    if (permissionOrPolicyClose) {
      this.intentionalClose = true;
      this.options.onStatus?.('disconnected');
      return;
    }

    // If the network disappeared before the first sync, the loaded REST snapshot
    // is the only available seed. Persisted state still takes precedence.
    if (!this.readOnly && !this.receivedRemoteSync) this.seedSnapshot(this.options.getInitialContent?.() ?? this.options.initialContent);
    this.options.onStatus?.('offline');
    if (this.options.reconnect === false || this.reconnectAttempt >= 8) return;
    const delay = Math.min(1000 * 2 ** this.reconnectAttempt, 30000);
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect().catch(error => {
        this.options.onError?.(error instanceof Error ? error : new Error(String(error)));
      });
    }, delay);
  }

  /** Subscribe to canonical JSON changes; fragment-only updates do not emit stale JSON. */
  observe(listener: (content: CollaborationContent) => void): () => void {
    const wrapped = (content: CollaborationContent) => listener(content);
    this.observers.add(wrapped);
    return () => { this.observers.delete(wrapped); };
  }
}

function encodeAwarenessFrame(update: Uint8Array): Uint8Array {
  const encoder = createEncoder();
  writeVarUint(encoder, MESSAGE_AWARENESS);
  writeVarUint8Array(encoder, update);
  return toUint8Array(encoder);
}

function encodeSyncStep1(doc: Y.Doc): Uint8Array {
  const encoder = createEncoder();
  writeVarUint(encoder, MESSAGE_SYNC);
  writeSyncStep1(encoder, doc);
  return toUint8Array(encoder);
}

function encodeSyncUpdate(update: Uint8Array): Uint8Array {
  const encoder = createEncoder();
  writeVarUint(encoder, MESSAGE_SYNC);
  writeUpdate(encoder, update);
  return toUint8Array(encoder);
}
