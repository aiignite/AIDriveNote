import { api } from '../client';

export interface OverviewScript {
  noteId: string;
  script: string;
}

export interface OverviewAudio extends OverviewScript {
  audioBase64: string;
  mimeType: string;
  voice: string;
  model?: string | null;
  bytes: number;
}

export const audioOverviewApi = {
  script: (noteId: string) =>
    api.post<OverviewScript>(`/notes/${encodeURIComponent(noteId)}/audio-overview`, {}),
  audio: (noteId: string, voice = 'alloy', model?: string) =>
    api.post<OverviewAudio>(
      `/notes/${encodeURIComponent(noteId)}/audio-overview/audio${model ? `?model=${encodeURIComponent(model)}` : ''}`,
      {},
    ),
};

/** base64 MP3 → 可直接播放的 data URL。 */
export function audioDataUrl(audio: OverviewAudio): string {
  return `data:${audio.mimeType || 'audio/mpeg'};base64,${audio.audioBase64}`;
}
