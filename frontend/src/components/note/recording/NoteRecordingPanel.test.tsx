import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NoteRecording, TranscriptSegment } from '../../../services/note/recording';
import { useNoteRecording } from '../../../hooks/useNoteRecording';
import { NoteRecordingPanel } from './NoteRecordingPanel';

vi.mock('../../../contexts/AppContext', () => ({
  useApp: () => ({ bumpNotesRefresh: vi.fn() }),
}));

vi.mock('../../../hooks/useNoteRecording', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../hooks/useNoteRecording')>();
  return { ...actual, useNoteRecording: vi.fn() };
});

vi.mock('./AudioRecorder', () => ({ AudioRecorder: () => null }));

function recording(overrides: Partial<NoteRecording> = {}): NoteRecording {
  return {
    id: 'rec-1',
    noteId: 'note-1',
    userId: 'user-1',
    fileName: 'recording.webm',
    fileSize: 1024,
    durationSeconds: 10,
    mimeType: 'audio/webm',
    status: 'Transcribed',
    progressPct: 100,
    language: 'zh',
    modelSize: null,
    errorMessage: null,
    refinementStatus: 'idle',
    refinementError: null,
    asrSource: 'configured',
    audioUrl: '/api/v1/note-recordings/rec-1/audio',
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

function renderPanel(activeRecording: NoteRecording, transcriptSegments: TranscriptSegment[]): string {
  vi.mocked(useNoteRecording).mockReturnValue({
    recordings: [activeRecording],
    activeRecording,
    transcriptSegments,
    isRecordingsLoading: false,
    isTranscriptLoading: false,
    isUploading: false,
    transcribingId: null,
    retranscribingId: null,
    refiningId: null,
    error: null,
    loadRecordings: vi.fn(),
    selectRecording: vi.fn(),
    uploadRecording: vi.fn(),
    transcribe: vi.fn(),
    retranscribe: vi.fn(),
    refine: vi.fn(),
    remove: vi.fn(),
    setActiveRecording: vi.fn(),
    reset: vi.fn(),
  });

  return renderToStaticMarkup(
    <NoteRecordingPanel
      open
      noteId="note-1"
      onClose={vi.fn()}
      onInsert={vi.fn()}
    />,
  );
}

function insertButton(html: string): string | undefined {
  return (html.match(/<button\b[^>]*>[\s\S]*?<\/button>/g) ?? [])
    .find(button => button.includes('插入笔记'));
}

describe('NoteRecordingPanel formal transcript guard', () => {
  beforeEach(() => {
    vi.mocked(useNoteRecording).mockReset();
  });

  it('keeps drafts visible but disables insertion and explains why', () => {
    const html = renderPanel(recording(), [segment({ text: '浏览器识别草稿', isDraft: true })]);

    expect(html).toContain('浏览器识别草稿');
    expect(html).toContain('浏览器识别草稿，仅供参考');
    expect(insertButton(html)).toContain('disabled=""');
    expect(insertButton(html)).toContain('title="请先完成服务端转文字"');
    expect(html).toContain('请先完成服务端转文字');
  });

  it('disables insertion for incomplete server transcription even with non-draft segments', () => {
    const html = renderPanel(recording({ status: 'Uploaded' }), [segment()]);

    expect(insertButton(html)).toContain('disabled=""');
    expect(html).toContain('请先完成服务端转文字');
  });

  it('enables insertion when at least one formal segment exists', () => {
    const html = renderPanel(recording(), [
      segment({ text: '浏览器识别草稿', isDraft: true }),
      segment({ id: 'formal', segmentIndex: 1, text: '服务端正式转写' }),
    ]);

    expect(html).toContain('浏览器识别草稿');
    expect(html).toContain('服务端正式转写');
    expect(insertButton(html)).not.toContain('disabled=""');
  });
});
