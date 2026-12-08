import { fetchWithAuth } from '../client';

export interface CompletionResult {
  runId: string;
  noteId: string;
  text: string;
  model?: string | null;
  cancelled?: boolean;
  /** 后端显式降级原因；有值时界面应提示而不是静默无建议。 */
  degraded?: 'provider_error' | 'model_unavailable' | string;
}

const controllers = new Map<string, AbortController>();

function runId(): string {
  return typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export async function cancelCompletion(noteId: string): Promise<void> {
  controllers.get(noteId)?.abort();
  controllers.delete(noteId);
}

export async function requestCompletion(
  noteId: string,
  text: string,
  signal?: AbortSignal,
): Promise<CompletionResult | null> {
  controllers.get(noteId)?.abort();
  const controller = new AbortController();
  controllers.set(noteId, controller);
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  const id = runId();
  try {
    const response = await fetchWithAuth('/ai/complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ noteId, text, runId: id }),
      signal: controller.signal,
    });
    if (!response.ok) return null;
    return await response.json() as CompletionResult;
  } catch (error) {
    if (controller.signal.aborted) return null;
    throw error;
  } finally {
    signal?.removeEventListener('abort', abort);
    if (controllers.get(noteId) === controller) controllers.delete(noteId);
  }
}
