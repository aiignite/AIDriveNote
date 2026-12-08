/** 灰字补全降级文案：两套编辑器共用，避免措辞漂移。 */
export function ghostDegradedHint(degraded: string | null | undefined): string | null {
  if (!degraded) return null;
  const reason = degraded === 'model_unavailable' ? '模型不可用' : '上游返回错误';
  return `灰字补全暂不可用（${reason}）`;
}
