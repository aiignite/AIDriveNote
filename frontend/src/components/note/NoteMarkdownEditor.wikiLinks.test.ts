import { describe, expect, it, vi } from 'vitest';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkRehype from 'remark-rehype';
import remarkMath from 'remark-math';
import rehypeStringify from 'rehype-stringify';
import {
  createWikiLinkResolver,
  handleWikiLinkClick,
  remarkWikiLinks,
} from './noteWikiLinks';

const notes = [
  { id: 'note-1', title: '项目计划', noteNo: 'N-001' },
  { id: 'note-2', title: '项目计划', noteNo: 'N-002' },
  { id: 'note-3', title: '唯一标题', noteNo: 'N-003' },
];

function renderPreview(source: string): string {
  return unified()
    .use(remarkParse)
    .use(remarkMath)
    .use(remarkWikiLinks, createWikiLinkResolver(notes))
    .use(remarkRehype)
    .use(rehypeStringify)
    .processSync(source)
    .toString();
}

describe('NoteMarkdownEditor wiki links', () => {
  it('batch-resolves exact titles and note numbers', () => {
    const html = renderPreview('[[唯一标题]] 和 [[N-001]]');

    expect(html).toContain('href="/note/note-3"');
    expect(html).toContain('href="/note/note-1"');
    expect(html.match(/data-note-wiki-link/g)).toHaveLength(2);
  });

  it('uses an exact note number for duplicate titles and leaves ambiguous titles unchanged', () => {
    const html = renderPreview('[[项目计划]] / [[N-002]]');

    expect(html).toContain('[[项目计划]]');
    expect(html).toContain('href="/note/note-2"');
    expect(html).not.toContain('href="/note/note-1"');
    expect(html.match(/data-note-wiki-link/g)).toHaveLength(1);
  });

  it('keeps unresolved and partial matches as plain text', () => {
    const html = renderPreview('[[不存在]] [[项目]] [[]] [[未闭合');

    expect(html).toContain('[[不存在]]');
    expect(html).toContain('[[项目]]');
    expect(html).not.toContain('<a ');
  });

  it('does not transform code, math, or existing external links', () => {
    const html = renderPreview([
      '`[[唯一标题]]`',
      '',
      '```md',
      '[[N-001]]',
      '```',
      '',
      '$[[唯一标题]]$',
      '',
      '[https://example.com](https://example.com)',
    ].join('\n'));

    expect(html).toContain('<code>[[唯一标题]]</code>');
    expect(html).toContain('[[N-001]]');
    expect(html).toContain('<code class="language-math math-inline">[[唯一标题]]</code>');
    expect(html).toContain('<a href="https://example.com">https://example.com</a>');
    expect(html).not.toContain('data-note-wiki-link');
  });

  it('does not rewrite source and navigates wiki links without a page refresh', () => {
    const source = '正文不变：[[唯一标题]]';
    const html = renderPreview(source);
    const navigate = vi.fn();
    const preventDefault = vi.fn();
    const anchor = { getAttribute: (name: string) => name === 'data-note-id' ? 'note-3' : '' };
    const nestedTarget = { closest: vi.fn().mockReturnValue(anchor) };

    handleWikiLinkClick({ preventDefault }, nestedTarget as unknown as EventTarget, navigate);

    expect(source).toBe('正文不变：[[唯一标题]]');
    expect(html).toContain('正文不变：');
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(navigate).toHaveBeenCalledWith('/note/note-3');
  });

  it('leaves external link clicks untouched', () => {
    const navigate = vi.fn();
    const preventDefault = vi.fn();
    const externalTarget = { closest: vi.fn().mockReturnValue(null) };

    handleWikiLinkClick({ preventDefault }, externalTarget as unknown as EventTarget, navigate);

    expect(preventDefault).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });
});
