import { describe, expect, it } from 'vitest';
import { calcNoteStats, markdownTextToBlocks } from './blocknoteContent';

describe('markdownTextToBlocks & calcNoteStats', () => {
  it('parses fenced code blocks, h1-h6 headings (clamped 1-3), checklists, quotes and lists', () => {
    const md = [
      '#### 四级标题',
      '- [x] 完成重构',
      '- 普通列表项',
      '1. 有序列表项',
      '> 引用段落',
      '```ts',
      'const x = 1;',
      '```',
      '普通正文',
    ].join('\n');

    const blocks = markdownTextToBlocks(md);
    expect(blocks.map(b => b.type)).toEqual([
      'heading',
      'checkListItem',
      'bulletListItem',
      'numberedListItem',
      'quote',
      'codeBlock',
      'paragraph',
    ]);
    expect((blocks[0].props as Record<string, unknown>).level).toBe(3);
    expect((blocks[1].props as Record<string, unknown>).checked).toBe(true);
    expect((blocks[5].props as Record<string, unknown>).language).toBe('ts');
  });

  it('calculates character and node stats across markdown, rich_text and mindmap', () => {
    expect(calcNoteStats('markdown', { text: '# 标题\n正文内容' })).toBe('7 字符');
    expect(
      calcNoteStats('rich_text', {
        blocks: [
          { type: 'paragraph', content: [{ type: 'text', text: 'Hello' }] },
          { type: 'paragraph', content: [{ type: 'text', text: '世界' }] },
        ],
      }),
    ).toBe('7 字符');
    expect(
      calcNoteStats('mindmap', {
        data: { text: 'Root' },
        children: [{ data: { text: 'A' }, children: [{ data: { text: 'B' }, children: [] }] }],
      }),
    ).toBe('2 个节点');
  });
});
