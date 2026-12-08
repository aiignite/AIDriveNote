import React, { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Camera, Link2, Mic, Square, X, Zap } from 'lucide-react';
import toast from 'react-hot-toast';
import { useApp } from '../../contexts/AppContext';
import { useAuth } from '../../contexts/AuthContext';
import {
  submitCapture,
  startCaptureOutboxSync,
  type CaptureAttachment,
  type CaptureCreate,
} from '../../services/note/capture';
import { getLocalDateKey } from '../../services/note/daily';

const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;
export const OPEN_CAPTURE_EVENT = 'aidrivenote:open-capture';

interface CompositionEventLike {
  isComposing: boolean;
  keyCode: number;
}

type AudioNavigator = {
  mediaDevices?: {
    getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  };
};

/** keyCode 229 覆盖部分浏览器在 compositionend 与 Enter keydown 之间的竞态。 */
export function isCompositionEvent(event: CompositionEventLike): boolean {
  return event.isComposing || event.keyCode === 229;
}

export function isCaptureShortcut(event: KeyboardEvent): boolean {
  return Boolean((event.metaKey || event.ctrlKey) && event.shiftKey
    && event.key.toLowerCase() === 'k' && !isCompositionEvent(event));
}

interface QuickCaptureDialogProps {
  open: boolean;
  isDark: boolean;
  onClose: () => void;
  onSave: (input: CaptureCreate) => void | Promise<void>;
  initialText?: string;
  initialUrl?: string;
}

function readAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('读取附件失败'));
    reader.readAsDataURL(blob);
  });
}

