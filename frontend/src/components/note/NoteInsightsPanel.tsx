import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Copy, FolderInput, Loader2, RefreshCw, Sparkles } from 'lucide-react';
import {
  intelligenceApi,
  type DuplicateGroup,
  type FolderSuggestion,
  type ReviewItem,
  type StaleFlag,
} from '../../services/note/intelligence';
import { useApp } from '../../contexts/AppContext';

interface NoteInsightsPanelProps {
  /** 当前打开的笔记；不传时只显示全局回顾与重复组。 */
  noteId?: string;
  onOpenNote?: (noteId: string) => void;
  /** 采纳文件夹建议（复用面板已有的移动逻辑）。 */
  onMoveToFolder?: (noteId: string, folderId: string) => void;
}

const errorText = (error: unknown, fallback: string) =>
  error instanceof Error && error.message ? error.message : fallback;

const NoteInsightsPanel: React.FC<NoteInsightsPanelProps> = ({ noteId, onOpenNote, onMoveToFolder }) => {
  const { theme } = useApp();
  const isDark = theme === 'dark';
  const [reviews, setReviews] = useState<ReviewItem[]>([]);
  const [duplicates, setDuplicates] = useState<DuplicateGroup[]>([]);
  const [stale, setStale] = useState<StaleFlag[]>([]);
  const [folders, setFolders] = useState<FolderSuggestion[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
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
      const [reviewItems, groups, flags, folderSuggestions] = await Promise.all([
        intelligenceApi.reviewItems(8).catch(() => []),
        intelligenceApi.duplicates().catch(() => []),
        noteId ? intelligenceApi.staleFlags(noteId).catch(() => []) : Promise.resolve([]),
        noteId ? intelligenceApi.folderSuggestions(noteId).catch(() => []) : Promise.resolve([]),
      ]);
      if (!mounted.current) return;
      setReviews(reviewItems ?? []);
      setDuplicates(groups ?? []);
      setStale(flags ?? []);
      setFolders(folderSuggestions ?? []);
    } catch (loadError) {
      if (mounted.current) setError(errorText(loadError, '加载智能建议失败'));
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [noteId]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    setReviews([]);
    setDuplicates([]);
    setStale([]);
    setFolders([]);
  }, [noteId]);

  const rate = async (item: ReviewItem, rating: number) => {
    setBusy(item.id);
    setError('');
    try {
      await intelligenceApi.reviewFeedback(item.id, rating);
      if (mounted.current) setReviews(previous => previous.filter(entry => entry.id !== item.id));
    } catch (rateError) {
      if (mounted.current) setError(errorText(rateError, '记录回顾评分失败'));
    } finally {
      if (mounted.current) setBusy('');
    }
  };

  const dismissStale = async (flag: StaleFlag) => {
    setBusy(flag.id);
    setError('');
    try {
      await intelligenceApi.dismissStale(flag.id);
      if (mounted.current) setStale(previous => previous.filter(entry => entry.id !== flag.id));
    } catch (dismissError) {
      if (mounted.current) setError(errorText(dismissError, '忽略过期提示失败'));
    } finally {
      if (mounted.current) setBusy('');
    }
  };

  const sectionClass = `rounded-xl border p-4 ${isDark ? 'border-gray-800 bg-gray-900' : 'border-gray-200 bg-white'}`;
  const titleClass = `flex items-center gap-2 text-sm font-semibold ${isDark ? 'text-gray-100' : 'text-gray-900'}`;
  const muted = isDark ? 'text-gray-400' : 'text-gray-500';

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className={`text-sm font-semibold ${isDark ? 'text-white' : 'text-gray-900'}`}>智能建议</h2>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className={`inline-flex items-center gap-1 text-xs ${muted}`}
        >
          {loading ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}刷新
        </button>
      </div>
      {error && (
        <p role="alert" className={`rounded-lg p-2 text-xs ${isDark ? 'bg-red-950/40 text-red-300' : 'bg-red-50 text-red-700'}`}>
          {error}
        </p>
      )}

      <section className={sectionClass} aria-label="每日回顾">
        <h3 className={titleClass}><Sparkles size={15} className="text-orange-500" />待回顾（{reviews.length}）</h3>
        <p className={`mt-1 text-[11px] ${muted}`}>评分会调整下次出现间隔；1–2 分表示暂时不再展示。</p>
        {reviews.length === 0 ? (
          <p className={`mt-3 text-xs ${muted}`}>暂无到期回顾项。</p>
        ) : (
          <div className="mt-3 space-y-3">
            {reviews.map(item => (
              <article key={item.id} className={`rounded-lg border p-3 ${isDark ? 'border-gray-700' : 'border-gray-200'}`}>
                <div className="flex items-start justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => item.noteId && onOpenNote?.(item.noteId)}
                    disabled={!item.noteId || !onOpenNote}
                    className="min-w-0 truncate text-left text-xs font-medium text-orange-600 hover:underline disabled:opacity-70 dark:text-orange-400"
                  >
                    {item.title || '未命名'}
                  </button>
                  <span className={`shrink-0 text-[10px] ${muted}`}>
                    {item.sourceType === 'knowledge_card' ? '知识卡' : '笔记'} · {item.reviewCount} 次
                  </span>
                </div>
                {item.summary && (
                  <p className={`mt-1 line-clamp-3 whitespace-pre-wrap text-[11px] ${isDark ? 'text-gray-300' : 'text-gray-600'}`}>
                    {item.summary}
                  </p>
                )}
                <div className="mt-2 flex flex-wrap gap-1">
                  {[1, 2, 3, 4, 5].map(rating => (
                    <button
                      key={rating}
                      type="button"
                      disabled={busy === item.id}
                      onClick={() => void rate(item, rating)}
                      className={`h-6 w-6 rounded text-[10px] ${rating <= 2
                        ? 'bg-red-100 text-red-700 dark:bg-red-950/50 dark:text-red-300'
                        : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'} disabled:opacity-40`}
                      title={rating <= 2 ? '之后不再频繁出现' : '记得较牢，延长间隔'}
                    >
                      {rating}
                    </button>
                  ))}
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      <section className={sectionClass} aria-label="过期内容提示">
        <h3 className={titleClass}><AlertTriangle size={15} className="text-amber-500" />过期提示（{stale.length}）</h3>
        {!noteId ? (
          <p className={`mt-2 text-xs ${muted}`}>打开一篇笔记后检查其时效规则。</p>
        ) : stale.length === 0 ? (
          <p className={`mt-2 text-xs ${muted}`}>没有检测到过期风险。</p>
        ) : (
          <div className="mt-2 space-y-2">
            {stale.map(flag => (
              <article key={flag.id} className={`rounded-lg border p-2.5 ${isDark ? 'border-gray-700' : 'border-gray-200'}`}>
                <p className={`text-[11px] ${isDark ? 'text-gray-200' : 'text-gray-700'}`}>{flag.reason}</p>
                {flag.suggestedAction && <p className={`mt-1 text-[10px] ${muted}`}>建议：{flag.suggestedAction}</p>}
                <button
                  type="button"
                  onClick={() => void dismissStale(flag)}
                  disabled={busy === flag.id}
                  className="mt-1 text-[10px] text-orange-600 hover:underline disabled:opacity-40"
                >
                  {busy === flag.id ? '处理中…' : '已复核，忽略'}
                </button>
              </article>
            ))}
          </div>
        )}
      </section>

      <section className={sectionClass} aria-label="近重复笔记">
        <h3 className={titleClass}><Copy size={15} className="text-orange-500" />近重复（{duplicates.length}）</h3>
        {duplicates.length === 0 ? (
          <p className={`mt-2 text-xs ${muted}`}>没有发现余弦相似度超过 0.92 的笔记组。</p>
        ) : duplicates.map(group => (
          <div key={group.id} className={`mt-2 rounded-lg border p-2.5 ${isDark ? 'border-gray-700' : 'border-gray-200'}`}>
            <p className={`text-[10px] ${muted}`}>最高相似度 {(group.maxSimilarity * 100).toFixed(1)}%</p>
            <ul className="mt-1 space-y-1">
              {group.notes.map(note => (
                <li key={note.id}>
                  <button
                    type="button"
                    onClick={() => onOpenNote?.(note.id)}
                    disabled={!onOpenNote}
                    className="max-w-full truncate text-left text-[11px] text-orange-600 hover:underline disabled:opacity-70 dark:text-orange-400"
                  >
                    {note.title || '未命名'}{note.noteNo ? ` · ${note.noteNo}` : ''}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ))}
        <p className={`mt-2 text-[10px] ${muted}`}>合并仍走知识库既有合并能力，避免在这里重复实现。</p>
      </section>

      <section className={sectionClass} aria-label="文件夹建议">
        <h3 className={titleClass}><FolderInput size={15} className="text-orange-500" />文件夹建议（{folders.length}）</h3>
        {!noteId ? (
          <p className={`mt-1 text-[11px] ${muted}`}>打开一篇笔记后根据语义与知识卡主题推荐归档位置。</p>
        ) : folders.length === 0 ? (
          <p className={`mt-1 text-[11px] ${muted}`}>暂无可推荐的文件夹；需要已有文件夹成员带向量索引。</p>
        ) : (
          <div className="mt-2 space-y-2">
            {folders.map(item => (
              <div key={item.folderId} className={`rounded-lg border p-2.5 ${isDark ? 'border-gray-700' : 'border-gray-200'}`}>
                <div className="flex items-center justify-between gap-2">
                  <span className={`truncate text-[11px] font-medium ${isDark ? 'text-gray-200' : 'text-gray-700'}`}>
                    {item.folderName}
                  </span>
                  <span className={`shrink-0 text-[10px] ${muted}`}>{Math.round(item.score * 100)}%</span>
                </div>
                <p className={`mt-1 text-[10px] ${muted}`}>{item.reason}</p>
                {onMoveToFolder && (
                  <button
                    type="button"
                    onClick={() => onMoveToFolder(noteId, item.folderId)}
                    className="mt-1 text-[10px] text-orange-600 hover:underline"
                  >
                    移入此文件夹
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
        <p className={`mt-2 text-[10px] ${muted}`}>建议不会自动移动，必须由你确认。</p>
      </section>
    </div>
  );
};

interface NoteInsightsEmbeddedProps {
  noteId?: string;
  onOpenNote?: (noteId: string) => void;
}

/** 今日页只展示全局回顾与重复组，避免在没有笔记时发无关请求。 */
export const NoteInsightsEmbedded: React.FC<NoteInsightsEmbeddedProps> = ({ noteId, onOpenNote }) => (
  <NoteInsightsPanel noteId={noteId} onOpenNote={onOpenNote} />
);

export default NoteInsightsPanel;
