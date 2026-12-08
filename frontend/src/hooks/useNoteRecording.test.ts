import { describe, expect, it } from 'vitest';
import type { NoteRecording, TranscriptSegment } from '../services/note/recording';
import { canInsertTranscript, canRefineTranscript, hasDraftTranscript, shouldPollRecording } from './useNoteRecording';

function recording(overrides: Partial<NoteRecording> = {}): NoteRecording {
  return {
    id: 'rec-1',
    noteId: 'note-1',
    userId: 'user-1',
    fileName: 'recording.webm',
    fileSize: 1024,
    durationSeconds: 10,
    mimeType: 'audio/webm',
    status: 'Uploaded',
    progressPct: 0,
    language: 'zh',
    modelSize: null,
    errorMessage: null,
    refinementStatus: 'idle',
    refinementError: null,
    asrSource: null,
    audioUrl: null,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function segment(overrides: Partial<TranscriptSegment> = {}): TranscriptSegment {
  return {
    id: 'seg-1',
    segmentIndex: 0,
    startTime: 0,
    endTime: 1,
    speakerLabel: null,
    text: '正式转写',
    rawText: '正式转写',
    isDraft: false,
    confidence: null,
    language: 'zh',
    chapterId: null,
    chapterTitle: null,
    keywords: null,
    ...overrides,
  };
}

describe('recording workflow state', () => {
  it('does not poll Uploaded while waiting for explicit transcription', () => {
    expect(shouldPollRecording(recording())).toBe(false);
    expect(shouldPollRecording(recording({ status: 'Transcribing' }))).toBe(true);
  });

  it('polls refinement independently and stops after it leaves processing', () => {
    expect(shouldPollRecording(recording({ status: 'Transcribed', refinementStatus: 'processing' }))).toBe(true);
    expect(shouldPollRecording(recording({ status: 'Failed', refinementStatus: 'processing' }))).toBe(true);
    expect(shouldPollRecording(recording({ status: 'Transcribed', refinementStatus: 'completed' }))).toBe(false);
    expect(shouldPollRecording(recording({ status: 'Transcribed', refinementStatus: 'failed' }))).toBe(false);
  });

  it('recognizes browser drafts by source, flag, or Uploaded state', () => {
    expect(hasDraftTranscript(recording({ asrSource: 'browser' }), [segment()])).toBe(true);
    expect(hasDraftTranscript(recording(), [segment({ isDraft: true })])).toBe(true);
    expect(hasDraftTranscript(recording(), [segment()])).toBe(true);
    expect(hasDraftTranscript(recording({ status: 'Transcribed', asrSource: 'local' }), [segment()])).toBe(false);
  });

  it('allows insertion only when server transcription has non-empty formal segments', () => {
    const completed = recording({ status: 'Transcribed', asrSource: 'configured' });
    expect(canInsertTranscript(completed, [segment(), segment({ id: 'draft', isDraft: true })])).toBe(true);
    expect(canInsertTranscript(completed, [segment({ isDraft: true })])).toBe(false);
    expect(canInsertTranscript(completed, [segment({ text: '   ' })])).toBe(false);
    expect(canInsertTranscript(completed, [])).toBe(false);
    expect(canInsertTranscript(recording({ status: 'Transcribed', asrSource: 'browser' }), [segment()])).toBe(false);
    expect(canInsertTranscript(recording({ asrSource: 'configured' }), [segment()])).toBe(false);
    expect(canInsertTranscript(recording({ status: 'Transcribing', asrSource: 'configured' }), [segment()])).toBe(false);
  });

  it('allows AI refinement only for completed non-draft transcripts', () => {
    expect(canRefineTranscript(recording({ status: 'Transcribed', asrSource: 'configured' }), [segment()])).toBe(true);
    expect(canRefineTranscript(recording(), [segment()])).toBe(false);
    expect(canRefineTranscript(recording({ status: 'Transcribed', asrSource: 'browser' }), [segment()])).toBe(false);
    expect(canRefineTranscript(recording({ status: 'Transcribed', asrSource: 'local' }), [segment({ isDraft: true })])).toBe(false);
    expect(canRefineTranscript(recording({ status: 'Transcribed', asrSource: 'local' }), [segment(), segment({ id: 'draft', isDraft: true })])).toBe(false);
    expect(canRefineTranscript(recording({ status: 'Transcribed', asrSource: 'local' }), [])).toBe(false);
  });
});
