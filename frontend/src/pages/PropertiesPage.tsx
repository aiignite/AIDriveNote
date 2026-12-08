import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  Columns3,
  FileText,
  Loader2,
  Plus,
  Save,
  Search,
  SlidersHorizontal,
  Table2,
  Trash2,
} from 'lucide-react';
import { useApp } from '../contexts/AppContext';
import { noteApi, type Note } from '../services/note/note';
import { notePropertyApi, type PropertyRow, type TagSchema } from '../services/note/smartNotes';

type PropertyValue = string | number | boolean | null | unknown[] | Record<string, unknown>;
type QueryView = 'table' | 'board';

interface PropertyEntry {
  id: number;
  key: string;
  value: string;
}

function messageOf(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function formatValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

function parseValue(raw: string): PropertyValue {
  const value = raw.trim();
  if (!value) return null;
  try {
    return JSON.parse(value) as PropertyValue;
  } catch {
    return value;
  }
}

function propertyColumns(rows: PropertyRow[], explicit?: string[]): string[] {
  if (explicit?.length) return explicit;
  const keys = new Set<string>();
  rows.forEach(row => Object.keys(row.properties ?? {}).forEach(key => keys.add(key)));
  return [...keys];
}

const PropertiesPage: React.FC = () => {
  const { theme } = useApp();
  const isDark = theme === 'dark';
  const [notes, setNotes] = useState<Note[]>([]);
  const [rows, setRows] = useState<PropertyRow[]>([]);
  const [columns, setColumns] = useState<string[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [filter, setFilter] = useState('status:open');
  const [view, setView] = useState<QueryView>('table');
  const [boardKey, setBoardKey] = useState('status');
  const [notesLoading, setNotesLoading] = useState(true);
  const [queryLoading, setQueryLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [queryError, setQueryError] = useState('');
  const [selectedNoteId, setSelectedNoteId] = useState('');
  const [entries, setEntries] = useState<PropertyEntry[]>([]);
  const [propertiesLoading, setPropertiesLoading] = useState(false);
  const [propertyError, setPropertyError] = useState('');
  const [saving, setSaving] = useState(false);
  const [schemaText, setSchemaText] = useState('[]');
  const [schemaLoading, setSchemaLoading] = useState(true);
  const [schemaError, setSchemaError] = useState('');
  const [schemaSaving, setSchemaSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const nextEntryId = useRef(1);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    void noteApi.list({ limit: 500 })
      .then(result => {
        if (!mounted.current) return;
        const visible = result.items.filter(note => !note.isDeleted && !note.isEncrypted && !note.isLocked);
        setNotes(visible);
        setSelectedNoteId(prev => prev || visible[0]?.id || '');
      })
      .catch(err => { if (mounted.current) setLoadError(messageOf(err, '加载笔记失败')); })
      .finally(() => { if (mounted.current) setNotesLoading(false); });
    void notePropertyApi.getTagSchemas()
      .then(schemas => { if (mounted.current) setSchemaText(JSON.stringify(schemas, null, 2)); })
      .catch(err => { if (mounted.current) setSchemaError(messageOf(err, '加载标签结构失败')); })
      .finally(() => { if (mounted.current) setSchemaLoading(false); });
  }, []);

  const runQuery = useCallback(async (nextFilter: string, nextView: QueryView) => {
    setQueryLoading(true);
    setQueryError('');
    try {
      const result = await notePropertyApi.query(nextFilter, nextView);
      if (!mounted.current) return;
      setRows(result.items);
      setColumns(propertyColumns(result.items, result.columns));
      setTotal(result.total ?? result.items.length);
      if (!result.columns?.includes(boardKey) && !result.items.some(row => boardKey in (row.properties ?? {}))) {
        setBoardKey('status');
      }
    } catch (err) {
      if (mounted.current) setQueryError(messageOf(err, '属性查询失败'));
    } finally {
      if (mounted.current) setQueryLoading(false);
    }
  }, [boardKey]);

  useEffect(() => { void runQuery(filter, view); }, [view]); // 切换 table/board 使用服务端对应视图

  const selectNote = async (noteId: string) => {
    setSelectedNoteId(noteId);
    setEntries([]);
    setPropertyError('');
    if (!noteId) return;
    setPropertiesLoading(true);
    try {
      const properties = await notePropertyApi.get(noteId);
      if (!mounted.current) return;
      setEntries(Object.entries(properties ?? {}).map(([key, value]) => ({
        id: nextEntryId.current++,
        key,
        value: typeof value === 'string' ? value : JSON.stringify(value),
      })));
    } catch (err) {
      if (mounted.current) setPropertyError(messageOf(err, '加载笔记属性失败'));
    } finally {
      if (mounted.current) setPropertiesLoading(false);
    }
  };

  useEffect(() => {
    if (selectedNoteId) void selectNote(selectedNoteId);
    // 只在笔记选择变化时读取，避免初次 notes 列表返回后的重复请求。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedNoteId]);

  const addEntry = () => {
    setEntries(prev => [...prev, { id: nextEntryId.current++, key: '', value: '' }]);
  };

  const updateEntry = (id: number, key: 'key' | 'value', value: string) => {
    setEntries(prev => prev.map(entry => entry.id === id ? { ...entry, [key]: value } : entry));
  };

  const saveProperties = async () => {
    const keys = entries.map(entry => entry.key.trim()).filter(Boolean);
    if (keys.length !== entries.length || new Set(keys).size !== keys.length) {
      setPropertyError('属性名不能为空或重复');
      return;
    }
    setSaving(true);
    setPropertyError('');
    setNotice('');
    try {
      await notePropertyApi.update(selectedNoteId, Object.fromEntries(entries.map(entry => [entry.key.trim(), parseValue(entry.value)])));
      setNotice('笔记属性已保存');
    } catch (err) {
      if (mounted.current) setPropertyError(messageOf(err, '保存属性失败'));
    } finally {
      if (mounted.current) setSaving(false);
    }
  };

  const saveSchemas = async () => {
    setSchemaSaving(true);
    setSchemaError('');
    setNotice('');
    try {
      const parsed = JSON.parse(schemaText) as unknown;
      if (!Array.isArray(parsed)) throw new Error('标签结构必须是 JSON 数组');
      const saved = await notePropertyApi.updateTagSchemas(parsed as TagSchema[]);
      setSchemaText(JSON.stringify(saved, null, 2));
      setNotice('标签结构已保存');
    } catch (err) {
      if (mounted.current) setSchemaError(messageOf(err, '标签结构 JSON 无效或保存失败'));
    } finally {
      if (mounted.current) setSchemaSaving(false);
    }
  };

  const selectedNote = notes.find(note => note.id === selectedNoteId);
  const groupedRows = useMemo(() => {
    const groups = new Map<string, PropertyRow[]>();
    rows.forEach(row => {
      const value = formatValue(row.properties?.[boardKey]);
      groups.set(value, [...(groups.get(value) ?? []), row]);
    });
    return [...groups.entries()];
  }, [rows, boardKey]);

  const inputClass = `w-full rounded-lg border px-3 py-2 text-sm outline-none focus:border-orange-500 focus:ring-2 focus:ring-orange-100 ${isDark ? 'border-gray-700 bg-gray-900 text-gray-100' : 'border-gray-200 bg-white text-gray-900'}`;
  const primaryClass = 'inline-flex items-center justify-center gap-1.5 rounded-lg bg-orange-600 px-3 py-2 text-sm font-medium text-white hover:bg-orange-700 disabled:opacity-50';
  const secondaryClass = `inline-flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-sm font-medium disabled:opacity-50 ${isDark ? 'border-gray-700 text-gray-200 hover:bg-gray-800' : 'border-gray-200 text-gray-700 hover:bg-gray-50'}`;
  const panelClass = `rounded-xl border p-5 ${isDark ? 'border-gray-800 bg-gray-900' : 'border-gray-200 bg-white'}`;

  return (
    <div className={`h-full min-h-0 overflow-y-auto p-4 sm:p-6 ${isDark ? 'bg-gray-950' : 'bg-slate-50'}`}>
      <div className="mx-auto max-w-7xl space-y-5">
        <div className="flex items-center gap-3">
          <Link to="/" className={secondaryClass} aria-label="返回笔记"><ArrowLeft size={16} /></Link>
          <div><h1 className={`flex items-center gap-2 text-xl font-bold ${isDark ? 'text-white' : 'text-gray-900'}`}><SlidersHorizontal size={22} className="text-orange-500" />属性与视图</h1><p className={`mt-1 text-xs ${isDark ? 'text-gray-400' : 'text-gray-500'}`}>用标签定义结构，把笔记当作可查询的数据库。</p></div>
        </div>
        {notice && <div className="flex items-center gap-2 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300" role="status"><Check size={15} />{notice}</div>}
        {loadError && <div className="rounded-lg bg-red-50 p-3 text-sm text-red-700 dark:bg-red-950/40 dark:text-red-300" role="alert">{loadError}</div>}

        <section className={panelClass}>
          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-[260px] flex-1"><label className="mb-1.5 block text-xs text-gray-500">查询表达式</label><div className="relative"><Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" /><input value={filter} onChange={event => setFilter(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') void runQuery(filter, view); }} className={`${inputClass} pl-9`} placeholder="tag:decision status:open priority:>=2" /></div></div>
            <div className="flex rounded-lg bg-gray-100 p-1 dark:bg-gray-800" role="group" aria-label="查询视图">
              <button type="button" onClick={() => setView('table')} className={`flex items-center gap-1 rounded px-3 py-1.5 text-xs ${view === 'table' ? 'bg-white text-orange-600 shadow dark:bg-gray-700 dark:text-orange-300' : 'text-gray-500'}`}><Table2 size={13} />表格</button>
              <button type="button" onClick={() => setView('board')} className={`flex items-center gap-1 rounded px-3 py-1.5 text-xs ${view === 'board' ? 'bg-white text-orange-600 shadow dark:bg-gray-700 dark:text-orange-300' : 'text-gray-500'}`}><Columns3 size={13} />看板</button>
            </div>
            <button type="button" className={primaryClass} disabled={queryLoading} onClick={() => void runQuery(filter, view)}>{queryLoading ? <Loader2 size={15} className="animate-spin" /> : <Search size={15} />}查询</button>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px] text-gray-500"><span>示例：</span>{['tag:decision status:open', 'priority:>=2', 'title:contains:roadmap'].map(example => <button key={example} type="button" className="rounded bg-gray-100 px-2 py-1 font-mono hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700" onClick={() => { setFilter(example); void runQuery(example, view); }}>{example}</button>)}<span className="ml-auto">共 {total ?? 0} 条</span></div>
          {queryError && <div className="mt-4 flex items-center gap-2 rounded-lg bg-red-50 p-3 text-xs text-red-700 dark:bg-red-950/40 dark:text-red-300" role="alert"><AlertCircle size={14} />{queryError}<button type="button" className="ml-auto underline" onClick={() => void runQuery(filter, view)}>重试</button></div>}
          <div className="mt-4">
            {queryLoading ? <div className="flex items-center justify-center py-16 text-gray-500" role="status"><Loader2 className="mr-2 animate-spin text-orange-500" />正在查询…</div> : !rows.length ? <div className="py-16 text-center"><Table2 size={34} className="mx-auto text-gray-300 dark:text-gray-700" /><p className="mt-3 text-sm text-gray-500">没有匹配的笔记</p><p className="mt-1 text-xs text-gray-400">调整查询条件或先为笔记添加属性。</p></div> : view === 'table' ? (
              <div className="overflow-x-auto rounded-lg border border-gray-200 dark:border-gray-700">
                <table className="min-w-full text-left text-xs">
                  <thead className="bg-gray-50 text-gray-500 dark:bg-gray-800"><tr><th className="px-3 py-2 font-medium">笔记</th>{columns.map(column => <th key={column} className="px-3 py-2 font-medium">{column}</th>)}</tr></thead>
                  <tbody>{rows.map(row => <tr key={row.noteId} className="border-t border-gray-100 dark:border-gray-800"><td className="px-3 py-2"><Link to={`/note/${row.noteId}`} className="font-medium text-orange-600 hover:underline dark:text-orange-400">{row.title}</Link>{row.noteNo && <span className="ml-2 text-[10px] text-gray-400">{row.noteNo}</span>}</td>{columns.map(column => <td key={column} className="max-w-[240px] px-3 py-2 text-gray-600 dark:text-gray-300"><span className="line-clamp-2">{formatValue(row.properties?.[column])}</span></td>)}</tr>)}</tbody>
                </table>
              </div>
            ) : (
              <div>
                <div className="mb-3 flex items-center gap-2"><label className="text-xs text-gray-500">分组属性</label><select value={boardKey} onChange={event => setBoardKey(event.target.value)} className={`${inputClass} max-w-[180px] py-1`}><option value="status">status</option>{columns.filter(column => column !== 'status').map(column => <option key={column} value={column}>{column}</option>)}</select></div>
                <div className="flex gap-3 overflow-x-auto pb-3">{groupedRows.map(([group, items]) => <section key={group} className="w-72 shrink-0 rounded-xl bg-gray-100 p-3 dark:bg-gray-800"><h3 className="mb-3 flex items-center justify-between text-xs font-semibold text-gray-600 dark:text-gray-300"><span className="truncate">{group}</span><span className="rounded bg-white px-1.5 py-0.5 dark:bg-gray-700">{items.length}</span></h3><div className="space-y-2">{items.map(row => <Link key={row.noteId} to={`/note/${row.noteId}`} className="block rounded-lg border border-gray-200 bg-white p-3 hover:border-orange-300 dark:border-gray-700 dark:bg-gray-900"><h4 className="truncate text-sm font-medium text-gray-800 dark:text-gray-200">{row.title}</h4><dl className="mt-2 space-y-1">{columns.filter(column => column !== boardKey).slice(0, 4).map(column => <div key={column} className="flex gap-2 text-[11px]"><dt className="shrink-0 text-gray-400">{column}</dt><dd className="truncate text-gray-600 dark:text-gray-300">{formatValue(row.properties?.[column])}</dd></div>)}</dl></Link>)}</div></section>)}</div>
              </div>
            )}
          </div>
        </section>

        <div className="grid gap-5 xl:grid-cols-2">
          <section className={panelClass}>
            <h2 className={`flex items-center gap-2 text-sm font-semibold ${isDark ? 'text-white' : 'text-gray-900'}`}><FileText size={16} className="text-orange-500" />编辑笔记属性</h2>
            <label className="mb-1.5 mt-4 block text-xs text-gray-500">笔记</label>
            <select value={selectedNoteId} onChange={event => void selectNote(event.target.value)} className={inputClass} disabled={notesLoading}><option value="">{notesLoading ? '加载笔记中…' : '选择笔记'}</option>{notes.map(note => <option key={note.id} value={note.id}>{note.title}</option>)}</select>
            {selectedNote && <p className="mt-2 truncate text-[11px] text-gray-400">{selectedNote.noteNo}</p>}
            {propertyError && <p className="mt-3 rounded-lg bg-red-50 p-2 text-xs text-red-700 dark:bg-red-950/40 dark:text-red-300" role="alert">{propertyError}</p>}
            <div className="mt-4 space-y-2">
              {propertiesLoading ? <div className="flex items-center gap-2 py-6 text-xs text-gray-500" role="status"><Loader2 size={14} className="animate-spin text-orange-500" />加载属性…</div> : entries.length ? entries.map(entry => (
                <div key={entry.id} className="flex gap-2"><input value={entry.key} onChange={event => updateEntry(entry.id, 'key', event.target.value)} className={`${inputClass} w-1/3`} placeholder="属性名" aria-label="属性名" /><input value={entry.value} onChange={event => updateEntry(entry.id, 'value', event.target.value)} className={`${inputClass} flex-1`} placeholder='值：open、2、true、["a"] 或 {"x":1}' aria-label={`${entry.key || '属性'}的值`} /><button type="button" className={secondaryClass} onClick={() => setEntries(prev => prev.filter(item => item.id !== entry.id))} aria-label="删除属性"><Trash2 size={14} /></button></div>
              )) : <p className="rounded-lg bg-gray-50 py-6 text-center text-xs text-gray-400 dark:bg-gray-800">这篇笔记还没有属性。</p>}
            </div>
            <p className="mt-2 text-[11px] text-gray-400">数字、布尔值、数组和对象会按 JSON 保存；普通文本自动按字符串保存。</p>
            <div className="mt-4 flex items-center justify-between"><button type="button" className={secondaryClass} onClick={addEntry}><Plus size={14} />添加属性</button><button type="button" className={primaryClass} disabled={!selectedNoteId || saving || propertiesLoading} onClick={() => void saveProperties()}>{saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}保存属性</button></div>
          </section>

          <section className={panelClass}>
            <h2 className={`text-sm font-semibold ${isDark ? 'text-white' : 'text-gray-900'}`}>标签结构</h2><p className="mt-1 text-xs text-gray-500">为不同标签配置属性类型；保存时会整体替换当前结构。</p>
            {schemaError && <p className="mt-3 rounded-lg bg-red-50 p-2 text-xs text-red-700 dark:bg-red-950/40 dark:text-red-300" role="alert">{schemaError}</p>}
            {schemaLoading ? <div className="flex items-center gap-2 py-16 text-xs text-gray-500" role="status"><Loader2 size={14} className="animate-spin text-orange-500" />加载标签结构…</div> : <textarea value={schemaText} onChange={event => setSchemaText(event.target.value)} className={`${inputClass} mt-4 min-h-[310px] resize-y font-mono text-xs leading-relaxed`} spellCheck={false} aria-label="标签结构 JSON" />}
            <div className="mt-4 flex justify-end"><button type="button" className={primaryClass} disabled={schemaLoading || schemaSaving} onClick={() => void saveSchemas()}>{schemaSaving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}保存标签结构</button></div>
          </section>
        </div>
      </div>
    </div>
  );
};

export default PropertiesPage;
