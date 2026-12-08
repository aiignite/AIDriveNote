import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AIInlineMenu from './AIInlineMenu';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('AIInlineMenu', () => {
  it('offers presets, custom instructions and note context input', () => {
    vi.stubGlobal('window', { innerWidth: 1024, innerHeight: 768 });
    const html = renderToStaticMarkup(
      <AIInlineMenu
        selection={{ blockId: 'empty-block', text: '', from: 0, to: 0 }}
        anchor={{ left: 100, top: 100 }}
        currentNoteId="note-1"
        isDark={false}
        onClose={vi.fn()}
        onRun={vi.fn()}
      />,
    );

    for (const label of ['润色', '翻译', '总结', '续写', '列表', '表格', 'Mermaid', 'AI 写作', '翻译目标', '存为模板']) {
      expect(html).toContain(label);
    }
    expect(html).toContain('描述想怎么改');
    expect(html).toContain('输入 @ 引用笔记');
    expect(html).toContain('将在当前空块生成');
  });
});
