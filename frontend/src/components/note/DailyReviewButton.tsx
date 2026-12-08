import React from 'react';
import { AlertCircle, Loader2, Sparkles } from 'lucide-react';

interface DailyReviewButtonProps {
  isDark?: boolean;
  pending?: boolean;
  error?: string | null;
  onClick: () => void;
}

/** 列表顶部每日回顾入口：桌面与移动端共用同一套加载、失败和重试状态。 */
export function DailyReviewButton({
  isDark = false,
  pending = false,
  error = null,
  onClick,
}: DailyReviewButtonProps) {
  const label = pending ? '生成回顾中…' : error ? '回顾失败，重试' : '生成回顾';
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={pending}
      aria-busy={pending}
      aria-live="polite"
      title={error || '生成或打开今日回顾；无可用模型时使用规则摘要'}
      className={`ml-auto inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
        error
          ? 'border-red-300 text-red-600 hover:bg-red-50 dark:border-red-800 dark:text-red-400 dark:hover:bg-red-950/30'
          : isDark
            ? 'border-gray-700 bg-gray-800 text-orange-300 hover:bg-gray-700'
            : 'border-orange-200 bg-orange-50 text-orange-700 hover:bg-orange-100'
      }`}
    >
      {pending ? <Loader2 size={14} className="animate-spin" />
        : error ? <AlertCircle size={14} />
          : <Sparkles size={14} />}
      {label}
    </button>
  );
}
