/**
 * NoteSidePanels – 笔记编辑器顶部展开的辅助侧栏集合
 * （智能建议 / 引用与别名 / 评论 / 反向引用 / 相关笔记 / 版本历史 / 交互式协作分享）
 */
import React, { useEffect, useMemo, useState } from 'react';
import { Loader2, Search, UserPlus, X } from 'lucide-react';
import toast from 'react-hot-toast';
import NoteCommentsPanel from './NoteCommentsPanel';
import NoteInsightsPanel from './NoteInsightsPanel';
import NoteReferencesPanel from './NoteReferencesPanel';
import {
  noteApi,
  userSearchApi,
  type Note,
  type NoteBacklink,
  type NoteRevision,
  type NoteShare,
  type UserSearchCandidate,
} from '../../services/note';
import type { RelatedNote } from '../../services/note/note';

export type NoteSidePanelKind =
  | 'none'
  | 'backlinks'
  | 'history'
  | 'share'
  | 'related'
  | 'comments'
  | 'references'
  | 'insights';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface NoteSidePanelsProps {
  panel: NoteSidePanelKind;
  note: Note;
  userId: string | null;
  isGuest: boolean;
  isDark: boolean;
  collaborationReadOnly: boolean;
  collaborating: boolean;
  collaborationPending: boolean;
  collabBusy: boolean;
  backlinks: NoteBacklink[];
  relatedNotes: RelatedNote[];
  relatedLoading: boolean;
  revisions: NoteRevision[];
  shares: NoteShare[];
  publicLinkToken: string | null;
  onOpenRelated?: (noteId: string) => void;
  onMoveNote?: (noteId: string, folderId: string | null) => void;
  onInsertRelatedLink: (target: RelatedNote) => Promise<void>;
  onRestoreRevision: (revisionId: string) => void;
  onDiffRevision: (revision: NoteRevision) => void;
  onToggleCollaboration: (nextEnabled: boolean) => Promise<void>;
  onSharesChanged: () => void;
  onRemoveShare: (sharedUserId: string) => Promise<void>;
  onCreatePublicLink: () => Promise<void>;
  onCopyPublicLink: () => Promise<void>;
  onRevokePublicLink: () => Promise<void>;
}

interface ShareUserSelectorProps {
  noteId: string;
  shares: NoteShare[];
  isDark: boolean;
  onAdded: () => void;
}

