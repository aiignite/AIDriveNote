import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { getToken } from '../services/client';
import {
  collaborationApi,
  readCachedCollaborationState,
  resolveCollaborationPermission,
  writeCachedCollaborationState,
  type CollaborationPermission,
} from '../services/collab/collabApi';
import {
  YjsProvider,
  type CollaborationContent,
  type CollaborationStatus,
} from '../services/collab/yjsProvider';

interface UseNoteCollaborationInput {
  noteId: string;
  noteType: string;
  isEncrypted?: boolean;
  isLocked?: boolean;
  createdBy?: string | null;
  userId: string | null;
  userName?: string;
  content?: CollaborationContent | null;
  onContentChange?: (content: CollaborationContent) => void;
  /** 外部（启用/停用按钮）触发状态重读。 */
  refreshKey?: number;
}

interface SessionState {
  noteId: string;
  userId: string | null;
  enabled: boolean | null;
  permission: CollaborationPermission;
  revision: number;
  error?: string;
}

interface ProviderSlot {
  key: string;
  provider: YjsProvider;
}

const USER_COLORS = ['#e879a9', '#60a5fa', '#34d399', '#f59e0b', '#a78bfa', '#fb7185'];

function userColor(userId: string): string {
  let hash = 0;
  for (const char of userId) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) >>> 0;
  return USER_COLORS[hash % USER_COLORS.length];
}

/**
 * Owns collaboration discovery and transport lifetime. The editor only receives
 * a provider that belongs to the current note/account/permission generation.
 */
