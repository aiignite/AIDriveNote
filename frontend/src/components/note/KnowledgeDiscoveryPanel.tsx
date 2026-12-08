import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  Check,
  Link2,
  Loader2,
  Network,
  RefreshCw,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import {
  relatedApi,
  type RelatedSuggestion,
  type SuggestionType,
  type UnlinkedMention,
} from '../../services/note/smartNotes';

interface KnowledgeDiscoveryPanelProps {
  /** 当前笔记；不传时仍可使用文本语义推荐。 */
  noteId?: string;
  /** 编辑器可传入当前段落，避免组件自己读取笔记正文。 */
  initialText?: string;
  isDark?: boolean;
  onOpenNote?: (noteId: string) => void;
}

type DiscoveryTab = 'related' | 'incoming' | 'outgoing';
type PanelState = 'loading' | 'error' | 'ready';

const TAB_LABELS: Record<DiscoveryTab, string> = {
  related: '相关片段',
  incoming: '未链接入链',
  outgoing: '未链接出链',
};

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function itemKey(type: SuggestionType, id: string): string {
  return `${type}:${id}`;
}

export function mentionKey(item: UnlinkedMention, outgoingTab: boolean): string {
  return outgoingTab ? `target:${item.targetId || item.targetTitle}` : `source:${item.sourceNoteId}`;
}

export async function runMentionBatch(
  items: UnlinkedMention[],
  outgoingTab: boolean,
  selected: Set<string>,
  noteId: string,
  onLinked: (item: UnlinkedMention, key: string) => void,
) {
  const failures: UnlinkedMention[] = [];
  let feedbackFailures = 0;
  for (const item of items) {
    const key = mentionKey(item, outgoingTab);
    if (!selected.has(key)) continue;
    try {
      await relatedApi.linkMention(noteId, {
        sourceNoteId: item.sourceNoteId,
        targetTitle: item.targetTitle,
        ...(outgoingTab && item.targetId && item.matchedText ? { matchedText: item.matchedText } : {}),
      });
      onLinked(item, key);
      try {
        await relatedApi.feedback({
          suggestionType: 'unlinked_mention',
          targetId: outgoingTab ? item.targetId || item.sourceNoteId : item.sourceNoteId,
          accepted: true,
          metadata: { noteId, targetTitle: item.targetTitle, score: item.score },
        });
      } catch {
        feedbackFailures += 1;
      }
    } catch {
      failures.push(item);
    }
  }
  return { failures, feedbackFailures };
}

