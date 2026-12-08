import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { AIBlockSelection, InlineAIPatch } from '../../services/ai/inlineAI';
import InlineDiffPreview from './InlineDiffPreview';

const selection: AIBlockSelection = { blockId: 'block-1', text: 'old', from: 7, to: 10 };
const patch: InlineAIPatch = { blockId: 'block-1', expectedText: 'old', replacement: 'new', format: 'text' };

function render(overrides: Partial<React.ComponentProps<typeof InlineDiffPreview>> = {}): string {
  return renderToStaticMarkup(
    <InlineDiffPreview
      selection={selection}
      blockText="prefix old suffix"
      patch={patch}
      loading={false}
      applying={false}
      error={null}
      isDark={false}
      onAccept={vi.fn()}
      onDiscard={vi.fn()}
      onRetry={vi.fn()}
      {...overrides}
    />,
  );
}

describe('InlineDiffPreview', () => {
  it('highlights only the changed selection in before/after text', () => {
    const html = render();
    expect(html).toContain('prefix ');
    expect(html).toContain('<mark class="bg-red-200/70 text-red-900">old</mark>');
    expect(html).toContain('<mark class="bg-emerald-200/70 text-emerald-900">new</mark>');
    expect(html).toContain(' suffix');
    expect(html).toContain('接受前不会修改正文');
    expect(html).toContain('接受并保存');
    expect(html).not.toContain('disabled=""');
  });

  it('disables accept and explains stale content after the source changes', () => {
    const html = render({ blockText: 'prefix changed suffix' });
    expect(html).toContain('原文已变化');
    const accept = (html.match(/<button\b[^>]*>[\s\S]*?<\/button>/g) ?? [])
      .find(button => button.includes('接受并保存'));
    expect(accept).toContain('disabled=""');
  });

  it('keeps retry available after a generation error', () => {
    const html = render({ patch: null, error: '模型不可用' });
    expect(html).toContain('模型不可用');
    expect(html).toContain('重试');
    const accept = (html.match(/<button\b[^>]*>[\s\S]*?<\/button>/g) ?? [])
      .find(button => button.includes('接受并保存'));
    expect(accept).toContain('disabled=""');
  });
});
