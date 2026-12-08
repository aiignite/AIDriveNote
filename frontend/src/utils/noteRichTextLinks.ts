import type { BlockNoteEditor } from '@blocknote/core';

/** 富文本「链接到笔记」可选择的目标。 */
export interface NoteLinkTarget {
  id: string;
  title: string;
  noteNo?: string | null;
}

/**
 * 生成后端可解析的双链文本：优先使用唯一编号，无编号时使用标题。
 * @param target 目标笔记
 * @returns [[标题或编号]]；没有可用标识时返回 null
 */
export function formatNoteLinkText(target: NoteLinkTarget): string | null {
  const label = (target.noteNo?.trim() || target.title.trim()).replace(/[\r\n]+/g, ' ');
  return label ? `[[${label}]]` : null;
}

/**
 * 只在当前光标/选区插入行内双链文本，不替换块或重建文档。
 * @param editor BlockNote 编辑器
 * @param target 目标笔记
 * @returns 是否成功插入
 */
export function insertNoteLink(
  editor: Pick<BlockNoteEditor, 'insertInlineContent'>,
  target: NoteLinkTarget,
): boolean {
  const text = formatNoteLinkText(target);
  if (!text) return false;
  editor.insertInlineContent(text, { updateSelection: true });
  return true;
}
