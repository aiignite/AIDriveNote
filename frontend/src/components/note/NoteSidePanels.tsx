/**
 * NoteSidePanels – 笔记编辑器右侧并排辅助抽屉（移动端自适应为底部弹层）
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

const PANEL_TITLES: Record<Exclude<NoteSidePanelKind, 'none'>, string> = {
  backlinks: '反向引用',
  related: '相关笔记',
  comments: '评论讨论',
  references: '引用与别名',
  insights: '智能建议',
  history: '版本历史',
  share: '协作与分享',
};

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
  onClose?: () => void;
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
    <div className="mb-3 space-y-2">
      <div className="relative min-w-0">
        {selectedUser ? (
          <div
            className={`flex items-center justify-between gap-1 rounded-lg border px-2.5 py-1.5 text-xs ${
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
              className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400"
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
              placeholder="输入姓名或邮箱搜索用户"
              className={`w-full rounded-lg border pl-7 pr-7 py-1.5 text-xs outline-none ${
                isDark
                  ? 'bg-zinc-800 border-zinc-700 text-white placeholder-zinc-500 focus:border-orange-500'
                  : 'bg-white border-gray-200 text-gray-800 placeholder-gray-400 focus:border-orange-500'
              }`}
            />
            {searching && (
              <Loader2
                size={12}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 animate-spin text-orange-500"
              />
            )}
          </div>
        )}

        {!selectedUser && candidates.length > 0 && (
          <ul
            role="listbox"
            aria-label="匹配到的用户列表"
            className={`mt-1 max-h-36 overflow-y-auto rounded-lg border shadow-lg ${
              isDark ? 'border-zinc-700 bg-zinc-800' : 'border-gray-200 bg-white'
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
                    isDark ? 'text-zinc-200 hover:bg-zinc-700' : 'text-gray-700 hover:bg-orange-50'
                  }`}
                >
                  <span className="font-medium truncate">{candidate.name}</span>
                  <span className={`truncate text-[11px] ${isDark ? 'text-zinc-400' : 'text-gray-500'}`}>
                    {candidate.email}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}

        {!selectedUser && !searching && query.trim().length >= 2 && !UUID_RE.test(query.trim()) && candidates.length === 0 && (
          <p className={`mt-1 text-[11px] ${isDark ? 'text-zinc-500' : 'text-gray-400'}`}>
            未找到匹配用户
          </p>
        )}
      </div>

      <div className="flex items-center gap-2">
        <select
          aria-label="分享权限"
          value={permission}
          onChange={event => setPermission(event.target.value as 'view' | 'edit')}
          className={`flex-1 rounded-lg border px-2 py-1.5 text-xs ${
            isDark ? 'bg-zinc-800 border-zinc-700 text-white' : 'bg-white border-gray-200'
          }`}
        >
          <option value="view">只读权限</option>
          <option value="edit">可编辑权限</option>
        </select>

        <button
          type="button"
          disabled={submitting}
          onClick={() => void handleSubmit()}
          className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-orange-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-orange-700 disabled:opacity-50"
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
  onClose,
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

  const panelTitle = PANEL_TITLES[panel];

  return (
    <>
      {/* 移动端半透明遮罩 */}
      {onClose && (
        <div
          className="fixed inset-0 z-40 bg-black/35 md:hidden"
          onClick={onClose}
          aria-hidden="true"
        />
      )}
      <aside
        aria-label={panelTitle}
        className={`flex flex-col shrink-0 max-md:fixed max-md:inset-x-0 max-md:bottom-0 max-md:z-50 max-md:max-h-[72dvh] max-md:rounded-t-2xl max-md:border-t max-md:shadow-2xl md:w-80 md:h-full md:border-l ${
          isDark ? 'border-zinc-800 bg-zinc-900 text-zinc-200' : 'border-gray-200 bg-gray-50/90 text-gray-800'
        }`}
      >
        <div className={`flex items-center justify-between px-4 py-2.5 border-b shrink-0 ${
          isDark ? 'border-zinc-800 bg-zinc-900' : 'border-gray-200/80 bg-white'
        }`}>
          <h3 className={`text-xs font-semibold ${isDark ? 'text-zinc-100' : 'text-gray-800'}`}>
            {panelTitle}
          </h3>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label={`关闭${panelTitle}面板`}
              title="关闭面板"
              className={`rounded-md p-1 transition-colors ${
                isDark ? 'text-zinc-400 hover:bg-zinc-800 hover:text-white' : 'text-gray-400 hover:bg-gray-100 hover:text-gray-700'
              }`}
            >
              <X size={14} />
            </button>
          )}
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto p-4 safe-bottom">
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
              <p className={`text-[11px] mb-2 tabular-nums ${isDark ? 'text-zinc-400' : 'text-gray-500'}`}>
                共 {backlinks.length} 条反向引用
              </p>
              {backlinks.length === 0 ? (
                <p className={`text-xs ${isDark ? 'text-zinc-500' : 'text-gray-400'}`}>暂无其他笔记链接到此笔记</p>
              ) : (
                <div className="space-y-1.5">
                  {backlinks.map(bl => (
                    <button
                      key={bl.linkId}
                      type="button"
                      onClick={() => onOpenRelated?.(bl.sourceId)}
                      className={`block w-full rounded-lg border px-2.5 py-2 text-left text-xs transition-colors hover:border-orange-300 ${
                        isDark ? 'border-zinc-800 bg-zinc-950/50 text-zinc-300' : 'border-gray-200 bg-white text-gray-700'
                      }`}
                      title={onOpenRelated ? '打开来源笔记' : undefined}
                    >
                      <span className="font-medium text-orange-600 dark:text-orange-400">[[{bl.linkText}]]</span>
                      <span className="block mt-0.5 truncate opacity-80">来自：{bl.sourceTitle}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          {panel === 'related' && (
            <div>
              <p className={`text-[11px] mb-2 tabular-nums ${isDark ? 'text-zinc-400' : 'text-gray-500'}`}>
                {relatedLoading ? '正在匹配语义相关笔记…' : `共 ${relatedNotes.length} 篇相关推荐`}
              </p>
              {relatedNotes.length === 0 && !relatedLoading ? (
                <p className={`text-xs ${isDark ? 'text-zinc-500' : 'text-gray-400'}`}>
                  暂无相关笔记。多写几篇或等待语义索引完成后会自动出现。
                </p>
              ) : (
                <div className="space-y-2">
                  {relatedNotes.map(item => (
                    <div
                      key={item.id}
                      className={`rounded-lg border p-2.5 ${
                        isDark ? 'border-zinc-800 bg-zinc-950/50' : 'border-gray-200 bg-white'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => onOpenRelated?.(item.id)}
                          className="min-w-0 flex-1 truncate text-left text-xs font-medium text-orange-600 hover:underline dark:text-orange-400"
                        >
                          {item.title}
                        </button>
                        {item.linked ? (
                          <span className={`shrink-0 text-[10px] ${isDark ? 'text-zinc-500' : 'text-gray-400'}`}>已链接</span>
                        ) : note.noteType === 'markdown' || note.noteType === 'rich_text' ? (
                          <button
                            type="button"
                            onClick={() => void onInsertRelatedLink(item)}
                            className="shrink-0 text-[11px] font-medium text-orange-500 hover:underline"
                          >
                            + 双链
                          </button>
                        ) : null}
                      </div>
                      {item.snippet && (
                        <p className={`mt-1 line-clamp-2 text-[11px] ${isDark ? 'text-zinc-400' : 'text-gray-500'}`}>
                          {item.snippet}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
          {panel === 'history' && (
            <div>
              <p className={`text-[11px] mb-2 tabular-nums ${isDark ? 'text-zinc-400' : 'text-gray-500'}`}>
                共 {revisions.length} 个历史版本
              </p>
              {revisions.length === 0 ? (
                <p className={`text-xs ${isDark ? 'text-zinc-500' : 'text-gray-400'}`}>暂无历史版本</p>
              ) : (
                <div className="space-y-2">
                  {revisions.map(rev => (
                    <div
                      key={rev.id}
                      className={`rounded-lg border p-2.5 text-xs ${
                        isDark ? 'border-zinc-800 bg-zinc-950/50 text-zinc-300' : 'border-gray-200 bg-white text-gray-700'
                      }`}
                    >
                      <p className="font-medium truncate">{rev.changeSummary || rev.title}</p>
                      <div className="mt-1.5 flex items-center justify-between gap-2">
                        <span className={`tabular-nums text-[11px] ${isDark ? 'text-zinc-500' : 'text-gray-400'}`}>
                          {rev.createdAt ? new Date(rev.createdAt).toLocaleString('zh-CN') : ''}
                        </span>
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => onDiffRevision(rev)}
                            className={`hover:underline ${isDark ? 'text-zinc-400' : 'text-gray-500'}`}
                          >
                            对比
                          </button>
                          <button
                            type="button"
                            onClick={() => onRestoreRevision(rev.id)}
                            className="font-medium text-orange-500 hover:underline"
                          >
                            恢复
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
          {panel === 'share' && !isGuest && (
            <div>
              {note.noteType === 'rich_text' && Boolean(userId) && note.createdBy === userId && (
                <div
                  className={`mb-3 flex items-center justify-between rounded-lg border px-3 py-2 text-xs ${
                    isDark ? 'border-zinc-800 bg-zinc-950/60' : 'border-gray-200 bg-white'
                  }`}
                >
                  <span className={isDark ? 'text-zinc-300' : 'text-gray-700'}>实时多人协作</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={collaborating}
                    disabled={collabBusy || collaborationPending}
                    onClick={() => void onToggleCollaboration(!collaborating)}
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium disabled:opacity-50 ${
                      collaborating
                        ? 'bg-emerald-600 text-white'
                        : isDark
                          ? 'bg-zinc-800 text-zinc-300'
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

              {shares.length > 0 && (
                <div className="space-y-1.5 mb-3">
                  {shares.map(s => {
                    const displayUser = s.sharedWithName
                      ? `${s.sharedWithName}${s.sharedWithEmail ? ` (${s.sharedWithEmail})` : ''}`
                      : s.sharedWithUserId;
                    return (
                      <div
                        key={s.id}
                        className={`flex items-center justify-between rounded-lg border px-2.5 py-1.5 text-xs ${
                          isDark ? 'border-zinc-800 bg-zinc-950/40 text-zinc-300' : 'border-gray-200 bg-white text-gray-700'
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
                </div>
              )}

              <div className={`pt-3 border-t ${isDark ? 'border-zinc-800' : 'border-gray-200'}`}>
                {publicLinkToken ? (
                  <>
                    <p className={`text-[11px] ${isDark ? 'text-zinc-400' : 'text-gray-500'}`}>
                      公开只读链接已开启（免登录可直接阅读排版内容）
                    </p>
                    <input
                      readOnly
                      value={new URL(
                        `${import.meta.env.BASE_URL}p/${publicLinkToken}`,
                        window.location.origin,
                      ).toString()}
                      onFocus={event => event.currentTarget.select()}
                      className={`mt-1.5 w-full rounded-lg border px-2.5 py-1.5 text-[11px] ${
                        isDark
                          ? 'bg-zinc-950 border-zinc-700 text-zinc-300'
                          : 'bg-white border-gray-200 text-gray-600'
                      }`}
                    />
                    <div className="mt-2 flex gap-3">
                      <button
                        type="button"
                        onClick={() => void onCopyPublicLink()}
                        className="text-xs font-medium text-orange-600 hover:underline dark:text-orange-400"
                      >
                        复制链接
                      </button>
                      <button
                        type="button"
                        onClick={() => void onRevokePublicLink()}
                        className="text-xs text-red-500 hover:underline"
                      >
                        撤销链接
                      </button>
                    </div>
                  </>
                ) : note.isEncrypted ? (
                  <p className={`text-[11px] ${isDark ? 'text-zinc-500' : 'text-gray-400'}`}>
                    加密笔记不支持公开链接
                  </p>
                ) : (
                  <button
                    type="button"
                    onClick={() => void onCreatePublicLink()}
                    className="text-xs font-medium text-orange-600 hover:underline dark:text-orange-400"
                  >
                    + 创建公开只读分享链接
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </aside>
    </>
  );
};

export default NoteSidePanels;
