import { dailyApi as captureDailyApi, type DailyTask } from './capture';
export type { DailyTask } from './capture';
import {
  noteApi,
  type Note,
  type NoteCreate,
  type NoteListParams,
  type NoteListResponse,
} from './note';

export interface DailyReview {
  date: string;
  markdown: string;
  noteCount: number;
  model?: string | null;
}

export interface DailyReviewResult {
  note: Note;
  review?: DailyReview;
  reused: boolean;
}

interface DailyReviewClient {
  list: (params?: NoteListParams) => Promise<NoteListResponse>;
  review: (date: string) => Promise<DailyReview>;
  create: (data: NoteCreate) => Promise<Note>;
}

/** 使用本地日历日期，避免 UTC 时间在时区边界把用户带到昨天或明天。 */
export function getLocalDateKey(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function getDailyReviewTitle(date: string): string {
  return `回顾 ${date}`;
}

/** 仅封装既有每日接口；生成与无模型降级仍由后端负责。 */
export const dailyApi = {
  ensure: (date: string, options?: { period?: 'daily' | 'weekly' | 'monthly' }) =>
    captureDailyApi.ensure(date, options),
  today: (date: string) => captureDailyApi.ensure(date),
  tasks: captureDailyApi.tasks,
  toggleTask: captureDailyApi.toggleTask,
  review: (date: string) => noteApi.dailyReview(date),
};

const defaultReviewClient: DailyReviewClient = {
  list: params => noteApi.list(params),
  review: dailyApi.review,
  create: data => noteApi.create(data),
};

/** 同日回顾以标题为稳定标识；已有则直接复用，不重复请求模型或创建笔记。 */
export async function ensureDailyReview(
  date = getLocalDateKey(),
  client: DailyReviewClient = defaultReviewClient,
): Promise<DailyReviewResult> {
  const title = getDailyReviewTitle(date);
  const existing = await client.list({ search: title, noteType: 'markdown', limit: 100 });
  const match = existing.items.find(note => (
    note.title === title && note.noteType === 'markdown' && !note.isDeleted
  ));
  if (match) return { note: match, reused: true };

  const review = await client.review(date);
  const note = await client.create({
    title,
    noteType: 'markdown',
    content: { text: review.markdown },
  });
  return { note, review, reused: false };
}

interface DailyReviewHandlerOptions {
  ensureReview?: (date: string) => Promise<DailyReviewResult>;
  getDate?: () => string;
  openNote: (note: Note) => void;
  onLoadingChange: (loading: boolean) => void;
  onSuccess: (result: DailyReviewResult) => void;
  onError: (error: unknown) => void;
}

/** 收敛顶部、命令面板等入口的并发点击与同日重复生成。 */
export function createDailyReviewHandler({
  ensureReview = ensureDailyReview,
  getDate = getLocalDateKey,
  openNote,
  onLoadingChange,
  onSuccess,
  onError,
}: DailyReviewHandlerOptions): () => Promise<void> {
  let loading = false;
  const completedReviews = new Map<string, DailyReviewResult>();

  return async () => {
    const date = getDate();
    if (loading) return;
    const completed = completedReviews.get(date);
    if (completed) {
      openNote(completed.note);
      return;
    }
    loading = true;
    onLoadingChange(true);
    try {
      const result = await ensureReview(date);
      completedReviews.set(date, result);
      openNote(result.note);
      onSuccess(result);
    } catch (error) {
      onError(error);
    } finally {
      loading = false;
      onLoadingChange(false);
    }
  };
}
