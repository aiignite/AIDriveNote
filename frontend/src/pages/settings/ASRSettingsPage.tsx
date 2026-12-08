/**
 * ASRSettingsPage — 语音转写（ASR）服务设置
 *
 * 支持本机、远程网关和复用已配置模型凭据的云端 ASR。
 * 云端配置只保存 credentialModelId，不复制或展示 API Key。
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Loader2, Check, Radio, ShieldAlert } from 'lucide-react';
import toast from 'react-hot-toast';
import {
  noteAsrApi,
  type AsrMode,
  type AsrProtocol,
  type AsrSettings,
  type AsrSettingsUpdate,
} from '../../services/note/asrSettings';
import { aiApi, type AIModel } from '../../services/ai/ai';

/** 表单兜底默认值（GET 失败时使用） */
const DEFAULT_SETTINGS: AsrSettings = {
  mode: 'local',
  remoteUrl: null,
  remoteApiKey: null,
  remoteTimeoutSeconds: 3600,
  fallbackToLocal: false,
  model: 'medium',
  language: 'zh',
  device: 'cpu',
  computeType: 'int8',
  credentialModelId: null,
  asrProtocol: 'openai',
  asrModel: 'whisper-1',
  asrEndpoint: 'https://api.openai.com/v1/audio/transcriptions',
  chunkSeconds: 120,
  autoTranscribe: false,
};

/** 云端供应商预设 */
const PROTOCOL_PRESETS: Record<AsrProtocol, {
  label: string;
  endpoint: string;
  model: string;
  chunkSeconds: number;
}> = {
  openai: {
    label: 'OpenAI 兼容',
    endpoint: 'https://api.openai.com/v1/audio/transcriptions',
    model: 'whisper-1',
    chunkSeconds: 120,
  },
  glm: {
    label: '智谱 GLM',
    endpoint: 'https://open.bigmodel.cn/api/paas/v4/audio/transcriptions',
    model: 'glm-asr-2512',
    chunkSeconds: 30,
  },
  minimax: {
    label: 'MiniMax',
    endpoint: 'https://api.minimax.cn/v1/speech_to_text',
    model: 'asr-1.0',
    chunkSeconds: 500,
  },
};

/** 运行模式展示名称 */
const MODE_LABELS: Record<AsrMode, string> = {
  local: '本机模式',
  remote: '远程模式',
  configured: '云端 ASR（复用模型凭据）',
};

/**
 * 从 unknown 错误对象中提取可读消息。
 * @param err 异常
 * @param fallback 兜底文案
 * @returns 可读消息
 */
function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  return fallback;
}

/**
 * 语音转写设置页组件。
 * @returns 设置表单
 */
