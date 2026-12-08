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
}

const PLACEHOLDER_TITLES = new Set([
  '无标题笔记',
  '无标题',
  '未命名',
  '未命名笔记',
  'untitled',
]);
const DISMISSED_STORAGE_KEY = 'aidrivenote.note-organize-dismissed.v1';
const MAX_DISMISSED_VERSIONS = 200;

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

/** 用短指纹标识正文版本，避免把完整正文存入 localStorage。 */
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

export function noteOrganizeKey(noteId: string, content: unknown): string {
  return `${noteId}:${noteOrganizeContentVersion(content)}`;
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
  if (!promptKey || promptKey !== currentKey || status !== 'saved' || dismissals.isDismissed(promptKey)) {
    return false;
  }
  const missing = getMissingNoteOrganizeItems(note);
  return missing.title || missing.tags || missing.description;
}

/** 关闭记录跨编辑器重开保留；存储不可用时退化为当前组件内去重。 */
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

  return {
    isDismissed: key => dismissed.has(key),
    dismiss: key => {
      dismissed.add(key);
      while (dismissed.size > MAX_DISMISSED_VERSIONS) {
        const oldest = dismissed.values().next().value;
        if (oldest === undefined) break;
        dismissed.delete(oldest);
      }
      try { target?.setItem(DISMISSED_STORAGE_KEY, JSON.stringify([...dismissed])); } catch { /* 内存去重仍有效 */ }
    },
  };
}