/** 拍照压缩到最长边 1600px，避免大图挤出 IndexedDB 配额；不支持时退回原图。 */
async function imageAttachment(file: File): Promise<CaptureAttachment> {
  if (file.size > MAX_ATTACHMENT_BYTES) throw new Error('单张照片不能超过 8MB');
  const objectUrl = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = objectUrl;
    await image.decode();
    const scale = Math.min(1, 1600 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('浏览器无法处理照片');
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
    return { name: file.name.replace(/\.[^.]+$/, '') + '.jpg', mimeType: 'image/jpeg', dataUrl };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/** 统一捕获框：文本、URL、语音和拍照都先进入 captures，不再直接新建普通笔记。 */
const QuickCaptureDialog: React.FC<QuickCaptureDialogProps> = ({
  open,
  isDark,
  onClose,
  onSave,
  initialText = '',
  initialUrl = '',
}) => {
  const [text, setText] = useState('');
  const [url, setUrl] = useState('');
  const [attachments, setAttachments] = useState<CaptureAttachment[]>([]);
  const [saving, setSaving] = useState(false);
  const [recording, setRecording] = useState(false);
  const [processingVoice, setProcessingVoice] = useState(false);
  const [processingPhoto, setProcessingPhoto] = useState(false);
  const [error, setError] = useState('');
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const photoRef = useRef<HTMLInputElement>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const composingRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    setText(initialText);
    setUrl(initialUrl);
    setAttachments([]);
    setError('');
    const timer = window.setTimeout(() => textareaRef.current?.focus(), 30);
    return () => window.clearTimeout(timer);
  }, [open, initialText, initialUrl]);

  const stopRecording = () => {
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== 'inactive') recorder.stop();
    streamRef.current?.getTracks().forEach(track => track.stop());
    streamRef.current = null;
    setRecording(false);
  };

  useEffect(() => {
    if (open) return;
    stopRecording();
  // open 关闭时释放麦克风；函数只操作 refs，不需要作为依赖。
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => () => {
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== 'inactive') recorder.stop();
    streamRef.current?.getTracks().forEach(track => track.stop());
  }, []);

  if (!open) return null;

  const submit = async () => {
    // 中文/日文等 IME 组字时，Enter 与快捷键都只用于确认候选词。
    if (composingRef.current || saving || processingVoice || processingPhoto) return;
    if (!text.trim() && !url.trim() && attachments.length === 0) return;
    setSaving(true);
    setError('');
    try {
      await onSave({
        rawText: text.trim() || undefined,
        url: url.trim() || undefined,
        source: attachments.some(item => item.mimeType.startsWith('audio/')) ? 'voice' : url.trim() ? 'url' : 'quick',
        attachments: attachments.length ? attachments : undefined,
        dailyDate: getLocalDateKey(),
      });
      onClose();
    } catch (err) {
      // 不关闭对话框：离线入库失败时原文与附件仍留在输入框，绝不会静默丢失。
      setError(err instanceof Error ? err.message : '捕获失败，请重试');
    } finally {
      setSaving(false);
    }
  };

  const addPhoto = async (file?: File) => {
    if (!file) return;
    setError('');
    setProcessingPhoto(true);
    try {
      const attachment = await imageAttachment(file);
      setAttachments(items => [...items, attachment]);
    } catch (err) {
      setError(err instanceof Error ? err.message : '照片读取失败');
    } finally {
      setProcessingPhoto(false);
    }
  };

  const toggleRecording = async () => {
    if (recording) {
      stopRecording();
      return;
    }
    const Recorder = (globalThis as { MediaRecorder?: typeof MediaRecorder }).MediaRecorder;
    const mediaDevices = (navigator as unknown as AudioNavigator).mediaDevices;
    if (!mediaDevices?.getUserMedia || !Recorder) {
      setError('当前浏览器不支持语音捕获');
      return;
    }
    setError('');
    try {
      const stream = await mediaDevices.getUserMedia({ audio: true });
      const recorder = new Recorder(stream);
      const chunks: Blob[] = [];
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorder.onerror = () => setError('录音失败，请重试');
      recorder.onstop = async () => {
        setProcessingVoice(true);
        try {
          const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
          if (blob.size > MAX_ATTACHMENT_BYTES) throw new Error('语音不能超过 8MB');
          const dataUrl = await readAsDataUrl(blob);
          setAttachments(items => [...items, {
            name: `语音-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.webm`,
            mimeType: blob.type || 'audio/webm',
            dataUrl,
          }]);
        } catch (err) {
          setError(err instanceof Error ? err.message : '语音保存失败，请重试');
        } finally {
          setProcessingVoice(false);
        }
      };
      streamRef.current = stream;
      recorderRef.current = recorder;
      recorder.start();
      setRecording(true);
    } catch {
      streamRef.current?.getTracks().forEach(track => track.stop());
      streamRef.current = null;
      setError('无法使用麦克风，请检查浏览器权限');
    }
  };

  const canRecord = Boolean((navigator as unknown as AudioNavigator).mediaDevices?.getUserMedia
    && (globalThis as { MediaRecorder?: unknown }).MediaRecorder);

  return (
    <div className="fixed inset-0 z-[75] flex items-start justify-center overflow-y-auto pt-[10vh] bg-black/40 pb-8" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="统一捕获"
        className={`w-[600px] max-w-[92vw] rounded-2xl border shadow-2xl p-4 ${isDark ? 'bg-gray-800 border-gray-700' : 'bg-white border-gray-200'}`}
        onClick={event => event.stopPropagation()}
      >
        <div className={`mb-2 flex items-center justify-between gap-2 text-xs ${isDark ? 'text-gray-300' : 'text-gray-600'}`}>
          <span className="inline-flex items-center gap-1.5 font-medium">
            <Zap size={13} className="text-orange-500" /> 统一捕获
          </span>
          <button type="button" onClick={onClose} className="rounded p-1 hover:bg-gray-100 dark:hover:bg-gray-700" aria-label="关闭">
            <X size={14} />
          </button>
        </div>
        <textarea
          ref={textareaRef}
          value={text}
          onChange={event => setText(event.target.value)}
          onCompositionStart={() => { composingRef.current = true; }}
          onCompositionEnd={() => { composingRef.current = false; }}
          onKeyDown={event => {
            const composing = composingRef.current || isCompositionEvent(event.nativeEvent);
            if (composing) return;
            if (event.key === 'Escape') {
              event.preventDefault();
              onClose();
            } else if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              void submit();
            }
          }}
          rows={4}
          placeholder="记点什么…（Enter 捕获，Shift+Enter 换行）"
          className={`w-full resize-none rounded-xl border px-3 py-2 text-sm outline-none ${isDark ? 'bg-gray-900 border-gray-700 text-gray-100 placeholder-gray-600 focus:border-orange-500' : 'bg-white border-gray-200 text-gray-900 placeholder-gray-400 focus:border-orange-400'}`}
        />
        <div className="mt-2 flex items-center gap-2">
          <Link2 size={14} className={isDark ? 'text-gray-500' : 'text-gray-400'} />
          <input
            type="url"
            value={url}
            onChange={event => setUrl(event.target.value)}
            onKeyDown={event => {
              const composing = composingRef.current || isCompositionEvent(event.nativeEvent);
              if (!composing && event.key === 'Enter') {
                event.preventDefault();
                void submit();
              }
            }}
            placeholder="链接（可选）"
            className={`min-w-0 flex-1 rounded-lg border px-2 py-1.5 text-xs outline-none ${isDark ? 'bg-gray-900 border-gray-700 text-gray-200' : 'bg-gray-50 border-gray-200 text-gray-800'}`}
          />
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <input
            ref={photoRef}
            type="file"
            accept="image/*"
            capture="environment"
            className="hidden"
            onChange={event => {
              void addPhoto(event.target.files?.[0]);
              event.target.value = '';
            }}
          />
          <button type="button" onClick={() => photoRef.current?.click()} className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs ${isDark ? 'border-gray-600 text-gray-200 hover:bg-gray-700' : 'border-gray-200 text-gray-700 hover:bg-gray-50'}`}>
            <Camera size={14} /> 拍照
          </button>
          <button type="button" onClick={() => void toggleRecording()} disabled={!canRecord && !recording} className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs disabled:opacity-50 ${recording ? 'border-red-400 text-red-500' : isDark ? 'border-gray-600 text-gray-200 hover:bg-gray-700' : 'border-gray-200 text-gray-700 hover:bg-gray-50'}`}>
            {recording ? <Square size={13} /> : <Mic size={14} />} {recording ? '停止录音' : '语音'}
          </button>
          {attachments.map((attachment, index) => (
            <span key={`${attachment.name}-${index}`} className={`inline-flex max-w-[220px] items-center gap-1 rounded-full px-2 py-1 text-[10px] ${isDark ? 'bg-gray-700 text-gray-200' : 'bg-gray-100 text-gray-600'}`}>
              <span className="truncate">{attachment.name}</span>
              <button type="button" aria-label={`移除 ${attachment.name}`} onClick={() => setAttachments(items => items.filter((_, i) => i !== index))}><X size={11} /></button>
            </span>
          ))}
        </div>
        {error && <p role="alert" className="mt-2 text-xs text-red-500">{error}</p>}
        <div className="mt-3 flex items-center justify-between gap-3">
          <span className={`text-[10px] ${isDark ? 'text-gray-500' : 'text-gray-400'}`}>
            进入收件箱，可稍后整理；断网时安全保存在本机
          </span>
          <button type="button" onClick={() => void submit()} disabled={(!text.trim() && !url.trim() && attachments.length === 0) || saving || recording || processingVoice || processingPhoto} className="shrink-0 rounded-lg bg-orange-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-orange-700 disabled:opacity-50">
            {saving ? '保存中…' : processingVoice || processingPhoto ? '处理附件…' : '捕获'}
          </button>
        </div>
      </div>
    </div>
  );
};

