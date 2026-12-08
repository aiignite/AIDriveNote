import React from 'react';
import { Check, Loader2, RotateCcw, X } from 'lucide-react';
import type { AIBlockSelection, InlineAIPatch } from '../../services/ai/inlineAI';
import { buildInlineAfterText, inlineSelectionStillMatches } from '../../utils/noteInlineAI';

interface InlineDiffPreviewProps {
  selection: AIBlockSelection;
  blockText: string;
  patch: InlineAIPatch | null;
  loading: boolean;
  applying: boolean;
  error: string | null;
  isDark: boolean;
  onAccept: () => void;
  onDiscard: () => void;
  onRetry: () => void;
}

/** 块级前后对比；不修改编辑器文档，因此放弃无需额外回滚。 */
const InlineDiffPreview: React.FC<InlineDiffPreviewProps> = ({
  selection,
  blockText,
  patch,
  loading,
  applying,
  error,
  isDark,
  onAccept,
  onDiscard,
  onRetry,
}) => {
  const after = patch
    ? buildInlineAfterText(blockText, selection, patch.replacement)
    : '';
  const beforePrefix = blockText.slice(0, selection.from);
  const beforeSelected = blockText.slice(selection.from, selection.to);
  const beforeSuffix = blockText.slice(selection.to);
  const stale = Boolean(patch && (
    patch.blockId !== selection.blockId
    || patch.expectedText !== selection.text
    || !inlineSelectionStillMatches(selection, blockText)
  ));

  return (
    <div
      role="dialog"
      aria-label="AI 改写预览"
      onMouseDown={event => event.preventDefault()}
      className={`fixed bottom-4 left-1/2 z-[90] w-[min(760px,calc(100vw-24px))] -translate-x-1/2 rounded-xl border shadow-2xl ${
        isDark ? 'border-gray-600 bg-gray-800 text-gray-100' : 'border-gray-200 bg-white text-gray-800'
      }`}
    >
      <div className={`flex items-center justify-between border-b px-4 py-2.5 ${isDark ? 'border-gray-700' : 'border-gray-100'}`}>
        <div>
          <p className="text-sm font-medium">AI 改写预览</p>
          <p className={`mt-0.5 text-[11px] ${isDark ? 'text-gray-400' : 'text-gray-500'}`}>
            接受前不会修改正文
          </p>
        </div>
        <button type="button" aria-label="放弃 AI 改写" onClick={onDiscard} disabled={applying} className="p-1 opacity-60 hover:opacity-100">
          <X size={16} />
        </button>
      </div>
      <div className="grid max-h-[38vh] grid-cols-1 overflow-auto sm:grid-cols-2">
        <div className={`border-b p-3 sm:border-b-0 sm:border-r ${isDark ? 'border-gray-700 bg-red-950/10' : 'border-gray-100 bg-red-50/40'}`}>
          <p className={`mb-2 text-[11px] font-medium ${isDark ? 'text-red-300' : 'text-red-600'}`}>修改前</p>
          <p className="whitespace-pre-wrap break-words text-xs leading-relaxed">
            {blockText ? (
              <>
                {beforePrefix}
                <mark className={isDark ? 'bg-red-900/60 text-red-200' : 'bg-red-200/70 text-red-900'}>
                  {beforeSelected}
                </mark>
                {beforeSuffix}
              </>
            ) : '（空块）'}
          </p>
        </div>
        <div className={`p-3 ${isDark ? 'bg-emerald-950/10' : 'bg-emerald-50/40'}`}>
          <p className={`mb-2 text-[11px] font-medium ${isDark ? 'text-emerald-300' : 'text-emerald-700'}`}>修改后</p>
          {loading ? (
            <p className="flex items-center gap-2 text-xs opacity-60"><Loader2 size={14} className="animate-spin" />正在生成…</p>
          ) : error ? (
            <p role="alert" className="text-xs text-red-500">{error}</p>
          ) : (
            <p className="whitespace-pre-wrap break-words text-xs leading-relaxed">
              {after ? (
                <>
                  {beforePrefix}
                  <mark className={isDark ? 'bg-emerald-900/60 text-emerald-200' : 'bg-emerald-200/70 text-emerald-900'}>
                    {patch?.replacement}
                  </mark>
                  {beforeSuffix}
                </>
              ) : '（空内容）'}
            </p>
          )}
        </div>
      </div>
      {stale && !loading && (
        <p role="alert" className={`px-4 py-2 text-xs ${isDark ? 'bg-red-950/30 text-red-300' : 'bg-red-50 text-red-600'}`}>
          原文已变化，请放弃后重新选择再生成。
        </p>
      )}
      <div className={`flex items-center justify-end gap-2 border-t px-4 py-2.5 ${isDark ? 'border-gray-700' : 'border-gray-100'}`}>
        <button type="button" onClick={onDiscard} disabled={applying} className="rounded-md border px-3 py-1.5 text-xs disabled:opacity-40">
          放弃
        </button>
        {(error || stale) && (
          <button type="button" onClick={onRetry} disabled={loading || applying} className="inline-flex items-center gap-1 rounded-md border px-3 py-1.5 text-xs disabled:opacity-40">
            <RotateCcw size={12} />重试
          </button>
        )}
        <button
          type="button"
          onClick={onAccept}
          disabled={!patch || loading || applying || Boolean(error) || stale}
          className="inline-flex items-center gap-1 rounded-md bg-orange-600 px-3 py-1.5 text-xs text-white hover:bg-orange-700 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {applying ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />}接受并保存
        </button>
      </div>
    </div>
  );
};

export default InlineDiffPreview;
