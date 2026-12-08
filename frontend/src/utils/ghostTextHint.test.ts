import { describe, expect, it } from 'vitest';
import { ghostDegradedHint } from './ghostTextHint';

describe('ghost degraded hint', () => {
  it('renders a specific reason instead of silently hiding', () => {
    expect(ghostDegradedHint('model_unavailable')).toBe('灰字补全暂不可用（模型不可用）');
    expect(ghostDegradedHint('provider_error')).toBe('灰字补全暂不可用（上游返回错误）');
  });

  it('renders nothing when completion succeeded', () => {
    expect(ghostDegradedHint(null)).toBeNull();
    expect(ghostDegradedHint(undefined)).toBeNull();
    expect(ghostDegradedHint('')).toBeNull();
  });
});
