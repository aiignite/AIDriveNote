import { ArrowLeft, Network } from 'lucide-react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import KnowledgeGraph from '../components/note/KnowledgeGraph';

/** 独立图谱页：/graph 显示全局图，带 noteId 时保留 1–2 跳局部图。 */
const NoteGraphPage = () => {
  const { noteId: routeNoteId, id } = useParams<{ noteId?: string; id?: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const noteId = routeNoteId ?? id ?? searchParams.get('noteId') ?? '';

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-white dark:bg-zinc-950">
      <div className="safe-x flex h-10 shrink-0 items-center gap-2.5 border-b border-gray-200/80 bg-gray-50/80 dark:border-zinc-800 dark:bg-zinc-900/80">
        <Link
          to={noteId ? `/note/${encodeURIComponent(noteId)}` : '/notes'}
          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-gray-600 hover:bg-gray-200/70 dark:text-zinc-300 dark:hover:bg-zinc-800"
          aria-label="返回笔记"
        >
          <ArrowLeft size={14} />
          <span>返回笔记</span>
        </Link>
        <span className="h-3.5 w-px bg-gray-200 dark:bg-zinc-700" />
        <Network size={14} className="shrink-0 text-orange-500" />
        <h1 className="truncate text-xs font-semibold text-gray-800 dark:text-zinc-100">知识图谱</h1>
        <span className="truncate text-[11px] text-gray-400 dark:text-zinc-500">
          {noteId ? '当前笔记 · 1–2 跳局部关系' : '全部可读笔记 · 全局关系'}
        </span>
        {noteId && (
          <button
            type="button"
            onClick={() => navigate(`/note/${encodeURIComponent(noteId)}`)}
            className="ml-auto shrink-0 rounded-md border border-gray-200 bg-white px-2.5 py-1 text-xs text-gray-600 hover:bg-gray-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
          >
            打开当前笔记
          </button>
        )}
      </div>
      <KnowledgeGraph noteId={noteId || undefined} onOpenNote={id => navigate(`/note/${encodeURIComponent(id)}`)} />
    </div>
  );
};

export default NoteGraphPage;
