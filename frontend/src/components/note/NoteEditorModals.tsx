/**
 * NoteEditorModals – 从 NoteEditorPanel 抽离的锁定视图、整理建议横幅与文件夹/快捷键模态框。
 */
import React, { useRef } from 'react';
import { AlignLeft, ChevronLeft, FileText, Lock, Sparkles, Tag, X } from 'lucide-react';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import PasswordDialog from './PasswordDialog';
import type { NoteFolder } from '../../services/note';

const SHORTCUT_HELP: Array<{ keys: string; desc: string }> = [
  { keys: '⌘S', desc: '保存笔记' },
  { keys: '⌘K', desc: '全局搜索 / 操作面板（列表区）' },
  { keys: '⌘⇧K', desc: '打开统一捕获框' },
  { keys: '⌘P', desc: '快速跳转到笔记' },
  { keys: '⌘N', desc: '新建笔记（列表区）' },
  { keys: '⌘⇧F', desc: '搜索笔记（列表区）' },
  { keys: '⌘J', desc: '打开 AI 助手' },
  { keys: 'Esc', desc: '关闭 AI 助手（焦点不在输入框时）' },
  { keys: '⌘F', desc: '在笔记内查找' },
  { keys: '⌘Z / ⌘⇧Z', desc: '撤销 / 重做' },
  { keys: '⌘B / ⌘I / ⌘U', desc: '粗体 / 斜体 / 下划线' },
  { keys: 'Tab / Enter', desc: '思维导图：添加子节点 / 兄弟节点' },
];

export interface NoteLockedViewProps {
  title: string;
  lockedByFolder: boolean;
  isDark: boolean;
  showUnlockDialog: boolean;
  onBack?: () => void;
  onOpenUnlockDialog: () => void;
  onCloseUnlockDialog: () => void;
  onUnlockSubmit: (password: string) => Promise<void>;
}

export const NoteLockedView: React.FC<NoteLockedViewProps> = ({
  title,
  lockedByFolder,
  isDark,
  showUnlockDialog,
  onBack,
  onOpenUnlockDialog,
  onCloseUnlockDialog,
  onUnlockSubmit,
}) => (
  <div className={`h-full flex flex-col ${isDark ? 'bg-gray-900' : 'bg-gray-50'}`}>
    <div
      className={`flex items-center gap-2 py-1.5 border-b shrink-0 safe-x ${
        isDark ? 'border-gray-700 bg-gray-800' : 'border-gray-200 bg-white'
      }`}
    >
      {onBack ? (
        <button
          type="button"
          onClick={onBack}
          className={`shrink-0 p-1 -ml-1 rounded-md transition-colors ${
            isDark ? 'text-gray-300 hover:bg-gray-700' : 'text-gray-600 hover:bg-gray-100'
          }`}
          title="返回列表"
        >
          <ChevronLeft size={18} />
        </button>
      ) : null}
      <span className={`text-sm truncate ${isDark ? 'text-gray-300' : 'text-gray-600'}`}>
        {title}
      </span>
    </div>

    <div className="flex-1 flex flex-col items-center justify-center px-6 text-center">
      <div className="w-16 h-16 rounded-2xl bg-gradient-to-br from-orange-500/10 to-amber-500/10 flex items-center justify-center mb-4">
        <Lock size={28} className="text-orange-500" />
      </div>
      <h3 className={`text-lg font-medium mb-1 ${isDark ? 'text-gray-300' : 'text-gray-700'}`}>
        该文档已加密
      </h3>
      <p className={`text-sm mb-6 ${isDark ? 'text-gray-500' : 'text-gray-400'}`}>
        {lockedByFolder ? '此文档位于加密文件夹中，输入密码后即可查看内容' : '输入密码后即可查看内容'}
      </p>
      <button
        type="button"
        onClick={onOpenUnlockDialog}
        className="px-5 py-2 text-sm rounded-lg bg-orange-600 text-white hover:bg-orange-700 transition-colors"
      >
        解锁查看
      </button>
    </div>

    <PasswordDialog
      open={showUnlockDialog}
      mode="unlock"
      title="解锁文档"
      isDark={isDark}
      onClose={onCloseUnlockDialog}
      onSubmit={onUnlockSubmit}
    />
  </div>
);

export interface NoteOrganizeBannerProps {
  isDark: boolean;
  missing: { title: boolean; tags: boolean; description: boolean };
  onDismiss: () => void;
  onMuteAll?: () => void;
  onDeriveTitle: () => void;
  onOpenTags: () => void;
  onOpenDescription: () => void;
}

