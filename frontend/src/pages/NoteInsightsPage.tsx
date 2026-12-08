import React from 'react';
import { useNavigate } from 'react-router-dom';
import NoteInsightsPanel from '../components/note/NoteInsightsPanel';
import { useApp } from '../contexts/AppContext';

/** 智能建议总览：回顾、过期提示、近重复和文件夹建议都只在用户确认后落地。 */
const NoteInsightsPage: React.FC = () => {
  const navigate = useNavigate();
  const { theme } = useApp();
  const isDark = theme === 'dark';
  return (
    <div data-page="insights" className={`h-full overflow-y-auto ${isDark ? 'bg-gray-900' : 'bg-gray-50'}`}>
      <div className="mx-auto max-w-5xl px-[var(--app-gutter)] py-6">
        <header className="mb-4">
          <h1 className={`text-lg font-semibold ${isDark ? 'text-white' : 'text-gray-900'}`}>智能建议</h1>
          <p className={`mt-1 text-xs ${isDark ? 'text-gray-400' : 'text-gray-500'}`}>
            回顾权重会随评分调整；重复与过期内容只提示，不会自动改写笔记。
          </p>
        </header>
        <NoteInsightsPanel onOpenNote={noteId => navigate(`/note/${encodeURIComponent(noteId)}`)} />
      </div>
    </div>
  );
};

export default NoteInsightsPage;
