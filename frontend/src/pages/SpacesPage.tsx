import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, Loader2, Plus, RefreshCw, Trash2, UserPlus, Users } from 'lucide-react';
import { useApp } from '../contexts/AppContext';
import { useAuth } from '../contexts/AuthContext';
import { spaceApi, type Space, type SpaceRole } from '../services/note/spaces';

const ROLE_LABEL: Record<SpaceRole, string> = {
  owner: '负责人',
  editor: '可编辑',
  viewer: '只读',
};

const messageOf = (error: unknown, fallback: string) =>
  error instanceof Error && error.message ? error.message : fallback;

/** 空间与成员角色：负责人管理，编辑者可写，只读者只读。 */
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
  const [inviteId, setInviteId] = useState('');
  const [inviteRole, setInviteRole] = useState<'editor' | 'viewer'>('viewer');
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

  const openSpace = async (space: Space) => {
    setBusy(`open:${space.id}`);
    setError('');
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

  const invite = async () => {
    if (!selected || !inviteId.trim()) return;
    setBusy('invite');
    setError('');
    setNotice('');
    try {
      const updated = await spaceApi.invite(selected.id, inviteId.trim(), inviteRole);
      if (!mounted.current) return;
      setSelected(updated);
      setInviteId('');
      setNotice('成员已加入');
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
    if (!selected || !window.confirm(`确定删除空间「${selected.name}」？`)) return;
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

  const panel = `rounded-xl border p-4 ${isDark ? 'border-gray-800 bg-gray-900' : 'border-gray-200 bg-white'}`;
  const input = `w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none focus:border-orange-500 ${
    isDark ? 'border-gray-700 bg-gray-950 text-gray-100' : 'border-gray-200 bg-white text-gray-800'
  }`;
  const muted = isDark ? 'text-gray-400' : 'text-gray-500';
  const isOwner = selected?.role === 'owner';

  return (
    <div data-page="spaces" className={`h-full overflow-y-auto ${isDark ? 'bg-gray-900' : 'bg-gray-50'}`}>
      <div className="mx-auto max-w-5xl space-y-4 px-[var(--app-gutter)] py-6">
        <header className="flex items-center justify-between">
          <div>
            <h1 className={`text-lg font-semibold ${isDark ? 'text-white' : 'text-gray-900'}`}>协作空间</h1>
            <p className={`mt-1 text-xs ${muted}`}>负责人管理成员和角色；权限由后端强制校验。</p>
          </div>
          <button type="button" onClick={() => void load()} disabled={loading} className={`inline-flex items-center gap-1 text-xs ${muted}`}>
            {loading ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}刷新
          </button>
        </header>
        {error && (
          <p role="alert" className="flex items-start gap-1 rounded-lg bg-red-50 p-2 text-xs text-red-700 dark:bg-red-950/40 dark:text-red-300">
            <AlertCircle size={13} className="mt-0.5 shrink-0" />{error}
          </p>
        )}
        {notice && <p className="rounded-lg bg-emerald-50 p-2 text-xs text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">{notice}</p>}

        <div className="grid gap-4 md:grid-cols-[18rem_1fr]">
          <section className={panel} aria-label="空间列表">
            <h2 className={`mb-2 flex items-center gap-1.5 text-sm font-semibold ${isDark ? 'text-gray-200' : 'text-gray-700'}`}>
              <Users size={14} className="text-orange-500" />我的空间（{spaces.length}）
            </h2>
            {spaces.length === 0 ? (
              <p className={`text-xs ${muted}`}>还没有空间。</p>
            ) : (
              <ul className="space-y-1">
                {spaces.map(space => (
                  <li key={space.id}>
                    <button
                      type="button"
                      onClick={() => void openSpace(space)}
                      disabled={busy === `open:${space.id}`}
                      className={`flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-xs ${
                        selected?.id === space.id
                          ? 'bg-orange-50 text-orange-700 dark:bg-orange-950/50 dark:text-orange-300'
                          : isDark ? 'text-gray-300 hover:bg-gray-800' : 'text-gray-700 hover:bg-gray-50'
                      }`}
                    >
                      <span className="truncate">{space.name}</span>
                      <span className={`shrink-0 text-[10px] ${muted}`}>{space.role ? ROLE_LABEL[space.role] : ''}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="mt-3 space-y-1.5 border-t pt-3 dark:border-gray-800">
              <input value={name} onChange={event => setName(event.target.value)} placeholder="新空间名称" maxLength={120} className={input} />
              <input value={description} onChange={event => setDescription(event.target.value)} placeholder="说明（可选）" className={input} />
              <button
                type="button"
                onClick={() => void createSpace()}
                disabled={!name.trim() || busy === 'create'}
                className="inline-flex w-full items-center justify-center gap-1 rounded-lg bg-orange-600 px-2 py-1.5 text-xs text-white disabled:opacity-50"
              >
                {busy === 'create' ? <Loader2 size={12} className="animate-spin" /> : <Plus size={12} />}创建空间
              </button>
            </div>
          </section>

          <section className={panel} aria-label="空间详情">
            {!selected ? (
              <p className={`text-xs ${muted}`}>选择左侧空间查看成员与角色。</p>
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
                      onClick={() => void removeSpace()}
                      disabled={busy === 'delete'}
                      className="inline-flex items-center gap-1 text-[11px] text-red-600 disabled:opacity-50"
                    >
                      <Trash2 size={11} />删除空间
                    </button>
                  )}
                </div>

                <div className="mt-3 space-y-1">
                  {(selected.members ?? []).map(member => (
                    <div key={member.userId} className={`flex items-center gap-2 rounded-lg border px-2 py-1.5 ${isDark ? 'border-gray-700' : 'border-gray-200'}`}>
                      <span className={`min-w-0 flex-1 truncate text-[11px] ${isDark ? 'text-gray-200' : 'text-gray-700'}`}>
                        {member.name || member.email}
                        {member.userId === user?.id ? '（我）' : ''}
                      </span>
                      {isOwner && member.role !== 'owner' ? (
                        <>
                          <select
                            value={member.role}
                            onChange={event => void changeRole(member.userId, event.target.value as 'editor' | 'viewer')}
                            disabled={busy === `role:${member.userId}`}
                            aria-label={`修改 ${member.name} 的角色`}
                            className={`rounded border px-1 py-0.5 text-[10px] ${isDark ? 'border-gray-600 bg-gray-900 text-gray-200' : 'border-gray-200 bg-white text-gray-700'}`}
                          >
                            <option value="viewer">只读</option>
                            <option value="editor">可编辑</option>
                          </select>
                          <button
                            type="button"
                            onClick={() => void removeMember(member.userId)}
                            disabled={busy === `remove:${member.userId}`}
                            className="text-red-500 hover:underline disabled:opacity-40"
                            aria-label={`移除 ${member.name}`}
                          >
                            <Trash2 size={11} />
                          </button>
                        </>
                      ) : (
                        <span className={`shrink-0 text-[10px] ${muted}`}>{ROLE_LABEL[member.role]}</span>
                      )}
                    </div>
                  ))}
                </div>

                {isOwner && (
                  <div className="mt-3 flex gap-1.5 border-t pt-3 dark:border-gray-800">
                    <input
                      value={inviteId}
                      onChange={event => setInviteId(event.target.value)}
                      placeholder="成员用户 UUID"
                      className={input}
                    />
                    <select
                      value={inviteRole}
                      onChange={event => setInviteRole(event.target.value as 'editor' | 'viewer')}
                      className={`rounded-lg border px-1.5 py-1.5 text-xs ${isDark ? 'border-gray-700 bg-gray-950 text-gray-200' : 'border-gray-200 bg-white text-gray-700'}`}
                      aria-label="邀请角色"
                    >
                      <option value="viewer">只读</option>
                      <option value="editor">可编辑</option>
                    </select>
                    <button
                      type="button"
                      onClick={() => void invite()}
                      disabled={!inviteId.trim() || busy === 'invite'}
                      className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-orange-600 px-2 text-xs text-white disabled:opacity-50"
                    >
                      {busy === 'invite' ? <Loader2 size={11} className="animate-spin" /> : <UserPlus size={11} />}邀请
                    </button>
                  </div>
                )}
              </>
            )}
          </section>
        </div>
      </div>
    </div>
  );
};

export default SpacesPage;
