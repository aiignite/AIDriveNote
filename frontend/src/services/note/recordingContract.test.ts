import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { noteAsrApi } from './asrSettings';
import { noteRecordingApi } from './recording';

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('note recording API contract', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('starts or resumes transcription through the new endpoint', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ id: 'rec-1', status: 'Transcribing' }));
    await expect(noteRecordingApi.transcribe('rec-1')).resolves.toMatchObject({
      id: 'rec-1',
      status: 'Transcribing',
    });
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/note-recordings/rec-1/transcribe',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('converts new recording and segment fields to camelCase', async () => {
    fetchMock.mockResolvedValue(jsonResponse({
      id: 'rec-1',
      refinement_status: 'processing',
      refinement_error: null,
      asr_source: 'configured',
      transcripts: [{
        id: 'seg-1',
        raw_text: '原始文本',
        is_draft: false,
        text: '整理文本',
      }],
    }));
    const detail = await noteRecordingApi.getRecording('rec-1');
    expect(detail.refinementStatus).toBe('processing');
    expect(detail.asrSource).toBe('configured');
    expect(detail.transcripts[0]).toMatchObject({
      rawText: '原始文本',
      isDraft: false,
      text: '整理文本',
    });
  });

  it('sends configured ASR fields in snake_case and returns camelCase', async () => {
    fetchMock.mockResolvedValue(jsonResponse({
      mode: 'configured',
      credential_model_id: 'model-1',
      asr_protocol: 'glm',
      asr_model: 'glm-asr-2512',
      asr_endpoint: 'https://example.test/asr',
      chunk_seconds: 30,
      auto_transcribe: false,
    }));
    const settings = await noteAsrApi.updateAsrSettings({
      mode: 'configured',
      credentialModelId: 'model-1',
      asrProtocol: 'glm',
      asrModel: 'glm-asr-2512',
      asrEndpoint: 'https://example.test/asr',
      chunkSeconds: 30,
      autoTranscribe: false,
    });
    const [, options] = fetchMock.mock.calls[0];
    expect(JSON.parse(String(options?.body))).toMatchObject({
      mode: 'configured',
      credential_model_id: 'model-1',
      asr_protocol: 'glm',
      chunk_seconds: 30,
      auto_transcribe: false,
    });
    expect(settings).toMatchObject({
      credentialModelId: 'model-1',
      asrProtocol: 'glm',
      chunkSeconds: 30,
      autoTranscribe: false,
    });
  });

  it('uses the configured ASR test endpoint', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ok: true, message: '可用', latency_ms: 12 }));
    await expect(noteAsrApi.testConfigured()).resolves.toEqual({ ok: true, message: '可用', latencyMs: 12 });
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/note-asr/settings/test-configured',
      expect.objectContaining({ method: 'POST' }),
    );
  });
});
