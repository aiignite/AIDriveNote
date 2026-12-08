import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  Code2,
  Columns3,
  FileText,
  Loader2,
  Plus,
  Save,
  Search,
  SlidersHorizontal,
  Table2,
  Tag,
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

interface SchemaFieldDraft {
  id: number;
  name: string;
  type: string;
}

interface SchemaCardDraft {
  id: number;
  tagName: string;
  fields: SchemaFieldDraft[];
}

const FIELD_TYPE_OPTIONS = [
  { value: 'text', label: '文本 (text)' },
  { value: 'number', label: '数字 (number)' },
  { value: 'boolean', label: '布尔 (boolean)' },
  { value: 'date', label: '日期 (date)' },
  { value: 'select', label: '单选 (select)' },
  { value: 'list', label: '列表 (list)' },
];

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

function schemasToDrafts(schemas: TagSchema[], nextId: () => number): SchemaCardDraft[] {
  return schemas.map(schema => {
    const tagName = String(schema.tagName ?? schema.name ?? '');
    const propsObj = (schema.properties && typeof schema.properties === 'object' && !Array.isArray(schema.properties))
      ? (schema.properties as Record<string, unknown>)
      : {};
    const fields = Object.entries(propsObj).map(([fieldName, rawType]) => ({
      id: nextId(),
      name: fieldName,
      type: typeof rawType === 'string'
        ? rawType
        : (rawType && typeof rawType === 'object' && typeof (rawType as { type?: unknown }).type === 'string'
            ? String((rawType as { type: string }).type)
            : 'text'),
    }));
    return {
      id: nextId(),
      tagName,
      fields: fields.length ? fields : [{ id: nextId(), name: '', type: 'text' }],
    };
  });
}