/** 挂在应用壳，确保任意页面与 /?capture=1 都能使用同一个捕获入口。 */
export const GlobalQuickCapture: React.FC = () => {
  const { theme } = useApp();
  const { user } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const params = new URLSearchParams(location.search);
  const requested = params.get('capture') === '1';
  const [open, setOpen] = useState(requested);
  const initialText = params.get('text') ?? '';
  const initialUrl = params.get('url') ?? '';

  useEffect(() => {
    if (requested) setOpen(true);
  }, [requested]);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (!isCaptureShortcut(event)) return;
      // 捕获阶段拦截，覆盖编辑器的旧 ⌘⇧K 命令面板，避免两个面板同时弹出。
      event.preventDefault();
      event.stopImmediatePropagation();
      setOpen(value => !value);
    };
    const openCapture = () => setOpen(true);
    document.addEventListener('keydown', handler, true);
    window.addEventListener(OPEN_CAPTURE_EVENT, openCapture);
    return () => {
      document.removeEventListener('keydown', handler, true);
      window.removeEventListener(OPEN_CAPTURE_EVENT, openCapture);
    };
  }, []);

  useEffect(() => {
    if (!user) return;
    return startCaptureOutboxSync(user.id);
  }, [user?.id]);

  useEffect(() => {
    const failed = (event: Event) => {
      const message = (event as CustomEvent<string>).detail;
      if (message) toast.error(message, { id: 'capture-outbox-sync' });
    };
    window.addEventListener('aidrivenote:capture-sync-error', failed);
    return () => window.removeEventListener('aidrivenote:capture-sync-error', failed);
  }, []);

  const close = () => {
    setOpen(false);
    if (requested) {
      params.delete('capture');
      params.delete('text');
      params.delete('url');
      const query = params.toString();
      navigate(`${location.pathname}${query ? `?${query}` : ''}${location.hash}`, { replace: true });
    }
  };

  return (
    <QuickCaptureDialog
      open={open}
      isDark={theme === 'dark'}
      onClose={close}
      initialText={initialText}
      initialUrl={initialUrl}
      onSave={async input => {
        if (!user) throw new Error('请先登录后再捕获');
        const result = await submitCapture(input, user.id);
        if ('opId' in result) toast.success('已离线保存，联网后将按顺序自动同步');
        else toast.success('已捕获到收件箱');
      }}
    />
  );
};
