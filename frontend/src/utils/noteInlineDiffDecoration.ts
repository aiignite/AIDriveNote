import type { AIBlockSelection, InlineAIPatch } from '../services/ai/inlineAI';

interface PMNode {
  attrs?: Record<string, unknown>;
  text?: string;
  nodeSize?: number;
  content?: { childCount?: number; child?: (index: number) => PMNode };
}

/**
 * BlockNote sets a stable `id` on each block container. Walk the document in
 * order, accumulating node sizes, then return the position of the container's
 * first child (where inline text starts).
 */
export function locateBlockTextStart(doc: PMNode, blockId: string): number | null {
  let result: number | null = null;
  const walk = (node: PMNode, pos: number): void => {
    if (result !== null) return;
    if (node.attrs?.id === blockId) {
      // container -> default paragraph/heading node -> inline text
      result = pos + 2;
      return;
    }
    const content = node.content;
    if (!content || typeof content.childCount !== 'number') return;
    let childPos = pos + 1;
    for (let index = 0; index < content.childCount; index += 1) {
      const child = content.child?.(index);
      if (!child) break;
      walk(child, childPos);
      childPos += child.nodeSize ?? 1;
    }
  };
  walk(doc, 0);
  return result;
}

export interface InlineDiffDecorationSpec {
  from: number;
  to: number;
  replacement: string;
}

/**
 * Only decorate when the patch still matches the live block text; a stale
 * preview must never highlight unrelated characters.
 */
export function buildInlineDiffDecoration(
  doc: PMNode,
  selection: AIBlockSelection,
  patch: InlineAIPatch | null,
  blockText: string | null,
): InlineDiffDecorationSpec | null {
  if (!patch || blockText === null || patch.blockId !== selection.blockId) return null;
  if (blockText.slice(selection.from, selection.to) !== selection.text) return null;
  const start = locateBlockTextStart(doc, selection.blockId);
  if (start === null || selection.to <= selection.from) return null;
  const from = start + selection.from;
  const to = start + selection.to;
  if (to <= from) return null;
  return { from, to, replacement: patch.replacement };
}
