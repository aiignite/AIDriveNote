import { useCallback, useEffect, useRef, useState } from 'react';
import { cancelCompletion, requestCompletion } from '../services/ai/completion';

interface GhostTextOptions {
  enabled: boolean;
  noteId?: string;
  getContext: () => string;
  onAccept: (text: string) => void | Promise<void>;
}

interface Suggestion {
  text: string;
  base: string;
}

const DAILY_LIMIT = 50;

function consumeDailyQuota(): boolean {
  const key = `aidrivenote:ghost:${new Date().toISOString().slice(0, 10)}`;
  const used = Number(localStorage.getItem(key) || '0');
  if (used >= DAILY_LIMIT) return false;
  localStorage.setItem(key, String(used + 1));
  return true;
}

export function useGhostText({ enabled, noteId, getContext, onAccept }: GhostTextOptions) {
  const [suggestion, setSuggestion] = useState<Suggestion | null>(null);
  /** 最近一次补全被后端降级的原因；用于界面提示。 */
  const [degraded, setDegraded] = useState<string | null>(null);
  const composingRef = useRef(false);
  const timerRef = useRef<number | null>(null);
  const requestRef = useRef(0);
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  const dismiss = useCallback(() => {
    requestRef.current += 1;
    setSuggestion(null);
    setDegraded(null);
    if (noteId) void cancelCompletion(noteId);
  }, [noteId]);

  const schedule = useCallback((context: string) => {
    if (timerRef.current) window.clearTimeout(timerRef.current);
    if (!enabledRef.current || !noteId || composingRef.current || context.trim().length < 12) {
      dismiss();
      return;
    }
    const base = context;
    const seq = ++requestRef.current;
    timerRef.current = window.setTimeout(() => {
      if (!consumeDailyQuota()) return;
      void requestCompletion(noteId, base).then(result => {
        if (seq !== requestRef.current || composingRef.current) return;
        setDegraded(result?.degraded ?? null);
        if (!result?.text) {
          setSuggestion(null);
          return;
        }
        setSuggestion({ text: result.text, base });
      }).catch(() => {
        setSuggestion(null);
        setDegraded(null);
      });
    }, 900);
  }, [dismiss, noteId]);

  const isCurrent = useCallback((context: string) => Boolean(suggestion && context === suggestion.base), [suggestion]);

  const accept = useCallback(() => {
    if (!suggestion || !isCurrent(getContext())) return;
    dismiss();
    void onAccept(suggestion.text);
  }, [dismiss, getContext, isCurrent, onAccept, suggestion]);

  const setComposing = useCallback((value: boolean) => {
    composingRef.current = value;
    if (value) dismiss();
  }, [dismiss]);

  useEffect(() => {
    if (!enabled) dismiss();
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
      requestRef.current += 1;
      if (noteId) void cancelCompletion(noteId);
    };
  }, [dismiss, enabled, noteId]);

  return {
    suggestion: suggestion?.text ?? '',
    degraded,
    isCurrent,
    schedule,
    accept,
    dismiss,
    setComposing,
  };
}
