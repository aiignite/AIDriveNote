import { describe, expect, it } from 'vitest';
import { buildInlineDiffDecoration, locateBlockTextStart } from './noteInlineDiffDecoration';

/** Minimal ProseMirror-like tree: doc > block(id, attrs) > paragraph > text. */
function tree(blocks: Array<{ id: string; text: string }>) {
  return {
    attrs: {},
    nodeSize: 0,
    content: {
      childCount: blocks.length,
      child(index: number) {
        const block = blocks[index];
        const textNode = { text: block.text, nodeSize: block.text.length };
        const paragraph = { nodeSize: block.text.length + 2, content: { childCount: 1, child: () => textNode } };
        return { attrs: { id: block.id }, nodeSize: block.text.length + 4, content: { childCount: 1, child: () => paragraph } };
      },
    },
  };
}

const selection = { blockId: 'block-2', text: '旧内容', from: 0, to: 3 };
const patch = { blockId: 'block-2', expectedText: '旧内容', replacement: '新内容', format: 'text' };

describe('inline diff decoration positions', () => {
  it('maps a block id to the start of its inline text', () => {
    const doc = tree([{ id: 'block-1', text: '前缀' }, { id: 'block-2', text: '旧内容' }]);
    // block-1 occupies pos 1..7, so block-2 starts at 7; +2 lands on its text.
    expect(locateBlockTextStart(doc, 'block-2')).toBe(9);
  });

  it('returns a decoration spec only for the current patch and offsets', () => {
    const doc = tree([{ id: 'block-1', text: '前缀' }, { id: 'block-2', text: '旧内容' }]);
    expect(buildInlineDiffDecoration(doc, selection, patch, '旧内容')).toEqual({
      from: 9, to: 12, replacement: '新内容',
    });
    expect(buildInlineDiffDecoration(doc, selection, patch, '已变化')).toBeNull();
    expect(buildInlineDiffDecoration(doc, selection, null, '旧内容')).toBeNull();
    expect(buildInlineDiffDecoration(doc, { ...selection, blockId: 'other' }, patch, '旧内容')).toBeNull();
  });

  it('rejects collapsed or inverted ranges', () => {
    const doc = tree([{ id: 'block-2', text: '旧内容' }]);
    expect(buildInlineDiffDecoration(doc, { ...selection, to: 0 }, patch, '旧内容')).toBeNull();
    expect(buildInlineDiffDecoration(doc, { ...selection, from: 5 }, patch, '旧内容')).toBeNull();
  });
});
