import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, ArrowLeft, Loader2, Plus, RefreshCw, Search, Trash2, UserPlus, Users, X } from 'lucide-react';
import { useApp } from '../contexts/AppContext';
import { useAuth } from '../contexts/AuthContext';
import ConfirmDialog from '../components/ConfirmDialog';
import { userSearchApi, type UserSearchCandidate } from '../services/note';
import { spaceApi, type Space, type SpaceRole } from '../services/note/spaces';

const ROLE_LABEL: Record<SpaceRole, string> = {
  owner: '负责人',
  editor: '可编辑',
  viewer: '只读',
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const messageOf = (error: unknown, fallback: string) =>
  error instanceof Error && error.message ? error.message : fallback;

/** 空间与成员角色：负责人管理，支持按姓名/邮箱搜索成员邀请，编辑者可写，只读者只读。 */
const SpacesPage: React.FC = () => {
  const { theme } = useApp();
  const { user } = useAuth();
  const isDark = theme === 'dark';
  const [spaces, setSpaces] = useState<Space[]>([]);
  const [selected, setSelected] = useState<Space | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [inviteQuery, setInviteQuery] = useState('');
  const [selectedCandidate, setSelectedCandidate] = useState<UserSearchCandidate | null>(null);
  const [candidates, setCandidates] = useState<UserSearchCandidate[]>([]);
  const [searchingUsers, setSearchingUsers] = useState(false);
  const [inviteRole, setInviteRole] = useState<'editor' | 'viewer'>('viewer');
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const list = await spaceApi.list();
      if (!mounted.current) return;
      setSpaces(list ?? []);
      setSelected(previous => {
        if (!previous) return null;
        return (list ?? []).find(item => item.id === previous.id) ?? null;
      });
    } catch (loadError) {
      if (mounted.current) setError(messageOf(loadError, '加载空间失败'));
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const existingMemberIds = useMemo(
    () => new Set((selected?.members ?? []).map(member => member.userId)),
    [selected?.members],
  );

  useEffect(() => {
    const trimmed = inviteQuery.trim();
    if (!trimmed || selectedCandidate || UUID_RE.test(trimmed)) {
      setCandidates([]);
      setSearchingUsers(false);
      return undefined;
    }
    let cancelled = false;
    setSearchingUsers(true);
    const timer = window.setTimeout(() => {
      userSearchApi.search(trimmed, 8)
        .then(list => {
          if (!cancelled) {
            setCandidates(list.filter(item => !existingMemberIds.has(item.id)));
          }
        })
        .catch(() => {
          if (!cancelled) setCandidates([]);
        })
        .finally(() => {
          if (!cancelled) setSearchingUsers(false);
        });
    }, 220);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [inviteQuery, selectedCandidate, existingMemberIds]);

  const openSpace = async (space: Space) => {
    setBusy(`open:${space.id}`);
    setError('');
    setSelectedCandidate(null);
    setInviteQuery('');
    setCandidates([]);
    try {
      const detail = await spaceApi.get(space.id);
      if (mounted.current) setSelected(detail);
    } catch (openError) {
      if (mounted.current) setError(messageOf(openError, '打开空间失败'));
    } finally {
      if (mounted.current) setBusy('');
    }
  };

  const createSpace = async () => {
    if (!name.trim()) return;
    setBusy('create');
    setError('');
    setNotice('');
    try {
      const created = await spaceApi.create(name.trim(), description.trim());
      if (!mounted.current) return;
      setSpaces(previous => [...previous, created]);
      setSelected(created);
      setName('');
      setDescription('');
      setNotice('空间已创建');
    } catch (createError) {
      if (mounted.current) setError(messageOf(createError, '创建空间失败'));
    } finally {
      if (mounted.current) setBusy('');
    }
  };

  const resolvedInviteId = selectedCandidate?.id
    ?? (UUID_RE.test(inviteQuery.trim()) ? inviteQuery.trim() : '')
    ?? (candidates.length === 1 ? candidates[0].id : '');

  const invite = async () => {
    const targetId = resolvedInviteId || (candidates.length === 1 ? candidates[0].id : '');
    if (!selected || !targetId) {
      setError('请搜索并选择要邀请的成员（或直接粘贴用户 UUID）');
      return;
    }
    setBusy('invite');
    setError('');
    setNotice('');
    try {
      const updated = await spaceApi.invite(selected.id, targetId, inviteRole);
      if (!mounted.current) return;
      setSelected(updated);
      setSelectedCandidate(null);
      setInviteQuery('');
      setCandidates([]);
      setNotice('成员已加入空间');
    } catch (inviteError) {
      if (mounted.current) setError(messageOf(inviteError, '邀请成员失败'));
    } finally {
      if (mounted.current) setBusy('');
    }
  };

  const changeRole = async (memberId: string, role: 'editor' | 'viewer') => {
    if (!selected) return;
    setBusy(`role:${memberId}`);
    setError('');
    try {
      const updated = await spaceApi.changeRole(selected.id, memberId, role);
      if (mounted.current) setSelected(updated);
    } catch (roleError) {
      if (mounted.current) setError(messageOf(roleError, '修改角色失败'));
    } finally {
      if (mounted.current) setBusy('');
    }
  };

  const removeMember = async (memberId: string) => {
    if (!selected) return;
    setBusy(`remove:${memberId}`);
    setError('');
    try {
      await spaceApi.removeMember(selected.id, memberId);
      const updated = await spaceApi.get(selected.id);
      if (mounted.current) setSelected(updated);
    } catch (removeError) {
      if (mounted.current) setError(messageOf(removeError, '移除成员失败'));
    } finally {
      if (mounted.current) setBusy('');
    }
  };

  const removeSpace = async () => {
    if (!selected) return;
    setBusy('delete');
    setError('');
    try {
      await spaceApi.remove(selected.id);
      if (!mounted.current) return;
      setSpaces(previous => previous.filter(item => item.id !== selected.id));
      setSelected(null);
      setNotice('空间已删除');
    } catch (deleteError) {
      if (mounted.current) setError(messageOf(deleteError, '删除空间失败'));
    } finally {
      if (mounted.current) setBusy('');
    }
  };

  const panel = `rounded-xl border p-4 ${isDark ? 'border-zinc-800 bg-zinc-900' : 'border-gray-200 bg-white'}`;
  const input = `w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none focus:border-orange-500 ${
    isDark ? 'border-zinc-700 bg-zinc-950 text-zinc-100' : 'border-gray-200 bg-white text-gray-800'
  }`;
  const muted = isDark ? 'text-zinc-400' : 'text-gray-500';
  const isOwner = selected?.role === 'owner';

  return (
    <div data-page="spaces" className={`h-full overflow-y-auto ${isDark ? 'bg-zinc-950' : 'bg-slate-50'}`}>
      <div className="mx-auto max-w-5xl space-y-4 px-[var(--app-gutter)] py-6">
        <header className="flex items-center gap-3">
          <Link
            to="/notes"
            aria-label="返回笔记"
            className={`inline-flex items-center justify-center rounded-lg border p-2 transition-colors ${
              isDark ? 'border-zinc-700 text-zinc-300 hover:bg-zinc-800' : 'border-gray-200 bg-white text-gray-600 hover:bg-gray-50'
            }`}
          >
            <ArrowLeft size={16} />
          </Link>
          <div className="flex-1 min-w-0">
            <h1 className={`text-lg font-semibold ${isDark ? 'text-white' : 'text-gray-900'}`}>协作空间</h1>
            <p className={`mt-0.5 text-xs ${muted}`}>按姓名或邮箱邀请团队成员，分层分配可编辑与只读角色。</p>
          </div>
          <button type="button" onClick={() => void load()} disabled={loading} className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs ${isDark ? 'border-zinc-700 text-zinc-300 hover:bg-zinc-800' : 'border-gray-200 bg-white text-gray-600 hover:bg-gray-50'}`}>
            {loading ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}刷新
          </button>
        </header>
        {error && (
          <p role="alert" className="flex items-start gap-1.5 rounded-lg bg-red-50 p-2.5 text-xs text-red-700 dark:bg-red-950/40 dark:text-red-300">
            <AlertCircle size={14} className="mt-0.5 shrink-0" />{error}
          </p>
        )}
        {notice && <p className="rounded-lg bg-emerald-50 p-2.5 text-xs text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">{notice}</p>}

        <div className="grid gap-4 md:grid-cols-[18rem_1fr]">
          <section className={panel} aria-label="空间列表">
            <h2 className={`mb-2 flex items-center gap-1.5 text-sm font-semibold ${isDark ? 'text-zinc-200' : 'text-gray-700'}`}>
              <Users size={14} className="text-orange-500" />我的空间（<span className="tabular-nums">{spaces.length}</span>）
            </h2>
            {spaces.length === 0 ? (
              <p className={`py-4 text-xs ${muted}`}>还没有空间，在下方创建一个团队共享空间。</p>
            ) : (
              <ul className="space-y-1">
                {spaces.map(space => (
                  <li key={space.id}>
                    <button
                      type="button"
                      onClick={() => void openSpace(space)}
                      disabled={busy === `open:${space.id}`}
                      className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs transition-colors ${
                        selected?.id === space.id
                          ? 'bg-orange-50 text-orange-700 font-medium dark:bg-orange-950/50 dark:text-orange-300'
                          : isDark ? 'text-zinc-300 hover:bg-zinc-800' : 'text-gray-700 hover:bg-gray-50'
                      }`}
                    >
                      <span className="truncate">{space.name}</span>
                      <span className={`shrink-0 text-[10px] ${muted}`}>{space.role ? ROLE_LABEL[space.role] : ''}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="mt-3 space-y-2 border-t pt-3 dark:border-zinc-800">
              <input value={name} onChange={event => setName(event.target.value)} placeholder="新空间名称" maxLength={120} className={input} />
              <input value={description} onChange={event => setDescription(event.target.value)} placeholder="说明（可选）" className={input} />
              <button
                type="button"
                onClick={() => void createSpace()}
                disabled={!name.trim() || busy === 'create'}
                className="inline-flex w-full items-center justify-center gap-1 rounded-lg bg-orange-600 px-2 py-2 text-xs font-medium text-white hover:bg-orange-700 disabled:opacity-50"
              >
                {busy === 'create' ? <Loader2 size={12} className="animate-spin" /> : <Plus size={12} />}创建空间
              </button>
            </div>
          </section>

          <section className={panel} aria-label="空间详情">
            {!selected ? (
              <div className={`flex flex-col items-center justify-center py-14 text-center text-xs ${muted}`}>
                <Users size={28} className="mb-2 opacity-40" />
                选择左侧空间查看成员与角色权限
              </div>
            ) : (
              <>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h2 className={`text-sm font-semibold ${isDark ? 'text-white' : 'text-gray-900'}`}>{selected.name}</h2>
                    <p className={`mt-0.5 text-[11px] ${muted}`}>
                      {selected.description || '无说明'} · 我的角色：{selected.role ? ROLE_LABEL[selected.role] : '—'}
                    </p>
                  </div>
                  {isOwner && (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteOpen(true)}
                      disabled={busy === 'delete'}
                      className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/30 disabled:opacity-50"
                    >
                      <Trash2 size={12} />删除空间
                    </button>
                  )}
                </div>

                <div className="mt-3 space-y-1.5">
                  {(selected.members ?? []).map(member => (
                    <div key={member.userId} className={`flex items-center gap-2 rounded-lg border px-3 py-2 ${isDark ? 'border-zinc-800 bg-zinc-950/50' : 'border-gray-200 bg-gray-50/50'}`}>
                      <div className="min-w-0 flex-1">
                        <span className={`block truncate text-xs font-medium ${isDark ? 'text-zinc-200' : 'text-gray-800'}`}>
                          {member.name || member.email}
                          {member.userId === user?.id ? '（我）' : ''}
                        </span>
                        {member.name && member.email && (
                          <span className={`block truncate text-[11px] ${muted}`}>{member.email}</span>
                        )}
                      </div>
                      {isOwner && member.role !== 'owner' ? (
                        <>
                          <select
                            value={member.role}
                            onChange={event => void changeRole(member.userId, event.target.value as 'editor' | 'viewer')}
                            disabled={busy === `role:${member.userId}`}
                            aria-label={`修改 ${member.name} 的角色`}
                            className={`rounded-md border px-1.5 py-1 text-xs ${isDark ? 'border-zinc-700 bg-zinc-900 text-zinc-200' : 'border-gray-200 bg-white text-gray-700'}`}
                          >
                            <option value="viewer">只读</option>
                            <option value="editor">可编辑</option>
                          </select>
                          <button
                            type="button"
                            onClick={() => void removeMember(member.userId)}
                            disabled={busy === `remove:${member.userId}`}
                            className="rounded p-1 text-red-500 hover:bg-red-50 dark:hover:bg-red-950/30 disabled:opacity-40"
                            aria-label={`移除 ${member.name}`}
                          >
                            <Trash2 size={13} />
                          </button>
                        </>
                      ) : (
                        <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] ${isDark ? 'bg-zinc-800 text-zinc-300' : 'bg-gray-100 text-gray-600'}`}>{ROLE_LABEL[member.role]}</span>
                      )}
                    </div>
                  ))}
                </div>

                {isOwner && (
                  <div className="mt-4 border-t pt-3 dark:border-zinc-800">
                    <p className={`mb-2 text-xs font-medium ${isDark ? 'text-zinc-300' : 'text-gray-700'}`}>邀请新成员</p>
                    <div className="flex flex-wrap sm:flex-nowrap items-start gap-2">
                      <div className="relative flex-1 min-w-[200px]">
                        {selectedCandidate ? (
                          <div className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-xs ${
                            isDark ? 'border-orange-800 bg-orange-950/40 text-orange-200' : 'border-orange-200 bg-orange-50 text-orange-800'
                          }`}>
                            <span className="truncate">{selectedCandidate.name}（{selectedCandidate.email}）</span>
                            <button
                              type="button"
                              aria-label="清除已选成员"
                              onClick={() => {
                                setSelectedCandidate(null);
                                setInviteQuery('');
                              }}
                              className="shrink-0 opacity-75 hover:opacity-100"
                            >
                              <X size={13} />
                            </button>
                          </div>
                        ) : (
                          <div className="relative">
                            <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400" />
                            <input
                              value={inviteQuery}
                              onChange={event => setInviteQuery(event.target.value)}
                              onKeyDown={event => {
                                if (event.key === 'Enter') {
                                  event.preventDefault();
                                  void invite();
                                }
                              }}
                              placeholder="输入姓名或邮箱搜索成员（也支持粘贴 UUID）"
                              aria-label="搜索邀请成员"
                              className={`${input} pl-7 pr-7`}
                            />
                            {searchingUsers && (
                              <Loader2 size={13} className="absolute right-2.5 top-1/2 -translate-y-1/2 animate-spin text-orange-500" />
                            )}
                          </div>
                        )}

                        {!selectedCandidate && candidates.length > 0 && (
                          <ul
                            role="listbox"
                            aria-label="匹配用户候选"
                            className={`mt-1 max-h-40 overflow-y-auto rounded-lg border shadow-lg ${
                              isDark ? 'border-zinc-700 bg-zinc-900' : 'border-gray-200 bg-white'
                            }`}
                          >
                            {candidates.map(candidate => (
                              <li key={candidate.id}>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSelectedCandidate(candidate);
                                    setCandidates([]);
                                  }}
                                  className={`flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs transition-colors ${
                                    isDark ? 'text-zinc-200 hover:bg-zinc-800' : 'text-gray-700 hover:bg-orange-50'
                                  }`}
                                >
                                  <span className="font-medium truncate">{candidate.name}</span>
                                  <span className={`truncate text-[11px] ${muted}`}>{candidate.email}</span>
                                </button>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>

                      <select
                        value={inviteRole}
                        onChange={event => setInviteRole(event.target.value as 'editor' | 'viewer')}
                        className={`rounded-lg border px-2 py-1.5 text-xs ${isDark ? 'border-zinc-700 bg-zinc-950 text-zinc-200' : 'border-gray-200 bg-white text-gray-700'}`}
                        aria-label="邀请角色"
                      >
                        <option value="viewer">只读</option>
                        <option value="editor">可编辑</option>
                      </select>
                      <button
                        type="button"
                        onClick={() => void invite()}
                        disabled={(!selectedCandidate && !inviteQuery.trim()) || busy === 'invite'}
                        className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-orange-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-orange-700 disabled:opacity-50"
                      >
                        {busy === 'invite' ? <Loader2 size={12} className="animate-spin" /> : <UserPlus size={12} />}邀请
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </section>
        </div>
      </div>

      <ConfirmDialog
        isOpen={confirmDeleteOpen}
        onClose={() => setConfirmDeleteOpen(false)}
        onConfirm={() => {
          setConfirmDeleteOpen(false);
          void removeSpace();
        }}
        title="删除协作空间"
        message={`确定删除空间「${selected?.name ?? ''}」吗？删除后成员将失去该空间的共享访问权限。`}
        confirmLabel="确认删除"
        variant="danger"
      />
    </div>
  );
};

export default SpacesPage;
