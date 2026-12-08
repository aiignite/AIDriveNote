import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { DailyReviewButton } from './DailyReviewButton';

describe('DailyReviewButton', () => {
  it.each([false, true])('keeps the top entry reachable in light/dark mode (dark=%s)', isDark => {
    const onClick = vi.fn();
    const button = DailyReviewButton({ isDark, onClick }) as React.ReactElement<{
      onClick: () => void;
      disabled?: boolean;
    }>;

    expect(renderToStaticMarkup(button)).toContain('生成回顾');
    button.props.onClick();
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('shows loading and prevents another click while the request is pending', () => {
    const onClick = vi.fn();
    const button = DailyReviewButton({ pending: true, onClick }) as React.ReactElement<{
      disabled?: boolean;
      'aria-busy'?: boolean;
    }>;
    const html = renderToStaticMarkup(button);

    expect(html).toContain('生成回顾中…');
    expect(html).toContain('aria-busy="true"');
    expect(button.props.disabled).toBe(true);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('shows an explicit retry state after failure', () => {
    const onClick = vi.fn();
    const button = DailyReviewButton({ error: '生成回顾失败，请重试', onClick }) as React.ReactElement<{
      onClick: () => void;
      disabled?: boolean;
      title?: string;
    }>;

    expect(renderToStaticMarkup(button)).toContain('回顾失败，重试');
    expect(button.props.disabled).toBe(false);
    expect(button.props.title).toBe('生成回顾失败，请重试');
    button.props.onClick();
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
