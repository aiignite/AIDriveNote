import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, ArrowUpRight, Check, Link2, Loader2, Plus, RefreshCw, Tag, Trash2 } from 'lucide-react';
import { aliasApi, relatedApi, type BlockBacklink, type NoteAlias } from '../../services/note/smartNotes';

interface NoteReferencesPanelProps {
  noteId: string;
  isDark?: boolean;
  readOnly?: boolean;
  onOpenNote?: (noteId: string, blockId?: string | null) => void;
}

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

export const NoteReferencesPanel: React.FC<NoteReferencesPanelProps> = ({
  noteId,
  isDark = false,
  readOnly = false,
  onOpenNote,
}) => {
  const [backlinks, setBacklinks] = useState<BlockBacklink[]>([]);
  const [aliases, setAliases] = useState<NoteAlias[]>([]);
  const [mentions, setMentions] = useState<Array<{ sourceNoteId: string; sourceTitle: string; context: string; targetTitle: string; score: number }>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [aliasInput, setAliasInput] = useState('');
  const [busy, setBusy] = useState('');
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [blockResult, aliasResult, mentionResult] = await Promise.all([
        aliasApi.blockBacklinks(noteId),
        aliasApi.list(noteId),
        relatedApi.unlinkedMentions(noteId).catch(() => ({ items: [] })),
      ]);
      if (!mounted.current) return;
      setBacklinks(blockResult ?? []);
      setAliases(aliasResult ?? []);
      setMentions(mentionResult.items ?? []);
    } catch (loadError) {
      if (mounted.current) setError(errorText(loadError, '加载引用失败'));
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [noteId]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    setAliases([]);
    setBacklinks([]);
    setMentions([]);
    setAliasInput('');
  }, [noteId]);

  const saveAliases = async (next: NoteAlias[]) => {
    setBusy('aliases');
    setError('');
    try {
      const saved = await aliasApi.replace(noteId, next);
      if (mounted.current) setAliases(saved ?? next);
    } catch (saveError) {
      if (mounted.current) setError(errorText(saveError, '保存别名失败'));
      throw saveError;
    } finally {
      if (mounted.current) setBusy('');
    }
  };

  const addAlias = async () => {
    const alias = aliasInput.trim();
    if (!alias || readOnly) return;
    if (aliases.some(item => item.alias.toLowerCase() === alias.toLowerCase())) {
      setError('别名已存在');
      return;
    }
    try {
      await saveAliases([...aliases, { alias, enabled: true }]);
      if (mounted.current) setAliasInput('');
    } catch { /* 错误已展示 */ }
  };

  const toggleAlias = async (target: NoteAlias) => {
    if (readOnly) return;
    try {
      await saveAliases(aliases.map(item => (
        item.alias === target.alias ? { ...item, enabled: !item.enabled } : item
      )));
    } catch { /* 错误已展示 */ }
  };

  const removeAlias = async (target: NoteAlias) => {
    if (readOnly) return;
    try {
      await saveAliases(aliases.filter(item => item.alias !== target.alias));
    } catch { /* 错误已展示 */ }
  };

  const linkMention = async (item: typeof mentions[number]) => {
    if (readOnly) return;
    setBusy(`mention:${item.sourceNoteId}`);
    setError('');
    try {
      await relatedApi.linkMention(noteId, {
        sourceNoteId: item.sourceNoteId,
        targetTitle: item.targetTitle,
      });
      await relatedApi.feedback({
        suggestionType: 'unlinked_mention',
        targetId: item.sourceNoteId,
        accepted: true,
        metadata: { noteId, targetTitle: item.targetTitle, score: item.score },
      }).catch(() => undefined);
      if (mounted.current) setMentions(previous => previous.filter(entry => entry.sourceNoteId !== item.sourceNoteId));
      void load();
    } catch (linkError) {
      if (mounted.current) setError(errorText(linkError, '转换为双链失败'));
    } finally {
      if (mounted.current) setBusy('');
    }
  };

  const label = isDark ? 'text-gray-400' : 'text-gray-500';
  const card = isDark ? 'border-gray-700 bg-gray-900/50' : 'border-gray-200 bg-white';
  const input = `min-w-0 flex-1 rounded border px-2 py-1 text-[11px] outline-none focus:border-orange-500 ${
    isDark ? 'border-gray-600 bg-gray-900 text-gray-100' : 'border-gray-200 bg-white text-gray-800'
  }`;

  return (
    <section aria-label="引用与别名" className="space-y-4">
      <div className="flex items-center justify-between">
        <h4 className={`flex items-center gap-1 text-xs font-semibold ${isDark ? 'text-gray-300' : 'text-gray-600'}`}>
          <Link2 size={13} /> 块级反链 ({backlinks.length})
        </h4>
        <button type="button" onClick={() => void load()} disabled={loading} aria-label="刷新引用" className={label}>
          {loading ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
        </button>
      </div>
      {error && (
        <div role="alert" className={`flex items-start gap-1 rounded-lg p-2 text-[11px] ${isDark ? 'bg-red-950/50 text-red-300' : 'bg-red-50 text-red-700'}`}>
          <AlertCircle size={13} className="mt-0.5 shrink-0" /><span>{error}</span>
        </div>
      )}
      {!loading && backlinks.length === 0 ? (
        <p className={`text-[11px] ${label}`}>暂无其他笔记引用本笔记的块</p>
      ) : backlinks.map(item => (
        <article key={item.id} className={`rounded-lg border p-2 ${card}`}>
          <div className="flex items-start justify-between gap-2">
            <button
              type="button"
              onClick={() => onOpenNote?.(item.sourceId, item.sourceBlockId)}
              className="min-w-0 text-left text-[11px] font-medium text-orange-600 hover:underline dark:text-orange-400"
              disabled={!onOpenNote}
            >
              {item.sourceTitle || item.sourceId}
            </button>
            {onOpenNote && <ArrowUpRight size={12} className={label} />}
          </div>
          <p className={`mt-1 line-clamp-2 whitespace-pre-wrap text-[10px] ${isDark ? 'text-gray-300' : 'text-gray-600'}`}>
            {item.sourceBlockText || item.linkText || '（引用块正文已不可用）'}
          </p>
          <div className="mt-1 flex items-center gap-2">
            <span className={`text-[9px] ${label}`}>{item.refType}{item.dangling ? ' · 悬空引用' : ''}</span>
          </div>
        </article>
      ))}

      <div>
        <h4 className={`flex items-center gap-1 text-xs font-semibold ${isDark ? 'text-gray-300' : 'text-gray-600'}`}>
          <Tag size={13} /> 别名 ({aliases.length})
        </h4>
        <p className={`mt-0.5 text-[10px] ${label}`}>别名会参与未链接提及检测；停用后不再匹配。</p>
        <div className="mt-1.5 space-y-1">
          {aliases.map(item => (
            <div key={item.alias} className={`flex items-center gap-1.5 rounded border px-2 py-1 ${card}`}>
              <input
                type="checkbox"
                checked={item.enabled}
                onChange={() => void toggleAlias(item)}
                disabled={readOnly || busy === 'aliases'}
                aria-label={`${item.enabled ? '停用' : '启用'}别名 ${item.alias}`}
              />
              <span className={`min-w-0 flex-1 truncate text-[11px] ${item.enabled ? '' : 'line-through opacity-60'}`}>{item.alias}</span>
              <button
                type="button"
                onClick={() => void removeAlias(item)}
                disabled={readOnly || busy === 'aliases'}
                className="text-red-500 hover:underline disabled:opacity-40"
                aria-label={`删除别名 ${item.alias}`}
              >
                <Trash2 size={11} />
              </button>
            </div>
          ))}
          {aliases.length === 0 && <p className={`text-[10px] ${label}`}>还没有别名</p>}
        </div>
        {!readOnly && (
          <div className="mt-1.5 flex gap-1">
            <input
              value={aliasInput}
              onChange={event => setAliasInput(event.target.value)}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === 'Enter') {
                  event.preventDefault();
                  void addAlias();
                }
              }}
              maxLength={200}
              placeholder="添加别名"
              className={input}
            />
            <button
              type="button"
              onClick={() => void addAlias()}
              disabled={!aliasInput.trim() || busy === 'aliases'}
              className="inline-flex items-center gap-1 rounded bg-orange-600 px-2 text-[11px] text-white disabled:opacity-50"
            >
              {busy === 'aliases' ? <Loader2 size={11} className="animate-spin" /> : <Plus size={11} />}添加
            </button>
          </div>
        )}
      </div>

      <div>
        <h4 className={`flex items-center gap-1 text-xs font-semibold ${isDark ? 'text-gray-300' : 'text-gray-600'}`}>
          <Link2 size={13} /> 未链接提及 ({mentions.length})
        </h4>
        <div className="mt-1.5 space-y-1">
          {mentions.length === 0 ? (
            <p className={`text-[10px] ${label}`}>暂无待转换提及</p>
          ) : mentions.map(item => (
            <div key={item.sourceNoteId} className={`rounded border p-2 ${card}`}>
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => onOpenNote?.(item.sourceNoteId)}
                  disabled={!onOpenNote}
                  className="min-w-0 truncate text-left text-[11px] text-orange-600 hover:underline dark:text-orange-400"
                >
                  {item.sourceTitle}
                </button>
                <button
                  type="button"
                  onClick={() => void linkMention(item)}
                  disabled={readOnly || busy === `mention:${item.sourceNoteId}`}
                  className="inline-flex shrink-0 items-center gap-1 rounded bg-orange-600 px-1.5 py-0.5 text-[10px] text-white disabled:opacity-50"
                >
                  {busy === `mention:${item.sourceNoteId}` ? <Loader2 size={10} className="animate-spin" /> : <Check size={10} />}转双链
                </button>
              </div>
              <p className={`mt-1 line-clamp-2 text-[10px] ${isDark ? 'text-gray-300' : 'text-gray-600'}`}>{item.context}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
};

export default NoteReferencesPanel;
