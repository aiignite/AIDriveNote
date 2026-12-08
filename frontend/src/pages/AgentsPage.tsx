import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  AlertCircle,
  ArrowLeft,
  Bot,
  Check,
  CirclePause,
  Clock,
  Loader2,
  Pause,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Save,
  ShieldCheck,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import { useApp } from '../contexts/AppContext';
import ConfirmDialog from '../components/ConfirmDialog';
import { noteApi, noteFolderApi, noteTagApi, type Note, type NoteFolder, type NoteTag } from '../services/note/note';
import {
  agentApi,
  type AgentAction,
  type AgentDefinition,
  type AgentRun,
  type AgentTriggerInput,
  type AgentWritePolicy,
  type AgentWrite,
} from '../services/note/smartNotes';

interface AgentForm {
  name: string;
  description: string;
  instructions: string;
  skillIds: string;
  toolAllowlist: string;
  scopeType: AgentDefinition['scope']['type'];
  scopeId: string;
  writePolicy: AgentWritePolicy;
  model: string;
  maxTokens: string;
  maxToolCalls: string;
  triggerKind: 'none' | 'cron' | 'note_created' | 'clip_saved';
  cronExpr: string;
  timezone: string;
  debounceSeconds: string;
}

const blankForm: AgentForm = {
  name: '',
  description: '',
  instructions: '',
  skillIds: '',
  toolAllowlist: '',
  scopeType: 'all',
  scopeId: '',
  writePolicy: 'none',
  model: '',
  maxTokens: '4000',
  maxToolCalls: '8',
  triggerKind: 'none',
  cronExpr: '0 9 * * *',
  timezone: 'Asia/Shanghai',
  debounceSeconds: '0',
};

const WRITE_POLICY_LABELS: Record<AgentWritePolicy, string> = {
  none: '只读，不修改笔记',
  reversible_auto: '自动执行可逆写入',
  confirm_all: '所有写入均需确认',
};

const SCOPE_TYPE_LABELS: Record<AgentDefinition['scope']['type'], string> = {
  all: '全部可访问笔记',
  note: '单篇笔记',
  folder: '文件夹',
  tag: '标签',
};

const STATUS_LABELS: Record<string, string> = {
  active: '已启用',
  disabled: '已停用',
  pending: '等待中',
  queued: '排队中',
  running: '运行中',
  awaiting_confirm: '等待确认',
  succeeded: '成功',
  success: '成功',
  completed: '完成',
  failed: '失败',
  paused: '已暂停',
  reverted: '已撤销',
};

function messageOf(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function commaList(value: string): string[] {
  return [...new Set(value.split(/[,，\n]/).map(item => item.trim()).filter(Boolean))];
}

function timeLabel(value?: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false });
}

function statusClass(status: string): string {
  if (['running', 'pending', 'queued'].includes(status)) return 'bg-blue-100 text-blue-700 dark:bg-blue-950 dark:text-blue-300';
  if (['failed'].includes(status)) return 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300';
  if (['awaiting_confirm', 'paused'].includes(status)) return 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300';
  return 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300';
}

