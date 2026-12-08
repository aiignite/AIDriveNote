import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { PageAIContext } from '../services/ai/ai';
import { notifyLocalSyncDirty } from '../services/sync/kbConfig';

export type Theme = 'light' | 'dark';

export interface OpenAIOptions {
  presetMessage?: string;
  selectionText?: string;
}

interface AppContextValue {
  theme: Theme;
  toggleTheme: () => void;
  aiOpen: boolean;
  openAI: (opts?: OpenAIOptions) => void;
  closeAI: () => void;
  aiPreset: OpenAIOptions | null;
  clearAIPreset: () => void;
  /** @deprecated use pageAIContext */
  aiContextHint: string;
  setAiContextHint: (hint: string) => void;
  pageAIContext: PageAIContext | null;
  setPageAIContext: (ctx: PageAIContext | null) => void;
  notesRefreshToken: number;
  bumpNotesRefresh: (opts?: { fromLocalSync?: boolean }) => void;
  sidebarWidth: number;
  setSidebarWidth: (w: number) => void;
}

const AppContext = createContext<AppContextValue | undefined>(undefined);

export function resolveInitialTheme(
  stored?: string | null,
  prefersDark?: boolean,
): Theme {
  if (stored === 'dark' || stored === 'light') return stored;
  return prefersDark ? 'dark' : 'light';
}

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [theme, setTheme] = useState<Theme>(() => {
    try {
      const saved = typeof localStorage !== 'undefined' ? localStorage.getItem('aidrivenote.theme') : null;
      const prefersDark = typeof window !== 'undefined'
        && typeof window.matchMedia === 'function'
        && window.matchMedia('(prefers-color-scheme: dark)').matches;
      return resolveInitialTheme(saved, prefersDark);
    } catch {
      return 'light';
    }
  });
  const [aiOpen, setAiOpen] = useState(false);
  const [aiPreset, setAiPreset] = useState<OpenAIOptions | null>(null);
  const [aiContextHint, setAiContextHint] = useState('');
  const [pageAIContext, setPageAIContext] = useState<PageAIContext | null>(null);
  const [notesRefreshToken, setNotesRefreshToken] = useState(0);
  const [sidebarWidth, setSidebarWidth] = useState(400);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.classList.toggle('dark', theme === 'dark');
    }
  }, [theme]);

  const openAI = useCallback((opts?: OpenAIOptions) => {
    if (opts) setAiPreset(opts);
    setAiOpen(true);
  }, []);

  const clearAIPreset = useCallback(() => setAiPreset(null), []);

  const toggleTheme = useCallback(() => {
    setTheme(prev => {
      const next = prev === 'light' ? 'dark' : 'light';
      try {
        localStorage.setItem('aidrivenote.theme', next);
      } catch {
        /* ignore storage quota errors */
      }
      if (typeof document !== 'undefined') {
        document.documentElement.classList.toggle('dark', next === 'dark');
      }
      return next;
    });
  }, []);

  const bumpNotesRefresh = useCallback((opts?: { fromLocalSync?: boolean }) => {
    setNotesRefreshToken(t => t + 1);
    if (!opts?.fromLocalSync) {
      notifyLocalSyncDirty();
    }
  }, []);

  const value = useMemo(
    () => ({
      theme,
      toggleTheme,
      aiOpen,
      openAI,
      closeAI: () => setAiOpen(false),
      aiPreset,
      clearAIPreset,
      aiContextHint,
      setAiContextHint,
      pageAIContext,
      setPageAIContext,
      notesRefreshToken,
      bumpNotesRefresh,
      sidebarWidth,
      setSidebarWidth,
    }),
    [theme, toggleTheme, aiOpen, openAI, clearAIPreset, aiContextHint, pageAIContext, notesRefreshToken, bumpNotesRefresh, sidebarWidth],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
};

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used within AppProvider');
  return ctx;
}
