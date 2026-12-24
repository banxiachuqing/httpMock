import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { serviceAddress } from '../../public/views/ws-services.js';

beforeEach(() => vi.stubGlobal('location', { protocol: 'http:', hostname: '127.0.0.1' }));
afterEach(() => vi.unstubAllGlobals());

describe('serviceAddress', () => {
  it('端口启用 HTTPS → https://（管理界面是 http 也不例外）', () => {
    const svc = { port: 19197, path: '/ws/UserService' };
    expect(serviceAddress(svc, [{ port: 19197, type: 'ws', tls: true }])).toBe('https://127.0.0.1:19197/ws/UserService');
  });

  it('明文端口、找不到端口实体、tls 为非布尔真值 → 沿用管理界面的协议', () => {
    const svc = { port: 19194, path: '/ws/UserService' };
    expect(serviceAddress(svc, [{ port: 19194, type: 'ws' }])).toBe('http://127.0.0.1:19194/ws/UserService');
    expect(serviceAddress(svc, [])).toBe('http://127.0.0.1:19194/ws/UserService');
    expect(serviceAddress(svc, [{ port: 19194, type: 'ws', tls: 'true' }])).toBe('http://127.0.0.1:19194/ws/UserService');
  });
});
