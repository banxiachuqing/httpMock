import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import os from 'node:os';
import { ConfigStore } from '../../src/config-store.js';
import { buildApp } from '../helpers/test-server.js';
import { tempDir } from '../helpers/temp-dir.js';

let dir, store, ctx;

beforeEach(async () => {
  dir = tempDir('mock-lan-api-');
  store = new ConfigStore({ storagePath: dir.path });
  await store.load();
  ctx = buildApp({
    storagePath: dir.path,
    configStore: store,
    logBuffer: { push: () => {}, subscribe: () => () => {} },
    mockEngine: { running: false, start: async () => ({}), stop: async () => {}, getStatus: () => ({}), servers: new Map() },
  });
});

afterEach(() => dir.cleanup());

describe('GET /api/lan-addresses', () => {
  it('返回非回环 IPv4 地址与网卡名（mock 网卡保证离线机器上同样有断言对象）', async () => {
    vi.spyOn(os, 'networkInterfaces').mockReturnValue({
      lo0: [{ family: 'IPv4', address: '127.0.0.1', internal: true }],
      en0: [
        { family: 'IPv4', address: '10.100.2.31', internal: false },
        { family: 'IPv4', address: '169.254.9.9', internal: false },
      ],
    });
    const r = await ctx.request.get('/api/lan-addresses');
    expect(r.status).toBe(200);
    expect(Object.keys(r.body)).toEqual(['addresses']);
    // 链路本地地址已被过滤，只留下可用的私网地址
    expect(r.body.addresses).toEqual([{ name: 'en0', address: '10.100.2.31' }]);
  });
});
