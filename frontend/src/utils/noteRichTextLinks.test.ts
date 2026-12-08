import { describe, expect, it } from 'vitest';
import { BlockNoteEditor } from '@blocknote/core';
import { formatNoteLinkText, insertNoteLink, type NoteLinkTarget } from './noteRichTextLinks';

const target: NoteLinkTarget = {
  id: 'target-note',
  title: '项目计划',
  noteNo: 'NT2026000001',
};

describe('富文本双链插入', () => {
  it('优先用编号生成后端可解析的双链，无编号时回退标题', () => {
    expect(formatNoteLinkText(target)).toBe('[[NT2026000001]]');
    expect(formatNoteLinkText({ id: 'title-only', title: '项目计划' })).toBe('[[项目计划]]');
    expect(formatNoteLinkText({ id: 'blank', title: '  ' })).toBeNull();
  });

  it('在光标处插入双链，保留其他块、原文字、样式与外链', () => {
    const editor = BlockNoteEditor.create({
      initialContent: [
        {
          type: 'paragraph',
          id: 'keep-block',
          content: [{ type: 'text', text: '其他内容', styles: { bold: true } }],
        },
        {
          type: 'paragraph',
          id: 'cursor-block',
          content: [
            { type: 'text', text: '已有文字 ' },
            { type: 'link', href: 'https://example.com', content: '外链' },
            { type: 'text', text: ' 后续文字' },
          ],
        },
        { type: 'divider', id: 'last-block' },
      ],
    });
    const before = structuredClone(editor.document);

    editor.setTextCursorPosition('cursor-block', 'start');
    expect(insertNoteLink(editor, target)).toBe(true);

    const after = editor.document;
    const beforeContent = (before[1] as { content: Array<Record<string, unknown>> }).content;
    const afterContent = (after[1] as { content: Array<Record<string, unknown>> }).content;
    expect(after[0]).toEqual(before[0]);
    expect(after[2]).toEqual(before[2]);
    expect((after[1] as { props: unknown }).props).toEqual((before[1] as { props: unknown }).props);
    expect(afterContent.slice(1)).toEqual(beforeContent.slice(1));
    expect(afterContent).toHaveLength(beforeContent.length);
    expect(afterContent[0]).toEqual({
      ...beforeContent[0],
      text: '[[NT2026000001]]已有文字 ',
    });
  });

  it('无有效标题或编号时不修改文档', () => {
    const editor = BlockNoteEditor.create({
      initialContent: [{ type: 'paragraph', id: 'keep', content: '保持原样' }],
    });
    const before = structuredClone(editor.document);

    editor.setTextCursorPosition('keep', 'end');
    expect(insertNoteLink(editor, { id: 'blank', title: ' ' })).toBe(false);
    expect(editor.document).toEqual(before);
  });
});