const ASRSettingsPage: React.FC = () => {
  /** 已保存的生效设置 */
  const [savedSettings, setSavedSettings] = useState<AsrSettings | null>(null);
  /** 表单草稿 */
  const [draft, setDraft] = useState<AsrSettingsUpdate>({});
  /** 加载中 */
  const [loading, setLoading] = useState(false);
  /** 保存中 */
  const [saving, setSaving] = useState(false);
  /** 测试中 */
  const [testing, setTesting] = useState(false);
  /** 保存成功提示 */
  const [saveSuccess, setSaveSuccess] = useState(false);
  /** 可复用凭据的模型列表 */
  const [credentialModels, setCredentialModels] = useState<AIModel[]>([]);
  /** 模型列表加载中 */
  const [modelsLoading, setModelsLoading] = useState(false);
  /** 模型列表错误 */
  const [modelsError, setModelsError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    noteAsrApi
      .getAsrSettings()
      .then((data) => {
        if (cancelled) return;
        setSavedSettings(data);
        // API Key 读取时为掩码，清空避免误提交掩码值；自动转写默认关闭。
        setDraft({ ...data, remoteApiKey: '', autoTranscribe: data.autoTranscribe ?? false });
      })
      .catch((err: Error) => {
        if (cancelled) return;
        toast.error(err.message || '加载语音转写设置失败');
        setSavedSettings(DEFAULT_SETTINGS);
        setDraft({ ...DEFAULT_SETTINGS, remoteApiKey: '' });
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, []);

  /** 拉取可选凭据模型；响应只用于展示名称与 id */
  const loadCredentialModels = useCallback(async () => {
    setModelsLoading(true);
    setModelsError(null);
    try {
      setCredentialModels(await aiApi.listModels());
    } catch (err) {
      setCredentialModels([]);
      setModelsError(getErrorMessage(err, '加载模型凭据失败'));
    } finally {
      setModelsLoading(false);
    }
  }, []);

  const currentMode: AsrMode = draft.mode ?? DEFAULT_SETTINGS.mode;
  const currentProtocol: AsrProtocol = draft.asrProtocol ?? DEFAULT_SETTINGS.asrProtocol;

  // 仅进入云端模式时拉取模型列表，避免影响本机 / 远程设置加载。
  useEffect(() => {
    if (currentMode === 'configured') void loadCredentialModels();
  }, [currentMode, loadCredentialModels]);

  /** 当前生效状态文案 */
  const effectiveStatus = useMemo(() => {
    const settings = savedSettings ?? DEFAULT_SETTINGS;
    if (settings.mode === 'remote') {
      const url = settings.remoteUrl || '未配置';
      const fallback = settings.fallbackToLocal ? '，失败降级本机' : '';
      return `当前生效：远程模式 ${url}${fallback}`;
    }
    if (settings.mode === 'configured') {
      const credential = settings.credentialModelId ? '已选择凭据模型' : '未选择凭据模型';
      return `当前生效：云端 ASR（${PROTOCOL_PRESETS[settings.asrProtocol]?.label ?? settings.asrProtocol}，${credential}）`;
    }
    return `当前生效：本机模式（model=${settings.model}, device=${settings.device}, computeType=${settings.computeType}）`;
  }, [savedSettings]);

  const inputCls = 'w-full px-3 py-2 text-sm rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-white outline-none focus:ring-2 focus:ring-orange-100 focus:border-orange-500';

  /**
   * 更新单个表单字段。
   * @param key 字段名
   * @param value 字段值
   * @returns void
   */
  const updateField = <K extends keyof AsrSettingsUpdate>(key: K, value: AsrSettingsUpdate[K]) => {
    setSaveSuccess(false);
    setDraft(prev => ({ ...prev, [key]: value }));
  };

  /** 选择供应商时填入默认 endpoint / model / chunkSeconds */
  const handleProtocolChange = (protocol: AsrProtocol) => {
    const preset = PROTOCOL_PRESETS[protocol];
    setSaveSuccess(false);
    setDraft(prev => ({
      ...prev,
      asrProtocol: protocol,
      asrEndpoint: preset.endpoint,
      asrModel: preset.model,
      chunkSeconds: preset.chunkSeconds,
    }));
  };

  /** 构造保存载荷，避免把掩码或空 Key 覆盖到服务端 */
  const buildPayload = (): AsrSettingsUpdate => {
    const payload: AsrSettingsUpdate = { ...draft };
    if (!payload.remoteApiKey || payload.remoteApiKey === '********') delete payload.remoteApiKey;
    return payload;
  };

  /** 校验云端 ASR 表单 */
  const validateConfigured = (): boolean => {
    if (!draft.credentialModelId) {
      toast.error('请选择用于 ASR 的已配置模型凭据');
      return false;
    }
    if (!draft.asrEndpoint?.trim() || !draft.asrModel?.trim()) {
      toast.error('请填写 ASR Endpoint 和模型名称');
      return false;
    }
    const chunkSeconds = draft.chunkSeconds ?? DEFAULT_SETTINGS.chunkSeconds;
    if (!Number.isInteger(chunkSeconds) || chunkSeconds < 5 || chunkSeconds > 600) {
      toast.error('分片时长必须是 5–600 之间的整数秒');
      return false;
    }
    return true;
  };

  /** 保存设置 */
  const handleSave = async () => {
    if (currentMode === 'configured' && !validateConfigured()) return;
    setSaving(true);
    setSaveSuccess(false);
    try {
      const data = await noteAsrApi.updateAsrSettings(buildPayload());
      setSavedSettings(data);
      setDraft({ ...data, remoteApiKey: '', autoTranscribe: data.autoTranscribe ?? false });
      setSaveSuccess(true);
      toast.success('语音转写设置已保存');
      setTimeout(() => setSaveSuccess(false), 2000);
    } catch (err) {
      toast.error(getErrorMessage(err, '保存失败'));
    } finally {
      setSaving(false);
    }
  };

  /** 当前云端表单是否尚未保存（测试接口使用服务端已保存配置） */
  const configuredDirty = useMemo(() => {
    if (!savedSettings || currentMode !== 'configured') return false;
    return savedSettings.mode !== 'configured'
      || savedSettings.credentialModelId !== draft.credentialModelId
      || savedSettings.asrProtocol !== currentProtocol
      || savedSettings.asrEndpoint !== draft.asrEndpoint
      || savedSettings.asrModel !== draft.asrModel
      || savedSettings.chunkSeconds !== draft.chunkSeconds;
  }, [savedSettings, currentMode, currentProtocol, draft]);

  /** 测试当前模式对应的已保存服务 */
  const handleTest = async () => {
    if (currentMode === 'configured') {
      if (!validateConfigured()) return;
      if (configuredDirty) {
        toast.error('请先保存当前云端 ASR 配置，再执行测试');
        return;
      }
    }
    setTesting(true);
    try {
      const result = currentMode === 'configured'
        ? await noteAsrApi.testConfigured()
        : await noteAsrApi.testRemote();
      const suffix = typeof result.latencyMs === 'number' ? `（${result.latencyMs}ms）` : '';
      const fallback = currentMode === 'configured' ? '云端 ASR 服务' : '远程 ASR 服务';
      if (result.ok) toast.success(`${result.message || `${fallback}可用`}${suffix}`);
      else toast.error(`${result.message || `${fallback}不可用`}${suffix}`);
    } catch (err) {
      toast.error(getErrorMessage(err, currentMode === 'configured' ? '测试云端连接失败' : '测试远程连接失败'));
    } finally {
      setTesting(false);
    }
  };

  return (
    <form
      autoComplete="off"
      onSubmit={(e) => e.preventDefault()}
      className="h-full min-h-0 overflow-y-auto p-6 space-y-6 max-w-3xl"
    >
      <h1 className="text-lg font-bold text-gray-900 dark:text-white border-b border-gray-100 dark:border-gray-700 pb-4">
        语音转写设置
      </h1>

      {/* 生效状态 */}
      <div className="flex items-start gap-2 text-sm text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-900/20 border border-blue-100 dark:border-blue-800 rounded-lg p-3">
        <Radio size={18} className="mt-0.5 shrink-0" />
        <span>{effectiveStatus}</span>
      </div>

      {/* 运行模式 */}
      <div className="space-y-3">
        <label className="text-sm font-medium text-gray-700 dark:text-gray-300 block">运行模式</label>
        <div className="flex flex-wrap gap-x-6 gap-y-3">
          {(['local', 'remote', 'configured'] as AsrMode[]).map(mode => (
            <label key={mode} className="flex items-center gap-2 cursor-pointer">
              <input
                type="radio"
                name="asr-mode"
                value={mode}
                checked={currentMode === mode}
                onChange={() => updateField('mode', mode)}
                disabled={loading}
                className="text-orange-600 focus:ring-orange-500"
              />
              <span className="text-sm text-gray-700 dark:text-gray-300">{MODE_LABELS[mode]}</span>
            </label>
          ))}
        </div>
      </div>

      {/* 本机模式字段 */}
      {currentMode === 'local' && (
        <div className="grid grid-cols-2 gap-4">
          <div className="space-y-1.5 col-span-2 sm:col-span-1">
            <label className="text-sm font-medium text-gray-700 dark:text-gray-300">模型</label>
            <input
              type="text"
              value={draft.model ?? DEFAULT_SETTINGS.model}
              onChange={e => updateField('model', e.target.value)}
              placeholder="例如：medium"
              disabled={loading}
              className={inputCls}
            />
          </div>
          <div className="space-y-1.5 col-span-2 sm:col-span-1">
            <label className="text-sm font-medium text-gray-700 dark:text-gray-300">语言</label>
            <input
              type="text"
              value={draft.language ?? DEFAULT_SETTINGS.language}
              onChange={e => updateField('language', e.target.value)}
              placeholder="例如：zh"
              disabled={loading}
              className={inputCls}
            />
          </div>
          <div className="space-y-1.5 col-span-2 sm:col-span-1">
            <label className="text-sm font-medium text-gray-700 dark:text-gray-300">设备</label>
            <select
              value={draft.device ?? DEFAULT_SETTINGS.device}
              onChange={e => updateField('device', e.target.value)}
              disabled={loading}
              className={inputCls}
            >
              <option value="cpu">cpu</option>
              <option value="cuda">cuda</option>
            </select>
          </div>
          <div className="space-y-1.5 col-span-2 sm:col-span-1">
            <label className="text-sm font-medium text-gray-700 dark:text-gray-300">计算精度</label>
            <select
              value={draft.computeType ?? DEFAULT_SETTINGS.computeType}
              onChange={e => updateField('computeType', e.target.value)}
              disabled={loading}
              className={inputCls}
            >
              <option value="int8">int8</option>
              <option value="float16">float16</option>
              <option value="float32">float32</option>
            </select>
          </div>
        </div>
      )}

      {/* 远程模式字段 */}
      {currentMode === 'remote' && (
        <div className="space-y-4">
          <div className="space-y-1.5">
            <label className="text-sm font-medium text-gray-700 dark:text-gray-300">远程服务地址</label>
            <input
              type="text"
              autoComplete="off"
              value={draft.remoteUrl ?? ''}
              onChange={e => updateField('remoteUrl', e.target.value || null)}
              placeholder="例如：http://10.0.0.10:8000"
              disabled={loading}
              className={inputCls}
            />
          </div>
          <div className="space-y-1.5">
            <label className="text-sm font-medium text-gray-700 dark:text-gray-300">API Key</label>
            <input
              type="text"
              autoComplete="off"
              value={draft.remoteApiKey ?? ''}
              onChange={e => updateField('remoteApiKey', e.target.value)}
              placeholder={savedSettings?.remoteApiKey ? '留空表示不修改现有 Key' : '与远程 ASR 网关的 API Key 保持一致'}
              disabled={loading}
              className={inputCls}
            />
          </div>
          <div className="space-y-1.5">
            <label className="text-sm font-medium text-gray-700 dark:text-gray-300">超时时间（秒）</label>
            <input
              type="number"
              min={1}
              value={draft.remoteTimeoutSeconds ?? DEFAULT_SETTINGS.remoteTimeoutSeconds}
              onChange={e => updateField('remoteTimeoutSeconds', Number(e.target.value))}
              disabled={loading}
              className={inputCls}
            />
          </div>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={draft.fallbackToLocal ?? DEFAULT_SETTINGS.fallbackToLocal}
              onChange={e => updateField('fallbackToLocal', e.target.checked)}
              disabled={loading}
              className="w-4 h-4 text-orange-600 rounded focus:ring-orange-500 border-gray-300"
            />
            <span className="text-sm text-gray-600 dark:text-gray-400">远程服务不可用时降级到本机模式</span>
          </label>
        </div>
      )}

      {/* 云端 ASR：复用模型凭据 */}
      {currentMode === 'configured' && (
        <div className="space-y-4">
          <div className="rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/20 p-3 text-xs leading-relaxed text-amber-800 dark:text-amber-200 space-y-1">
            <p>聊天模型权限不等于 ASR 权限，所选凭据需单独开通对应供应商的语音转写能力。</p>
            <p>转写与连接测试会消耗供应商额度；测试会发送 1 秒静音，请先保存配置后再测试。</p>
          </div>
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-sm font-medium text-gray-700 dark:text-gray-300">凭据模型</label>
              <button
                type="button"
                onClick={() => void loadCredentialModels()}
                disabled={modelsLoading || loading}
                className="text-[11px] text-orange-600 hover:underline disabled:opacity-50"
              >
                刷新列表
              </button>
            </div>
            <select
              value={draft.credentialModelId ?? ''}
              onChange={e => updateField('credentialModelId', e.target.value || null)}
              disabled={loading || modelsLoading}
              className={inputCls}
            >
              <option value="">请选择已配置模型</option>
              {credentialModels.map(model => (
                <option
                  key={model.id}
                  value={model.id}
                  disabled={model.hasApiKey === false && draft.credentialModelId !== model.id}
                >
                  {model.name} · {model.provider} · {model.modelId}{model.hasApiKey === false ? '（未配置凭据）' : ''}
                </option>
              ))}
            </select>
            {modelsLoading && <p className="text-[11px] text-gray-400 flex items-center gap-1"><Loader2 size={11} className="animate-spin" /> 加载模型凭据…</p>}
            {modelsError && <p className="text-[11px] text-rose-600">{modelsError}</p>}
            <p className="text-[11px] text-gray-400">仅保存模型 id，凭据与 API Key 继续由模型配置管理。</p>
          </div>
          <div className="space-y-1.5">
            <label className="text-sm font-medium text-gray-700 dark:text-gray-300">供应商预设</label>
            <select
              value={currentProtocol}
              onChange={e => handleProtocolChange(e.target.value as AsrProtocol)}
              disabled={loading}
              className={inputCls}
            >
              {(Object.keys(PROTOCOL_PRESETS) as AsrProtocol[]).map(protocol => (
                <option key={protocol} value={protocol}>{PROTOCOL_PRESETS[protocol].label}</option>
              ))}
            </select>
          </div>
          <div className="space-y-1.5">
            <label className="text-sm font-medium text-gray-700 dark:text-gray-300">ASR Endpoint</label>
            <input
              type="text"
              autoComplete="off"
              value={draft.asrEndpoint ?? ''}
              onChange={e => updateField('asrEndpoint', e.target.value || null)}
              placeholder={PROTOCOL_PRESETS[currentProtocol].endpoint}
              disabled={loading}
              className={inputCls}
            />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="text-sm font-medium text-gray-700 dark:text-gray-300">ASR 模型</label>
              <input
                type="text"
                value={draft.asrModel ?? ''}
                onChange={e => updateField('asrModel', e.target.value)}
                placeholder={PROTOCOL_PRESETS[currentProtocol].model}
                disabled={loading}
                className={inputCls}
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-sm font-medium text-gray-700 dark:text-gray-300">分片时长（秒）</label>
              <input
                type="number"
                min={5}
                max={600}
                step={1}
                value={draft.chunkSeconds ?? DEFAULT_SETTINGS.chunkSeconds}
                onChange={e => updateField('chunkSeconds', Number(e.target.value))}
                disabled={loading}
                className={inputCls}
              />
              <p className="text-[11px] text-gray-400">允许 5–600 秒</p>
            </div>
          </div>
        </div>
      )}

      {/* 自动转写独立于运行模式，默认关闭 */}
      <label className="flex items-start gap-2 cursor-pointer rounded-lg border border-gray-200 dark:border-gray-700 p-3">
        <input
          type="checkbox"
          checked={draft.autoTranscribe ?? false}
          onChange={e => updateField('autoTranscribe', e.target.checked)}
          disabled={loading}
          className="mt-0.5 w-4 h-4 text-orange-600 rounded focus:ring-orange-500 border-gray-300"
        />
        <span className="space-y-0.5">
          <span className="block text-sm text-gray-700 dark:text-gray-300">上传后自动转文字</span>
          <span className="block text-[11px] text-gray-400">默认关闭；开启后上传成功会自动开始转写，AI 整理仍需手动触发。</span>
        </span>
      </label>

      {/* 操作区 */}
      <div className="sticky bottom-0 -mx-6 px-6 pt-4 pb-2 flex justify-end gap-3 items-center border-t border-gray-100 dark:border-gray-700 bg-slate-50/95 dark:bg-gray-950/95 backdrop-blur">
        {saveSuccess && (
          <span className="text-sm text-green-600 dark:text-green-400 flex items-center gap-1">
            <Check size={16} /> 已保存
          </span>
        )}
        <span className="text-[11px] text-gray-400 flex items-center gap-1 mr-auto">
          <ShieldAlert size={12} /> 连通性测试需管理员权限
        </span>
        <button
          type="button"
          onClick={() => void handleTest()}
          disabled={currentMode === 'local' || loading || testing || saving}
          className="px-4 py-2 text-sm font-medium text-orange-600 dark:text-orange-400 hover:bg-orange-50 dark:hover:bg-orange-900/20 rounded-lg disabled:opacity-50 flex items-center gap-2"
          title={currentMode === 'configured' ? '测试已保存配置，会发送 1 秒静音' : '测试已保存的远程 ASR 服务'}
        >
          {testing && <Loader2 size={14} className="animate-spin" />}
          {currentMode === 'configured' ? '测试云端 ASR' : '测试远程连接'}
        </button>
        <button
          type="button"
          onClick={() => void handleSave()}
          disabled={loading || saving}
          className="px-4 py-2 text-sm font-medium bg-orange-600 text-white rounded-lg hover:bg-orange-700 disabled:opacity-50 flex items-center gap-2"
        >
          {saving && <Loader2 size={14} className="animate-spin" />}
          保存
        </button>
      </div>
    </form>
  );
};

export default ASRSettingsPage;