export function useNoteCollaboration(input: UseNoteCollaborationInput) {
  const {
    noteId, noteType, isEncrypted = false, isLocked = false,
    createdBy, userId, userName = '', onContentChange,
  } = input;
  const eligible = noteType === 'rich_text' && !isEncrypted && !isLocked && !!userId;
  const contentRef = useRef(input.content);
  contentRef.current = input.content;
  const onContentChangeRef = useRef(onContentChange);
  onContentChangeRef.current = onContentChange;
  const revisionRef = useRef(0);

  const cached = readCachedCollaborationState(noteId, userId);
  const [session, setSession] = useState<SessionState>(() => ({
    noteId,
    userId,
    enabled: eligible ? cached?.enabled ?? null : false,
    permission: resolveCollaborationPermission({ permission: cached?.permission, createdBy, userId }),
    revision: 0,
  }));
  const [providerSlot, setProviderSlot] = useState<ProviderSlot | null>(null);
  const providerSlotRef = useRef<ProviderSlot | null>(null);
  providerSlotRef.current = providerSlot;
  const provider = providerSlot?.provider ?? null;
  const [connectionStatus, setConnectionStatus] = useState<CollaborationStatus>('disconnected');

  const current = session.noteId === noteId && session.userId === userId
    ? session
    : {
        noteId,
        userId,
        enabled: eligible ? cached?.enabled ?? null : false,
        permission: resolveCollaborationPermission({ permission: cached?.permission, createdBy, userId }),
        revision: 0,
      } satisfies SessionState;

  // Discover enabled/permission and refresh it periodically. A failed request
  // never converts a cached/unknown collaborative note into a REST autosave note.
  useEffect(() => {
    let cancelled = false;
    revisionRef.current = 0;
    const cachedState = readCachedCollaborationState(noteId, userId);
    setSession({
      noteId,
      userId,
      enabled: eligible ? cachedState?.enabled ?? null : false,
      permission: resolveCollaborationPermission({ permission: cachedState?.permission, createdBy, userId }),
      revision: 0,
    });
    setConnectionStatus('disconnected');
    if (!eligible) return () => { cancelled = true; };

    const load = async () => {
      const revision = revisionRef.current;
      try {
        const remote = await collaborationApi.getStatus(noteId);
        if (cancelled || revisionRef.current !== revision) return;
        const permission = remote.enabled
          ? resolveCollaborationPermission({ permission: remote.permission, createdBy, userId })
          : 'view';
        const next: CachedSession = { enabled: remote.enabled, permission };
        writeCachedCollaborationState(noteId, userId, next);
        setSession(previous => {
          if (previous.noteId !== noteId || previous.userId !== userId) return previous;
          if (previous.enabled === next.enabled && previous.permission === next.permission) {
            return previous.error ? { ...previous, error: undefined } : previous;
          }
          return { ...previous, ...next, revision: previous.revision + 1, error: undefined };
        });
      } catch (error) {
        if (!cancelled && revisionRef.current === revision) {
          setSession(previous => previous.noteId === noteId && previous.userId === userId
            ? { ...previous, error: error instanceof Error ? error.message : '协作状态读取失败' }
            : previous);
        }
      }
    };

    void load();
    const timer = window.setInterval(() => { void load(); }, 30000);
    window.addEventListener('online', load);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener('online', load);
    };
  }, [noteId, userId, eligible, createdBy, input.refreshKey]);

  const collaborating = eligible && current.enabled === true;
  const providerKey = collaborating
    ? `${noteId}:${userId}:${current.permission}:${current.revision}`
    : null;
  const collaborationUser = useMemo(() => ({
    name: userName || '协作者',
    color: userColor(userId ?? noteId),
  }), [userName, userId, noteId]);

  useEffect(() => {
    if (!providerKey || !userId) {
      setProviderSlot(null);
      return;
    }
    let nextProvider: YjsProvider;
    nextProvider = new YjsProvider({
      noteId,
      readOnly: current.permission === 'view',
      storageUserId: userId,
      token: getToken,
      getInitialContent: () => contentRef.current ?? undefined,
      user: { id: userId, name: userName || '协作者', color: userColor(userId) },
      onStatus: status => {
        if (providerSlotRef.current?.provider === nextProvider) setConnectionStatus(status);
      },
      onError: () => {
        if (providerSlotRef.current?.provider === nextProvider) {
          setConnectionStatus('offline');
        }
      },
      onUpdate: content => {
        if (providerSlotRef.current?.provider === nextProvider) onContentChangeRef.current?.(content);
      },
      onClose: event => {
        if (providerSlotRef.current?.provider !== nextProvider) return;
        if (event.reason === 'Write permission revoked') {
          revisionRef.current += 1;
          writeCachedCollaborationState(noteId, userId, { enabled: true, permission: 'view' });
          setSession(previous => ({
            ...previous,
            permission: 'view',
            revision: previous.revision + 1,
            error: '写权限已撤销，已切换为只读',
          }));
          nextProvider.disconnect();
          return;
        }
        if (event.reason === 'Collaboration disabled') {
          revisionRef.current += 1;
          writeCachedCollaborationState(noteId, userId, { enabled: false, permission: 'view' });
          setSession(previous => ({
            ...previous,
            enabled: false,
            revision: previous.revision + 1,
            error: '协作已关闭，已切换为普通保存',
          }));
          nextProvider.disconnect();
          return;
        }
        if (event.code === 1008) {
          setSession(previous => ({ ...previous, error: '服务器已关闭协作连接，请检查权限' }));
        }
      },
    });
    const slot = { key: providerKey, provider: nextProvider };
    providerSlotRef.current = slot;
    setProviderSlot(slot);
    setConnectionStatus('connecting');
    void nextProvider.connect().catch(() => {
      if (providerSlotRef.current?.provider === nextProvider) setConnectionStatus('offline');
    });

    return () => {
      if (providerSlotRef.current?.provider === nextProvider) providerSlotRef.current = null;
      nextProvider.disconnect();
      setProviderSlot(previous => previous?.provider === nextProvider ? null : previous);
    };
  }, [providerKey, noteId, userId, current.permission, current.revision, userName]);

  // REST may finish after a view provider loaded its empty IndexedDB document.
  useEffect(() => {
    if (!provider?.readOnly || !input.content) return;
    void provider.ready.then(() => provider.seedSnapshot(input.content));
  }, [provider, input.content]);

  const replaceContent = useCallback((content: CollaborationContent | null | undefined) => {
    if (!provider || provider.readOnly) return;
    provider.applyRevision(content);
  }, [provider]);

  return {
    eligible,
    collaborating,
    pending: eligible && current.enabled === null,
    readOnly: eligible && !current.error?.includes('普通保存')
      ? current.enabled === true ? current.permission === 'view' : true
      : false,
    permission: current.permission,
    provider,
    providerKey,
    user: collaborationUser,
    status: connectionStatus,
    error: current.error,
    replaceContent,
  };
}

type CachedSession = { enabled: boolean; permission: CollaborationPermission };
