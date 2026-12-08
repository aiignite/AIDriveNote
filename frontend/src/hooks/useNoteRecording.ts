/**
 * useNoteRecording — 笔记录音 / 转写 / 大模型整理的状态管理 Hook
 *
 * 上传、转写和 AI 整理是三个独立动作：
 *  - 浏览器识别结果仅作为草稿，上传后通常仍为 Uploaded；
 *  - 只有 Transcribing 和 refinementStatus=processing 需要轮询；
 *  - 转写或整理完成后拉取最新分段，整理失败原因由记录单独承载；
 *  - 切换笔记时使旧列表请求失效，避免旧响应覆盖当前笔记。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  getFormalTranscriptSegments,
  noteRecordingApi,
  type BrowserTranscriptSegment,
  type NoteRecording,
  type TranscriptSegment,
  type TranscriptResult,
} from '../services/note/recording';

/** 轮询间隔（毫秒） */
const POLL_INTERVAL_MS = 2000;

/** Hook 可选项 */
interface UseNoteRecordingOptions {
  /** 为 false 时不在 noteId 变化时自动拉取录音（延迟到面板打开时再加载）。 */
  enabled?: boolean;
}

/** Hook 返回值 */
interface UseNoteRecordingResult {
  /** 当前笔记的录音列表 */
  recordings: NoteRecording[];
  /** 当前选中的录音 */
  activeRecording: NoteRecording | null;
  /** 当前录音的转写分段 */
  transcriptSegments: TranscriptSegment[];
  /** 列表加载中 */
  isRecordingsLoading: boolean;
  /** 转写加载中 */
  isTranscriptLoading: boolean;
  /** 上传中 */
  isUploading: boolean;
  /** 正在启动 / 续跑转写的录音 id */
  transcribingId: string | null;
  /** 正在重转写的录音 id */
  retranscribingId: string | null;
  /** 正在提交整理请求的录音 id */
  refiningId: string | null;
  /** 错误提示 */
  error: string | null;
  /** 加载指定笔记的录音列表 */
  loadRecordings: (nid: string) => Promise<void>;
  /** 选中某条录音并拉取分段（包括浏览器草稿） */
  selectRecording: (rec: NoteRecording) => Promise<void>;
  /** 上传音频；不自动触发整理 */
  uploadRecording: (
    file: File | Blob,
    fileName?: string,
    transcript?: BrowserTranscriptSegment[],
    durationMs?: number,
  ) => Promise<void>;
  /** 开始或续跑转写 */
  transcribe: (rec: NoteRecording) => Promise<void>;
  /** 清空并重新转写 */
  retranscribe: (rec: NoteRecording) => Promise<void>;
  /** 提交 AI 整理，随后按 processing 状态轮询 */
  refine: (rec: NoteRecording) => Promise<void>;
  /** 删除录音 */
  remove: (rec: NoteRecording) => Promise<void>;
  /** 直接设置当前录音 */
  setActiveRecording: (rec: NoteRecording | null) => void;
  /** 清空全部状态 */
  reset: () => void;
}

/** 轮询状态的最小字段集合 */
type PollableRecording = Pick<NoteRecording, 'status' | 'refinementStatus'>;

/**
 * 是否仍需轮询：Uploaded 等待用户主动转写，不参与轮询。
 * @param rec 录音记录
 * @returns 转写或整理是否仍在后台处理
 */
export function shouldPollRecording(rec: PollableRecording | null | undefined): boolean {
  return rec?.status === 'Transcribing' || rec?.refinementStatus === 'processing';
}

/**
 * 判断当前分段是否包含浏览器识别草稿。
 * @param rec 录音记录
 * @param segments 当前分段
 * @returns 是否只能作为参考草稿
 */
export function hasDraftTranscript(
  rec: Pick<NoteRecording, 'status' | 'asrSource'>,
  segments: TranscriptSegment[],
): boolean {
  return rec.asrSource === 'browser'
    || segments.some(segment => segment.isDraft)
    || (rec.status === 'Uploaded' && segments.length > 0);
}

/**
 * 仅服务端已完成、且至少有一段非空正式转写时允许写入笔记。
 * @param rec 录音记录
 * @param segments 当前分段（可混合草稿与正式内容）
 * @returns 是否允许插入或复制为正式内容
 */
export function canInsertTranscript(
  rec: Pick<NoteRecording, 'status' | 'asrSource'>,
  segments: TranscriptSegment[],
): boolean {
  return rec.status === 'Transcribed'
    && rec.asrSource !== 'browser'
    && getFormalTranscriptSegments(segments).length > 0;
}

