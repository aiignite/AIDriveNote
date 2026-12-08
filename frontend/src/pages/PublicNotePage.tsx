import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Brain, Code2, FileText, GitFork, Loader2, Moon, Sun } from 'lucide-react';
import { noteApi, type NoteDocumentMeta, type NoteType } from '../services/note';
import { useApp } from '../contexts/AppContext';
import Logo from '../components/Logo';
import AIChatMarkdown from '../components/ai/AIChatMarkdown';
import NoteEditorContainer from '../components/note/NoteEditorContainer';

const TYPE_LABEL: Record<string, { label: string; icon: React.ReactNode }> = {
  rich_text: { label: '富文本笔记', icon: <FileText size={13} /> },
  markdown: { label: 'Markdown 笔记', icon: <Code2 size={13} /> },
  mindmap: { label: '思维导图', icon: <Brain size={13} /> },
  flowchart: { label: '流程图', icon: <GitFork size={13} /> },
  document: { label: '文档附件', icon: <FileText size={13} /> },
};

/** 公开只读笔记页（无需登录，按分享 token 访问，完整保留结构化排版与图表渲染）。 */
const PublicNotePage: React.FC = () => {
  const { token } = useParams<{ token: string }>();
  const { theme, toggleTheme } = useApp();
  const isDark = theme === 'dark';
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [note, setNote] = useState<{
    title: string;
    noteType: string;
    content: unknown;
    description?: string | null;
    document?: NoteDocumentMeta | null;
    updatedAt?: string | null;
  } | null>(null);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    void (async () => {
      try {
        const data = await noteApi.publicGet(token);
        if (!cancelled) setNote(data);
      } catch {
        if (!cancelled) setError('链接无效、已过期或已被作者撤销');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [token]);

  const typeMeta = note ? (TYPE_LABEL[note.noteType] ?? TYPE_LABEL.rich_text) : TYPE_LABEL.rich_text;
  const isCanvasDiagram = note?.noteType === 'mindmap' || note?.noteType === 'flowchart' || note?.noteType === 'document';
  const markdownText = note?.noteType === 'markdown'
    ? (typeof note.content === 'string'
        ? note.content
        : String((note.content as { text?: unknown } | null)?.text ?? ''))
    : '';

  return (
    <div className={`min-h-screen flex flex-col ${isDark ? 'dark bg-zinc-950 text-zinc-100' : 'bg-slate-50 text-gray-900'}`}>
      <header className={`sticky top-0 z-20 border-b backdrop-blur ${isDark ? 'border-zinc-800 bg-zinc-900/90' : 'border-gray-200/80 bg-white/90'}`}>
        <div className="mx-auto flex h-14 max-w-5xl items-center justify-between px-4 sm:px-6">
          <Link to="/login" className="flex items-center gap-2.5">
            <Logo size={26} />
            <span className="text-sm font-bold tracking-tight">AIDriveNote</span>
            <span className={`rounded-full px-2 py-0.5 text-[11px] ${isDark ? 'bg-zinc-800 text-zinc-400' : 'bg-gray-100 text-gray-500'}`}>
              公开只读分享
            </span>
          </Link>
          <button
            type="button"
            onClick={toggleTheme}
            aria-label={isDark ? '切换浅色阅读' : '切换深色阅读'}
            title={isDark ? '切换浅色阅读' : '切换深色阅读'}
            className={`rounded-lg p-2 transition-colors ${isDark ? 'text-zinc-300 hover:bg-zinc-800' : 'text-gray-600 hover:bg-gray-100'}`}
          >
            {isDark ? <Sun size={17} /> : <Moon size={17} />}
          </button>
        </div>
      </header>

      <main className="flex-1 px-4 py-8 sm:px-6">
        <article
          className={`mx-auto rounded-2xl border shadow-sm ${
            isCanvasDiagram ? 'max-w-5xl' : 'max-w-3xl'
          } ${isDark ? 'border-zinc-800 bg-zinc-900' : 'border-gray-200/90 bg-white'} p-6 sm:p-10`}
        >
          {loading && (
            <div className="flex items-center justify-center gap-2 py-20 text-sm text-gray-400" role="status">
              <Loader2 size={18} className="animate-spin text-orange-500" />
              正在加载分享内容…
            </div>
          )}

          {error && (
            <div className="py-16 text-center">
              <p className="text-sm font-medium text-red-500">{error}</p>
              <Link to="/login" className="mt-4 inline-block rounded-xl bg-orange-600 px-4 py-2 text-xs font-medium text-white hover:bg-orange-700">
                前往 AIDriveNote
              </Link>
            </div>
          )}

          {note && (
            <>
              <div className="border-b border-gray-100 pb-5 dark:border-zinc-800">
                <div className="mb-3 flex flex-wrap items-center gap-2 text-xs text-gray-400 dark:text-zinc-400">
                  <span className="inline-flex items-center gap-1 rounded-full bg-orange-50 px-2.5 py-0.5 font-medium text-orange-700 dark:bg-orange-950/50 dark:text-orange-300">
                    {typeMeta.icon}
                    {typeMeta.label}
                  </span>
                  {note.updatedAt && (
                    <span className="tabular-nums">
                      更新于 {new Date(note.updatedAt).toLocaleString('zh-CN')}
                    </span>
                  )}
                </div>
                <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-gray-900 dark:text-white">
                  {note.title || '无标题笔记'}
                </h1>
                {note.description && (
                  <p className="mt-2.5 text-sm leading-relaxed text-gray-500 dark:text-zinc-400">
                    {note.description}
                  </p>
                )}
              </div>

              {note.noteType === 'markdown' ? (
                <div className="mt-6 text-[15px] leading-7 text-gray-800 dark:text-zinc-200">
                  <AIChatMarkdown content={markdownText || '*（暂无正文）*'} />
                </div>
              ) : isCanvasDiagram ? (
                <div className="mt-6 h-[72vh] min-h-[460px] overflow-hidden rounded-xl border border-gray-200 dark:border-zinc-800">
                  <NoteEditorContainer
                    noteId={`public-${token ?? 'view'}`}
                    noteType={note.noteType as NoteType}
                    content={note.content}
                    document={note.document}
                    publicToken={token}
                    readOnly
                    isDark={isDark}
                  />
                </div>
              ) : (
                <div className="mt-6 min-h-[320px] note-reading-column">
                  <NoteEditorContainer
                    noteId={`public-${token ?? 'view'}`}
                    noteType={note.noteType as NoteType}
                    content={note.content}
                    readOnly
                    isDark={isDark}
                  />
                </div>
              )}
            </>
          )}
        </article>
      </main>
    </div>
  );
};

export default PublicNotePage;
