import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  GitMerge,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import { useApp } from '../contexts/AppContext';
import ConfirmDialog from '../components/ConfirmDialog';
import { noteApi, noteTagApi } from '../services/note/note';
import { tagHealthApi, type TagHealthItem, type TagSynonym } from '../services/note/smartNotes';

function messageOf(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function synonymLabel(synonym: string | TagSynonym): string {
  if (typeof synonym === 'string') return synonym;
  return synonym.name || synonym.synonym || '未命名同义词';
}

const TagHealthPage: React.FC = () => {
  const { theme } = useApp();
  const isDark = theme === 'dark';
  const [tags, setTags] = useState<TagHealthItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [search, setSearch] = useState('');
  const [lowOnly, setLowOnly] = useState(false);
  const [canonicalName, setCanonicalName] = useState('');
  const [synonym, setSynonym] = useState('');
  const [mergeSource, setMergeSource] = useState('');
  const [mergeTarget, setMergeTarget] = useState('');
  const [confirmMergeOpen, setConfirmMergeOpen] = useState(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const result = await tagHealthApi.list();
      if (mounted.current) {
        setTags(result.items ?? []);
        setMergeSource(prev => prev || result.items[0]?.id || '');
        setMergeTarget(prev => prev || result.items.find(tag => tag.id !== result.items[0]?.id)?.id || '');
      }
    } catch (err) {
      if (mounted.current) setError(messageOf(err, '加载标签健康数据失败'));
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const visible = useMemo(() => {
    const query = search.trim().toLowerCase();
    return tags.filter(tag => {
      if (lowOnly && !tag.lowFrequency && tag.count > 1) return false;
      if (!query) return true;
      return tag.name.toLowerCase().includes(query) || tag.synonyms.some(item => synonymLabel(item).toLowerCase().includes(query));
    });
  }, [tags, search, lowOnly]);

  const addSynonym = async () => {
    if (!canonicalName.trim() || !synonym.trim()) {
      setError('请填写标准标签和同义词');
      return;
    }
    if (canonicalName.trim().toLowerCase() === synonym.trim().toLowerCase()) {
      setError('同义词不能与标准标签相同');
      return;
    }
    setBusy('add');
    setError('');
    setNotice('');
    try {
      await tagHealthApi.addSynonym(canonicalName.trim(), synonym.trim());
      setSynonym('');
      setNotice(`已将「${synonym.trim()}」设为「${canonicalName.trim()}」的同义词`);
      await load();
    } catch (err) {
      if (mounted.current) setError(messageOf(err, '添加同义词失败'));
    } finally {
      if (mounted.current) setBusy('');
    }
  };

  const deleteSynonym = async (tag: TagHealthItem, item: TagSynonym) => {
    if (typeof item === 'string' || !item.id) return;
    setBusy(item.id);
    setError('');
    setNotice('');
    try {
      await tagHealthApi.deleteSynonym(item.id);
      setTags(prev => prev.map(entry => entry.id === tag.id ? { ...entry, synonyms: entry.synonyms.filter(value => value !== item) } : entry));
      setNotice('同义关系已删除');
    } catch (err) {
      if (mounted.current) setError(messageOf(err, '删除同义关系失败'));
    } finally {
      if (mounted.current) setBusy('');
    }
  };

  const requestMergeTags = () => {
    const source = tags.find(tag => tag.id === mergeSource);
    const target = tags.find(tag => tag.id === mergeTarget);
    if (!source || !target || source.id === target.id) {
      setError('请选择两个不同的标签进行合并');
      return;
    }
    setError('');
    setConfirmMergeOpen(true);
  };

  const mergeTags = async () => {
    const source = tags.find(tag => tag.id === mergeSource);
    const target = tags.find(tag => tag.id === mergeTarget);
    if (!source || !target || source.id === target.id) return;
    setBusy('merge');
    setError('');
    setNotice('');
    let migrated = 0;
    try {
      // 复用现有笔记/标签 API 逐页迁移；先加目标标签再移除来源，失败时不会丢失分类。
      const noteIds: string[] = [];
      let skip = 0;
      let total = Number.POSITIVE_INFINITY;
      while (skip < total) {
        const page = await noteApi.list({ tagIds: [source.id], skip, limit: 100 });
        total = page.total;
        noteIds.push(...page.items.map(note => note.id));
        skip += page.items.length;
        if (!page.items.length) break;
      }
      for (const noteId of noteIds) {
        await noteTagApi.addToNote(noteId, target.id);
        await noteTagApi.removeFromNote(noteId, source.id);
        migrated += 1;
      }
      await tagHealthApi.addSynonym(target.name, source.name);
      await noteTagApi.delete(source.id);
      setNotice(`「${source.name}」已合并到「${target.name}」，共迁移 ${migrated} 篇笔记`);
      setMergeSource('');
      setMergeTarget('');
      await load();
    } catch (err) {
      if (mounted.current) setError(`合并未完成，已迁移 ${migrated} 篇笔记：${messageOf(err, '合并标签失败')}`);
      await load();
    } finally {
      if (mounted.current) setBusy('');
    }
  };

  const inputClass = `w-full rounded-lg border px-3 py-2 text-sm outline-none focus:border-orange-500 focus:ring-2 focus:ring-orange-100 ${isDark ? 'border-gray-700 bg-gray-900 text-gray-100' : 'border-gray-200 bg-white text-gray-900'}`;
  const primaryClass = 'inline-flex items-center justify-center gap-1.5 rounded-lg bg-orange-600 px-3 py-2 text-sm font-medium text-white hover:bg-orange-700 disabled:opacity-50';
  const secondaryClass = `inline-flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-sm font-medium disabled:opacity-50 ${isDark ? 'border-gray-700 text-gray-200 hover:bg-gray-800' : 'border-gray-200 text-gray-700 hover:bg-gray-50'}`;
  const panelClass = `rounded-xl border p-5 ${isDark ? 'border-gray-800 bg-gray-900' : 'border-gray-200 bg-white'}`;
  const lowCount = tags.filter(tag => tag.lowFrequency || tag.count <= 1).length;
  const synonymCount = tags.reduce((sum, tag) => sum + tag.synonyms.length, 0);

  return (
    <div className={`h-full min-h-0 overflow-y-auto p-4 sm:p-6 ${isDark ? 'bg-gray-950' : 'bg-slate-50'}`}>
      <div className="mx-auto max-w-6xl space-y-5">
        <div className="flex items-center gap-3">
          <Link to="/notes" className={secondaryClass} aria-label="返回笔记"><ArrowLeft size={16} /></Link>
          <div><h1 className={`flex items-center gap-2 text-xl font-bold ${isDark ? 'text-white' : 'text-gray-900'}`}><Tag size={22} className="text-orange-500" />标签健康</h1><p className={`mt-1 text-xs ${isDark ? 'text-gray-400' : 'text-gray-500'}`}>收敛同义标签、合并低频标签，让自动整理只复用受控词表。</p></div>
          <button type="button" className={`${secondaryClass} ml-auto`} disabled={loading} onClick={() => void load()}><RefreshCw size={14} className={loading ? 'animate-spin' : ''} />刷新</button>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <div className={panelClass}><p className="text-xs text-gray-500">标签总数</p><p className="mt-2 text-2xl font-semibold text-gray-900 dark:text-white">{tags.length}</p></div>
          <div className={panelClass}><p className="text-xs text-gray-500">低频标签</p><p className="mt-2 text-2xl font-semibold text-amber-600 dark:text-amber-400">{lowCount}</p></div>
          <div className={panelClass}><p className="text-xs text-gray-500">同义关系</p><p className="mt-2 text-2xl font-semibold text-emerald-600 dark:text-emerald-400">{synonymCount}</p></div>
        </div>
        {error && <div className="flex items-center gap-2 rounded-lg bg-red-50 p-3 text-sm text-red-700 dark:bg-red-950/40 dark:text-red-300" role="alert"><AlertCircle size={15} />{error}</div>}
        {notice && <div className="flex items-center gap-2 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300" role="status"><Check size={15} />{notice}</div>}

        <div className="grid gap-5 lg:grid-cols-2">
          <section className={panelClass}>
            <h2 className={`flex items-center gap-2 text-sm font-semibold ${isDark ? 'text-white' : 'text-gray-900'}`}><Plus size={16} className="text-orange-500" />添加同义词</h2>
            <p className="mt-1 text-xs text-gray-500">建立别名后，后续归类和检索会优先使用标准标签。</p>
            <label className="mb-1.5 mt-4 block text-xs text-gray-500">标准标签</label>
            <input list="tag-health-names" value={canonicalName} onChange={event => setCanonicalName(event.target.value)} className={inputClass} placeholder="例如：机器学习" />
            <datalist id="tag-health-names">{tags.map(tag => <option key={tag.id} value={tag.name} />)}</datalist>
            <label className="mb-1.5 mt-3 block text-xs text-gray-500">同义词</label>
            <input value={synonym} onChange={event => setSynonym(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') void addSynonym(); }} className={inputClass} placeholder="例如：ML" />
            <button type="button" className={`${primaryClass} mt-4`} disabled={busy === 'add'} onClick={() => void addSynonym()}>{busy === 'add' ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}添加同义关系</button>
          </section>

          <section className={panelClass}>
            <h2 className={`flex items-center gap-2 text-sm font-semibold ${isDark ? 'text-white' : 'text-gray-900'}`}><GitMerge size={16} className="text-orange-500" />合并标签</h2>
            <p className="mt-1 text-xs text-gray-500">将来源标签迁移到目标标准标签，并保留来源名作为同义词。</p>
            <label className="mb-1.5 mt-4 block text-xs text-gray-500">来源标签</label>
            <select value={mergeSource} onChange={event => setMergeSource(event.target.value)} className={inputClass}>{tags.map(tag => <option key={tag.id} value={tag.id}>{tag.name}（{tag.count} 篇）</option>)}</select>
            <div className="my-2 flex justify-center text-gray-400"><ArrowRight size={16} /></div>
            <label className="mb-1.5 block text-xs text-gray-500">目标标签</label>
            <select value={mergeTarget} onChange={event => setMergeTarget(event.target.value)} className={inputClass}>{tags.map(tag => <option key={tag.id} value={tag.id}>{tag.name}（{tag.count} 篇）</option>)}</select>
            <button type="button" className={`${primaryClass} mt-4`} disabled={busy === 'merge' || !tags.length} onClick={requestMergeTags}>{busy === 'merge' ? <Loader2 size={14} className="animate-spin" /> : <GitMerge size={14} />}确认合并</button>
          </section>
        </div>

        <section className={`rounded-xl border ${isDark ? 'border-gray-800 bg-gray-900' : 'border-gray-200 bg-white'}`}>
          <div className="flex flex-wrap items-center gap-3 border-b border-gray-200 p-4 dark:border-gray-800">
            <h2 className={`text-sm font-semibold ${isDark ? 'text-white' : 'text-gray-900'}`}>标签清单</h2>
            <div className="relative ml-auto min-w-[220px] flex-1 sm:max-w-xs"><Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" /><input value={search} onChange={event => setSearch(event.target.value)} className={`${inputClass} py-1.5 pl-9`} placeholder="搜索标签或同义词" /></div>
            <label className="flex cursor-pointer items-center gap-2 text-xs text-gray-500"><input type="checkbox" checked={lowOnly} onChange={event => setLowOnly(event.target.checked)} className="accent-orange-600" />只看低频</label>
          </div>
          {loading ? <div className="flex items-center justify-center py-16 text-gray-500" role="status"><Loader2 className="mr-2 animate-spin text-orange-500" />正在检查标签…</div> : !visible.length ? <div className="py-16 text-center"><Tag size={34} className="mx-auto text-gray-300 dark:text-gray-700" /><p className="mt-3 text-sm text-gray-500">{search || lowOnly ? '没有匹配的标签' : '还没有标签'}</p><p className="mt-1 text-xs text-gray-400">为笔记添加标签后，这里会显示使用频率和同义关系。</p></div> : (
            <div className="divide-y divide-gray-100 dark:divide-gray-800">
              {visible.map(tag => (
                <article key={tag.id} className="flex flex-wrap items-center gap-3 p-4">
                  <div className="min-w-[140px]"><h3 className={`text-sm font-medium ${isDark ? 'text-gray-100' : 'text-gray-900'}`}>#{tag.name}</h3><p className="mt-0.5 text-[11px] text-gray-500">{tag.count} 篇笔记{(tag.lowFrequency || tag.count <= 1) && <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-amber-700 dark:bg-amber-950 dark:text-amber-300">低频</span>}</p></div>
                  <div className="flex min-w-0 flex-1 flex-wrap gap-2">
                    {tag.synonyms.length ? tag.synonyms.map((item, index) => {
                      const synonymId = typeof item === 'string' ? null : item.id;
                      return <span key={`${synonymLabel(item)}-${index}`} className="inline-flex items-center gap-1 rounded-full bg-gray-100 px-2.5 py-1 text-xs text-gray-600 dark:bg-gray-800 dark:text-gray-300">{synonymLabel(item)}{synonymId && <button type="button" disabled={busy === synonymId} onClick={() => { if (typeof item !== 'string') void deleteSynonym(tag, item); }} aria-label={`删除同义词 ${synonymLabel(item)}`} className="text-gray-400 hover:text-red-500">{busy === synonymId ? <Loader2 size={11} className="animate-spin" /> : <X size={11} />}</button>}</span>;
                    }) : <span className="text-xs text-gray-400">暂无同义词</span>}
                  </div>
                  <button type="button" className={secondaryClass} onClick={() => { setCanonicalName(tag.name); setSynonym(''); window.scrollTo({ top: 0, behavior: 'smooth' }); }}><Plus size={13} />添加同义词</button>
                </article>
              ))}
            </div>
          )}
        </section>
      </div>
      <ConfirmDialog
        isOpen={confirmMergeOpen}
        onClose={() => setConfirmMergeOpen(false)}
        onConfirm={() => {
          setConfirmMergeOpen(false);
          void mergeTags();
        }}
        title="合并标签"
        message={`将把「${tags.find(t => t.id === mergeSource)?.name ?? ''}」合并到「${tags.find(t => t.id === mergeTarget)?.name ?? ''}」，迁移所有关联笔记并保留原名作为同义词。确定继续吗？`}
        confirmLabel="确认合并"
        variant="warning"
      />
    </div>
  );
};

export default TagHealthPage;
