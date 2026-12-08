import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { KnowledgeDiscoveryPanel, mentionKey, runMentionBatch } from './KnowledgeDiscoveryPanel';
import { relatedApi, type UnlinkedMention } from '../../services/note/smartNotes';

vi.mock('../../services/note/smartNotes', () => ({
  relatedApi: {
    live: vi.fn(),
    unlinkedMentions: vi.fn(),
    unlinkedOutgoing: vi.fn(),
    linkMention: vi.fn(),
    feedback: vi.fn(),
  },
}));

describe('KnowledgeDiscoveryPanel', () => {
  it('renders accessible discovery tabs and a note-less mention empty state', () => {
    const html = renderToStaticMarkup(<KnowledgeDiscoveryPanel />);
    expect(html).toContain('知识发现');
    expect(html).toContain('role="tablist"');
    expect(html).toContain('aria-selected="true"');
    expect(html).toContain('相关片段');
    expect(html).toContain('未链接入链');
    expect(html).toContain('未链接出链');
    expect(html).toContain('输入正在编辑的内容');
  });

  it('shows the short-text guidance rather than firing an empty search', () => {
    const html = renderToStaticMarkup(<KnowledgeDiscoveryPanel initialText="A" />);
    expect(html).toContain('至少 2 个字符后自动推荐');
    expect(html).toContain('停止输入 0.6 秒后检索');
    expect(html).not.toContain('正在发现知识关联');
  });

  it('exposes a loading state while initial paragraph recommendations are pending', () => {
    const html = renderToStaticMarkup(<KnowledgeDiscoveryPanel noteId="note-1" initialText="研究结论" />);
    expect(html).toContain('role="status"');
    expect(html).toContain('正在发现知识关联');
    expect(html).toContain('aria-label="刷新知识发现"');
  });

  it('uses distinct outgoing keys for multiple targets in the same source note', () => {
    const first: UnlinkedMention = {
      sourceNoteId: 'source-1', sourceTitle: '当前笔记', context: '甲', targetTitle: '目标甲', targetId: 'target-1', score: 1,
    };
    const second = { ...first, context: '乙', targetTitle: '目标乙', targetId: 'target-2' };
    expect(mentionKey(first, true)).not.toBe(mentionKey(second, true));
    expect(mentionKey(first, false)).toBe('source:source-1');
  });

  it('links selected mentions sequentially and records outgoing target feedback', async () => {
    const first: UnlinkedMention = {
      sourceNoteId: 'source-1', sourceTitle: '当前笔记', context: '甲', targetTitle: '目标甲', targetId: 'target-1', matchedText: '甲', score: 1,
    };
    const second = { ...first, context: '乙', targetTitle: '目标乙', targetId: 'target-2', matchedText: '乙' };
    const onLinked = vi.fn();
    vi.mocked(relatedApi.linkMention).mockResolvedValue({ success: true });
    vi.mocked(relatedApi.feedback).mockResolvedValue({ ok: true });

    const result = await runMentionBatch(
      [first, second], true, new Set([mentionKey(first, true), mentionKey(second, true)]), 'source-1', onLinked,
    );

    expect(result).toEqual({ failures: [], feedbackFailures: 0 });
    expect(relatedApi.linkMention).toHaveBeenNthCalledWith(1, 'source-1', {
      sourceNoteId: 'source-1', targetTitle: '目标甲', matchedText: '甲',
    });
    expect(relatedApi.feedback).toHaveBeenNthCalledWith(1, expect.objectContaining({ targetId: 'target-1' }));
    expect(relatedApi.feedback).toHaveBeenNthCalledWith(2, expect.objectContaining({ targetId: 'target-2' }));
    expect(onLinked).toHaveBeenCalledTimes(2);
  });

  it('keeps failed mentions retryable while removing linked ones when feedback fails', async () => {
    const first: UnlinkedMention = {
      sourceNoteId: 'source-1', sourceTitle: '当前笔记', context: '甲', targetTitle: '目标甲', targetId: 'target-1', score: 1,
    };
    const second = { ...first, context: '乙', targetTitle: '目标乙', targetId: 'target-2' };
    const onLinked = vi.fn();
    vi.mocked(relatedApi.linkMention)
      .mockResolvedValueOnce({ success: true })
      .mockRejectedValueOnce(new Error('write failed'));
    vi.mocked(relatedApi.feedback).mockRejectedValue(new Error('feedback failed'));

    const result = await runMentionBatch(
      [first, second], true, new Set([mentionKey(first, true), mentionKey(second, true)]), 'source-1', onLinked,
    );

    expect(result.failures).toEqual([second]);
    expect(result.feedbackFailures).toBe(1);
    expect(onLinked).toHaveBeenCalledExactlyOnceWith(first, mentionKey(first, true));
  });
});
