import { describe, expect, it } from 'vitest';
import { AI_SELECTION_ACTIONS } from './AISelectionToolbar';

describe('selection AI actions', () => {
  it('keeps the four inline actions and the existing ask-AI sidebar action', () => {
    expect(AI_SELECTION_ACTIONS.map(action => action.id)).toEqual([
      'polish', 'translate', 'summarize', 'continue', 'ask',
    ]);
    expect(AI_SELECTION_ACTIONS.map(action => action.label)).toEqual([
      '润色', '翻译', '总结', '续写', '问 AI',
    ]);
  });
});