export const NoteOrganizeBanner: React.FC<NoteOrganizeBannerProps> = ({
  isDark,
  missing,
  onDismiss,
  onMuteAll,
  onDeriveTitle,
  onOpenTags,
  onOpenDescription,
}) => (
  <aside
    aria-label="笔记整理建议"
    className={`pointer-events-auto absolute bottom-3 right-4 z-20 flex max-w-[calc(100%-2rem)] flex-wrap items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs shadow-lg backdrop-blur ${
      isDark
        ? 'border-zinc-700/90 bg-zinc-900/95 text-zinc-200'
        : 'border-orange-200/90 bg-white/95 text-gray-700'
    }`}
  >
    <Sparkles size={13} className="shrink-0 text-orange-500" />
    <span className={`hidden sm:inline text-[11px] ${isDark ? 'text-zinc-400' : 'text-gray-500'}`}>
      可补充：
    </span>
    {missing.title && (
      <button
        type="button"
        onClick={onDeriveTitle}
        title="从正文提取标题建议（不调用模型）"
        className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors ${
          isDark
            ? 'bg-zinc-800 text-orange-300 hover:bg-zinc-700'
            : 'bg-orange-50 text-orange-700 hover:bg-orange-100'
        }`}
      >
        <FileText size={11} /> 提取标题
      </button>
    )}
    {missing.tags && (
      <button
        type="button"
        onClick={onOpenTags}
        className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors ${
          isDark
            ? 'bg-zinc-800 text-orange-300 hover:bg-zinc-700'
            : 'bg-orange-50 text-orange-700 hover:bg-orange-100'
        }`}
      >
        <Tag size={11} /> 标签
      </button>
    )}
    {missing.description && (
      <button
        type="button"
        onClick={onOpenDescription}
        className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors ${
          isDark
            ? 'bg-zinc-800 text-orange-300 hover:bg-zinc-700'
            : 'bg-orange-50 text-orange-700 hover:bg-orange-100'
        }`}
      >
        <AlignLeft size={11} /> 描述
      </button>
    )}
    {onMuteAll && (
      <button
        type="button"
        onClick={onMuteAll}
        title="所有笔记均不再弹出自动保存整理提示"
        className={`ml-0.5 rounded px-1.5 py-0.5 text-[11px] transition-colors ${
          isDark ? 'text-zinc-500 hover:bg-zinc-800 hover:text-zinc-300' : 'text-gray-400 hover:bg-gray-100 hover:text-gray-600'
        }`}
      >
        不再提示
      </button>
    )}
    <button
      type="button"
      onClick={onDismiss}
      aria-label="关闭此笔记的整理建议"
      title="本篇笔记不再提示"
      className={`shrink-0 rounded-full p-1 transition-colors ${
        isDark ? 'text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200' : 'text-gray-400 hover:bg-gray-100 hover:text-gray-700'
      }`}
    >
      <X size={12} />
    </button>
  </aside>
);

export interface MoveFolderModalProps {
  open: boolean;
  folders: NoteFolder[];
  moveFolderId: string;
  isDark: boolean;
  onChangeFolderId: (id: string) => void;
  onClose: () => void;
  onConfirm: () => void;
}

export const MoveFolderModal: React.FC<MoveFolderModalProps> = ({
  open,
  folders,
  moveFolderId,
  isDark,
  onChangeFolderId,
  onClose,
  onConfirm,
}) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef, open);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/30"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="移动到文件夹"
        className={`w-80 rounded-xl border shadow-2xl p-4 ${
          isDark ? 'bg-gray-800 border-gray-700' : 'bg-white border-gray-200'
        }`}
        onClick={event => event.stopPropagation()}
      >
        <h3 className={`text-sm font-semibold mb-3 ${isDark ? 'text-gray-200' : 'text-gray-700'}`}>
          移动到文件夹
        </h3>
        <select
          value={moveFolderId}
          onChange={event => onChangeFolderId(event.target.value)}
          className={`w-full text-sm px-2 py-1.5 rounded-lg border outline-none ${
            isDark
              ? 'bg-gray-900 border-gray-600 text-gray-200'
              : 'bg-white border-gray-300 text-gray-700'
          }`}
        >
          <option value="">根目录</option>
          {folders.map(f => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </select>
        <div className="flex justify-end gap-2 mt-4">
          <button
            type="button"
            onClick={onClose}
            className={`px-3 py-1.5 text-xs rounded-lg border ${
              isDark ? 'border-gray-600 text-gray-300' : 'border-gray-300 text-gray-600'
            }`}
          >
            取消
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="px-3 py-1.5 text-xs rounded-lg bg-orange-600 text-white hover:bg-orange-700"
          >
            确定
          </button>
        </div>
      </div>
    </div>
  );
};

export interface ShortcutsHelpModalProps {
  open: boolean;
  isDark: boolean;
  onClose: () => void;
}

export const ShortcutsHelpModal: React.FC<ShortcutsHelpModalProps> = ({
  open,
  isDark,
  onClose,
}) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef, open);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/30"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="快捷键说明"
        className={`w-96 rounded-xl border shadow-2xl p-4 ${
          isDark ? 'bg-gray-800 border-gray-700' : 'bg-white border-gray-200'
        }`}
        onClick={event => event.stopPropagation()}
      >
        <h3 className={`text-sm font-semibold mb-3 ${isDark ? 'text-gray-200' : 'text-gray-700'}`}>
          快捷键说明
        </h3>
        <div className="space-y-1.5">
          {SHORTCUT_HELP.map(item => (
            <div key={item.keys} className="flex items-center justify-between text-xs">
              <span className={isDark ? 'text-gray-400' : 'text-gray-600'}>{item.desc}</span>
              <span
                className={`tabular-nums px-1.5 py-0.5 rounded border ${
                  isDark ? 'border-gray-600 text-gray-300' : 'border-gray-200 text-gray-500'
                }`}
              >
                {item.keys}
              </span>
            </div>
          ))}
        </div>
        <div className="flex justify-end mt-4">
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 text-xs rounded-lg bg-orange-600 text-white hover:bg-orange-700"
          >
            知道了
          </button>
        </div>
      </div>
    </div>
  );
};