export const ShareUserSelector: React.FC<ShareUserSelectorProps> = ({
  noteId,
  shares,
  isDark,
  onAdded,
}) => {
  const [query, setQuery] = useState('');
  const [selectedUser, setSelectedUser] = useState<UserSearchCandidate | null>(null);
  const [candidates, setCandidates] = useState<UserSearchCandidate[]>([]);
  const [searching, setSearching] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [permission, setPermission] = useState<'view' | 'edit'>('view');

  const existingIds = useMemo(
    () => new Set(shares.map(item => item.sharedWithUserId)),
    [shares],
  );

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed || selectedUser || UUID_RE.test(trimmed)) {
      setCandidates([]);
      setSearching(false);
      return undefined;
    }
    let cancelled = false;
    setSearching(true);
    const timer = window.setTimeout(() => {
      userSearchApi
        .search(trimmed, 10)
        .then(list => {
          if (!cancelled) {
            setCandidates(list.filter(item => !existingIds.has(item.id)));
          }
        })
        .catch(() => {
          if (!cancelled) setCandidates([]);
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, 220);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, selectedUser, existingIds]);

  const resolvedUserId = selectedUser?.id ?? (UUID_RE.test(query.trim()) ? query.trim() : '');

  const handleSubmit = async () => {
    const targetId = resolvedUserId || (candidates.length === 1 ? candidates[0].id : '');
    if (!targetId) {
      toast.error('请搜索并选择协作者（或粘贴有效用户 UUID）');
      return;
    }
    setSubmitting(true);
    try {
      await noteApi.addShare(noteId, {
        sharedWithUserId: targetId,
        permission,
      });
      setSelectedUser(null);
      setQuery('');
      setCandidates([]);
      onAdded();
      toast.success('已添加协作者');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '添加分享失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="mb-2">
      <div className="flex items-center gap-2">
        <div className="relative flex-1 min-w-0">
          {selectedUser ? (
            <div
              className={`flex items-center justify-between gap-1 rounded border px-2 py-1 text-xs ${
                isDark
                  ? 'border-orange-700 bg-orange-950/40 text-orange-200'
                  : 'border-orange-200 bg-orange-50 text-orange-800'
              }`}
            >
              <span className="truncate">
                {selectedUser.name}（{selectedUser.email}）
              </span>
              <button
                type="button"
                aria-label="清除已选用户"
                onClick={() => {
                  setSelectedUser(null);
                  setQuery('');
                }}
                className="shrink-0 opacity-75 hover:opacity-100"
              >
                <X size={12} />
              </button>
            </div>
          ) : (
            <div className="relative">
              <Search
                size={12}
                className={`pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 ${
                  isDark ? 'text-gray-400' : 'text-gray-400'
                }`}
              />
              <input
                aria-label="搜索协作用户"
                value={query}
                onChange={event => setQuery(event.target.value)}
                onKeyDown={event => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    void handleSubmit();
                  }
                }}
                placeholder="输入姓名或邮箱搜索用户（支持直接粘贴 UUID）"
                className={`w-full rounded border pl-6 pr-6 py-1 text-xs outline-none ${
                  isDark
                    ? 'bg-gray-700 border-gray-600 text-white placeholder-gray-400 focus:border-orange-500'
                    : 'bg-white border-gray-200 text-gray-800 placeholder-gray-400 focus:border-orange-500'
                }`}
              />
              {searching && (
                <Loader2
                  size={12}
                  className=" absolute right-2 top-1/2 -translate-y-1/2 animate-spin text-orange-500"
                />
              )}
            </div>
          )}

          {!selectedUser && candidates.length > 0 && (
            <ul
              role="listbox"
              aria-label="匹配到的用户列表"
              className={`mt-1 max-h-36 overflow-y-auto rounded-lg border shadow-lg ${
                isDark ? 'border-gray-700 bg-gray-800' : 'border-gray-200 bg-white'
              }`}
            >
              {candidates.map(candidate => (
                <li key={candidate.id}>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedUser(candidate);
                      setCandidates([]);
                    }}
                    className={`flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-xs transition-colors ${
                      isDark ? 'text-gray-200 hover:bg-gray-700' : 'text-gray-700 hover:bg-orange-50'
                    }`}
                  >
                    <span className="font-medium truncate">{candidate.name}</span>
                    <span className={`truncate text-[11px] ${isDark ? 'text-gray-400' : 'text-gray-500'}`}>
                      {candidate.email}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}

          {!selectedUser && !searching && query.trim().length >= 2 && !UUID_RE.test(query.trim()) && candidates.length === 0 && (
            <p className={`mt-1 text-[11px] ${isDark ? 'text-gray-500' : 'text-gray-400'}`}>
              未找到匹配用户
            </p>
          )}
        </div>

        <select
          aria-label="分享权限"
          value={permission}
          onChange={event => setPermission(event.target.value as 'view' | 'edit')}
          className={`shrink-0 rounded border px-2 py-1 text-xs ${
            isDark ? 'bg-gray-700 border-gray-600 text-white' : 'bg-white border-gray-200'
          }`}
        >
          <option value="view">只读</option>
          <option value="edit">可编辑</option>
        </select>

        <button
          type="button"
          disabled={submitting}
          onClick={() => void handleSubmit()}
          className="inline-flex shrink-0 items-center gap-1 rounded bg-orange-600 px-2.5 py-1 text-xs text-white hover:bg-orange-700 disabled:opacity-50"
        >
          <UserPlus size={12} /> 添加
        </button>
      </div>
    </div>
  );
};

const NoteSidePanels: React.FC<NoteSidePanelsProps> = ({
  panel,
  note,
  userId,
  isGuest,
  isDark,
  collaborationReadOnly,
  collaborating,
  collaborationPending,
  collabBusy,
  backlinks,
  relatedNotes,
  relatedLoading,
  revisions,
  shares,
  publicLinkToken,
  onOpenRelated,
  onMoveNote,
  onInsertRelatedLink,
  onRestoreRevision,
  onDiffRevision,
  onToggleCollaboration,
  onSharesChanged,
  onRemoveShare,
  onCreatePublicLink,
  onCopyPublicLink,
  onRevokePublicLink,
}) => {
  if (panel === 'none') return null;

  const tallPanel = panel === 'comments' || panel === 'references' || panel === 'insights' || panel === 'share';

  return (
    <div
      className={`px-5 py-3 border-b shrink-0 ${
        tallPanel ? 'max-h-96' : 'max-h-48'
      } overflow-y-auto ${
        isDark ? 'border-gray-700 bg-gray-800/50' : 'border-gray-200 bg-gray-50'
      }`}
    >
      {panel === 'insights' && (
        <NoteInsightsPanel
          noteId={note.id}
          onOpenNote={onOpenRelated}
          onMoveToFolder={onMoveNote ? (noteId, folderId) => onMoveNote(noteId, folderId) : undefined}
        />
      )}
      {panel === 'references' && (
        <NoteReferencesPanel
          noteId={note.id}
          isDark={isDark}
          readOnly={collaborationReadOnly}
          onOpenNote={onOpenRelated}
        />
      )}
      {panel === 'comments' && (
        <NoteCommentsPanel
          noteId={note.id}
          currentUserId={userId}
          isDark={isDark}
          readOnly={collaborationReadOnly}
        />
      )}
      {panel === 'backlinks' && (
        <div>
          <h4 className={`text-xs font-semibold mb-2 ${isDark ? 'text-gray-300' : 'text-gray-600'}`}>
            反向引用 ({backlinks.length})
          </h4>
          {backlinks.length === 0 ? (
            <p className={`text-xs ${isDark ? 'text-gray-500' : 'text-gray-400'}`}>暂无其他笔记链接到此笔记</p>
          ) : (
            backlinks.map(bl => (
              <button
                key={bl.linkId}
                type="button"
                onClick={() => onOpenRelated?.(bl.sourceId)}
                className={`block w-full text-left text-xs py-1 hover:text-orange-600 ${
                  isDark ? 'text-gray-300' : 'text-gray-700'
                }`}
                title={onOpenRelated ? '打开来源笔记' : undefined}
              >
                [[{bl.linkText}]] ← {bl.sourceTitle} ({bl.sourceNoteNo})
              </button>
            ))
          )}
        </div>
      )}
      {panel === 'related' && (
        <div>
          <h4 className={`text-xs font-semibold mb-2 ${isDark ? 'text-gray-300' : 'text-gray-600'}`}>
            相关笔记 {relatedLoading ? '…' : `(${relatedNotes.length})`}
          </h4>
          {relatedNotes.length === 0 ? (
            <p className={`text-xs ${isDark ? 'text-gray-500' : 'text-gray-400'}`}>
              暂无相关笔记。多写几篇或等待语义索引完成后会自动出现。
            </p>
          ) : (
            relatedNotes.map(item => (
              <div key={item.id} className="flex items-start justify-between gap-2 py-1">
                <div className="min-w-0">
                  <button
                    type="button"
                    onClick={() => onOpenRelated?.(item.id)}
                    className="block max-w-full truncate text-left text-xs text-orange-600 hover:underline dark:text-orange-400"
                  >
                    {item.title}
                  </button>
                  <p className={`truncate text-[10px] ${isDark ? 'text-gray-500' : 'text-gray-400'}`}>
                    {item.snippet}
                  </p>
                </div>
                {item.linked ? (
                  <span className={`shrink-0 text-[10px] ${isDark ? 'text-gray-600' : 'text-gray-400'}`}>已链接</span>
                ) : note.noteType === 'markdown' || note.noteType === 'rich_text' ? (
                  <button
                    type="button"
                    onClick={() => void onInsertRelatedLink(item)}
                    className="shrink-0 text-[10px] text-orange-500 hover:underline"
                  >
                    插入链接
                  </button>
                ) : null}
              </div>
            ))
          )}
        </div>
      )}
      {panel === 'history' && (
        <div>
          <h4 className={`text-xs font-semibold mb-2 ${isDark ? 'text-gray-300' : 'text-gray-600'}`}>
            版本历史 ({revisions.length})
          </h4>
          {revisions.length === 0 ? (
            <p className={`text-xs ${isDark ? 'text-gray-500' : 'text-gray-400'}`}>暂无历史版本</p>
          ) : (
            revisions.map(rev => (
              <div
                key={rev.id}
                className={`flex items-center justify-between text-xs py-1 ${
                  isDark ? 'text-gray-300' : 'text-gray-700'
                }`}
              >
                <span>
                  {rev.changeSummary || rev.title} ·{' '}
                  {rev.createdAt ? new Date(rev.createdAt).toLocaleString('zh-CN') : ''}
                </span>
                <button
                  type="button"
                  onClick={() => onRestoreRevision(rev.id)}
                  className="text-orange-500 hover:underline shrink-0 ml-2"
                >
                  恢复
                </button>
                <button
                  type="button"
                  onClick={() => onDiffRevision(rev)}
                  className={`shrink-0 ml-2 hover:underline ${
                    isDark ? 'text-gray-400' : 'text-gray-500'
                  }`}
                >
                  对比
                </button>
              </div>
            ))
          )}
        </div>
      )}
      {panel === 'share' && !isGuest && (
        <div>
          <h4 className={`text-xs font-semibold mb-2 ${isDark ? 'text-gray-300' : 'text-gray-600'}`}>
            分享笔记
          </h4>
          {note.noteType === 'rich_text' && Boolean(userId) && note.createdBy === userId && (
            <div
              className={`mb-2 flex items-center justify-between rounded-lg px-2 py-1.5 text-xs ${
                isDark ? 'bg-gray-900' : 'bg-white'
              }`}
            >
              <span className={isDark ? 'text-gray-300' : 'text-gray-600'}>实时协作</span>
              <button
                type="button"
                role="switch"
                aria-checked={collaborating}
                disabled={collabBusy || collaborationPending}
                onClick={() => void onToggleCollaboration(!collaborating)}
                className={`rounded-full px-2 py-0.5 text-[11px] disabled:opacity-50 ${
                  collaborating
                    ? 'bg-emerald-600 text-white'
                    : isDark
                      ? 'bg-gray-700 text-gray-300'
                      : 'bg-gray-200 text-gray-600'
                }`}
              >
                {collabBusy ? '切换中…' : collaborating ? '已开启' : '已关闭'}
              </button>
            </div>
          )}

          <ShareUserSelector
            noteId={note.id}
            shares={shares}
            isDark={isDark}
            onAdded={onSharesChanged}
          />

          {shares.map(s => {
            const displayUser = s.sharedWithName
              ? `${s.sharedWithName}${s.sharedWithEmail ? ` (${s.sharedWithEmail})` : ''}`
              : s.sharedWithUserId;
            return (
              <div
                key={s.id}
                className={`flex items-center justify-between text-xs py-1 ${
                  isDark ? 'text-gray-300' : 'text-gray-700'
                }`}
              >
                <span className="truncate pr-2">
                  {displayUser} · {s.permission === 'edit' ? '可编辑' : '只读'}
                </span>
                <button
                  type="button"
                  onClick={() => void onRemoveShare(s.sharedWithUserId)}
                  className="shrink-0 text-red-500 hover:underline"
                >
                  移除
                </button>
              </div>
            );
          })}

          <div className={`mt-3 pt-2 border-t ${isDark ? 'border-gray-700' : 'border-gray-200'}`}>
            {publicLinkToken ? (
              <>
                <p className={`text-[11px] ${isDark ? 'text-gray-400' : 'text-gray-500'}`}>
                  公开只读链接已开启（拿到链接的人无需登录即可阅读）
                </p>
                <input
                  readOnly
                  value={new URL(
                    `${import.meta.env.BASE_URL}p/${publicLinkToken}`,
                    window.location.origin,
                  ).toString()}
                  onFocus={event => event.currentTarget.select()}
                  className={`mt-1 w-full rounded border px-2 py-1 text-[10px] ${
                    isDark
                      ? 'bg-gray-900 border-gray-600 text-gray-300'
                      : 'bg-white border-gray-200 text-gray-600'
                  }`}
                />
                <div className="mt-1 flex gap-2">
                  <button
                    type="button"
                    onClick={() => void onCopyPublicLink()}
                    className="text-[11px] text-orange-600 hover:underline"
                  >
                    复制链接
                  </button>
                  <button
                    type="button"
                    onClick={() => void onRevokePublicLink()}
                    className="text-[11px] text-red-500 hover:underline"
                  >
                    撤销
                  </button>
                </div>
              </>
            ) : note.isEncrypted ? (
              <p className={`text-[11px] ${isDark ? 'text-gray-500' : 'text-gray-400'}`}>
                加密笔记不支持公开链接
              </p>
            ) : (
              <button
                type="button"
                onClick={() => void onCreatePublicLink()}
                className="text-[11px] text-orange-600 hover:underline"
              >
                创建公开只读链接
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default NoteSidePanels;