function draftsToSchemas(drafts: SchemaCardDraft[]): TagSchema[] {
  return drafts
    .filter(card => card.tagName.trim())
    .map(card => ({
      tagName: card.tagName.trim(),
      properties: Object.fromEntries(
        card.fields
          .filter(field => field.name.trim())
          .map(field => [field.name.trim(), field.type || 'text']),
      ),
    }));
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
  const [schemaDrafts, setSchemaDrafts] = useState<SchemaCardDraft[]>([]);
  const [schemaText, setSchemaText] = useState('[]');
  const [rawJsonMode, setRawJsonMode] = useState(false);
  const [schemaLoading, setSchemaLoading] = useState(true);
  const [schemaError, setSchemaError] = useState('');
  const [schemaSaving, setSchemaSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const nextEntryId = useRef(1);
  const allocId = useCallback(() => nextEntryId.current++, []);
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
      .then(schemas => {
        if (!mounted.current) return;
        setSchemaText(JSON.stringify(schemas, null, 2));
        setSchemaDrafts(schemasToDrafts(schemas, () => nextEntryId.current++));
      })
      .catch(err => { if (mounted.current) setSchemaError(messageOf(err, '加载标签结构失败')); })
      .finally(() => { if (mounted.current) setSchemaLoading(false); });
  }, []);

  const syncDraftsToJson = useCallback((nextDrafts: SchemaCardDraft[]) => {
    setSchemaDrafts(nextDrafts);
    setSchemaText(JSON.stringify(draftsToSchemas(nextDrafts), null, 2));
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

  useEffect(() => { void runQuery(filter, view); }, [view]);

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
      let payload: TagSchema[];
      if (rawJsonMode) {
        const parsed = JSON.parse(schemaText) as unknown;
        if (!Array.isArray(parsed)) throw new Error('标签结构必须是 JSON 数组');
        payload = parsed as TagSchema[];
      } else {
        payload = draftsToSchemas(schemaDrafts);
      }
      const saved = await notePropertyApi.updateTagSchemas(payload);
      setSchemaText(JSON.stringify(saved, null, 2));
      setSchemaDrafts(schemasToDrafts(saved, allocId));
      setNotice('标签结构已保存');
    } catch (err) {
      if (mounted.current) setSchemaError(messageOf(err, '标签结构无效或保存失败'));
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

  const inputClass = `w-full rounded-lg border px-3 py-2 text-sm outline-none focus:border-orange-500 focus:ring-2 focus:ring-orange-100 ${isDark ? 'border-zinc-700 bg-zinc-900 text-zinc-100' : 'border-gray-200 bg-white text-gray-900'}`;
  const primaryClass = 'inline-flex items-center justify-center gap-1.5 rounded-lg bg-orange-600 px-3 py-2 text-sm font-medium text-white hover:bg-orange-700 disabled:opacity-50';
  const secondaryClass = `inline-flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-sm font-medium disabled:opacity-50 ${isDark ? 'border-zinc-700 text-zinc-200 hover:bg-zinc-800' : 'border-gray-200 text-gray-700 hover:bg-gray-50'}`;
  const panelClass = `rounded-xl border p-5 ${isDark ? 'border-zinc-800 bg-zinc-900' : 'border-gray-200 bg-white'}`;

  return (
    <div className={`h-full min-h-0 overflow-y-auto p-4 sm:p-6 ${isDark ? 'bg-zinc-950' : 'bg-slate-50'}`}>
      <div className="mx-auto max-w-7xl space-y-5">
        <div className="flex items-center gap-3">
          <Link to="/notes" className={secondaryClass} aria-label="返回笔记"><ArrowLeft size={16} /></Link>
          <div>
            <h1 className={`flex items-center gap-2 text-xl font-bold ${isDark ? 'text-white' : 'text-gray-900'}`}>
              <SlidersHorizontal size={22} className="text-orange-500" />属性与视图
            </h1>
            <p className={`mt-1 text-xs ${isDark ? 'text-zinc-400' : 'text-gray-500'}`}>
              用结构化属性组织笔记，随时在表格与看板视图间切换查询。
            </p>
          </div>
        </div>
        {notice && <div className="flex items-center gap-2 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300" role="status"><Check size={15} />{notice}</div>}
        {loadError && <div className="rounded-lg bg-red-50 p-3 text-sm text-red-700 dark:bg-red-950/40 dark:text-red-300" role="alert">{loadError}</div>}

        <section className={panelClass}>
          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-[260px] flex-1">
              <label className="mb-1.5 block text-xs text-gray-500">查询表达式</label>
              <div className="relative">
                <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                <input value={filter} onChange={event => setFilter(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') void runQuery(filter, view); }} className={`${inputClass} pl-9`} placeholder="tag:decision status:open priority:>=2" />
              </div>
            </div>
            <div className="flex rounded-lg bg-gray-100 p-1 dark:bg-zinc-800" role="group" aria-label="查询视图">
              <button type="button" onClick={() => setView('table')} className={`flex items-center gap-1 rounded px-3 py-1.5 text-xs ${view === 'table' ? 'bg-white text-orange-600 shadow dark:bg-zinc-700 dark:text-orange-300' : 'text-gray-500'}`}><Table2 size={13} />表格</button>
              <button type="button" onClick={() => setView('board')} className={`flex items-center gap-1 rounded px-3 py-1.5 text-xs ${view === 'board' ? 'bg-white text-orange-600 shadow dark:bg-zinc-700 dark:text-orange-300' : 'text-gray-500'}`}><Columns3 size={13} />看板</button>
            </div>
            <button type="button" className={primaryClass} disabled={queryLoading} onClick={() => void runQuery(filter, view)}>{queryLoading ? <Loader2 size={15} className="animate-spin" /> : <Search size={15} />}查询</button>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px] text-gray-500">
            <span>快捷示例：</span>
            {['tag:decision status:open', 'priority:>=2', 'title:contains:roadmap'].map(example => (
              <button key={example} type="button" className="rounded bg-gray-100 px-2 py-1 font-mono hover:bg-gray-200 dark:bg-zinc-800 dark:hover:bg-zinc-700" onClick={() => { setFilter(example); void runQuery(example, view); }}>{example}</button>
            ))}
            <span className="tabular-nums ml-auto">共 {total ?? 0} 条</span>
          </div>
          {queryError && <div className="mt-4 flex items-center gap-2 rounded-lg bg-red-50 p-3 text-xs text-red-700 dark:bg-red-950/40 dark:text-red-300" role="alert"><AlertCircle size={14} />{queryError}<button type="button" className="ml-auto underline" onClick={() => void runQuery(filter, view)}>重试</button></div>}
          <div className="mt-4">
            {queryLoading ? <div className="flex items-center justify-center py-16 text-gray-500" role="status"><Loader2 className="mr-2 animate-spin text-orange-500" />正在查询…</div> : !rows.length ? <div className="py-16 text-center"><Table2 size={34} className="mx-auto text-gray-300 dark:text-zinc-700" /><p className="mt-3 text-sm text-gray-500">没有匹配的笔记</p><p className="mt-1 text-xs text-gray-400">调整查询条件或先为下方笔记添加属性。</p></div> : view === 'table' ? (
              <div className="overflow-x-auto rounded-lg border border-gray-200 dark:border-zinc-700">
                <table className="min-w-full text-left text-xs">
                  <thead className="bg-gray-50 text-gray-500 dark:bg-zinc-800"><tr><th className="px-3 py-2 font-medium">笔记</th>{columns.map(column => <th key={column} className="px-3 py-2 font-medium">{column}</th>)}</tr></thead>
                  <tbody>{rows.map(row => <tr key={row.noteId} className="border-t border-gray-100 dark:border-zinc-800"><td className="px-3 py-2"><Link to={`/note/${row.noteId}`} className="font-medium text-orange-600 hover:underline dark:text-orange-400">{row.title}</Link>{row.noteNo && <span className="ml-2 text-[10px] text-gray-400">{row.noteNo}</span>}</td>{columns.map(column => <td key={column} className="max-w-[240px] px-3 py-2 text-gray-600 dark:text-zinc-300"><span className="line-clamp-2">{formatValue(row.properties?.[column])}</span></td>)}</tr>)}</tbody>
                </table>
              </div>
            ) : (
              <div>
                <div className="mb-3 flex items-center gap-2"><label className="text-xs text-gray-500">分组属性</label><select value={boardKey} onChange={event => setBoardKey(event.target.value)} className={`${inputClass} max-w-[180px] py-1`}><option value="status">status</option>{columns.filter(column => column !== 'status').map(column => <option key={column} value={column}>{column}</option>)}</select></div>
                <div className="flex gap-3 overflow-x-auto pb-3">{groupedRows.map(([group, items]) => <section key={group} className="w-72 shrink-0 rounded-xl bg-gray-100 p-3 dark:bg-zinc-800"><h3 className="mb-3 flex items-center justify-between text-xs font-semibold text-gray-600 dark:text-zinc-300"><span className="truncate">{group}</span><span className="tabular-nums rounded bg-white px-1.5 py-0.5 dark:bg-zinc-700">{items.length}</span></h3><div className="space-y-2">{items.map(row => <Link key={row.noteId} to={`/note/${row.noteId}`} className="block rounded-lg border border-gray-200 bg-white p-3 hover:border-orange-300 dark:border-zinc-700 dark:bg-zinc-900"><h4 className="truncate text-sm font-medium text-gray-800 dark:text-zinc-200">{row.title}</h4><dl className="mt-2 space-y-1">{columns.filter(column => column !== boardKey).slice(0, 4).map(column => <div key={column} className="flex gap-2 text-[11px]"><dt className="shrink-0 text-gray-400">{column}</dt><dd className="truncate text-gray-600 dark:text-zinc-300">{formatValue(row.properties?.[column])}</dd></div>)}</dl></Link>)}</div></section>)}</div>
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
                <div key={entry.id} className="flex gap-2"><input value={entry.key} onChange={event => updateEntry(entry.id, 'key', event.target.value)} className={`${inputClass} w-1/3`} placeholder="属性名" aria-label="属性名" /><input value={entry.value} onChange={event => updateEntry(entry.id, 'value', event.target.value)} className={`${inputClass} flex-1`} placeholder='值：open、2、true 或 ["a"]' aria-label={`${entry.key || '属性'}的值`} /><button type="button" className={secondaryClass} onClick={() => setEntries(prev => prev.filter(item => item.id !== entry.id))} aria-label="删除属性"><Trash2 size={14} /></button></div>
              )) : <p className="rounded-lg bg-gray-50 py-6 text-center text-xs text-gray-400 dark:bg-zinc-800">这篇笔记还没有属性。</p>}
            </div>
            <p className="mt-2 text-[11px] text-gray-400">数字、布尔值与数组自动按对应类型保存；普通文本直接填写即可。</p>
            <div className="mt-4 flex items-center justify-between"><button type="button" className={secondaryClass} onClick={addEntry}><Plus size={14} />添加属性</button><button type="button" className={primaryClass} disabled={!selectedNoteId || saving || propertiesLoading} onClick={() => void saveProperties()}>{saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}保存属性</button></div>
          </section>

          <section className={panelClass}>
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className={`flex items-center gap-2 text-sm font-semibold ${isDark ? 'text-white' : 'text-gray-900'}`}>
                  <Tag size={16} className="text-orange-500" />标签属性模板
                </h2>
                <p className="mt-1 text-xs text-gray-500">为特定标签预设字段名称与类型，告别手写 JSON。</p>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (rawJsonMode) {
                    try {
                      const parsed = JSON.parse(schemaText) as unknown;
                      if (Array.isArray(parsed)) {
                        setSchemaDrafts(schemasToDrafts(parsed as TagSchema[], allocId));
                        setSchemaError('');
                      }
                    } catch {
                      setSchemaError('JSON 语法有误，请修正后再切回可视化模式');
                      return;
                    }
                  }
                  setRawJsonMode(mode => !mode);
                }}
                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs transition-colors ${
                  rawJsonMode
                    ? 'border-orange-300 bg-orange-50 text-orange-700 dark:border-orange-800 dark:bg-orange-950/40 dark:text-orange-300'
                    : isDark ? 'border-zinc-700 text-zinc-300 hover:bg-zinc-800' : 'border-gray-200 text-gray-600 hover:bg-gray-50'
                }`}
              >
                <Code2 size={13} />
                {rawJsonMode ? '切回可视化编辑' : '高级 JSON'}
              </button>
            </div>

            {schemaError && <p className="mt-3 rounded-lg bg-red-50 p-2 text-xs text-red-700 dark:bg-red-950/40 dark:text-red-300" role="alert">{schemaError}</p>}

            {schemaLoading ? (
              <div className="flex items-center gap-2 py-16 text-xs text-gray-500" role="status">
                <Loader2 size={14} className="animate-spin text-orange-500" />加载标签结构…
              </div>
            ) : rawJsonMode ? (
              <textarea
                value={schemaText}
                onChange={event => setSchemaText(event.target.value)}
                className={`${inputClass} mt-4 min-h-[300px] resize-y font-mono text-xs leading-relaxed`}
                spellCheck={false}
                aria-label="标签结构 JSON"
              />
            ) : (
              <div className="mt-4 space-y-3">
                {schemaDrafts.length === 0 ? (
                  <p className="rounded-lg bg-gray-50 py-8 text-center text-xs text-gray-400 dark:bg-zinc-800">
                    尚未配置标签模板，点击下方「新增标签模板」即可定义结构。
                  </p>
                ) : (
                  schemaDrafts.map(card => (
                    <div key={card.id} className={`rounded-xl border p-3 space-y-2.5 ${isDark ? 'border-zinc-800 bg-zinc-950/60' : 'border-gray-200 bg-gray-50/70'}`}>
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-semibold text-orange-500">#</span>
                        <input
                          value={card.tagName}
                          onChange={event => {
                            syncDraftsToJson(schemaDrafts.map(item => item.id === card.id ? { ...item, tagName: event.target.value } : item));
                          }}
                          placeholder="标签名称（如 decision / project）"
                          aria-label="标签名称"
                          className={`${inputClass} py-1.5 text-xs font-medium`}
                        />
                        <button
                          type="button"
                          aria-label="删除该标签模板"
                          onClick={() => syncDraftsToJson(schemaDrafts.filter(item => item.id !== card.id))}
                          className="rounded-lg p-1.5 text-gray-400 hover:bg-red-50 hover:text-red-500 dark:hover:bg-red-950/30"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>

                      <div className="space-y-1.5 pl-4">
                        {card.fields.map(field => (
                          <div key={field.id} className="flex items-center gap-2">
                            <input
                              value={field.name}
                              onChange={event => {
                                syncDraftsToJson(schemaDrafts.map(item => item.id === card.id ? {
                                  ...item,
                                  fields: item.fields.map(f => f.id === field.id ? { ...f, name: event.target.value } : f),
                                } : item));
                              }}
                              placeholder="字段名（如 status）"
                              aria-label="字段名"
                              className={`${inputClass} flex-1 py-1 text-xs`}
                            />
                            <select
                              value={field.type}
                              aria-label="字段类型"
                              onChange={event => {
                                syncDraftsToJson(schemaDrafts.map(item => item.id === card.id ? {
                                  ...item,
                                  fields: item.fields.map(f => f.id === field.id ? { ...f, type: event.target.value } : f),
                                } : item));
                              }}
                              className={`${inputClass} w-36 py-1 text-xs`}
                            >
                              {FIELD_TYPE_OPTIONS.map(opt => (
                                <option key={opt.value} value={opt.value}>{opt.label}</option>
                              ))}
                            </select>
                            <button
                              type="button"
                              aria-label="移除字段"
                              onClick={() => {
                                syncDraftsToJson(schemaDrafts.map(item => item.id === card.id ? {
                                  ...item,
                                  fields: item.fields.filter(f => f.id !== field.id),
                                } : item));
                              }}
                              className="rounded p-1 text-gray-400 hover:text-red-500"
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        ))}
                        <button
                          type="button"
                          onClick={() => {
                            syncDraftsToJson(schemaDrafts.map(item => item.id === card.id ? {
                              ...item,
                              fields: [...item.fields, { id: allocId(), name: '', type: 'text' }],
                            } : item));
                          }}
                          className="inline-flex items-center gap-1 text-xs text-orange-600 hover:underline dark:text-orange-400"
                        >
                          <Plus size={12} /> 添加字段
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}

            <div className="mt-4 flex items-center justify-between">
              {!rawJsonMode ? (
                <button
                  type="button"
                  className={secondaryClass}
                  onClick={() => {
                    syncDraftsToJson([
                      ...schemaDrafts,
                      { id: allocId(), tagName: '', fields: [{ id: allocId(), name: '', type: 'text' }] },
                    ]);
                  }}
                >
                  <Plus size={14} />新增标签模板
                </button>
              ) : <span />}
              <button type="button" className={primaryClass} disabled={schemaLoading || schemaSaving} onClick={() => void saveSchemas()}>
                {schemaSaving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}保存标签结构
              </button>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};

export default PropertiesPage;
