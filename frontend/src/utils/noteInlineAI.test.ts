import { describe, expect, it } from 'vitest';
import type { AIBlockSelection } from '../services/ai/inlineAI';
import {
  buildInlineAfterText,
  canHandleInlineAIKey,
  inlineSelectionStillMatches,
} from './noteInlineAI';

const selection: AIBlockSelection = { blockId: 'block-1', text: 'old', from: 7, to: 10 };

describe('inline AI block selection helpers', () => {
  it('preserves text before and after the selected range', () => {
    expect(buildInlineAfterText('prefix old suffix', selection, 'new'))
      .toBe('prefix new suffix');
    expect(buildInlineAfterText('prefix old suffix', selection, ''))
      .toBe('prefix  suffix');
  });

  it('supports inserting into an empty block', () => {
    const empty = { blockId: 'empty', text: '', from: 0, to: 0 };
    expect(buildInlineAfterText('', empty, 'generated')).toBe('generated');
    expect(inlineSelectionStillMatches(empty, '')).toBe(true);
  });

  it('rejects a patch after the original text or offsets change', () => {
    expect(inlineSelectionStillMatches(selection, 'prefix old suffix')).toBe(true);
    expect(inlineSelectionStillMatches(selection, 'prefix changed suffix')).toBe(false);
    expect(inlineSelectionStillMatches(selection, 'old')).toBe(false);
    expect(inlineSelectionStillMatches({ ...selection, from: -1 }, 'prefix old suffix')).toBe(false);
  });

  it('blocks every inline shortcut during Chinese composition', () => {
    const base = { key: ' ', isComposing: false, keyCode: 32 } as KeyboardEvent;
    expect(canHandleInlineAIKey(base, false)).toBe(true);
    expect(canHandleInlineAIKey(base, true)).toBe(false);
    expect(canHandleInlineAIKey({ ...base, key: 'Enter', keyCode: 229 } as KeyboardEvent, false)).toBe(false);
    expect(canHandleInlineAIKey({ ...base, key: 'Tab', isComposing: true } as KeyboardEvent, false)).toBe(false);
  });
});
