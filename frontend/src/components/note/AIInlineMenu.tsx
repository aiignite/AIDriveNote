import React, { useEffect, useRef, useState } from 'react';
import { ArrowUp, AtSign, FileText, Languages, List, ListChecks, Network, PenLine, Search, Sparkles, Table2 } from 'lucide-react';
import { noteApi } from '../../services/note';
import type { AIBlockSelection, InlineAIAction } from '../../services/ai/inlineAI';
import { canHandleInlineAIKey } from '../../utils/noteInlineAI';

const CUSTOM_TEMPLATES_KEY = 'aidrivenote:inline-templates';

export interface InlineTemplate {
  id: string;
  label: string;
  instruction: string;
}

export function loadInlineTemplates(): InlineTemplate[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(CUSTOM_TEMPLATES_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter((item): item is InlineTemplate => (
          item && typeof item.id === 'string' && typeof item.label === 'string'
          && typeof item.instruction === 'string'
        ))
      : [];
  } catch {
    return [];
  }
}

export function saveInlineTemplates(templates: InlineTemplate[]): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(CUSTOM_TEMPLATES_KEY, JSON.stringify(templates.slice(0, 20)));
  } catch {
    /* 隐私模式下模板不可持久化，但当前会话仍可用 */
  }
}

export interface AIInlineMenuAnchor {
  left: number;
  top: number;
}

interface AIInlineMenuProps {
  selection: AIBlockSelection;
  anchor: AIInlineMenuAnchor;
  currentNoteId: string;
  isDark: boolean;
  onClose: () => void;
  onRun: (
    action: InlineAIAction,
    instruction: string,
    contextNoteIds: string[],
    targetLanguage?: string,
  ) => void;
}

const PRESETS: Array<{
  action: InlineAIAction;
  label: string;
  instruction: string;
  icon: typeof Sparkles;
}> = [
  { action: 'polish', label: '润色', instruction: '请润色这段文字，保持原意与语气，只输出改写后的文本。', icon: Sparkles },
  { action: 'translate', label: '翻译', instruction: '请翻译这段文字，只输出译文。', icon: Languages },
  { action: 'summarize', label: '总结', instruction: '请用简洁的要点总结这段文字。', icon: ListChecks },
  { action: 'continue', label: '续写', instruction: '请顺着这段文字继续写下去，保持同样的语气与风格。', icon: PenLine },
  { action: 'list', label: '列表', instruction: '请把这段内容整理成清晰的 Markdown 无序列表，只输出列表。', icon: List },
  { action: 'table', label: '表格', instruction: '请把这段内容整理成 Markdown 表格，只输出表格。', icon: Table2 },
  { action: 'custom', label: 'Mermaid', instruction: '请把这段内容整理成 Mermaid 流程图代码，只输出 mermaid 代码，不要解释。', icon: Network },
];

interface ContextTarget {
  id: string;
  title: string;
}

