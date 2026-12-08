import { ArrowLeft } from 'lucide-react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import KnowledgeGraph from '../components/note/KnowledgeGraph';

/** 独立图谱页：/graph 显示全局图，带 noteId 时保留 1–2 跳局部图。 */
const NoteGraphPage = () => {
  const { noteId: routeNoteId, id } = useParams<{ noteId?: string; id?: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const noteId = routeNoteId ?? id ?? searchParams.get('noteId') ?? '';

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-white dark:bg-gray-950">
      <header className="safe-x flex h-14 shrink-0 items-center gap-3 border-b border-gray-200 bg-white dark:border-gray-800 dark:bg-gray-900">
        <Link to="/" className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-gray-500 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-gray-800" aria-label="返回笔记">
          <ArrowLeft size={18} />
        </Link>
        <div className="min-w-0">
          <h1 className="truncate text-sm font-semibold text-gray-900 dark:text-white">知识图谱</h1>
          <p className="truncate text-[11px] text-gray-400">{noteId ? '当前笔记 · 1–2 跳局部关系' : '全部可读笔记 · 全局关系'}</p>
        </div>
        {noteId && (
          <button
            type="button"
            onClick={() => navigate(`/note/${encodeURIComponent(noteId)}`)}
            className="ml-auto shrink-0 rounded-lg border border-gray-200 px-3 py-2 text-xs text-gray-600 dark:border-gray-700 dark:text-gray-300"
          >
            打开当前笔记
          </button>
        )}
      </header>
      <KnowledgeGraph noteId={noteId || undefined} onOpenNote={id => navigate(`/note/${encodeURIComponent(id)}`)} />
    </div>
  );
};

export default NoteGraphPage;