/**
 * 仅正式、非草稿且已完成的转写允许 AI 整理。
 * @param rec 录音记录
 * @param segments 当前分段
 * @returns 是否允许提交整理
 */
export function canRefineTranscript(
  rec: Pick<NoteRecording, 'status' | 'asrSource'>,
  segments: TranscriptSegment[],
): boolean {
  return canInsertTranscript(rec, segments) && !hasDraftTranscript(rec, segments);
}

/**
 * 从任意错误对象中提取可读的错误文案。
 * @param err 捕获到的异常
 * @param fallback 兜底文案
 * @returns 可读错误信息
 */
function extractErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error) return err.message || fallback;
  if (typeof err === 'string') return err;
  return fallback;
}

/**
 * 笔记录音 / 转写状态管理 Hook。
 * @param noteId 当前笔记 id（为 null 时不加载）
 * @param options 可选项
 * @returns 录音状态与操作方法
 */
export function useNoteRecording(
  noteId: string | null,
  options: UseNoteRecordingOptions = {},
): UseNoteRecordingResult {
  const [recordings, setRecordings] = useState<NoteRecording[]>([]);
  const [activeRecording, setActiveRecording] = useState<NoteRecording | null>(null);
  const [transcriptSegments, setTranscriptSegments] = useState<TranscriptSegment[]>([]);
  const [isRecordingsLoading, setIsRecordingsLoading] = useState(false);
  const [isTranscriptLoading, setIsTranscriptLoading] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [transcribingId, setTranscribingId] = useState<string | null>(null);
  const [retranscribingId, setRetranscribingId] = useState<string | null>(null);
  const [refiningId, setRefiningId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  /** 后台轮询定时器 */
  const pollTimerRef = useRef<number | null>(null);
  /** 后台轮询请求控制器 */
  const pollAbortRef = useRef<AbortController | null>(null);
  /** 分段请求控制器，与后台轮询相互独立 */
  const transcriptAbortRef = useRef<AbortController | null>(null);
  /** 列表请求序号，确保仅最后一次请求可写入状态 */
  const loadSequenceRef = useRef(0);
  /** 最新 active 录音 id（供轮询闭包读取） */
  const activeIdRef = useRef<string | null>(null);
  /** 最新 active 录音（用于识别轮询前后的状态变化） */
  const activeRecordingRef = useRef<NoteRecording | null>(null);
  /** 最新 noteId（供异步回调判断是否已切换笔记） */
  const noteIdRef = useRef<string | null>(noteId);
  activeIdRef.current = activeRecording?.id ?? null;
  activeRecordingRef.current = activeRecording;
  noteIdRef.current = noteId;

  /** 停止轮询；已发出的请求通过控制器标记为失效 */
  const stopPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    pollAbortRef.current?.abort();
    pollAbortRef.current = null;
  }, []);

  /** 更新列表中的记录，并仅在仍选中同一录音时更新当前记录 */
  const applyRecording = useCallback((rec: NoteRecording, select = false) => {
    if (noteIdRef.current !== rec.noteId) return;
    setRecordings(prev => prev.map(item => (item.id === rec.id ? rec : item)));
    setActiveRecording(prev => {
      if (select || !prev || prev.id === rec.id) return rec;
      return prev;
    });
  }, []);

  /**
   * 拉取一次指定录音的转写分段。
   * @param recId 录音 id
   * @returns Promise<void>
   */
  const fetchTranscriptOnce = useCallback(async (recId: string): Promise<TranscriptResult | null> => {
    transcriptAbortRef.current?.abort();
    const controller = new AbortController();
    transcriptAbortRef.current = controller;
    try {
      setIsTranscriptLoading(true);
      const result = await noteRecordingApi.getTranscript(recId);
      if (!controller.signal.aborted) {
        setTranscriptSegments(result.segments || []);
        // 上传响应可能仍是 Uploaded，但后台自动转写已启动；以分段接口的最新状态为准。
        const current = activeRecordingRef.current;
        if (current?.id === recId) {
          applyRecording({
            ...current,
            status: result.status,
            progressPct: result.progressPct,
            errorMessage: result.errorMessage,
            refinementStatus: result.refinementStatus,
            refinementError: result.refinementError,
            asrSource: result.asrSource,
          });
        }
        return result;
      }
    } catch {
      /* 转写可能尚未就绪，忽略本次错误，交给下一轮 */
    } finally {
      if (!controller.signal.aborted) setIsTranscriptLoading(false);
    }
    return null;
  }, [applyRecording]);

  /**
   * 加载指定笔记的录音列表。
   * @param nid 笔记 id
   * @returns Promise<void>
   */
  const loadRecordings = useCallback(async (nid: string) => {
    const sequence = ++loadSequenceRef.current;
    setIsRecordingsLoading(true);
    setError(null);
    try {
      const res = await noteRecordingApi.listRecordings(nid);
      if (sequence !== loadSequenceRef.current || noteIdRef.current !== nid) return;
      const list = Array.isArray(res?.items) ? res.items : [];
      setRecordings(list);
      setActiveRecording(prev => {
        if (prev && list.some(rec => rec.id === prev.id)) {
          return list.find(rec => rec.id === prev.id) ?? null;
        }
        return list[0] ?? null;
      });
    } catch (e) {
      if (sequence !== loadSequenceRef.current || noteIdRef.current !== nid) return;
      setError(extractErrorMessage(e, '加载录音失败'));
    } finally {
      if (sequence === loadSequenceRef.current) setIsRecordingsLoading(false);
    }
  }, []);

  /**
   * 选中一条录音并拉取分段；Uploaded 也可能返回浏览器草稿。
   * @param rec 录音记录
   * @returns Promise<void>
   */
  const selectRecording = useCallback(async (rec: NoteRecording) => {
    setActiveRecording(rec);
    setTranscriptSegments([]);
    await fetchTranscriptOnce(rec.id);
  }, [fetchTranscriptOnce]);

  /**
   * 上传音频；浏览器识别结果只作为草稿提交，不自动整理。
   * @param file Blob 或 File
   * @param fileName Blob 时的合成文件名
   * @param transcript 浏览器 ASR 草稿分段（可空）
   * @param durationMs 录音时长（毫秒，浏览器上报）
   * @returns Promise<void>
   */
  const uploadRecording = useCallback(async (
    file: File | Blob,
    fileName?: string,
    transcript?: BrowserTranscriptSegment[],
    durationMs?: number,
  ) => {
    const nid = noteIdRef.current;
    const realFile = file instanceof File
      ? file
      : new File([file], fileName || 'recording.webm', { type: (file as Blob).type || 'audio/webm' });
    setIsUploading(true);
    setError(null);
    try {
      const durationSeconds = durationMs && durationMs > 0 ? durationMs / 1000 : undefined;
      const rec = await noteRecordingApi.uploadRecording(
        realFile,
        nid ?? undefined,
        transcript,
        durationSeconds,
      );
      if (noteIdRef.current !== nid) return;
      setRecordings(prev => [rec, ...prev]);
      setActiveRecording(rec);
      setTranscriptSegments([]);
      // Uploaded 有草稿时也需拉取；Transcribed 同样立即展示正式结果。
      if (rec.status === 'Uploaded' || rec.status === 'Transcribed') {
        const result = await fetchTranscriptOnce(rec.id);
        if (result && result.status !== rec.status) {
          applyRecording({
            ...rec,
            status: result.status,
            progressPct: result.progressPct,
            errorMessage: result.errorMessage,
            refinementStatus: result.refinementStatus,
            refinementError: result.refinementError,
            asrSource: result.asrSource,
          });
        }
      }
    } catch (e) {
      if (noteIdRef.current === nid) setError(extractErrorMessage(e, '上传失败'));
    } finally {
      setIsUploading(false);
    }
  }, [applyRecording, fetchTranscriptOnce]);

  /**
   * 开始或续跑转写。
   * @param rec 录音记录
   * @returns Promise<void>
   */
  const transcribe = useCallback(async (rec: NoteRecording) => {
    setError(null);
    setTranscribingId(rec.id);
    try {
      const refreshed = await noteRecordingApi.transcribe(rec.id);
      applyRecording(refreshed);
      if (refreshed.status === 'Transcribing' && activeIdRef.current === refreshed.id) {
        setTranscriptSegments([]);
      }
    } catch (e) {
      setError(extractErrorMessage(e, '转文字失败'));
    } finally {
      setTranscribingId(prev => (prev === rec.id ? null : prev));
    }
  }, [applyRecording]);

  /**
   * 清空已有转写并重新转写。
   * @param rec 录音记录
   * @returns Promise<void>
   */
  const retranscribe = useCallback(async (rec: NoteRecording) => {
    setError(null);
    setRetranscribingId(rec.id);
    try {
      const refreshed = await noteRecordingApi.retranscribe(rec.id);
      applyRecording(refreshed);
      if (activeIdRef.current === refreshed.id) setTranscriptSegments([]);
    } catch (e) {
      setError(extractErrorMessage(e, '重新转写失败'));
    } finally {
      setRetranscribingId(prev => (prev === rec.id ? null : prev));
    }
  }, [applyRecording]);

  /**
   * 提交大模型整理 / 润色；接口返回 processing 后由轮询收尾。
   * @param rec 录音记录
   * @returns Promise<void>
   */
  const refine = useCallback(async (rec: NoteRecording) => {
    setError(null);
    setRefiningId(rec.id);
    try {
      const refreshed = await noteRecordingApi.refine(rec.id);
      applyRecording(refreshed);
    } catch (e) {
      setError(extractErrorMessage(e, 'AI 整理失败'));
    } finally {
      setRefiningId(prev => (prev === rec.id ? null : prev));
    }
  }, [applyRecording]);

  /**
   * 删除一条录音。
   * @param rec 录音记录
   * @returns Promise<void>
   */
  const remove = useCallback(async (rec: NoteRecording) => {
    try {
      await noteRecordingApi.deleteRecording(rec.id);
      setRecordings(prev => prev.filter(item => item.id !== rec.id));
      setActiveRecording(prev => (prev?.id === rec.id ? null : prev));
      if (activeIdRef.current === rec.id) setTranscriptSegments([]);
    } catch (e) {
      setError(extractErrorMessage(e, '删除失败'));
    }
  }, []);

  /** 清空全部状态并停止轮询 */
  const reset = useCallback(() => {
    loadSequenceRef.current += 1;
    stopPolling();
    transcriptAbortRef.current?.abort();
    transcriptAbortRef.current = null;
    setRecordings([]);
    setActiveRecording(null);
    setTranscriptSegments([]);
    setTranscribingId(null);
    setRetranscribingId(null);
    setRefiningId(null);
    setError(null);
    setIsRecordingsLoading(false);
    setIsTranscriptLoading(false);
  }, [stopPolling]);

  const enabled = options.enabled !== false;

  // 切换笔记 / 关闭面板时立即使旧请求失效，再加载当前笔记。
  useEffect(() => {
    reset();
    if (enabled && noteId) void loadRecordings(noteId);
  }, [noteId, enabled, loadRecordings, reset]);

  // 仅后台处理状态启动轮询；Uploaded 等待用户主动转写。
  useEffect(() => {
    stopPolling();
    if (!enabled || !activeRecording) return;

    if (!shouldPollRecording(activeRecording)) {
      if (activeRecording.status === 'Uploaded' || activeRecording.status === 'Transcribed') {
        void fetchTranscriptOnce(activeRecording.id);
      }
      return () => stopPolling();
    }

    let cancelled = false;
    let inFlight = false;
    const poll = async () => {
      if (cancelled || inFlight) return;
      inFlight = true;
      const controller = new AbortController();
      pollAbortRef.current = controller;
      try {
        const detail = await noteRecordingApi.getRecording(activeRecording.id);
        if (cancelled || controller.signal.aborted || activeIdRef.current !== detail.id) return;
        const previous = activeRecordingRef.current;
        applyRecording(detail);

        const transcriptionFinished = previous?.status === 'Transcribing'
          && detail.status !== 'Transcribing';
        const refinementFinished = previous?.refinementStatus === 'processing'
          && detail.refinementStatus !== 'processing';
        if (detail.status === 'Transcribed' && (transcriptionFinished || refinementFinished)) {
          void fetchTranscriptOnce(detail.id);
        }
        // 任一路仍在处理就继续；两条都结束才停轮询。
        if (!shouldPollRecording(detail)) stopPolling();
      } catch {
        /* 瞬时网络错误交给下一轮重试 */
      } finally {
        inFlight = false;
      }
    };

    void poll();
    pollTimerRef.current = window.setInterval(() => void poll(), POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      stopPolling();
    };
  }, [
    enabled,
    activeRecording?.id,
    activeRecording?.status,
    activeRecording?.refinementStatus,
    applyRecording,
    fetchTranscriptOnce,
    stopPolling,
  ]);

  return {
    recordings,
    activeRecording,
    transcriptSegments,
    isRecordingsLoading,
    isTranscriptLoading,
    isUploading,
    transcribingId,
    retranscribingId,
    refiningId,
    error,
    loadRecordings,
    selectRecording,
    uploadRecording,
    transcribe,
    retranscribe,
    refine,
    remove,
    setActiveRecording,
    reset,
  };
}

export default useNoteRecording;
