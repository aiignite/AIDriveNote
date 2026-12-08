import type { AIBlockSelection } from '../services/ai/inlineAI';

export type { AIBlockSelection } from '../services/ai/inlineAI';

function elementOf(node: Node): Element | null {
  return node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement;
}

/**
 * 从 BlockNote 的真实 DOM Range 提取单块文本选区。
 * 偏移相对块的可编辑内容计算，避免把拖拽手柄等容器文字算进正文。
 */
export function readAIBlockSelection(
  root: HTMLElement,
  selection: Selection | null = window.getSelection(),
  allowCollapsed = false,
): AIBlockSelection | null {
  if (!selection || (!allowCollapsed && selection.isCollapsed) || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  const start = elementOf(range.startContainer)?.closest<HTMLElement>('[contenteditable="true"]');
  const end = elementOf(range.endContainer)?.closest<HTMLElement>('[contenteditable="true"]');
  if (!start || !end || start !== end || !root.contains(start)) return null;
  const block = start.closest<HTMLElement>('[data-node-type="blockContainer"][data-id]');
  const blockId = block?.dataset.id;
  if (!blockId) return null;

  const offsetAt = (node: Node, offset: number): number => {
    const prefix = range.cloneRange();
    prefix.selectNodeContents(start);
    prefix.setEnd(node, offset);
    return prefix.toString().length;
  };
  const from = offsetAt(range.startContainer, range.startOffset);
  const to = offsetAt(range.endContainer, range.endOffset);
  return { blockId, text: range.toString(), from, to };
}

/** 在块前后对比中只替换原选区，保留选区外的正文。 */
export function buildInlineAfterText(
  blockText: string,
  selection: AIBlockSelection,
  replacement: string,
): string {
  return blockText.slice(0, selection.from)
    + replacement
    + blockText.slice(selection.to);
}

/** 原文或块已被编辑时，旧 patch 不得再接受。 */
export function inlineSelectionStillMatches(
  selection: AIBlockSelection,
  blockText: string,
): boolean {
  if (selection.from < 0 || selection.to < selection.from || selection.to > blockText.length) return false;
  return blockText.slice(selection.from, selection.to) === selection.text;
}

/** 中文 composition 期间不处理 AI 快捷键，包括空格、Tab 和 Enter。 */
export function canHandleInlineAIKey(event: KeyboardEvent, composing: boolean): boolean {
  return !composing && !event.isComposing && event.keyCode !== 229;
}
