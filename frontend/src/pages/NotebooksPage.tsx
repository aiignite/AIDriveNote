import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowLeft,
  BookOpen,
  Check,
  Download,
  FileQuestion,
  Folder,
  GitFork,
  Loader2,
  Network,
  Plus,
  Quote,
  Save,
  Send,
  ShieldCheck,
  Sparkles,
  Tag,
  Trash2,
} from 'lucide-react';
import { useApp } from '../contexts/AppContext';
import ConfirmDialog from '../components/ConfirmDialog';
import { noteApi, noteFolderApi, noteTagApi, type Note, type NoteFolder, type NoteTag } from '../services/note/note';
import {
  qaScopeApi,
  type MindMapNode,
  type QACitation,
  type QAScope,
  type QAScopeAnswer,
  type QAScopeDiagramResult,
  type QAScopeJson,
} from '../services/note/smartNotes';

const emptyScope = (): QAScopeJson => ({ noteIds: [], folderIds: [], tagIds: [] });

function messageOf(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function scopeSize(scope: QAScopeJson): number {
  return (scope.noteIds?.length ?? 0) + (scope.folderIds?.length ?? 0) + (scope.tagIds?.length ?? 0);
}

function DiagramTree({ node, depth = 0 }: { node: MindMapNode; depth?: number }) {
  return (
    <li className="relative border-l border-gray-300 pl-4 dark:border-gray-700" data-depth={depth}>
      <span className="absolute -left-1 top-2 h-2 w-2 rounded-full bg-orange-500" />
      <span className="text-sm text-gray-800 dark:text-gray-200">{node.data.text}</span>
      {!!node.children?.length && (
        <ul className="mt-2 space-y-2">
          {node.children.map((child, index) => <DiagramTree key={`${child.data.text}-${index}`} node={child} depth={depth + 1} />)}
        </ul>
      )}
    </li>
  );
}

const Citations: React.FC<{ citations: QACitation[] }> = ({ citations }) => {
  if (!citations.length) return null;
  return (
    <section className="rounded-xl border border-gray-200 bg-white p-4 dark:border-gray-700 dark:bg-gray-900" aria-label="回答引用">
      <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-gray-900 dark:text-white"><Quote size={15} className="text-orange-500" />引用来源</h3>
      <div className="space-y-3">
        {citations.map((citation, index) => (
          <article key={`${citation.chunkId || citation.noteId}-${index}`} className="rounded-lg bg-gray-50 p-3 dark:bg-gray-800">
            <Link to={`/note/${citation.noteId}`} className="text-xs font-semibold text-orange-600 hover:underline dark:text-orange-400">
              [{index + 1}] {citation.title}
            </Link>
            {citation.headingPath && <p className="mt-0.5 text-[11px] text-gray-500">{citation.headingPath}</p>}
            <p className="mt-2 whitespace-pre-wrap text-xs leading-relaxed text-gray-600 dark:text-gray-300">{citation.quote}</p>
          </article>
        ))}
      </div>
    </section>
  );
};

const NotebooksPage: React.FC = () => {
  const { theme } = useApp();
  const isDark = theme === 'dark';
  const [scopes, setScopes] = useState<QAScope[]>([]);
  const [notes, setNotes] = useState<Note[]>([]);
  const [folders, setFolders] = useState<NoteFolder[]>([]);
  const [tags, setTags] = useState<NoteTag[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [editing, setEditing] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [form, setForm] = useState({ name: '', description: '', scope: emptyScope() });
  const [question, setQuestion] = useState('');
  const [strict, setStrict] = useState(true);
  const [answer, setAnswer] = useState<QAScopeAnswer | null>(null);
  const [diagramType, setDiagramType] = useState<'mindmap' | 'flowchart'>('mindmap');
  const [diagram, setDiagram] = useState<QAScopeDiagramResult | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const [nextScopes, noteList, folderList, tagList] = await Promise.all([
        qaScopeApi.list(),
        noteApi.list({ limit: 200 }),
        noteFolderApi.list(),
        noteTagApi.list(),
      ]);
      if (!mounted.current) return;
      setScopes(nextScopes);
      setNotes(noteList.items.filter(note => !note.isDeleted && !note.isEncrypted && !note.isLocked));
      setFolders(folderList.filter(folder => !folder.isEncrypted));
      setTags(tagList);
      setSelectedId(prev => prev && nextScopes.some(scope => scope.id === prev) ? prev : nextScopes[0]?.id ?? null);
    } catch (err) {
      if (mounted.current) setLoadError(messageOf(err, '加载笔记本失败'));
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const selected = useMemo(() => scopes.find(scope => scope.id === selectedId) ?? null, [scopes, selectedId]);

  useEffect(() => {
    setAnswer(null);
    setDiagram(null);
    setQuestion('');
    setError('');
    setNotice('');
  }, [selectedId]);

  const beginCreate = () => {
    setForm({ name: '', description: '', scope: emptyScope() });
    setEditing(true);
    setError('');
  };

  const beginEdit = () => {
    if (!selected) return;
    setForm({
      name: selected.name,
      description: selected.description ?? '',
      scope: {
        noteIds: [...(selected.scopeJson.noteIds ?? [])],
        folderIds: [...(selected.scopeJson.folderIds ?? [])],
        tagIds: [...(selected.scopeJson.tagIds ?? [])],
      },
    });
    setEditing(true);
    setError('');
  };

  const toggleSelector = (key: keyof QAScopeJson, id: string) => {
    setForm(prev => {
      const values = prev.scope[key] ?? [];
      return {
        ...prev,
        scope: {
          ...prev.scope,
          [key]: values.includes(id) ? values.filter(value => value !== id) : [...values, id],
        },
      };
    });
  };

  const saveScope = async () => {
    if (!form.name.trim()) {
      setError('请填写笔记本名称');
      return;
    }
    if (!scopeSize(form.scope)) {
      setError('请至少选择一个笔记、文件夹或标签作为问答范围');
      return;
    }
    setBusy('save');
    setError('');
    try {
      const payload = { name: form.name.trim(), description: form.description.trim() || null, scopeJson: form.scope };
      const saved = selectedId && editing
        ? await qaScopeApi.update(selectedId, payload)
        : await qaScopeApi.create(payload);
      setScopes(prev => selectedId && editing
        ? prev.map(scope => scope.id === selectedId ? saved : scope)
        : [saved, ...prev]);
      setSelectedId(saved.id);
      setEditing(false);
      setNotice('笔记本已保存，问答范围已生效');
    } catch (err) {
      setError(messageOf(err, '保存笔记本失败'));
    } finally {
      if (mounted.current) setBusy('');
    }
  };

  const deleteScope = async () => {
    if (!selected) return;
    setBusy('delete');
    setError('');
    try {
      await qaScopeApi.remove(selected.id);
      setScopes(prev => prev.filter(scope => scope.id !== selected.id));
      setSelectedId(scopes.find(scope => scope.id !== selected.id)?.id ?? null);
      setNotice('笔记本已删除');
    } catch (err) {
      setError(messageOf(err, '删除笔记本失败'));
    } finally {
      if (mounted.current) setBusy('');
    }
  };

  const ask = async () => {
    if (!selected || !question.trim()) return;
    setBusy('ask');
    setError('');
    setAnswer(null);
    try {
      const result = await qaScopeApi.ask(selected.id, question.trim(), strict);
      if (mounted.current) setAnswer(result);
    } catch (err) {
      if (mounted.current) setError(messageOf(err, '问答失败'));
    } finally {
      if (mounted.current) setBusy('');
    }
  };

  const generateDiagram = async () => {
    if (!selected) return;
    setBusy('diagram');
    setError('');
    setDiagram(null);
    try {
      const result = await qaScopeApi.diagram(selected.id, question.trim() || '梳理笔记本的核心主题和关键结论', diagramType);
      if (mounted.current) setDiagram(result);
    } catch (err) {
      if (mounted.current) setError(messageOf(err, '生成图表失败'));
    } finally {
      if (mounted.current) setBusy('');
    }
  };

  const downloadDiagram = () => {
    if (!diagram?.answered || !diagram.diagram) return;
    const content = diagram.diagramType === 'flowchart'
      ? (diagram.diagram as { xml: string }).xml
      : JSON.stringify(diagram.diagram, null, 2);
    const blob = new Blob([content], { type: diagram.diagramType === 'flowchart' ? 'application/xml' : 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${selected?.name || 'notebook'}.${diagram.diagramType === 'flowchart' ? 'drawio' : 'mindmap.json'}`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const inputClass = `w-full rounded-lg border px-3 py-2 text-sm outline-none focus:border-orange-500 focus:ring-2 focus:ring-orange-100 ${isDark ? 'border-gray-700 bg-gray-900 text-gray-100' : 'border-gray-200 bg-white text-gray-900'}`;
  const primaryClass = 'inline-flex items-center justify-center gap-1.5 rounded-lg bg-orange-600 px-3 py-2 text-sm font-medium text-white hover:bg-orange-700 disabled:opacity-50';
  const secondaryClass = `inline-flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-sm font-medium disabled:opacity-50 ${isDark ? 'border-gray-700 text-gray-200 hover:bg-gray-800' : 'border-gray-200 text-gray-700 hover:bg-gray-50'}`;

  const selectorGroup = (key: keyof QAScopeJson, title: string, icon: React.ReactNode, items: Array<{ id: string; name: string }>) => (
    <fieldset className="rounded-lg border border-gray-200 p-3 dark:border-gray-700">
      <legend className="flex items-center gap-1.5 px-1 text-xs font-medium text-gray-600 dark:text-gray-300">{icon}{title}（已选 {form.scope[key]?.length ?? 0}）</legend>
      {!items.length ? (
        <p className="py-3 text-xs text-gray-400">暂无可选{title}</p>
      ) : (
        <div className="mt-2 max-h-40 space-y-1 overflow-y-auto">
          {items.map(item => (
            <label key={item.id} className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-xs text-gray-700 hover:bg-gray-50 dark:text-gray-300 dark:hover:bg-gray-800">
              <input type="checkbox" checked={form.scope[key]?.includes(item.id) ?? false} onChange={() => toggleSelector(key, item.id)} className="accent-orange-600" />
              <span className="truncate">{item.name}</span>
            </label>
          ))}
        </div>
      )}
    </fieldset>
  );

  return (
    <div className={`h-full min-h-0 overflow-y-auto p-4 sm:p-6 ${isDark ? 'bg-gray-950' : 'bg-slate-50'}`}>
      <div className="mx-auto max-w-7xl">
        <div className="mb-5 flex items-center gap-3">
          <Link to="/notes" className={secondaryClass} aria-label="返回笔记"><ArrowLeft size={16} /></Link>
          <div>
            <h1 className={`flex items-center gap-2 text-xl font-bold ${isDark ? 'text-white' : 'text-gray-900'}`}><BookOpen size={22} className="text-orange-500" />笔记本</h1>
            <p className={`mt-1 text-xs ${isDark ? 'text-gray-400' : 'text-gray-500'}`}>保存问答范围，严格依据笔记来源回答并核对引用。</p>
          </div>
          <button type="button" className={`${primaryClass} ml-auto`} onClick={beginCreate}><Plus size={15} />新建笔记本</button>
        </div>

        {loadError && <div className="mb-4 flex items-center gap-2 rounded-lg bg-red-50 p-3 text-sm text-red-700 dark:bg-red-950/40 dark:text-red-300" role="alert">{loadError}<button type="button" className="ml-auto underline" onClick={() => void load()}>重试</button></div>}
        {notice && <div className="mb-4 flex items-center gap-2 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300" role="status"><Check size={15} />{notice}</div>}

        {loading ? (
          <div className="flex items-center justify-center py-24 text-gray-500" role="status"><Loader2 className="mr-2 animate-spin text-orange-500" />正在加载笔记本…</div>
        ) : (
          <div className="grid gap-5 lg:grid-cols-[280px_minmax(0,1fr)]">
            <aside className={`rounded-xl border p-3 ${isDark ? 'border-gray-800 bg-gray-900' : 'border-gray-200 bg-white'}`}>
              <h2 className={`mb-3 px-2 text-xs font-semibold ${isDark ? 'text-gray-400' : 'text-gray-500'}`}>我的笔记本 · {scopes.length}</h2>
              {!scopes.length ? (
                <div className="px-3 py-10 text-center"><BookOpen size={30} className="mx-auto text-gray-300 dark:text-gray-700" /><p className="mt-3 text-sm text-gray-500">还没有笔记本</p><p className="mt-1 text-xs text-gray-400">选择笔记、文件夹或标签创建范围。</p></div>
              ) : scopes.map(scope => (
                <button key={scope.id} type="button" onClick={() => { setSelectedId(scope.id); setEditing(false); }} className={`mb-1 w-full rounded-lg px-3 py-3 text-left ${selectedId === scope.id ? 'bg-orange-50 dark:bg-orange-950/40' : 'hover:bg-gray-50 dark:hover:bg-gray-800'}`}>
                  <span className={`block truncate text-sm font-medium ${selectedId === scope.id ? 'text-orange-700 dark:text-orange-300' : isDark ? 'text-gray-200' : 'text-gray-800'}`}>{scope.name}</span>
                  <span className="mt-1 block text-[11px] text-gray-500">{scopeSize(scope.scopeJson)} 个范围来源</span>
                </button>
              ))}
            </aside>

            <main className="min-w-0 space-y-5">
              {editing ? (
                <section className={`rounded-xl border p-5 ${isDark ? 'border-gray-800 bg-gray-900' : 'border-gray-200 bg-white'}`}>
                  <div className="mb-4 flex items-center justify-between">
                    <h2 className={`font-semibold ${isDark ? 'text-white' : 'text-gray-900'}`}>{selectedId ? '编辑笔记本' : '新建笔记本'}</h2>
                    <button type="button" className="text-sm text-gray-500" onClick={() => setEditing(false)}>取消</button>
                  </div>
                  {error && <p className="mb-3 rounded-lg bg-red-50 p-2 text-xs text-red-700 dark:bg-red-950/40 dark:text-red-300" role="alert">{error}</p>}
                  <label className="mb-1.5 block text-xs text-gray-500">名称</label>
                  <input value={form.name} onChange={event => setForm(prev => ({ ...prev, name: event.target.value }))} className={inputClass} placeholder="例如：产品研究" maxLength={200} />
                  <label className="mb-1.5 mt-4 block text-xs text-gray-500">说明</label>
                  <textarea value={form.description} onChange={event => setForm(prev => ({ ...prev, description: event.target.value }))} className={`${inputClass} min-h-[72px]`} placeholder="这个笔记本用于回答什么问题？" maxLength={2000} />
                  <p className="mb-2 mt-4 text-xs text-gray-500">问答范围（笔记 / 文件夹 / 标签取并集；加密内容不参与）</p>
                  <div className="grid gap-3 md:grid-cols-3">
                    {selectorGroup('noteIds', '笔记', <FileQuestion size={13} />, notes.map(note => ({ id: note.id, name: note.title })))}
                    {selectorGroup('folderIds', '文件夹', <Folder size={13} />, folders.map(folder => ({ id: folder.id, name: folder.name })))}
                    {selectorGroup('tagIds', '标签', <Tag size={13} />, tags.map(tag => ({ id: tag.id, name: tag.name })))}
                  </div>
                  <div className="mt-5 flex justify-end"><button type="button" className={primaryClass} disabled={busy === 'save'} onClick={() => void saveScope()}>{busy === 'save' ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />}保存范围</button></div>
                </section>
              ) : selected ? (
                <>
                  <section className={`rounded-xl border p-5 ${isDark ? 'border-gray-800 bg-gray-900' : 'border-gray-200 bg-white'}`}>
                    <div className="flex items-start gap-3">
                      <div className="flex-1">
                        <h2 className={`text-lg font-semibold ${isDark ? 'text-white' : 'text-gray-900'}`}>{selected.name}</h2>
                        <p className={`mt-1 whitespace-pre-wrap text-sm ${isDark ? 'text-gray-400' : 'text-gray-500'}`}>{selected.description || '暂无说明'}</p>
                        <p className="mt-2 text-xs text-gray-500">范围：{scopeSize(selected.scopeJson)} 个来源 · {(selected.scopeJson.noteIds?.length ?? 0)} 笔记 / {(selected.scopeJson.folderIds?.length ?? 0)} 文件夹 / {(selected.scopeJson.tagIds?.length ?? 0)} 标签</p>
                      </div>
                      <button type="button" className={secondaryClass} onClick={beginEdit}>编辑范围</button>
                      <button type="button" className={secondaryClass} disabled={busy === 'delete'} onClick={() => setConfirmDeleteOpen(true)} aria-label="删除笔记本"><Trash2 size={15} /></button>
                    </div>
                    {error && <p className="mt-4 rounded-lg bg-red-50 p-3 text-xs text-red-700 dark:bg-red-950/40 dark:text-red-300" role="alert">{error}</p>}
                  </section>

                  <section className={`rounded-xl border p-5 ${isDark ? 'border-gray-800 bg-gray-900' : 'border-gray-200 bg-white'}`}>
                    <h3 className={`mb-3 flex items-center gap-2 text-sm font-semibold ${isDark ? 'text-white' : 'text-gray-900'}`}><Sparkles size={16} className="text-orange-500" />范围问答</h3>
                    <textarea value={question} onChange={event => setQuestion(event.target.value)} className={`${inputClass} min-h-[100px]`} placeholder="只根据笔记本中的资料提问…" maxLength={4000} />
                    <div className="mt-3 flex flex-wrap items-center gap-3">
                      <label className="flex cursor-pointer items-center gap-2 text-xs text-gray-600 dark:text-gray-300"><ShieldCheck size={15} className="text-emerald-500" /><input type="checkbox" checked={strict} onChange={event => setStrict(event.target.checked)} className="accent-orange-600" />严格模式（无来源则拒答）</label>
                      <button type="button" className={`${primaryClass} ml-auto`} disabled={!question.trim() || busy === 'ask'} onClick={() => void ask()}>{busy === 'ask' ? <Loader2 size={15} className="animate-spin" /> : <Send size={15} />}提问</button>
                    </div>
                    {answer && (
                      <div className="mt-5 space-y-4" aria-live="polite">
                        {!answer.answered ? (
                          <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200"><strong>无法依据当前范围回答</strong><p className="mt-1 text-xs leading-relaxed">{answer.reason || '范围内没有找到足够相关的资料。请调整问题或扩大笔记本范围。'}</p></div>
                        ) : (
                          <article className={`rounded-lg p-4 ${isDark ? 'bg-gray-800' : 'bg-gray-50'}`}><p className="whitespace-pre-wrap text-sm leading-7 text-gray-800 dark:text-gray-200">{answer.answer}</p>{!strict && answer.reason && <p className="mt-3 text-xs text-amber-600">{answer.reason}</p>}</article>
                        )}
                        <Citations citations={answer.citations} />
                      </div>
                    )}
                  </section>

                  <section className={`rounded-xl border p-5 ${isDark ? 'border-gray-800 bg-gray-900' : 'border-gray-200 bg-white'}`}>
                    <h3 className={`flex items-center gap-2 text-sm font-semibold ${isDark ? 'text-white' : 'text-gray-900'}`}><Network size={16} className="text-orange-500" />生成图表</h3>
                    <p className="mt-1 text-xs text-gray-500">同样限定在笔记本范围内，生成可下载的思维导图或 draw.io 流程图。</p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <select value={diagramType} onChange={event => setDiagramType(event.target.value as 'mindmap' | 'flowchart')} className={inputClass} aria-label="图表类型"><option value="mindmap">思维导图</option><option value="flowchart">draw.io 流程图</option></select>
                      <button type="button" className={secondaryClass} disabled={busy === 'diagram'} onClick={() => void generateDiagram()}>{busy === 'diagram' ? <Loader2 size={15} className="animate-spin" /> : <GitFork size={15} />}生成</button>
                    </div>
                    {diagram && (
                      <div className="mt-4 space-y-4">
                        {!diagram.answered || !diagram.diagram ? (
                          <p className="rounded-lg bg-amber-50 p-3 text-xs text-amber-800 dark:bg-amber-950/30 dark:text-amber-200">{diagram.reason || '没有足够资料生成图表。'}</p>
                        ) : (
                          <>
                            <button type="button" className={secondaryClass} onClick={downloadDiagram}><Download size={14} />下载{diagram.diagramType === 'flowchart' ? ' draw.io' : '导图 JSON'}</button>
                            {diagram.diagramType === 'mindmap' ? (
                              <ul className="rounded-lg bg-gray-50 p-4 dark:bg-gray-800"><DiagramTree node={diagram.diagram as MindMapNode} /></ul>
                            ) : (
                              <pre className="max-h-72 overflow-auto whitespace-pre-wrap rounded-lg bg-gray-50 p-4 text-[11px] text-gray-700 dark:bg-gray-800 dark:text-gray-300">{(diagram.diagram as { xml: string }).xml}</pre>
                            )}
                            <Citations citations={diagram.citations} />
                          </>
                        )}
                      </div>
                    )}
                  </section>
                </>
              ) : (
                <section className={`rounded-xl border border-dashed p-12 text-center ${isDark ? 'border-gray-700 bg-gray-900' : 'border-gray-300 bg-white'}`}><BookOpen size={40} className="mx-auto text-gray-300 dark:text-gray-700" /><h2 className="mt-4 text-sm font-medium text-gray-700 dark:text-gray-300">创建你的第一个笔记本</h2><p className="mt-2 text-xs text-gray-500">选择可信来源，让每个回答都有据可查。</p><button type="button" className={`${primaryClass} mt-5`} onClick={beginCreate}><Plus size={15} />新建笔记本</button></section>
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
          void deleteScope();
        }}
        title="删除笔记本"
        message={`确定删除笔记本「${selected?.name ?? ''}」吗？范围配置将被移除，关联笔记本身不受影响。`}
        confirmLabel="确认删除"
        variant="danger"
      />
    </div>
  );
};

export default NotebooksPage;
