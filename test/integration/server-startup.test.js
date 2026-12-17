import { describe, it, expect, vi, afterEach } from 'vitest';
import { startServer } from '../../server.js';
import { ConfigStore } from '../../src/config-store.js';
import { tempDir } from '../helpers/temp-dir.js';
import http from 'node:http';
import os from 'node:os';

let handle, dir;

afterEach(async () => {
  if (handle) await handle.close();
  if (dir) dir.cleanup();
});

const LAN_IFACES = { en0: [{ family: 'IPv4', address: '10.100.2.31', internal: false }] };
const mockInterfaces = (ifaces) => vi.spyOn(os, 'networkInterfaces').mockReturnValue(ifaces);

// 启动一次 server 并收集期间的 console.log 行（启动提示）
async function startupLines(storagePath, host) {
  const lines = [];
  const logSpy = vi.spyOn(console, 'log').mockImplementation((m) => lines.push(String(m)));
  try {
    handle = await startServer({ storagePath, uiPort: 0, host, openBrowser: false });
  } finally {
    logSpy.mockRestore();
  }
  return lines;
}

async function seedAllowLan(storagePath) {
  const store = new ConfigStore({ storagePath });
  await store.load();
  await store.update((cfg) => {
    cfg.settings.allowLan = true;
    return cfg;
  });
}

function get(port, path) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method: 'GET' }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, body, headers: res.headers }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('startServer', () => {
  it('boots and serves /api/health', async () => {
    dir = tempDir('mock-srv-');
    handle = await startServer({ storagePath: dir.path, uiPort: 0, openBrowser: false });
    const port = handle.port;

    const health = await get(port, '/api/health');
    expect(health.status).toBe(200);
    expect(JSON.parse(health.body).ok).toBe(true);
  });

  it('falls back to next port when desired port is occupied', async () => {
    const blocker = http.createServer();
    await new Promise((resolve) => blocker.listen(18100, '127.0.0.1', resolve));
    try {
      dir = tempDir('mock-srv-');
      handle = await startServer({ storagePath: dir.path, uiPort: 18100, openBrowser: false });
      expect(handle.port).toBeGreaterThan(18100);
    } finally {
      await new Promise((r) => blocker.close(r));
    }
  });
});

describe('startServer 启动提示 — 局域网访问', () => {
  afterEach(() => vi.restoreAllMocks());

  it('mock 端口监听所有网卡时，列出其他设备可用的局域网地址，且不再提示「无法访问」', async () => {
    dir = tempDir('mock-srv-');
    await seedAllowLan(dir.path);
    mockInterfaces(LAN_IFACES);
    const lines = await startupLines(dir.path);
    expect(lines).toContainEqual(expect.stringContaining('mock ports listen on all interfaces'));
    expect(lines).toContainEqual(expect.stringContaining('http://10.100.2.31:<mock port>  (en0)'));
    // 开关已生效时，紧接着再提示「去打开开关」是自相矛盾的
    expect(lines.some((l) => l.includes('cannot reach 127.0.0.1'))).toBe(false);
    expect(lines.some((l) => l.includes('turn on "允许局域网访问" in Settings'))).toBe(false);
  });

  it('启动地址为 :: （同样监听所有网卡）时也列出局域网地址', async () => {
    dir = tempDir('mock-srv-');
    mockInterfaces(LAN_IFACES);
    const lines = await startupLines(dir.path, '::');
    expect(lines).toContainEqual(expect.stringContaining('mock ports listen on all interfaces'));
    expect(lines).toContainEqual(expect.stringContaining('http://10.100.2.31:<mock port>  (en0)'));
  });

  it('仅本机监听时，提示去设置里打开开关', async () => {
    dir = tempDir('mock-srv-');
    mockInterfaces(LAN_IFACES);
    const lines = await startupLines(dir.path);
    expect(lines).toContainEqual(expect.stringContaining('turn on "允许局域网访问" in Settings'));
    expect(lines.some((l) => l.includes('mock ports listen on all interfaces'))).toBe(false);
  });

  it('没有局域网地址时不打印「所有网卡」标题', async () => {
    dir = tempDir('mock-srv-');
    await seedAllowLan(dir.path);
    mockInterfaces({});
    const lines = await startupLines(dir.path);
    expect(lines.some((l) => l.includes('mock ports listen on all interfaces'))).toBe(false);
  });
});
