import { describe, expect, it } from 'vitest';
import { isCaptureShortcut, isCompositionEvent } from './QuickCaptureDialog';

function key(overrides: Partial<KeyboardEvent> = {}): KeyboardEvent {
  return {
    key: 'k', metaKey: true, ctrlKey: false, shiftKey: true,
    isComposing: false, keyCode: 75, ...overrides,
  } as KeyboardEvent;
}

describe('global capture keyboard safety', () => {
  it.each([
    [{ metaKey: true }, true],
    [{ ctrlKey: true }, true],
    [{ metaKey: true, shiftKey: false }, false],
    [{ metaKey: true, key: 'j' }, false],
  ] as const)('recognizes only the global capture shortcut (%j)', (overrides, expected) => {
    expect(isCaptureShortcut(key(overrides))).toBe(expected);
  });

  it('never opens capture while an IME composition is active', () => {
    expect(isCaptureShortcut(key({ isComposing: true }))).toBe(false);
    expect(isCaptureShortcut(key({ keyCode: 229 }))).toBe(false);
  });

  it('detects both standard composition and the Safari keyCode 229 fallback', () => {
    expect(isCompositionEvent({ isComposing: true, keyCode: 13 })).toBe(true);
    expect(isCompositionEvent({ isComposing: false, keyCode: 229 })).toBe(true);
    expect(isCompositionEvent({ isComposing: false, keyCode: 13 })).toBe(false);
  });
});
