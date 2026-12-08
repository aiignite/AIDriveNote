/**
 * NoteEditorContainer – 根据 note_type 按需加载对应编辑器
 *
 * 同时承担「命令注册链路」的透传：编辑器通过 onRegistryChange 上报自己支持的
 * 命令与菜单组，通过 onOutlineChange 上报大纲数据，由 NoteEditorPanel 统一消费。
 */
import React, { Suspense, useCallback, useMemo, lazy, forwardRef } from 'react';
import type { NoteMindMapEditorHandle } from './NoteMindMapEditor';
import type { NoteRichTextEditorHandle, NoteRichTextCollaboration, NoteRichTextInlineDiff } from './NoteRichTextEditor';
import type { NoteMarkdownEditorHandle } from './NoteMarkdownEditor';
import type { AIBlockSelection, InlineAIAction } from '../../services/ai/inlineAI';
import type { NoteEditorRegistry, NoteOutlineState } from '../../utils/noteCommands';
import type { NoteDocumentMeta, NoteType } from '../../services/note/note';

const NoteRichTextEditor = lazy(() => import('./NoteRichTextEditor'));
const NoteMarkdownEditor = lazy(() => import('./NoteMarkdownEditor'));
const NoteMindMapEditor = lazy(() => import('./NoteMindMapEditor'));
const NoteFlowchartEditor = lazy(() => import('./NoteFlowchartEditor'));
const NoteDocumentViewer = lazy(() => import('./document/NoteDocumentViewer'));

export type NoteEditorContainerHandle = NoteMindMapEditorHandle | NoteRichTextEditorHandle;

interface NoteEditorContainerProps {
  noteId: string;
  noteType: NoteType;
  content?: unknown;
  document?: NoteDocumentMeta | null;
  contentResetKey?: number;
  /** 协作连接代次：变化时重建 BlockNote 的 Yjs 绑定 */
  collaborationKey?: string | null;
  /** 已启用的实时协作 */
  collaboration?: NoteRichTextCollaboration | null;
  /** 选区 AI 预览 decoration */
  inlineDiff?: NoteRichTextInlineDiff | null;
  onChange?: (content: unknown) => void;
  readOnly?: boolean;
  isDark?: boolean;
  unlockToken?: string | null;
  publicToken?: string | null;
  /** 编辑器上报可用命令与菜单组 */
  onRegistryChange?: (registry: NoteEditorRegistry) => void;
  /** 大纲上报：编辑器上报大纲数据（无大纲能力时上报 null） */
  onOutlineChange?: (state: NoteOutlineState | null) => void;
  /** Markdown 编辑器把「上传并插入图片」能力交给外层工具栏 */
  onRegisterImageInsert?: (handler: ((file: File) => Promise<void>) | null) => void;
  /** Markdown 选区句柄，供 inline AI 回写正文 */
  onRegisterInlineHandle?: (handle: NoteMarkdownEditorHandle | null) => void;
  /** Markdown 选区矩形，供选区 AI 浮条定位 */
  onRegisterSelectionRect?: (getRect: (() => DOMRect | null) | null) => void;
  /** 富文本空块 AI 菜单：把选区与指令交给面板的 inline 事务 */
  onInlineRun?: (
    action: InlineAIAction,
    instruction: string,
    selection: AIBlockSelection,
    contextNoteIds: string[],
    targetLanguage?: string,
  ) => void;
}

function unwrapContent(noteType: NoteType, raw: unknown): unknown {
  if (!raw || typeof raw !== 'object') return raw;
  const obj = raw as Record<string, unknown>;
  if (noteType === 'markdown' && typeof obj.text === 'string') return obj.text;
  if (noteType === 'flowchart' && typeof obj.xml === 'string') return obj.xml;
  return raw;
}

function wrapContent(noteType: NoteType, editorValue: unknown): unknown {
  if (noteType === 'markdown' && typeof editorValue === 'string') return { text: editorValue };
  if (noteType === 'flowchart' && typeof editorValue === 'string') return { xml: editorValue };
  return editorValue;
}

const EditorFallback: React.FC<{ isDark?: boolean }> = ({ isDark = false }) => (
  <div className={`flex items-center justify-center h-full ${isDark ? 'text-gray-500' : 'text-gray-400'}`}>
    <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-orange-600" />
  </div>
);