/** 空块空格 / Slash 唤起的轻量 AI 菜单，支持预置动作、自定义提示和 @ 笔记上下文。 */
const AIInlineMenu: React.FC<AIInlineMenuProps> = ({
  selection,
  anchor,
  currentNoteId,
  isDark,
  onClose,
  onRun,
}) => {
  const [prompt, setPrompt] = useState('');
  const [contexts, setContexts] = useState<ContextTarget[]>([]);
  const [targetLanguage, setTargetLanguage] = useState('auto');
  const [candidates, setCandidates] = useState<ContextTarget[]>([]);
  const [searching, setSearching] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [templates, setTemplates] = useState<InlineTemplate[]>(() => loadInlineTemplates());
  const composingRef = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const mentionQuery = prompt.match(/(?:^|\s)@([^\s@]*)$/)?.[1];

  useEffect(() => {
    if (mentionQuery === undefined) {
      setCandidates([]);
      setSearching(false);
      return undefined;
    }
    let cancelled = false;
    setSearching(true);
    setActiveIndex(0);
    const timer = window.setTimeout(() => {
      void noteApi.list({ search: mentionQuery.trim() || undefined, limit: 5 })
        .then(result => {
          if (cancelled) return;
          setCandidates(result.items
            .filter(note => note.id !== currentNoteId && !contexts.some(context => context.id === note.id))
            .map(note => ({ id: note.id, title: note.title || '无标题' })));
        })
        .catch(() => { if (!cancelled) setCandidates([]); })
        .finally(() => { if (!cancelled) setSearching(false); });
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [mentionQuery, currentNoteId, contexts]);

  useEffect(() => {
    const onPointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) onClose();
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [onClose]);

  const pickContext = (target: ContextTarget) => {
    setContexts(prev => prev.some(item => item.id === target.id) ? prev : [...prev, target]);
    setPrompt(prev => prev.replace(/(?:^|\s)@([^\s@]*)$/, `@${target.title} `));
    setCandidates([]);
  };

  const submitCustom = () => {
    const instruction = prompt.trim();
    if (!instruction) return;
    onRun('custom', instruction, contexts.map(context => context.id), targetLanguage === 'auto' ? undefined : targetLanguage);
  };

  const saveCurrentTemplate = () => {
    const instruction = prompt.trim();
    if (!instruction) return;
    const label = instruction.length > 12 ? `${instruction.slice(0, 12)}…` : instruction;
    const next = [
      ...templates.filter(item => item.instruction !== instruction),
      { id: `${Date.now()}`, label, instruction },
    ];
    setTemplates(next);
    saveInlineTemplates(next);
  };

  const removeTemplate = (id: string) => {
    const next = templates.filter(item => item.id !== id);
    setTemplates(next);
    saveInlineTemplates(next);
  };

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-label="AI Inline 菜单"
      className={`fixed z-[95] w-[min(420px,calc(100vw-24px))] rounded-xl border shadow-2xl ${
        isDark ? 'border-gray-600 bg-gray-800 text-gray-100' : 'border-gray-200 bg-white text-gray-800'
      }`}
      style={{
        left: Math.max(12, Math.min(anchor.left, window.innerWidth - 432)),
        top: Math.max(12, Math.min(anchor.top, window.innerHeight - 330)),
      }}
    >
      <div className={`flex items-center gap-2 border-b px-3 py-2 ${isDark ? 'border-gray-700' : 'border-gray-100'}`}>
        <Sparkles size={15} className="text-orange-500" />
        <span className="text-xs font-medium">AI 写作</span>
        <span className={`ml-auto text-[10px] ${isDark ? 'text-gray-500' : 'text-gray-400'}`}>输入 @ 引用笔记</span>
      </div>
      <div className="grid grid-cols-4 gap-1 p-2">
        {PRESETS.map(preset => {
          const Icon = preset.icon;
          return (
            <button
              key={preset.action}
              type="button"
              onClick={() => onRun(
                preset.action,
                preset.instruction,
                contexts.map(context => context.id),
                preset.action === 'translate' && targetLanguage !== 'auto' ? targetLanguage : undefined,
              )}
              className={`flex flex-col items-center gap-1 rounded-lg px-2 py-2 text-[11px] ${
                isDark ? 'text-gray-300 hover:bg-gray-700' : 'text-gray-600 hover:bg-orange-50 hover:text-orange-700'
              }`}
            >
              <Icon size={15} />{preset.label}
            </button>
          );
        })}
      </div>
      {templates.length > 0 && (
        <div className={`border-t px-2 py-1.5 ${isDark ? 'border-gray-700' : 'border-gray-100'}`}>
          <p className={`mb-1 text-[10px] ${isDark ? 'text-gray-500' : 'text-gray-400'}`}>自定义模板</p>
          <div className="flex flex-wrap gap-1">
            {templates.map(template => (
              <span
                key={template.id}
                className={`inline-flex max-w-full items-center gap-1 rounded px-1.5 py-0.5 text-[10px] ${
                  isDark ? 'bg-gray-700 text-gray-300' : 'bg-orange-50 text-orange-700'
                }`}
              >
                <button
                  type="button"
                  title={template.instruction}
                  onClick={() => onRun(
                    'custom',
                    template.instruction,
                    contexts.map(context => context.id),
                    targetLanguage === 'auto' ? undefined : targetLanguage,
                  )}
                  className="max-w-[180px] truncate"
                >
                  {template.label}
                </button>
                <button
                  type="button"
                  aria-label={`删除模板 ${template.label}`}
                  onClick={() => removeTemplate(template.id)}
                  className="opacity-60 hover:opacity-100"
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        </div>
      )}
      <div className={`border-t p-2 ${isDark ? 'border-gray-700' : 'border-gray-100'}`}>
        {contexts.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-1">
            {contexts.map(context => (
              <button
                key={context.id}
                type="button"
                title={`移除上下文 ${context.title}`}
                onClick={() => setContexts(prev => prev.filter(item => item.id !== context.id))}
                className={`inline-flex max-w-full items-center gap-1 rounded px-1.5 py-0.5 text-[10px] ${
                  isDark ? 'bg-gray-700 text-gray-300' : 'bg-orange-50 text-orange-700'
                }`}
              >
                <FileText size={10} /><span className="truncate">{context.title}</span><span aria-hidden="true">×</span>
              </button>
            ))}
          </div>
        )}
        <div className={`relative flex items-end gap-2 rounded-lg border px-2 py-1.5 ${
          isDark ? 'border-gray-600 bg-gray-900' : 'border-gray-200 bg-gray-50'
        }`}>
          <AtSign size={14} className={`mb-1 shrink-0 ${isDark ? 'text-gray-500' : 'text-gray-400'}`} />
          <textarea
            autoFocus
            rows={2}
            value={prompt}
            placeholder="描述想怎么改，例如：改得更简洁…"
            onCompositionStart={() => { composingRef.current = true; }}
            onCompositionEnd={() => { composingRef.current = false; }}
            onChange={event => setPrompt(event.target.value)}
            onKeyDown={event => {
              if (!canHandleInlineAIKey(event.nativeEvent, composingRef.current)) return;
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                onClose();
              } else if (mentionQuery !== undefined && candidates.length > 0 && event.key === 'ArrowDown') {
                event.preventDefault();
                setActiveIndex(prev => Math.min(prev + 1, candidates.length - 1));
              } else if (mentionQuery !== undefined && candidates.length > 0 && event.key === 'ArrowUp') {
                event.preventDefault();
                setActiveIndex(prev => Math.max(prev - 1, 0));
              } else if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                if (mentionQuery !== undefined && candidates[activeIndex]) pickContext(candidates[activeIndex]);
                else submitCustom();
              }
            }}
            className={`min-h-10 flex-1 resize-none bg-transparent text-xs leading-relaxed outline-none ${
              isDark ? 'text-gray-100 placeholder-gray-500' : 'text-gray-800 placeholder-gray-400'
            }`}
          />
          <button
            type="button"
            aria-label="发送自定义 AI 指令"
            disabled={!prompt.trim()}
            onClick={submitCustom}
            className="mb-0.5 rounded-md bg-orange-600 p-1.5 text-white hover:bg-orange-700 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <ArrowUp size={14} />
          </button>
        </div>
        <div className="mt-1 flex justify-end">
          <button
            type="button"
            onClick={saveCurrentTemplate}
            disabled={!prompt.trim()}
            className={`text-[10px] disabled:opacity-40 ${isDark ? 'text-gray-400 hover:text-gray-200' : 'text-gray-500 hover:text-gray-700'}`}
          >
            存为模板
          </button>
        </div>
        {mentionQuery !== undefined && (
          <div className={`mt-1 overflow-hidden rounded-lg border ${isDark ? 'border-gray-700 bg-gray-900' : 'border-gray-200 bg-white'}`}>
            <div className={`flex items-center gap-1.5 px-2 py-1.5 text-[10px] ${isDark ? 'text-gray-500' : 'text-gray-400'}`}>
              <Search size={11} />{searching ? '搜索笔记中…' : '选择上下文笔记'}
            </div>
            {candidates.map((target, index) => (
              <button
                key={target.id}
                type="button"
                onMouseDown={event => event.preventDefault()}
                onMouseEnter={() => setActiveIndex(index)}
                onClick={() => pickContext(target)}
                className={`flex w-full items-center gap-2 px-2 py-1.5 text-left text-xs ${
                  index === activeIndex
                    ? (isDark ? 'bg-gray-700 text-white' : 'bg-orange-50 text-orange-700')
                    : (isDark ? 'text-gray-300' : 'text-gray-600')
                }`}
              >
                <FileText size={12} /><span className="truncate">{target.title}</span>
              </button>
            ))}
            {!searching && candidates.length === 0 && <p className="px-2 py-2 text-[10px] opacity-50">没有匹配的笔记</p>}
          </div>
        )}
        <div className={`mt-2 flex items-center justify-between text-[10px] ${isDark ? 'text-gray-500' : 'text-gray-400'}`}>
          <label className="flex items-center gap-1">
            翻译目标
            <select value={targetLanguage} onChange={event => setTargetLanguage(event.target.value)} className={`bg-transparent outline-none ${isDark ? 'text-gray-300' : 'text-gray-600'}`}>
              <option value="auto">自动</option>
              <option value="zh">中文</option>
              <option value="en">英文</option>
              <option value="ja">日文</option>
            </select>
          </label>
          <span>{selection.text ? `已选择 ${selection.text.length} 字` : '将在当前空块生成'}</span>
        </div>
      </div>
    </div>
  );
};

export default AIInlineMenu;
