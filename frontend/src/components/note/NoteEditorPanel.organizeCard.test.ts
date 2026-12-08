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

  it('does not prompt again for the same note and content version after dismissal', () => {
    const incomplete = note();
    const dismissals = createNoteOrganizeDismissals();
    const currentKey = noteOrganizeKey(incomplete.id, content);
    const promptKey = createNoteOrganizePrompt(incomplete, savedContent);
    expect(promptKey).toBe(currentKey);
    expect(canShowNoteOrganizePrompt(promptKey, currentKey, 'saved', incomplete, dismissals)).toBe(true);

    dismissals.dismiss(promptKey!);

    const repeatedPromptKey = createNoteOrganizePrompt(incomplete, savedContent);
    expect(canShowNoteOrganizePrompt(repeatedPromptKey, currentKey, 'saved', incomplete, dismissals)).toBe(false);
    expect(canShowNoteOrganizePrompt(null, currentKey, 'saved', incomplete, dismissals)).toBe(false);
  });

  it('allows a new body version to prompt after the previous version was dismissed', () => {
    const incomplete = note();
    const dismissals = createNoteOrganizeDismissals();
    const oldKey = createNoteOrganizePrompt(incomplete, savedContent)!;
    dismissals.dismiss(oldKey);
    const nextContent = { text: '已保存的新正文' };

    expect(canShowNoteOrganizePrompt(oldKey, noteOrganizeKey(incomplete.id, nextContent), 'saved', incomplete, dismissals)).toBe(false);
    expect(canShowNoteOrganizePrompt(
      createNoteOrganizePrompt(incomplete, { content: nextContent }),
      noteOrganizeKey(incomplete.id, nextContent),
      'saved',
      incomplete,
      dismissals,
    )).toBe(true);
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
