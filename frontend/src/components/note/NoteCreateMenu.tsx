/** Desktop and mobile share the same new-note menu and template entry. */
import React from 'react';
import { BookTemplate, Brain, CalendarDays, Code2, FileText, FileType, GitFork } from 'lucide-react';

interface NoteCreateMenuProps {
  isDark?: boolean;
  isMobile?: boolean;
  onClose: () => void;
  onCreateNote: (noteType: string) => void;
  onOpenDailyNote: () => void;
  onImportDocument: () => void;
  onOpenTemplateGallery: () => void;
}

const NOTE_OPTIONS = [
  { type: 'markdown', label: 'Markdown', icon: <Code2 size={18} />, color: 'from-green-500 to-emerald-600' },
  { type: 'rich_text', label: '富文本', icon: <FileText size={18} />, color: 'from-orange-500 to-orange-600' },
  { type: 'mindmap', label: '思维导图', icon: <Brain size={18} />, color: 'from-orange-500 to-red-500' },
  { type: 'flowchart', label: 'Drawio', icon: <GitFork size={18} />, color: 'from-orange-500 to-amber-600' },
];

export function NoteCreateMenu({
  isDark = false,
  isMobile = false,
  onClose,
  onCreateNote,
  onOpenDailyNote,
  onImportDocument,
  onOpenTemplateGallery,
}: NoteCreateMenuProps) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="新建笔记"
    >
      <div
        className={`rounded-2xl shadow-2xl border p-5 w-[calc(100vw-2rem)] max-w-72 ${isDark ? 'bg-gray-800 border-gray-700' : 'bg-white border-gray-200'}`}
        onClick={event => event.stopPropagation()}
      >
        <h3 className={`text-sm font-semibold mb-3 ${isDark ? 'text-gray-200' : 'text-gray-700'}`}>
          新建笔记 {!isMobile && <span className={`text-xs font-normal ml-1 ${isDark ? 'text-gray-500' : 'text-gray-400'}`}>⌘N</span>}
        </h3>
        <div className="grid grid-cols-2 gap-2">
          {NOTE_OPTIONS.map(item => (
            <button
              key={item.type}
              onClick={() => { onCreateNote(item.type); onClose(); }}
              className={`flex items-center gap-2 px-3 py-2.5 rounded-xl border transition-all hover:scale-105 ${
                isDark ? 'border-gray-700 bg-gray-700/50 hover:bg-gray-700 text-gray-200' : 'border-gray-100 bg-gray-50 hover:bg-gray-100 text-gray-700'
              }`}
            >
              <div className={`w-7 h-7 rounded-lg bg-gradient-to-br ${item.color} flex items-center justify-center text-white shrink-0`}>
                {item.icon}
              </div>
              <span className="text-xs font-medium">{item.label}</span>
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => { onClose(); onOpenDailyNote(); }}
          className={`mt-2 flex w-full items-center justify-center gap-2 rounded-xl border px-3 py-2 text-xs transition-colors ${
            isDark ? 'border-gray-700 text-gray-300 hover:bg-gray-700' : 'border-gray-200 text-gray-600 hover:bg-gray-50'
          }`}
        >
          <CalendarDays size={14} className="text-orange-500" />
          今日笔记
        </button>
        <button
          type="button"
          onClick={() => { onClose(); onOpenTemplateGallery(); }}
          className={`mt-2 flex w-full items-center justify-center gap-2 rounded-xl border px-3 py-2 text-xs transition-colors ${
            isDark ? 'border-gray-700 text-gray-300 hover:bg-gray-700' : 'border-gray-200 text-gray-600 hover:bg-gray-50'
          }`}
        >
          <BookTemplate size={14} className="text-orange-500" />
          从模板创建…
        </button>
        <button
          type="button"
          onClick={() => { onClose(); onImportDocument(); }}
          className={`mt-2 flex w-full items-center justify-center gap-2 rounded-xl border px-3 py-2 text-xs transition-colors ${
            isDark ? 'border-gray-700 text-gray-300 hover:bg-gray-700' : 'border-gray-200 text-gray-600 hover:bg-gray-50'
          }`}
        >
          <FileType size={14} />
          导入文档…
        </button>
      </div>
    </div>
  );
}