const NoteEditorContainer = forwardRef<NoteEditorContainerHandle, NoteEditorContainerProps>(({
  noteId,
  noteType,
  content,
  document,
  contentResetKey = 0,
  collaborationKey = null,
  collaboration = null,
  inlineDiff = null,
  onChange,
  readOnly = false,
  isDark = false,
  unlockToken,
  publicToken,
  onRegistryChange,
  onOutlineChange,
  onRegisterImageInsert,
  onRegisterInlineHandle,
  onRegisterSelectionRect,
  onInlineRun,
}, ref) => {
  const editorContent = useMemo(() => unwrapContent(noteType, content), [noteType, content]);

  const handleRichTextChange = useCallback((c: Record<string, unknown>) => onChange?.(c), [onChange]);
  const handleMarkdownChange = useCallback((c: string) => onChange?.(wrapContent('markdown', c)), [onChange]);
  const handleMindMapChange = useCallback((c: Record<string, unknown>) => onChange?.(c), [onChange]);
  const handleFlowchartChange = useCallback((c: string) => onChange?.(wrapContent('flowchart', c)), [onChange]);

  switch (noteType) {
    case 'rich_text':
      return (
        <Suspense fallback={<EditorFallback isDark={isDark} />}>
          <NoteRichTextEditor
            ref={ref as React.Ref<NoteRichTextEditorHandle>}
            noteId={noteId}
            content={editorContent as Record<string, unknown>}
            contentResetKey={contentResetKey}
            collaborationKey={collaborationKey}
            collaboration={collaboration}
            inlineDiff={inlineDiff}
            onChange={handleRichTextChange}
            readOnly={readOnly}
            isDark={isDark}
            onRegistryChange={onRegistryChange}
            onOutlineChange={onOutlineChange}
            onInlineRun={onInlineRun}
          />
        </Suspense>
      );
    case 'markdown':
      return (
        <Suspense fallback={<EditorFallback isDark={isDark} />}>
          <NoteMarkdownEditor
            noteId={noteId}
            content={editorContent as string}
            contentResetKey={contentResetKey}
            onChange={handleMarkdownChange}
            readOnly={readOnly}
            isDark={isDark}
            onRegistryChange={onRegistryChange}
            onOutlineChange={onOutlineChange}
            onRegisterImageInsert={onRegisterImageInsert}
            onRegisterInlineHandle={onRegisterInlineHandle}
            onRegisterSelectionRect={onRegisterSelectionRect}
          />
        </Suspense>
      );
    case 'mindmap':
      return (
        <Suspense fallback={<EditorFallback isDark={isDark} />}>
          <NoteMindMapEditor
            ref={ref as React.Ref<NoteMindMapEditorHandle>}
            noteId={noteId}
            contentResetKey={contentResetKey}
            content={editorContent as Record<string, unknown>}
            onChange={handleMindMapChange}
            readOnly={readOnly}
            isDark={isDark}
            onRegistryChange={onRegistryChange}
          />
        </Suspense>
      );
    case 'flowchart':
      return (
        <Suspense fallback={<EditorFallback isDark={isDark} />}>
          <NoteFlowchartEditor
            noteId={noteId}
            contentResetKey={contentResetKey}
            content={editorContent as string}
            onChange={handleFlowchartChange}
            readOnly={readOnly}
            isDark={isDark}
            onRegistryChange={onRegistryChange}
          />
        </Suspense>
      );
    case 'document':
      if (!document) {
        return (
          <div className="flex items-center justify-center h-full text-gray-500 dark:text-gray-400">
            文档信息缺失或笔记已锁定
          </div>
        );
      }
      return (
        <Suspense fallback={<EditorFallback isDark={isDark} />}>
          <NoteDocumentViewer
            noteId={noteId}
            meta={document}
            isDark={isDark}
            unlockToken={unlockToken}
            publicToken={publicToken}
          />
        </Suspense>
      );
    default:
      return (
        <div className="flex items-center justify-center h-full text-gray-500 dark:text-gray-400">
          不支持的笔记类型: {noteType}
        </div>
      );
  }
});

NoteEditorContainer.displayName = 'NoteEditorContainer';

export default NoteEditorContainer;