export const KnowledgeDiscoveryPanel: React.FC<KnowledgeDiscoveryPanelProps> = ({
  noteId,
  initialText = '',
  isDark = false,
  onOpenNote,
}) => {
  const [tab, setTab] = useState<DiscoveryTab>('related');
  const [text, setText] = useState(initialText);
  const [limit, setLimit] = useState(6);
  const [suggestions, setSuggestions] = useState<RelatedSuggestion[]>([]);
  const [scoreKind, setScoreKind] = useState<string | null | undefined>(undefined);
  const [incoming, setIncoming] = useState<UnlinkedMention[]>([]);
  const [outgoing, setOutgoing] = useState<UnlinkedMention[]>([]);
  const [relatedState, setRelatedState] = useState<PanelState>(text.trim().length >= 2 ? 'loading' : 'ready');
  const [mentionsState, setMentionsState] = useState<PanelState>(noteId ? 'loading' : 'ready');
  const [relatedError, setRelatedError] = useState('');
  const [mentionsError, setMentionsError] = useState('');
  const [actionError, setActionError] = useState('');
  const [busy, setBusy] = useState('');
  const [ignored, setIgnored] = useState<Set<string>>(new Set());
  const [selectedMentions, setSelectedMentions] = useState<Set<string>>(new Set());
  const [batchBusy, setBatchBusy] = useState(false);
  const requestSeq = useRef(0);
  const mentionSeq = useRef(0);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      requestSeq.current += 1;
      mentionSeq.current += 1;
    };
  }, []);

  useEffect(() => {
    setText(initialText);
  }, [initialText]);

  const searchRelated = useCallback(async (query: string, resultLimit: number) => {
    const seq = ++requestSeq.current;
    if (query.trim().length < 2) {
      setSuggestions([]);
      setRelatedState('ready');
      setRelatedError('');
      return;
    }
    setRelatedState('loading');
    setRelatedError('');
    try {
      const result = await relatedApi.live({ noteId, text: query, limit: resultLimit });
      if (!mounted.current || seq !== requestSeq.current) return;
      setSuggestions(result.items ?? []);
      setScoreKind(result.scoreKind);
      setRelatedState('ready');
    } catch (error) {
      if (!mounted.current || seq !== requestSeq.current) return;
      setSuggestions([]);
      setRelatedError(errorMessage(error, '加载相关片段失败'));
      setRelatedState('error');
    }
  }, [noteId]);

  // 写作时推荐按 600ms 防抖；输入中/结果切换都不会触发过期请求覆盖。
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void searchRelated(text, limit);
    }, 600);
    return () => window.clearTimeout(timer);
  }, [text, limit, searchRelated]);

  const loadMentions = useCallback(async () => {
    if (!noteId) {
      setIncoming([]);
      setOutgoing([]);
      setMentionsState('ready');
      return;
    }
    const seq = ++mentionSeq.current;
    setMentionsState('loading');
    setMentionsError('');
    try {
      const [incomingResult, outgoingResult] = await Promise.all([
        relatedApi.unlinkedMentions(noteId),
        relatedApi.unlinkedOutgoing(noteId),
      ]);
      if (!mounted.current || seq !== mentionSeq.current) return;
      setIncoming(incomingResult.items ?? []);
      setOutgoing(outgoingResult.items ?? []);
      setSelectedMentions(new Set());
      setMentionsState('ready');
    } catch (error) {
      if (!mounted.current || seq !== mentionSeq.current) return;
      setMentionsError(errorMessage(error, '加载未链接提及失败'));
      setMentionsState('error');
    }
  }, [noteId]);

  useEffect(() => {
    void loadMentions();
  }, [loadMentions]);

  const visibleSuggestions = useMemo(
    () => suggestions.filter(item => !ignored.has(itemKey('related', item.chunkId || item.noteId))),
    [suggestions, ignored],
  );

  const visibleIncoming = useMemo(
    () => incoming.filter(item => !ignored.has(itemKey('unlinked_mention', mentionKey(item, false)))),
    [incoming, ignored],
  );

  const visibleOutgoing = useMemo(
    () => outgoing.filter(item => !ignored.has(itemKey('unlinked_mention', mentionKey(item, true)))),
    [outgoing, ignored],
  );

  const ignoreSuggestion = async (type: SuggestionType, targetId: string, visualId = targetId) => {
    const key = itemKey(type, visualId);
    setBusy(key);
    setActionError('');
    setIgnored(prev => new Set(prev).add(key));
    try {
      await relatedApi.feedback({
        suggestionType: type,
        targetId,
        accepted: false,
        metadata: noteId ? { noteId } : undefined,
      });
    } catch (error) {
      // 反馈失败仍保留本次忽略结果，但明确提示，避免用户误以为已记录。
      setActionError(errorMessage(error, '忽略已生效，但反馈未能送达'));
    } finally {
      if (mounted.current) setBusy('');
    }
  };

  const acceptRelated = async (item: RelatedSuggestion) => {
    const key = itemKey('related', item.chunkId || item.noteId);
    setBusy(key);
    setActionError('');
    try {
      await relatedApi.feedback({
        suggestionType: 'related',
        targetId: item.noteId,
        accepted: true,
        metadata: { noteId, sourceChunkId: item.chunkId, score: item.score },
      });
      if (onOpenNote) onOpenNote(item.noteId);
    } catch (error) {
      setActionError(errorMessage(error, '采纳推荐失败'));
    } finally {
      if (mounted.current) setBusy('');
    }
  };

  const acceptMention = async (item: UnlinkedMention, outgoingTab: boolean) => {
    if (!noteId) return;
    const key = itemKey('unlinked_mention', mentionKey(item, outgoingTab));
    setBusy(key);
    setActionError('');
    try {
      // 路径始终是当前笔记：入链时为目标，出链时为来源。
      await relatedApi.linkMention(noteId, {
        sourceNoteId: item.sourceNoteId,
        targetTitle: item.targetTitle,
        ...(outgoingTab && item.targetId && item.matchedText ? { matchedText: item.matchedText } : {}),
      });
      setIncoming(prev => prev.filter(entry => mentionKey(entry, false) !== mentionKey(item, false)));
      setOutgoing(prev => prev.filter(entry => mentionKey(entry, true) !== mentionKey(item, true)));
      setSelectedMentions(prev => {
        const next = new Set(prev);
        next.delete(mentionKey(item, outgoingTab));
        return next;
      });
      try {
        await relatedApi.feedback({
          suggestionType: 'unlinked_mention',
          targetId: outgoingTab ? item.targetId || item.sourceNoteId : item.sourceNoteId,
          accepted: true,
          metadata: { noteId, targetTitle: item.targetTitle, score: item.score },
        });
      } catch (error) {
        setActionError(errorMessage(error, '链接已创建，但反馈未能送达'));
      }
    } catch (error) {
      setActionError(errorMessage(error, '创建链接失败'));
    } finally {
      if (mounted.current) setBusy('');
    }
  };

  const acceptSelectedMentions = async (items: UnlinkedMention[], outgoingTab: boolean) => {
    if (!noteId || batchBusy) return;
    const selected = items.filter(item => selectedMentions.has(mentionKey(item, outgoingTab)));
    if (!selected.length) return;
    setBatchBusy(true);
    setActionError('');
    const failures: string[] = [];
    let feedbackFailures = 0;
    const result = await runMentionBatch(selected, outgoingTab, selectedMentions, noteId, (item, key) => {
      setIncoming(prev => prev.filter(entry => mentionKey(entry, false) !== mentionKey(item, false)));
      setOutgoing(prev => prev.filter(entry => mentionKey(entry, true) !== mentionKey(item, true)));
      setSelectedMentions(prev => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    });
    failures.push(...result.failures.map(item => outgoingTab ? item.targetTitle : item.sourceTitle));
    feedbackFailures = result.feedbackFailures;
    if (failures.length) {
      setActionError(`${failures.length} 项转换失败，已保留：${failures.join('、')}${feedbackFailures ? `；另有 ${feedbackFailures} 项反馈未送达` : ''}`);
    } else if (feedbackFailures) {
      setActionError(`链接已全部创建，但 ${feedbackFailures} 项反馈未能送达`);
    }
    if (mounted.current) setBatchBusy(false);
  };

  const inputClass = `w-full rounded-lg border px-3 py-2 text-sm outline-none focus:border-orange-500 focus:ring-2 focus:ring-orange-100 ${
    isDark ? 'border-gray-700 bg-gray-900 text-gray-100' : 'border-gray-200 bg-white text-gray-900'
  }`;
  const buttonClass = `inline-flex items-center justify-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors disabled:opacity-50 ${
    isDark ? 'bg-gray-700 text-gray-200 hover:bg-gray-600' : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
  }`;
  const primaryClass = 'inline-flex items-center justify-center gap-1 rounded-lg bg-orange-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-orange-700 disabled:opacity-50';

  const renderRelated = () => {
    if (relatedState === 'loading') return <PanelLoading isDark={isDark} />;
    if (relatedState === 'error') return <PanelError message={relatedError} isDark={isDark} onRetry={() => void searchRelated(text, limit)} />;
    if (text.trim().length < 2) {
      return <PanelEmpty isDark={isDark} title="输入正在编辑的内容" description="至少 2 个字符后自动推荐语义相关的笔记片段。" />;
    }
    if (!visibleSuggestions.length) {
      return <PanelEmpty isDark={isDark} title="没有相关片段" description="可以换一段文字，或继续写作后稍后再看。" />;
    }
    return (
      <div className="space-y-3">
        {visibleSuggestions.map(item => {
          const targetId = item.chunkId || item.noteId;
          const key = itemKey('related', targetId);
          return (
            <article key={key} className={`rounded-xl border p-3 ${isDark ? 'border-gray-700 bg-gray-800/60' : 'border-gray-200 bg-gray-50'}`}>
              <div className="flex items-start justify-between gap-2">
                <button type="button" onClick={() => onOpenNote?.(item.noteId)} className="min-w-0 text-left" disabled={!onOpenNote}>
                  <h4 className={`truncate text-sm font-semibold ${isDark ? 'text-gray-100' : 'text-gray-900'}`}>{item.title}</h4>
                  <p className={`mt-0.5 text-[11px] ${isDark ? 'text-gray-400' : 'text-gray-500'}`}>
                    {scoreKind === 'rrf' ? `检索相关度 ${item.score.toFixed(4)}` : `相关度 ${Math.round(item.score * 100)}%`}{item.linked ? ' · 已链接' : ''}
                  </p>
                </button>
                {onOpenNote && <ArrowUpRight size={15} className={isDark ? 'text-gray-400' : 'text-gray-500'} />}
              </div>
              <p className={`mt-2 line-clamp-3 whitespace-pre-wrap text-xs leading-relaxed ${isDark ? 'text-gray-300' : 'text-gray-600'}`}>
                {item.chunkText || item.snippet}
              </p>
              <div className="mt-3 flex justify-end gap-2">
                <button type="button" className={buttonClass} disabled={busy === key} onClick={() => void ignoreSuggestion('related', item.noteId)}>
                  <X size={12} />忽略
                </button>
                <button type="button" className={primaryClass} disabled={busy === key} onClick={() => void acceptRelated(item)}>
                  {busy === key ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />}采纳
                </button>
              </div>
            </article>
          );
        })}
      </div>
    );
  };

  const renderMentions = (items: UnlinkedMention[], outgoingTab: boolean) => {
    if (!noteId) {
      return <PanelEmpty isDark={isDark} title="需要打开一篇笔记" description="入链和出链检测以当前笔记为上下文。" />;
    }
    if (mentionsState === 'loading') return <PanelLoading isDark={isDark} />;
    if (mentionsState === 'error') return <PanelError message={mentionsError} isDark={isDark} onRetry={() => void loadMentions()} />;
    if (!items.length) {
      return <PanelEmpty isDark={isDark} title={outgoingTab ? '没有待链接的对外提及' : '没有待链接的入链'} description="新的正文提及会在刷新后出现在这里。" />;
    }
    const selectedCount = items.filter(item => selectedMentions.has(mentionKey(item, outgoingTab))).length;
    const allSelected = selectedCount === items.length;
    return (
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <label className={`inline-flex items-center gap-2 text-xs ${isDark ? 'text-gray-300' : 'text-gray-600'}`}>
            <input
              type="checkbox"
              checked={allSelected}
              onChange={() => setSelectedMentions(prev => {
                const next = new Set(prev);
                for (const item of items) {
                  const key = mentionKey(item, outgoingTab);
                  if (allSelected) next.delete(key);
                  else next.add(key);
                }
                return next;
              })}
              disabled={batchBusy}
            />
            全选{selectedCount ? `（已选 ${selectedCount} 项）` : ''}
          </label>
          <button
            type="button"
            className={primaryClass}
            disabled={!selectedCount || batchBusy}
            onClick={() => void acceptSelectedMentions(items, outgoingTab)}
          >
            {batchBusy ? <Loader2 size={12} className="animate-spin" /> : <Link2 size={12} />}
            批量转换选中
          </button>
        </div>
        {items.map(item => {
          const key = itemKey('unlinked_mention', mentionKey(item, outgoingTab));
          const feedbackTargetId = outgoingTab ? item.targetId || item.sourceNoteId : item.sourceNoteId;
          return (
            <article key={key} className={`rounded-xl border p-3 ${isDark ? 'border-gray-700 bg-gray-800/60' : 'border-gray-200 bg-gray-50'}`}>
              <div className="flex items-start justify-between gap-2">
                <label className="mt-1 shrink-0" aria-label={`选择 ${outgoingTab ? item.targetTitle : item.sourceTitle}`}>
                  <input
                    type="checkbox"
                    checked={selectedMentions.has(mentionKey(item, outgoingTab))}
                    onChange={() => setSelectedMentions(prev => {
                      const next = new Set(prev);
                      const mentionId = mentionKey(item, outgoingTab);
                      if (next.has(mentionId)) next.delete(mentionId);
                      else next.add(mentionId);
                      return next;
                    })}
                    disabled={batchBusy}
                  />
                </label>
                <div className="min-w-0">
                  <h4 className={`truncate text-sm font-semibold ${isDark ? 'text-gray-100' : 'text-gray-900'}`}>
                    {outgoingTab ? item.targetTitle : item.sourceTitle}
                  </h4>
                  <p className={`mt-0.5 text-[11px] ${isDark ? 'text-gray-400' : 'text-gray-500'}`}>
                    {outgoingTab ? `当前笔记提到「${item.targetTitle}」` : `提到「${item.targetTitle}」`} · {Math.round(item.score * 100)}%
                  </p>
                </div>
                {!outgoingTab && onOpenNote && (
                  <button type="button" className={buttonClass} onClick={() => onOpenNote(item.sourceNoteId)} aria-label={`打开 ${item.sourceTitle}`}>
                    <ArrowUpRight size={13} />
                  </button>
                )}
              </div>
              <blockquote className={`mt-2 border-l-2 pl-2 text-xs leading-relaxed ${isDark ? 'border-gray-600 text-gray-300' : 'border-gray-300 text-gray-600'}`}>
                {item.context}
              </blockquote>
              <div className="mt-3 flex justify-end gap-2">
                <button type="button" className={buttonClass} disabled={busy === key || batchBusy} onClick={() => void ignoreSuggestion('unlinked_mention', feedbackTargetId, mentionKey(item, outgoingTab))}>
                  <X size={12} />忽略
                </button>
                <button type="button" className={primaryClass} disabled={busy === key || batchBusy} onClick={() => void acceptMention(item, outgoingTab)}>
                  {busy === key ? <Loader2 size={12} className="animate-spin" /> : <Link2 size={12} />}转为双链
                </button>
              </div>
            </article>
          );
        })}
      </div>
    );
  };

  return (
    <section className={`flex h-full min-h-0 flex-col rounded-xl border ${isDark ? 'border-gray-700 bg-gray-900' : 'border-gray-200 bg-white'}`} aria-label="知识发现">
      <header className={`shrink-0 border-b p-4 ${isDark ? 'border-gray-700' : 'border-gray-200'}`}>
        <div className="flex items-center gap-2">
          <Sparkles size={17} className="text-orange-500" />
          <h2 className={`text-sm font-semibold ${isDark ? 'text-white' : 'text-gray-900'}`}>知识发现</h2>
          <button type="button" className={`ml-auto ${buttonClass}`} onClick={() => {
            void searchRelated(text, limit);
            void loadMentions();
          }} aria-label="刷新知识发现">
            <RefreshCw size={13} />
          </button>
        </div>
        <div className="mt-3 flex gap-1" role="tablist" aria-label="知识发现类型">
          {(Object.keys(TAB_LABELS) as DiscoveryTab[]).map(key => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              onClick={() => setTab(key)}
              className={`flex-1 rounded-lg px-2 py-1.5 text-xs font-medium ${tab === key ? 'bg-orange-600 text-white' : isDark ? 'text-gray-400 hover:bg-gray-800' : 'text-gray-500 hover:bg-gray-100'}`}
            >
              {TAB_LABELS[key]}
            </button>
          ))}
        </div>
      </header>
      {actionError && (
        <div className={`m-3 shrink-0 rounded-lg p-2 text-xs ${isDark ? 'bg-red-950/50 text-red-300' : 'bg-red-50 text-red-700'}`} role="alert">
          {actionError}
        </div>
      )}
      {tab === 'related' && (
        <div className={`shrink-0 border-b p-3 ${isDark ? 'border-gray-800' : 'border-gray-100'}`}>
          <label className={`mb-1.5 block text-[11px] ${isDark ? 'text-gray-400' : 'text-gray-500'}`}>当前段落</label>
          <textarea
            value={text}
            onChange={event => setText(event.target.value)}
            className={`${inputClass} min-h-[76px] resize-y`}
            placeholder="粘贴或输入正在编辑的内容…"
            rows={3}
          />
          <div className="mt-2 flex items-center justify-between">
            <span className={`text-[11px] ${isDark ? 'text-gray-500' : 'text-gray-400'}`}>停止输入 0.6 秒后检索</span>
            <select value={limit} onChange={event => setLimit(Number(event.target.value))} className={inputClass} aria-label="推荐数量">
              {[3, 6, 10].map(value => <option key={value} value={value}>{value} 条</option>)}
            </select>
          </div>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto p-3" role="tabpanel">
        {tab === 'related' ? renderRelated() : tab === 'incoming' ? renderMentions(visibleIncoming, false) : renderMentions(visibleOutgoing, true)}
      </div>
    </section>
  );
};

const PanelLoading: React.FC<{ isDark: boolean }> = ({ isDark }) => (
  <div className={`flex items-center justify-center gap-2 py-12 text-sm ${isDark ? 'text-gray-400' : 'text-gray-500'}`} role="status">
    <Loader2 size={17} className="animate-spin text-orange-500" />正在发现知识关联…
  </div>
);

const PanelError: React.FC<{ message: string; isDark: boolean; onRetry: () => void }> = ({ message, isDark, onRetry }) => (
  <div className={`rounded-xl border p-4 ${isDark ? 'border-red-900 bg-red-950/30 text-red-300' : 'border-red-200 bg-red-50 text-red-700'}`} role="alert">
    <div className="flex items-start gap-2 text-xs"><AlertCircle size={15} className="mt-0.5 shrink-0" /><span>{message}</span></div>
    <button type="button" onClick={onRetry} className="mt-3 inline-flex items-center gap-1 text-xs font-medium underline"><RefreshCw size={12} />重试</button>
  </div>
);

const PanelEmpty: React.FC<{ title: string; description: string; isDark: boolean }> = ({ title, description, isDark }) => (
  <div className="flex flex-col items-center justify-center px-4 py-12 text-center">
    <Network size={32} className={isDark ? 'text-gray-700' : 'text-gray-300'} />
    <h3 className={`mt-3 text-sm font-medium ${isDark ? 'text-gray-300' : 'text-gray-700'}`}>{title}</h3>
    <p className={`mt-1 max-w-xs text-xs leading-relaxed ${isDark ? 'text-gray-500' : 'text-gray-400'}`}>{description}</p>
  </div>
);

export default KnowledgeDiscoveryPanel;
