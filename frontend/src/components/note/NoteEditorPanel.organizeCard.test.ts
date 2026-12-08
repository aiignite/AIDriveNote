import { describe, expect, it } from 'vitest';
import type { Note } from '../../services/note';
import type { OutboxPayload } from '../../services/offline/offlineDb';
import {
  canShowNoteOrganizePrompt,
  createNoteOrganizeDismissals,
  createNoteOrganizePrompt,
  getMissingNoteOrganizeItems,
  noteOrganizeKey,
} from './NoteEditorPanel.organizeCard';

const content = { text: '已保存的正文' };
const savedContent: OutboxPayload = { content };

function note(overrides: Partial<Note> = {}): Note {
  return {
    id: 'note-1',
    noteNo: 'N-1',
    title: '无标题笔记',
    noteType: 'markdown',
    content,
    tags: [],
    description: '',
    status: 'active',
    isPinned: false,
    isDeleted: false,
    ...overrides,
  };
}

describe('NoteEditorPanel post-save organize card', () => {
  it('does not prompt after a complete note body is saved', () => {
    const complete = note({
      title: '项目复盘',
      tags: [{ id: 'tag-1', name: '工作', color: '#f97316' }],
      description: '记录项目进展和下一步行动',
    });

    expect(createNoteOrganizePrompt(complete, savedContent)).toBeNull();
    expect(getMissingNoteOrganizeItems(complete)).toEqual({
      title: false,
      tags: false,
      description: false,
    });
  });

  it.each([
    ['title', note({ tags: [{ id: 'tag-1', name: '工作', color: '#f97316' }], description: '已有描述' })],
    ['tags', note({ title: '项目复盘', description: '已有描述' })],
    ['description', note({ title: '项目复盘', tags: [{ id: 'tag-1', name: '工作', color: '#f97316' }] })],
  ])('shows the missing %s entry after the body is saved', (_field, incomplete) => {
    const dismissals = createNoteOrganizeDismissals();
    const promptKey = createNoteOrganizePrompt(incomplete, savedContent);

    expect(promptKey).not.toBeNull();
    expect(canShowNoteOrganizePrompt(
      promptKey,
      noteOrganizeKey(incomplete.id, content),
      'saved',
      incomplete,
      dismissals,
    )).toBe(true);
  });

  it('does not prompt again for the same note across subsequent edits after dismissal', () => {
    const incomplete = note();
    const dismissals = createNoteOrganizeDismissals();
    const currentKey = noteOrganizeKey(incomplete.id, content);
    const promptKey = createNoteOrganizePrompt(incomplete, savedContent);
    expect(promptKey).toBe(currentKey);
    expect(canShowNoteOrganizePrompt(promptKey, currentKey, 'saved', incomplete, dismissals)).toBe(true);

    dismissals.dismiss(promptKey!);

    const nextContent = { text: '继续编写后的新正文版本' };
    const nextKey = noteOrganizeKey(incomplete.id, nextContent);
    const repeatedPromptKey = createNoteOrganizePrompt(incomplete, { content: nextContent });
    expect(canShowNoteOrganizePrompt(repeatedPromptKey, nextKey, 'saved', incomplete, dismissals)).toBe(false);
    expect(canShowNoteOrganizePrompt(null, nextKey, 'saved', incomplete, dismissals)).toBe(false);
  });

  it('supports global mute across all notes via dismissAll', () => {
    const first = note({ id: 'note-1' });
    const second = note({ id: 'note-2' });
    const dismissals = createNoteOrganizeDismissals();
    dismissals.dismissAll();

    expect(dismissals.isAllDismissed()).toBe(true);
    expect(canShowNoteOrganizePrompt(
      createNoteOrganizePrompt(first, savedContent),
      noteOrganizeKey(first.id),
      'saved',
      first,
      dismissals,
    )).toBe(false);
    expect(canShowNoteOrganizePrompt(
      createNoteOrganizePrompt(second, savedContent),
      noteOrganizeKey(second.id),
      'saved',
      second,
      dismissals,
    )).toBe(false);
  });

  it('never shows the card while saving has failed or is still pending', () => {
    const incomplete = note();
    const dismissals = createNoteOrganizeDismissals();
    const currentKey = noteOrganizeKey(incomplete.id, content);
    const promptKey = createNoteOrganizePrompt(incomplete, savedContent);

    expect(canShowNoteOrganizePrompt(promptKey, currentKey, 'error', incomplete, dismissals)).toBe(false);
    expect(canShowNoteOrganizePrompt(promptKey, currentKey, 'saving', incomplete, dismissals)).toBe(false);
    expect(canShowNoteOrganizePrompt(promptKey, currentKey, 'idle', incomplete, dismissals)).toBe(false);
    expect(canShowNoteOrganizePrompt(promptKey, currentKey, 'offline', incomplete, dismissals)).toBe(false);
  });

  it('does not treat metadata-only saves as a successful body save', () => {
    expect(createNoteOrganizePrompt(note(), { description: '仅保存描述' })).toBeNull();
    expect(createNoteOrganizePrompt(note(), { title: '仅保存标题' })).toBeNull();
  });
});
