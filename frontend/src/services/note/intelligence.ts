import { buildQuery, api } from '../client';

export interface ReviewItem {
  id: string;
  sourceType: 'note' | 'knowledge_card' | string;
  sourceId: string;
  noteId?: string | null;
  title: string;
  summary: string;
  weight: number;
  intervalDays: number;
  easeFactor: number;
  reviewCount: number;
  dueAt?: string | null;
  lastReviewedAt?: string | null;
}

export interface StaleFlag {
  id: string;
  noteId: string;
  reason: string;
  status?: string;
  confidence?: number;
  reviewDueAt?: string | null;
  suggestedAction?: string | null;
  createdAt?: string | null;
}

export interface DuplicateMember {
  id: string;
  noteNo?: string | null;
  title: string;
  folderId?: string | null;
}

export interface DuplicateGroup {
  id: string;
  notes: DuplicateMember[];
  maxSimilarity: number;
}

export interface FolderSuggestion {
  folderId: string;
  folderName: string;
  score: number;
  reason: string;
  matchedTopics?: string[];
}

export const intelligenceApi = {
  reviewItems: (limit = 20) =>
    api.get<ReviewItem[]>(`/review/items${buildQuery({ limit })}`),
  reviewFeedback: (itemId: string, rating: number) =>
    api.post<Record<string, unknown>>(`/review/items/${encodeURIComponent(itemId)}/feedback`, { rating }),
  staleFlags: (noteId: string) =>
    api.get<StaleFlag[]>(`/notes/${encodeURIComponent(noteId)}/stale`),
  dismissStale: (flagId: string) =>
    api.post<Record<string, unknown>>(`/stale/${encodeURIComponent(flagId)}/dismiss`, {}),
  duplicates: () =>
    api.get<DuplicateGroup[]>('/duplicates'),
  folderSuggestions: (noteId: string) =>
    api.post<FolderSuggestion[]>(`/notes/${encodeURIComponent(noteId)}/folder-suggestions`, {}),
};