const AgentsPage: React.FC = () => {
  const { theme } = useApp();
  const isDark = theme === 'dark';
  const [agents, setAgents] = useState<AgentDefinition[]>([]);
  const [runs, setRuns] = useState<AgentRun[]>([]);
  const [scopeNotes, setScopeNotes] = useState<Note[]>([]);
  const [scopeFolders, setScopeFolders] = useState<NoteFolder[]>([]);
  const [scopeTags, setScopeTags] = useState<NoteTag[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [runsLoading, setRunsLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [runsError, setRunsError] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [editing, setEditing] = useState(false);
  const [isCreating, setIsCreating] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [form, setForm] = useState<AgentForm>(blankForm);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const loadAgents = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const list = await agentApi.list();
      const withTriggers = await Promise.all(list.map(async agent => ({
        ...agent,
        triggers: await agentApi.listTriggers(agent.id).catch(() => []),
      })));
      if (!mounted.current) return;
      setAgents(withTriggers);
      setSelectedId(prev => prev && withTriggers.some(agent => agent.id === prev) ? prev : withTriggers[0]?.id ?? null);
    } catch (err) {
      if (mounted.current) setLoadError(messageOf(err, '加载 Agent 失败'));
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, []);

  useEffect(() => { void loadAgents(); }, [loadAgents]);

  useEffect(() => {
    void Promise.all([
      noteApi.list({ limit: 200 }).then(r => r.items.filter(n => !n.isDeleted && !n.isEncrypted)).catch(() => [] as Note[]),
      noteFolderApi.list().then(f => f.filter(item => !item.isEncrypted)).catch(() => [] as NoteFolder[]),
      noteTagApi.list().catch(() => [] as NoteTag[]),
    ]).then(([nList, fList, tList]) => {
      if (!mounted.current) return;
      setScopeNotes(nList);
      setScopeFolders(fList);
      setScopeTags(tList);
    });
  }, []);

  const selected = useMemo(() => agents.find(agent => agent.id === selectedId) ?? null, [agents, selectedId]);
  const latestRun = runs[0] ?? null;

  const resolveScopeDisplayName = useCallback((scope?: AgentDefinition['scope']) => {
    if (!scope || scope.type === 'all') return '全部可访问笔记';
    const label = SCOPE_TYPE_LABELS[scope.type] ?? scope.type;
    if (!scope.id) return `${label} · 未设置`;
    if (scope.type === 'folder') {
      const folder = scopeFolders.find(item => item.id === scope.id);
      return `${label} · ${folder?.name ?? scope.id}`;
    }
    if (scope.type === 'tag') {
      const tag = scopeTags.find(item => item.id === scope.id);
      return `${label} · ${tag ? `#${tag.name}` : scope.id}`;
    }
    if (scope.type === 'note') {
      const note = scopeNotes.find(item => item.id === scope.id);
      return `${label} · ${note?.title || scope.id}`;
    }
    return `${label} · ${scope.id}`;
  }, [scopeFolders, scopeTags, scopeNotes]);

  const scopeOptions = useMemo(() => {
    if (form.scopeType === 'folder') {
      return scopeFolders.map(folder => ({ id: folder.id, label: folder.name }));
    }
    if (form.scopeType === 'tag') {
      return scopeTags.map(tag => ({ id: tag.id, label: `#${tag.name}` }));
    }
    if (form.scopeType === 'note') {
      return scopeNotes.map(note => ({ id: note.id, label: note.title || '无标题笔记' }));
    }
    return [];
  }, [form.scopeType, scopeFolders, scopeTags, scopeNotes]);

  const loadRuns = useCallback(async (agentId: string, quiet = false) => {
    if (!quiet) setRunsLoading(true);
    setRunsError('');
    try {
      const result = await agentApi.listRuns(agentId);
      const withActions = await Promise.all(result.map(async run => ({
        ...run,
        actions: await agentApi.listActions(run.id).catch(() => run.actions ?? []),
      })));
      if (mounted.current) setRuns(withActions);
    } catch (err) {
      if (mounted.current) setRunsError(messageOf(err, '加载运行记录失败'));
    } finally {
      if (mounted.current) setRunsLoading(false);
    }
  }, []);

  useEffect(() => {
    setRuns([]);
    setError('');
    setNotice('');
    setEditing(false);
    setIsCreating(false);
    if (selectedId) void loadRuns(selectedId);
  }, [selectedId, loadRuns]);

  const hasActiveRun = runs.some(run => ['pending', 'queued', 'running', 'awaiting_confirm'].includes(run.status));
  useEffect(() => {
    if (!selectedId || !hasActiveRun) return;
    const timer = window.setInterval(() => { void loadRuns(selectedId, true); }, 5000);
    return () => window.clearInterval(timer);
  }, [selectedId, hasActiveRun, loadRuns]);

  const updateForm = <K extends keyof AgentForm>(key: K, value: AgentForm[K]) => {
    setForm(prev => ({ ...prev, [key]: value }));
  };

  const beginCreate = () => {
    setForm(blankForm);
    setIsCreating(true);
    setEditing(true);
    setError('');
  };

  const beginEdit = () => {
    if (!selected) return;
    const trigger = selected.triggers?.[0];
    setForm({
      name: selected.name,
      description: selected.description ?? '',
      instructions: selected.instructions,
      skillIds: selected.skillIds.join(', '),
      toolAllowlist: selected.toolAllowlist.join(', '),
      scopeType: selected.scope?.type ?? 'all',
      scopeId: selected.scope?.id ?? '',
      writePolicy: selected.writePolicy,
      model: selected.model ?? '',
      maxTokens: String(selected.budget?.maxTokens ?? 4000),
      maxToolCalls: String(selected.budget?.maxToolCalls ?? 8),
      triggerKind: trigger?.kind === 'cron' || trigger?.kind === 'note_created' || trigger?.kind === 'clip_saved' ? trigger.kind : 'none',
      cronExpr: trigger?.cronExpr ?? '0 9 * * *',
      timezone: trigger?.timezone ?? 'Asia/Shanghai',
      debounceSeconds: String(trigger?.debounceSeconds ?? 0),
    });
    setIsCreating(false);
    setEditing(true);
    setError('');
  };

  const saveAgent = async () => {
    if (!form.name.trim() || !form.instructions.trim()) {
      setError('Agent 名称和任务说明不能为空');
      return;
    }
    if (form.scopeType !== 'all' && !form.scopeId.trim()) {
      setError(`限定范围时请选择具体的${SCOPE_TYPE_LABELS[form.scopeType]}`);
      return;
    }
    if (form.triggerKind === 'cron' && !form.cronExpr.trim()) {
      setError('定时 Agent 需要填写 Cron 表达式');
      return;
    }
    const maxTokens = Number(form.maxTokens);
    const maxToolCalls = Number(form.maxToolCalls);
    if (!Number.isFinite(maxTokens) || maxTokens < 1 || !Number.isFinite(maxToolCalls) || maxToolCalls < 1) {
      setError('Token 和工具调用预算必须是正整数');
      return;
    }
    const triggers: AgentTriggerInput[] = form.triggerKind === 'none' ? [] : [{
      kind: form.triggerKind,
      cronExpr: form.triggerKind === 'cron' ? form.cronExpr.trim() : null,
      timezone: form.timezone.trim() || 'Asia/Shanghai',
      debounceSeconds: Math.max(0, Number(form.debounceSeconds) || 0),
      enabled: true,
    }];
    const payload: AgentWrite = {
      name: form.name.trim(),
      description: form.description.trim() || null,
      instructions: form.instructions.trim(),
      skillIds: commaList(form.skillIds),
      toolAllowlist: commaList(form.toolAllowlist),
      scope: form.scopeType === 'all' ? { type: 'all' } : { type: form.scopeType, id: form.scopeId.trim() },
      writePolicy: form.writePolicy,
      budget: { maxTokens, maxToolCalls },
      model: form.model.trim() || null,
      triggers,
    };
    setBusy('save');
    setError('');
    try {
      const updatingExisting = Boolean(selectedId && !isCreating);
      const saved = updatingExisting ? await agentApi.update(selectedId!, payload) : await agentApi.create(payload);
      setAgents(prev => updatingExisting ? prev.map(agent => agent.id === selectedId ? saved : agent) : [saved, ...prev]);
      setSelectedId(saved.id);
      setEditing(false);
      setIsCreating(false);
      setNotice('Agent 已保存');
    } catch (err) {
      setError(messageOf(err, '保存 Agent 失败'));
    } finally {
      if (mounted.current) setBusy('');
    }
  };

  const toggleEnabled = async () => {
    if (!selected) return;
    setBusy('toggle');
    setError('');
    try {
      const saved = await agentApi.update(selected.id, { enabled: !selected.enabled });
      setAgents(prev => prev.map(agent => agent.id === saved.id ? saved : agent));
      setNotice(saved.enabled ? 'Agent 已启用' : 'Agent 已暂停');
    } catch (err) {
      setError(messageOf(err, '切换 Agent 状态失败'));
    } finally {
      if (mounted.current) setBusy('');
    }
  };

  const runAgent = async () => {
    if (!selected) return;
    setBusy('run');
    setError('');
    setNotice('');
    try {
      const run = await agentApi.run(selected.id);
      setRuns(prev => [run, ...prev.filter(item => item.id !== run.id)]);
      await loadRuns(selected.id, true);
      setNotice('已创建手动运行，可在下方活动记录查看进度');
    } catch (err) {
      setError(messageOf(err, '启动运行失败'));
    } finally {
      if (mounted.current) setBusy('');
    }
  };

  const deleteAgent = async () => {
    if (!selected) return;
    setBusy('delete');
    setError('');
    try {
      await agentApi.remove(selected.id);
      setAgents(prev => prev.filter(agent => agent.id !== selected.id));
      setSelectedId(agents.find(agent => agent.id !== selected.id)?.id ?? null);
      setNotice('Agent 已删除');
    } catch (err) {
      setError(messageOf(err, '删除 Agent 失败'));
    } finally {
      if (mounted.current) setBusy('');
    }
  };

  const confirmAction = async (run: AgentRun, action: AgentAction, confirmed: boolean) => {
    setBusy(action.id);
    setError('');
    try {
      const updated = await agentApi.confirmAction(run.id, action.id, confirmed);
      setRuns(prev => prev.map(item => item.id === run.id ? {
        ...item,
        actions: item.actions?.map(entry => entry.id === action.id ? updated : entry),
        status: confirmed ? item.status : 'cancelled',
      } : item));
      setNotice(`动作 #${action.seq} 已${confirmed ? '确认执行' : '拒绝'}`);
      void loadRuns(run.agentId, true);
    } catch (err) {
      setError(messageOf(err, '确认动作失败'));
    } finally {
      if (mounted.current) setBusy('');
    }
  };

  const undoAction = async (run: AgentRun, action: AgentAction) => {
    setBusy(action.id);
    setError('');
    try {
      const reverted = await agentApi.undoAction(action.id);
      setRuns(prev => prev.map(item => item.id === run.id ? {
        ...item,
        actions: item.actions?.map(entry => entry.id === action.id ? reverted : entry),
      } : item));
      setNotice(`动作 #${action.seq} 已撤销`);
    } catch (err) {
      setError(messageOf(err, '撤销动作失败'));
    } finally {
      if (mounted.current) setBusy('');
    }
  };

  const inputClass = `w-full rounded-lg border px-3 py-2 text-sm outline-none focus:border-orange-500 focus:ring-2 focus:ring-orange-100 ${isDark ? 'border-zinc-700 bg-zinc-900 text-zinc-100' : 'border-gray-200 bg-white text-gray-900'}`;
  const primaryClass = 'inline-flex items-center justify-center gap-1.5 rounded-lg bg-orange-600 px-3 py-2 text-sm font-medium text-white hover:bg-orange-700 disabled:opacity-50';
  const secondaryClass = `inline-flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-sm font-medium disabled:opacity-50 ${isDark ? 'border-zinc-700 text-zinc-200 hover:bg-zinc-800' : 'border-gray-200 text-gray-700 hover:bg-gray-50'}`;

  return (
    <div className={`h-full min-h-0 overflow-y-auto p-4 sm:p-6 ${isDark ? 'bg-zinc-950' : 'bg-slate-50'}`}>
      <div className="mx-auto max-w-7xl">
        <div className="mb-5 flex items-center gap-3">
          <Link to="/notes" className={secondaryClass} aria-label="返回笔记"><ArrowLeft size={16} /></Link>
          <div>
            <h1 className={`flex items-center gap-2 text-xl font-bold ${isDark ? 'text-white' : 'text-gray-900'}`}>
              <Bot size={22} className="text-orange-500" />后台 Agent
            </h1>
            <p className={`mt-1 text-xs ${isDark ? 'text-zinc-400' : 'text-gray-500'}`}>
              按计划或事件整理知识；每次写入都有运行记录，可追溯并一键撤销。
            </p>
          </div>
          <button type="button" className={`${primaryClass} ml-auto`} onClick={beginCreate}><Plus size={15} />创建 Agent</button>
        </div>
        {loadError && <div className="mb-4 flex items-center gap-2 rounded-lg bg-red-50 p-3 text-sm text-red-700 dark:bg-red-950/40 dark:text-red-300" role="alert"><AlertCircle size={16} />{loadError}<button type="button" className="ml-auto underline" onClick={() => void loadAgents()}>重试</button></div>}
        {notice && <div className="mb-4 flex items-center gap-2 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300" role="status"><Check size={15} />{notice}</div>}

        {loading ? <div className="flex items-center justify-center py-24 text-gray-500" role="status"><Loader2 className="mr-2 animate-spin text-orange-500" />正在加载 Agent…</div> : (
          <div className="grid gap-5 lg:grid-cols-[300px_minmax(0,1fr)]">
            <aside className={`rounded-xl border p-3 ${isDark ? 'border-zinc-800 bg-zinc-900' : 'border-gray-200 bg-white'}`}>
              <h2 className={`mb-3 px-2 text-xs font-semibold ${isDark ? 'text-zinc-400' : 'text-gray-500'}`}>我的 Agent · <span className="tabular-nums">{agents.length}</span></h2>
              {!agents.length ? <div className="px-3 py-12 text-center"><Bot size={34} className="mx-auto text-gray-300 dark:text-zinc-700" /><p className="mt-3 text-sm text-gray-500">还没有 Agent</p><p className="mt-1 text-xs text-gray-400">创建一个只读整理助手开始。</p></div> : agents.map(agent => (
                <button key={agent.id} type="button" onClick={() => setSelectedId(agent.id)} className={`mb-2 w-full rounded-lg border p-3 text-left transition-colors ${selectedId === agent.id ? 'border-orange-300 bg-orange-50 dark:border-orange-800 dark:bg-orange-950/40' : isDark ? 'border-zinc-800 hover:bg-zinc-800' : 'border-gray-200 hover:bg-gray-50'}`}>
                  <div className="flex items-center gap-2"><span className={`h-2 w-2 rounded-full ${agent.enabled ? 'bg-emerald-500' : 'bg-gray-400'}`} /><span className={`truncate text-sm font-medium ${isDark ? 'text-zinc-100' : 'text-gray-900'}`}>{agent.name}</span></div>
                  <div className="mt-2 flex items-center justify-between"><span className="text-[11px] text-gray-500">{agent.writePolicy === 'none' ? '只读' : agent.writePolicy === 'confirm_all' ? '写入需确认' : '可逆自动写入'}</span><span className={`rounded px-1.5 py-0.5 text-[10px] ${agent.enabled ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300' : 'bg-gray-100 text-gray-500 dark:bg-zinc-800'}`}>{agent.enabled ? '已启用' : '已暂停'}</span></div>
                  {agent.consecutiveFailures > 0 && <p className="mt-2 tabular-nums text-[11px] text-red-600">连续失败 {agent.consecutiveFailures} 次</p>}
                </button>
              ))}
            </aside>

            <main className="min-w-0 space-y-5">
              {editing ? (
                <section className={`rounded-xl border p-5 ${isDark ? 'border-zinc-800 bg-zinc-900' : 'border-gray-200 bg-white'}`}>
                  <div className="mb-4 flex items-center justify-between"><h2 className={`font-semibold ${isDark ? 'text-white' : 'text-gray-900'}`}>{!isCreating && selectedId ? '编辑 Agent' : '创建 Agent'}</h2><button type="button" className="text-sm text-gray-500" onClick={() => { setEditing(false); setIsCreating(false); }}>取消</button></div>
                  {error && <p className="mb-4 rounded-lg bg-red-50 p-3 text-xs text-red-700 dark:bg-red-950/40 dark:text-red-300" role="alert">{error}</p>}
                  <div className="grid gap-4 md:grid-cols-2">
                    <div><label className="mb-1.5 block text-xs text-gray-500">名称</label><input value={form.name} onChange={event => updateForm('name', event.target.value)} className={inputClass} maxLength={100} placeholder="例如：每日研究回顾" /></div>
                    <div><label className="mb-1.5 block text-xs text-gray-500">模型（留空跟随默认）</label><input value={form.model} onChange={event => updateForm('model', event.target.value)} className={inputClass} placeholder="模型名称或 ID" /></div>
                  </div>
                  <label className="mb-1.5 mt-4 block text-xs text-gray-500">说明</label><input value={form.description} onChange={event => updateForm('description', event.target.value)} className={inputClass} placeholder="这个 Agent 负责什么？" />
                  <label className="mb-1.5 mt-4 block text-xs text-gray-500">任务说明</label><textarea value={form.instructions} onChange={event => updateForm('instructions', event.target.value)} className={`${inputClass} min-h-[110px]`} placeholder="明确目标、输出格式和不能做的事情…" />
                  <div className="mt-4 grid gap-4 md:grid-cols-2">
                    <div><label className="mb-1.5 block text-xs text-gray-500">技能 ID（逗号分隔）</label><input value={form.skillIds} onChange={event => updateForm('skillIds', event.target.value)} className={inputClass} /></div>
                    <div><label className="mb-1.5 block text-xs text-gray-500">工具白名单（逗号分隔，留空为不允许工具）</label><input value={form.toolAllowlist} onChange={event => updateForm('toolAllowlist', event.target.value)} className={inputClass} /></div>
                  </div>
                  <div className="mt-4 rounded-lg border border-gray-200 p-3 dark:border-zinc-700">
                    <h3 className="mb-3 flex items-center gap-1.5 text-xs font-semibold text-gray-600 dark:text-zinc-300"><ShieldCheck size={14} className="text-orange-500" />权限与预算</h3>
                    <label className="mb-1.5 block text-xs text-gray-500">写入策略</label><select value={form.writePolicy} onChange={event => updateForm('writePolicy', event.target.value as AgentWritePolicy)} className={inputClass}>{Object.entries(WRITE_POLICY_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
                    <div className="mt-3 grid gap-3 md:grid-cols-2">
                      <div>
                        <label className="mb-1.5 block text-xs text-gray-500">范围类型</label>
                        <select
                          value={form.scopeType}
                          onChange={event => {
                            const nextType = event.target.value as AgentForm['scopeType'];
                            setForm(prev => ({ ...prev, scopeType: nextType, scopeId: '' }));
                          }}
                          className={inputClass}
                        >
                          <option value="all">全部可访问笔记</option>
                          <option value="folder">指定文件夹</option>
                          <option value="tag">指定标签</option>
                          <option value="note">单篇笔记</option>
                        </select>
                      </div>
                      {form.scopeType !== 'all' && (
                        <div>
                          <label className="mb-1.5 block text-xs text-gray-500">选择{SCOPE_TYPE_LABELS[form.scopeType]}</label>
                          <select
                            aria-label={`选择${SCOPE_TYPE_LABELS[form.scopeType]}`}
                            value={form.scopeId}
                            onChange={event => updateForm('scopeId', event.target.value)}
                            className={inputClass}
                          >
                            <option value="">请选择{SCOPE_TYPE_LABELS[form.scopeType]}…</option>
                            {form.scopeId && !scopeOptions.some(opt => opt.id === form.scopeId) && (
                              <option value={form.scopeId}>当前已绑定项（{form.scopeId}）</option>
                            )}
                            {scopeOptions.map(option => (
                              <option key={option.id} value={option.id}>{option.label}</option>
                            ))}
                          </select>
                        </div>
                      )}
                      <div><label className="mb-1.5 block text-xs text-gray-500">单次 Token 预算</label><input type="number" min={1} value={form.maxTokens} onChange={event => updateForm('maxTokens', event.target.value)} className={`${inputClass} tabular-nums`} /></div>
                      <div><label className="mb-1.5 block text-xs text-gray-500">单次工具调用上限</label><input type="number" min={1} value={form.maxToolCalls} onChange={event => updateForm('maxToolCalls', event.target.value)} className={`${inputClass} tabular-nums`} /></div>
                    </div>
                  </div>
                  <div className="mt-4 rounded-lg border border-gray-200 p-3 dark:border-zinc-700">
                    <h3 className="mb-3 flex items-center gap-1.5 text-xs font-semibold text-gray-600 dark:text-zinc-300"><Clock size={14} className="text-orange-500" />触发器</h3>
                    <select value={form.triggerKind} onChange={event => updateForm('triggerKind', event.target.value as AgentForm['triggerKind'])} className={inputClass}><option value="none">仅手动运行</option><option value="cron">定时运行</option><option value="note_created">新笔记</option><option value="clip_saved">剪藏保存</option></select>
                    {form.triggerKind === 'cron' && <div className="mt-3 grid gap-3 md:grid-cols-2"><div><label className="mb-1.5 block text-xs text-gray-500">Cron 表达式</label><input value={form.cronExpr} onChange={event => updateForm('cronExpr', event.target.value)} className={inputClass} /></div><div><label className="mb-1.5 block text-xs text-gray-500">时区</label><input value={form.timezone} onChange={event => updateForm('timezone', event.target.value)} className={inputClass} /></div></div>}
                    {['note_created', 'clip_saved'].includes(form.triggerKind) && <div className="mt-3"><label className="mb-1.5 block text-xs text-gray-500">事件防抖（秒）</label><input type="number" min={0} value={form.debounceSeconds} onChange={event => updateForm('debounceSeconds', event.target.value)} className={`${inputClass} tabular-nums`} /></div>}
                  </div>
                  <div className="mt-5 flex justify-end"><button type="button" className={primaryClass} disabled={busy === 'save'} onClick={() => void saveAgent()}>{busy === 'save' ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />}保存 Agent</button></div>
                </section>
              ) : selected ? (
                <>
                  <section className={`rounded-xl border p-5 ${isDark ? 'border-zinc-800 bg-zinc-900' : 'border-gray-200 bg-white'}`}>
                    <div className="flex flex-wrap items-start gap-3"><div className="min-w-0 flex-1"><div className="flex items-center gap-2"><h2 className={`truncate text-lg font-semibold ${isDark ? 'text-white' : 'text-gray-900'}`}>{selected.name}</h2><span className={`rounded px-2 py-0.5 text-[10px] ${statusClass(selected.status)}`}>{STATUS_LABELS[selected.status] ?? selected.status}</span></div><p className={`mt-1 whitespace-pre-wrap text-sm ${isDark ? 'text-zinc-400' : 'text-gray-500'}`}>{selected.description || '暂无说明'}</p></div><button type="button" className={secondaryClass} onClick={beginEdit}><Pencil size={14} />编辑</button><button type="button" className={secondaryClass} disabled={busy === 'toggle'} onClick={() => void toggleEnabled()}>{busy === 'toggle' ? <Loader2 size={14} className="animate-spin" /> : selected.enabled ? <Pause size={14} /> : <Play size={14} />}{selected.enabled ? '暂停' : '启用'}</button><button type="button" className={secondaryClass} disabled={busy === 'delete'} onClick={() => setConfirmDeleteOpen(true)} aria-label="删除 Agent"><Trash2 size={14} /></button></div>
                    <p className={`mt-4 whitespace-pre-wrap rounded-lg p-3 text-sm leading-relaxed ${isDark ? 'bg-zinc-800 text-zinc-300' : 'bg-gray-50 text-gray-700'}`}>{selected.instructions}</p>
                    <div className="mt-4 grid gap-3 text-xs sm:grid-cols-3"><div className={`rounded-lg p-3 ${isDark ? 'bg-zinc-800' : 'bg-gray-50'}`}><p className="text-gray-500">写入策略</p><p className="mt-1 font-medium text-gray-800 dark:text-zinc-200">{WRITE_POLICY_LABELS[selected.writePolicy]}</p></div><div className={`rounded-lg p-3 ${isDark ? 'bg-zinc-800' : 'bg-gray-50'}`}><p className="text-gray-500">范围</p><p className="mt-1 truncate font-medium text-gray-800 dark:text-zinc-200" title={resolveScopeDisplayName(selected.scope)}>{resolveScopeDisplayName(selected.scope)}</p></div><div className={`rounded-lg p-3 ${isDark ? 'bg-zinc-800' : 'bg-gray-50'}`}><p className="text-gray-500">预算</p><p className="mt-1 tabular-nums font-medium text-gray-800 dark:text-zinc-200">{String(selected.budget?.maxTokens ?? '—')} tokens · {String(selected.budget?.maxToolCalls ?? '—')} 次工具</p></div></div>
                    <div className="mt-3 grid gap-2 text-[11px] sm:grid-cols-2" aria-label="预算使用情况">
                      {([
                        ['Token', latestRun?.tokens ?? 0, Number(selected.budget?.maxTokens ?? 0)],
                        ['工具调用', latestRun?.toolCalls ?? 0, Number(selected.budget?.maxToolCalls ?? 0)],
                      ] as Array<[string, number, number]>).map(([label, used, limit]) => {
                        const ratio = limit > 0 ? Math.min(1, used / limit) : 0;
                        return (
                          <div key={label} className={`rounded-lg p-2.5 ${isDark ? 'bg-zinc-800' : 'bg-gray-50'}`}>
                            <div className="flex items-center justify-between"><span className="text-gray-500">{label}</span><span className="tabular-nums text-gray-600 dark:text-zinc-300">{used} / {limit || '—'}</span></div>
                            <div className={`mt-1.5 h-1.5 overflow-hidden rounded-full ${isDark ? 'bg-zinc-700' : 'bg-gray-200'}`}>
                              <div className={`h-full rounded-full ${ratio >= 1 ? 'bg-red-500' : ratio >= 0.8 ? 'bg-amber-500' : 'bg-emerald-500'}`} style={{ width: `${Math.round(ratio * 100)}%` }} />
                            </div>
                          </div>
                        );
                      })}
                      <p className={`tabular-nums rounded-lg p-2.5 ${isDark ? 'bg-zinc-800 text-zinc-400' : 'bg-gray-50 text-gray-500'} sm:col-span-2`}>
                        连续失败 {selected.consecutiveFailures} / {String(selected.budget?.failurePauseAfter ?? '—')} 次后自动暂停
                      </p>
                    </div>
                    <div className="mt-4 flex items-center gap-2"><button type="button" className={primaryClass} disabled={!selected.enabled || busy === 'run'} onClick={() => void runAgent()}>{busy === 'run' ? <Loader2 size={15} className="animate-spin" /> : <Play size={15} />}立即运行</button><span className="text-xs text-gray-500">工具：{selected.toolAllowlist.length ? selected.toolAllowlist.join('、') : '无'}</span></div>
                    {error && <p className="mt-4 rounded-lg bg-red-50 p-3 text-xs text-red-700 dark:bg-red-950/40 dark:text-red-300" role="alert">{error}</p>}
                  </section>

                  <section className={`rounded-xl border p-5 ${isDark ? 'border-zinc-800 bg-zinc-900' : 'border-gray-200 bg-white'}`}>
                    <div className="mb-4 flex items-center justify-between"><h3 className={`flex items-center gap-2 text-sm font-semibold ${isDark ? 'text-white' : 'text-gray-900'}`}><Activity size={16} className="text-orange-500" />活动记录</h3><button type="button" className={secondaryClass} disabled={runsLoading} onClick={() => void loadRuns(selected.id)}>{runsLoading ? <Loader2 size={13} className="animate-spin" /> : <RotateCcw size={13} />}刷新</button></div>
                    {runsError ? <p className="rounded-lg bg-red-50 p-3 text-xs text-red-700 dark:bg-red-950/40 dark:text-red-300" role="alert">{runsError}</p> : runsLoading && !runs.length ? <div className="flex items-center justify-center py-10 text-gray-500" role="status"><Loader2 className="mr-2 animate-spin text-orange-500" size={17} />加载运行记录…</div> : !runs.length ? <div className="py-10 text-center"><CirclePause size={30} className="mx-auto text-gray-300 dark:text-zinc-700" /><p className="mt-3 text-sm text-gray-500">还没有运行记录</p><p className="mt-1 text-xs text-gray-400">手动运行后，这里会显示状态和可撤销动作。</p></div> : (
                      <div className="space-y-3">
                        {runs.map(run => (
                          <article key={run.id} className={`rounded-lg border p-3 ${isDark ? 'border-zinc-700 bg-zinc-800/50' : 'border-gray-200 bg-gray-50'}`}>
                            <div className="flex flex-wrap items-center gap-2"><span className={`rounded px-2 py-0.5 text-[10px] ${statusClass(run.status)}`}>{STATUS_LABELS[run.status] ?? run.status}</span><span className="tabular-nums text-xs text-gray-500">{run.kind === 'manual' ? '手动运行' : run.kind} · {timeLabel(run.startedAt || run.scheduledAt || run.createdAt)}</span><span className="tabular-nums ml-auto text-[11px] text-gray-500">{run.tokens} tokens · {run.toolCalls} 次工具</span></div>
                            {run.error && <p className="mt-2 text-xs text-red-600">{run.error}</p>}
                            {!!run.actions?.length ? <div className="mt-3 space-y-2">{run.actions.map(action => (
                              <div key={action.id} className={`rounded border p-2 text-xs ${isDark ? 'border-zinc-700' : 'border-gray-200'}`}>
                                <div className="flex flex-wrap items-center gap-2"><Wrench size={12} className="text-orange-500" /><span className="font-medium text-gray-800 dark:text-zinc-200">#{action.seq} {action.toolName}</span><span className="text-gray-500">{STATUS_LABELS[action.status] ?? action.status}</span>{action.revertedAt && <span className="text-emerald-600">已撤销</span>}{!action.revertedAt && action.status === 'awaiting_confirm' && (<span className="ml-auto flex items-center gap-2"><button type="button" className="inline-flex items-center gap-1 text-emerald-600 disabled:opacity-50" disabled={busy === action.id} onClick={() => void confirmAction(run, action, true)}>{busy === action.id ? <Loader2 size={11} className="animate-spin" /> : <Check size={11} />}确认执行</button><button type="button" className="inline-flex items-center gap-1 text-red-600 disabled:opacity-50" disabled={busy === action.id} onClick={() => void confirmAction(run, action, false)}><X size={11} />拒绝</button></span>)}{!action.revertedAt && ['succeeded', 'success', 'completed', 'applied'].includes(action.status) && <button type="button" className="ml-auto inline-flex items-center gap-1 text-orange-600 disabled:opacity-50" disabled={busy === action.id} onClick={() => void undoAction(run, action)}>{busy === action.id ? <Loader2 size={11} className="animate-spin" /> : <RotateCcw size={11} />}撤销</button>}</div>
                                <pre className="mt-2 max-h-32 overflow-auto whitespace-pre-wrap text-[10px] text-gray-500">{JSON.stringify(action.arguments, null, 2)}</pre>
                                {action.error && <p className="mt-1 text-red-600">{action.error}</p>}
                              </div>
                            ))}</div> : <p className="mt-2 text-[11px] text-gray-400">暂无工具动作</p>}
                          </article>
                        ))}
                      </div>
                    )}
                  </section>
                </>
              ) : (
                <section className={`rounded-xl border border-dashed p-12 text-center ${isDark ? 'border-zinc-700 bg-zinc-900' : 'border-gray-300 bg-white'}`}><Bot size={40} className="mx-auto text-gray-300 dark:text-zinc-700" /><h2 className="mt-4 text-sm font-medium text-gray-700 dark:text-zinc-300">创建第一个后台 Agent</h2><p className="mt-2 text-xs text-gray-500">从只读模式开始，确认运行效果后再开放可逆写入。</p><button type="button" className={`${primaryClass} mt-5`} onClick={beginCreate}><Plus size={15} />创建 Agent</button></section>
              )}
            </main>
          </div>
        )}
      </div>

      <ConfirmDialog
        isOpen={confirmDeleteOpen}
        onClose={() => setConfirmDeleteOpen(false)}
        onConfirm={() => {
          setConfirmDeleteOpen(false);
          void deleteAgent();
        }}
        title="删除后台 Agent"
        message={`确定删除 Agent「${selected?.name ?? ''}」吗？历史运行记录也将一并停止调度。`}
        confirmLabel="确认删除"
        variant="danger"
      />
    </div>
  );
};

export default AgentsPage;
