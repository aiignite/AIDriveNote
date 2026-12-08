import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Check, ListTodo, Loader2 } from 'lucide-react';
import { dailyApi, getLocalDateKey, type DailyTask } from '../services/note/daily';
import type { DailyPeriod } from '../services/note/capture';
import { useApp } from '../contexts/AppContext';
import { NoteInsightsEmbedded } from '../components/note/NoteInsightsPanel';

/** 日志正文上方的今日待办；勾选直接调用任务索引接口并乐观更新。 */
export const DailyTasksPanel: React.FC<{ date: string }> = ({ date }) => {
  const { theme } = useApp();
  const [tasks, setTasks] = useState<DailyTask[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [pending, setPending] = useState<Set<string>>(new Set());

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setTasks(await dailyApi.tasks(date));
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载今日待办失败');
    } finally {
      setLoading(false);
    }
  }, [date]);

  useEffect(() => { void load(); }, [load]);

  const toggle = async (task: DailyTask) => {
    if (pending.has(task.id)) return;
    setPending(current => new Set(current).add(task.id));
    setTasks(current => current.map(item => item.id === task.id ? { ...item, done: !task.done } : item));
    try {
      const updated = await dailyApi.toggleTask(task.id, !task.done);
      if (updated) setTasks(current => current.map(item => item.id === task.id ? { ...item, ...updated } : item));
    } catch (err) {
      setTasks(current => current.map(item => item.id === task.id ? task : item));
      setError(err instanceof Error ? err.message : '更新待办失败');
    } finally {
      setPending(current => { const next = new Set(current); next.delete(task.id); return next; });
    }
  };

  const remaining = tasks.filter(task => !task.done).length;
  return (
    <section className={`shrink-0 border-b px-[var(--app-gutter)] py-2 ${theme === 'dark' ? 'border-gray-700 bg-gray-800' : 'border-gray-200 bg-white'}`} aria-label="今日待办">
      <div className="flex items-center justify-between gap-2">
        <h2 className={`inline-flex items-center gap-1.5 text-xs font-semibold ${theme === 'dark' ? 'text-gray-200' : 'text-gray-700'}`}><ListTodo size={14} className="text-orange-500" /> 今日待办 <span className="font-normal text-gray-400">{remaining} 项未完成</span></h2>
        <button type="button" onClick={() => void load()} className={`text-[11px] ${theme === 'dark' ? 'text-gray-400 hover:text-gray-200' : 'text-gray-500 hover:text-gray-700'}`}>刷新</button>
      </div>
      {error && <p role="alert" className="mt-1 text-[11px] text-red-500">{error}</p>}
      {loading ? <p className="mt-1 text-[11px] text-gray-400">加载中…</p> : tasks.length === 0 ? (
        <p className={`mt-1 text-[11px] ${theme === 'dark' ? 'text-gray-500' : 'text-gray-400'}`}>暂无待办，在日志中写 - [ ] 待办事项即可。</p>
      ) : (
        <div className="mt-1 flex max-h-32 flex-wrap gap-x-5 gap-y-1 overflow-y-auto">
          {tasks.map(task => (
            <label key={task.id} className={`inline-flex max-w-full items-center gap-1.5 text-xs ${pending.has(task.id) ? 'opacity-60' : ''} ${theme === 'dark' ? 'text-gray-300' : 'text-gray-600'}`}>
              <input type="checkbox" checked={task.done} disabled={pending.has(task.id)} onChange={() => void toggle(task)} className="h-3.5 w-3.5 accent-orange-600" />
              <span className={`truncate ${task.done ? 'line-through opacity-50' : ''}`}>{task.text}</span>
              {task.done && <Check size={11} className="text-emerald-500" />}
            </label>
          ))}
        </div>
      )}
    </section>
  );
};

/** 今天只是日志入口；正文始终由 /note/:id 的现有编辑器承载。 */
const TodayPage: React.FC = () => {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { theme } = useApp();
  const [error, setError] = useState('');
  const started = useRef('');
  const requestedDate = params.get('date') ?? '';
  const date = /^\d{4}-\d{2}-\d{2}$/.test(requestedDate) ? requestedDate : getLocalDateKey();
  const requestedPeriod = params.get('period');
  const period: DailyPeriod = requestedPeriod === 'weekly' || requestedPeriod === 'monthly'
    ? requestedPeriod
    : 'daily';
  const periodLabels: Record<DailyPeriod, string> = { daily: '日志', weekly: '周记', monthly: '月记' };

  const selectPeriod = (next: DailyPeriod) => {
    const search = new URLSearchParams(params);
    if (next === 'daily') search.delete('period');
    else search.set('period', next);
    navigate(`/today${search.toString() ? `?${search}` : ''}`);
  };

  const open = useCallback(async () => {
    setError('');
    try {
      const note = await dailyApi.ensure(date, { period });
      navigate(`/note/${note.id}?daily=${encodeURIComponent(date)}&period=${period}`, { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : `打开${periodLabels[period]}失败`);
    }
  }, [date, navigate, period]);

  useEffect(() => {
    const key = `${date}:${period}`;
    if (started.current === key) return;
    started.current = key;
    void open();
  }, [open, date, period]);

  return (
    <div className={`flex h-full flex-col items-center justify-center gap-3 text-sm ${theme === 'dark' ? 'bg-gray-900 text-gray-300' : 'bg-gray-50 text-gray-600'}`}>
      <div className="flex items-center gap-1 rounded-lg border p-1" role="tablist" aria-label="周期日志类型">
        {(Object.keys(periodLabels) as DailyPeriod[]).map(value => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={period === value}
            onClick={() => selectPeriod(value)}
            className={`rounded-md px-3 py-1 text-xs ${period === value
              ? 'bg-orange-600 text-white'
              : theme === 'dark' ? 'text-gray-300 hover:bg-gray-800' : 'text-gray-600 hover:bg-white'}`}
          >
            {periodLabels[value]}
          </button>
        ))}
      </div>
      {!error && <Loader2 size={22} className="animate-spin text-orange-500" />}
      <p>{error || `正在打开${periodLabels[period]}…`}</p>
      {error && (
        <button type="button" onClick={() => void open()} className="rounded-lg bg-orange-600 px-4 py-2 text-white hover:bg-orange-700">
          重试
        </button>
      )}
    </div>
  );
};

export default TodayPage;
