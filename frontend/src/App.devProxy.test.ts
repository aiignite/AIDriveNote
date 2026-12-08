import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * 协作笔记依赖 /api 代理转发 WebSocket 升级；缺 ws:true 时浏览器会静默
 * 握手失败，功能看起来"已开启"但永远不同步。
 */
describe('vite dev proxy', () => {
  it('forwards WebSocket upgrades for /api collaboration routes', () => {
    const config = readFileSync(new URL('../vite.config.ts', import.meta.url), 'utf-8');
    const apiProxy = config.slice(config.indexOf("'/api'"), config.indexOf("'/api'") + 400);
    expect(apiProxy).toContain('ws: true');
    expect(config).toContain("target: 'http://localhost:3275'");
  });
});
