import type { Note } from '../../services/note';
import type { OutboxPayload } from '../../services/offline/offlineDb';
import type { NoteSaveStatus } from './NoteEditorPanel.saveState';

export interface NoteOrganizeItems {
  title: boolean;
  tags: boolean;
  description: boolean;
}

export interface NoteOrganizeDismissals {
  isDismissed: (key: string) => boolean;
  dismiss: (key: string) => void;
  dismissAll: () => void;
  isAllDismissed: () => boolean;
}

const PLACEHOLDER_TITLES = new Set([
  '无标题笔记',
  '无标题',
  '未命名',
  '未命名笔记',
  'untitled',
]);
const DISMISSED_STORAGE_KEY = 'aidrivenote.note-organize-dismissed.v2';
const MUTE_ALL_TOKEN = '__all__';
const MAX_DISMISSED_NOTES = 500;

type OrganizeNote = Pick<Note, 'title' | 'tags' | 'description'>;

/** 与后端 title_derive.PLACEHOLDER_TITLES 保持一致。 */
export function isPlaceholderNoteTitle(title: string | undefined): boolean {
  const normalized = title?.trim().toLowerCase() ?? '';
  return !normalized || PLACEHOLDER_TITLES.has(normalized);
}

export function getMissingNoteOrganizeItems(note: OrganizeNote): NoteOrganizeItems {
  return {
    title: isPlaceholderNoteTitle(note.title),
    tags: (note.tags?.length ?? 0) === 0,
    description: !note.description?.trim(),
  };
}

/** 用短指纹标识正文版本（保留导出兼容）。 */
export function noteOrganizeContentVersion(content: unknown): string {
  let serialized: string;
  try {
    serialized = JSON.stringify(content) ?? 'null';
  } catch {
    return 'invalid';
  }
  let first = 2166136261;
  let second = 2246822519;
  for (let index = 0; index < serialized.length; index += 1) {
    const code = serialized.charCodeAt(index);
    first = Math.imul(first ^ code, 16777619);
    second = Math.imul(second ^ code, 3266489917);
  }
  return `${(first >>> 0).toString(36)}-${(second >>> 0).toString(36)}`;
}

/**
 * 按笔记 ID（而非正文哈希）生成整理提示键：
 * 用户点过一次关闭后，继续编写和自动保存同一篇笔记不会再每 2 秒反复弹出打断写作。
 */
export function noteOrganizeKey(noteId: string, _content?: unknown): string {
  return noteId;
}

/** 只有正文保存成功且仍有缺失项时才生成提示。 */
export function createNoteOrganizePrompt(
  note: Pick<Note, 'id'> & OrganizeNote,
  savedFields: OutboxPayload,
): string | null {
  if (!('content' in savedFields)) return null;
  const missing = getMissingNoteOrganizeItems(note);
  if (!missing.title && !missing.tags && !missing.description) return null;
  return noteOrganizeKey(note.id, savedFields.content);
}

export function canShowNoteOrganizePrompt(
  promptKey: string | null,
  currentKey: string,
  status: NoteSaveStatus,
  note: OrganizeNote,
  dismissals: NoteOrganizeDismissals,
): boolean {
  if (
    !promptKey
    || promptKey !== currentKey
    || status !== 'saved'
    || dismissals.isAllDismissed()
    || dismissals.isDismissed(promptKey)
  ) {
    return false;
  }
  const missing = getMissingNoteOrganizeItems(note);
  return missing.title || missing.tags || missing.description;
}

/** 关闭记录按单篇笔记持久化，并支持一键全局静音。 */
export function createNoteOrganizeDismissals(storage?: Storage): NoteOrganizeDismissals {
  let target = storage;
  if (!target && typeof window !== 'undefined') {
    try { target = window.localStorage; } catch { target = undefined; }
  }
  const dismissed = new Set<string>();
  try {
    const raw = target?.getItem(DISMISSED_STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed)) {
      for (const key of parsed) if (typeof key === 'string') dismissed.add(key);
    }
  } catch { /* 忽略损坏或不可用的本地记录 */ }

  const persist = () => {
    try { target?.setItem(DISMISSED_STORAGE_KEY, JSON.stringify([...dismissed])); } catch { /* 内存去重仍有效 */ }
  };

  return {
    isDismissed: key => dismissed.has(MUTE_ALL_TOKEN) || dismissed.has(key),
    isAllDismissed: () => dismissed.has(MUTE_ALL_TOKEN),
    dismiss: key => {
      dismissed.add(key);
      while (dismissed.size > MAX_DISMISSED_NOTES) {
        const oldest = dismissed.values().next().value;
        if (oldest === undefined) break;
        if (oldest === MUTE_ALL_TOKEN) {
          dismissed.delete(oldest);
          const secondOldest = dismissed.values().next().value;
          if (secondOldest !== undefined) dismissed.delete(secondOldest);
          dismissed.add(MUTE_ALL_TOKEN);
          break;
        }
        dismissed.delete(oldest);
      }
      persist();
    },
    dismissAll: () => {
      dismissed.add(MUTE_ALL_TOKEN);
      persist();
    },
  };
}
