import { describe, expect, it } from 'vitest';
import type { TranscriptSegment } from '../services/note/recording';
import { transcriptToBlocks } from './noteAudioBlocks';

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

describe('transcriptToBlocks draft guard', () => {
  it('never converts draft text or its chapter heading into editor blocks', () => {
    const blocks = transcriptToBlocks([
      segment({ id: 'draft', segmentIndex: 0, text: '浏览器草稿', chapterId: 1, chapterTitle: '草稿章节', isDraft: true }),
      segment({ id: 'formal', segmentIndex: 1, text: '服务端正式转写', chapterId: 2, chapterTitle: '正式章节' }),
    ]);

    expect(JSON.stringify(blocks)).not.toContain('浏览器草稿');
    expect(JSON.stringify(blocks)).not.toContain('草稿章节');
    expect(JSON.stringify(blocks)).toContain('服务端正式转写');
    expect(JSON.stringify(blocks)).toContain('正式章节');
  });

  it('returns no blocks when every segment is draft or blank', () => {
    expect(transcriptToBlocks([
      segment({ isDraft: true }),
      segment({ id: 'blank', text: '   ' }),
    ])).toEqual([]);
  });
});
