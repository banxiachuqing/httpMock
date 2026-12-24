import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import { ConfigStore } from '../../src/config-store.js';
import { MockEngine } from '../../src/mock-engine.js';
import { LogBuffer } from '../../src/log-buffer.js';
import { buildApp } from '../helpers/test-server.js';
import { tempDir } from '../helpers/temp-dir.js';

let dir, store, ctx;

beforeEach(async () => {
  dir = tempDir('mock-cfg-api-');
  store = new ConfigStore({ storagePath: dir.path });
  await store.load();
  ctx = buildApp({
    storagePath: dir.path,
    configStore: store,
    logBuffer: { push: () => {}, subscribe: () => () => {} },
    mockEngine: { start: async () => ({ running: [], failed: [] }), stop: async () => {}, getStatus: () => ({}), servers: new Map() },
  });
});

afterEach(() => dir.cleanup());

describe('GET /api/config', () => {
  it('returns the current config', async () => {
    const r = await ctx.request.get('/api/config');
    expect(r.status).toBe(200);
    expect(r.body.version).toBe(3);
    expect(r.body.ports).toEqual([]);
    expect(r.body.settings.uiPort).toBe(5050);
  });
});

describe('PATCH /api/config', () => {
  it('updates uiPort in memory', async () => {
    const r = await ctx.request.patch('/api/config').send({ settings: { uiPort: 6060 } });
    expect(r.status).toBe(200);
    expect(r.body.settings.uiPort).toBe(6060);
  });

  it('rejects invalid storagePath', async () => {
    const r = await ctx.request.patch('/api/config').send({ settings: { storagePath: 'relative' } });
    expect(r.status).toBe(400);
    expect(r.body.code).toBe('INVALID_PATH');
  });

  it('rejects invalid uiPort', async () => {
    for (const bad of ['abc', 100000, 0, -1]) {
      const r = await ctx.request.patch('/api/config').send({ settings: { uiPort: bad } });
      expect(r.status, `value ${JSON.stringify(bad)}`).toBe(400);
      expect(r.body.code, `value ${JSON.stringify(bad)}`).toBe('INVALID_VALUE');
    }
  });

  it('同路径 storagePath 保存只更新设置（前端每次保存都带 storagePath 字段）', async () => {
    // 目录里已有 data.json（用户已在使用），同路径保存不应触发迁移保护
    const r = await ctx.request.patch('/api/config').send({ settings: { storagePath: dir.path, theme: 'light' } });
    expect(r.status).toBe(200);
    expect(r.body.settings.theme).toBe('light');
    expect(r.body.settings.storagePath).toBe(dir.path);
  });

  it('迁移到已有 data.json 的目录 → 409 DATA_EXISTS 不覆盖', async () => {
    const other = tempDir('mock-config-target-');
    try {
      await fs.writeFile(path.join(other.path, 'data.json'), '{"existing": true}');
      const r = await ctx.request.patch('/api/config').send({ settings: { storagePath: other.path } });
      expect(r.status).toBe(409);
      expect(r.body.code).toBe('DATA_EXISTS');
      // 既有配置与旧文件保持完好
      expect((await fs.readFile(path.join(other.path, 'data.json'), 'utf8'))).toContain('existing');
      expect(store.storagePath).toBe(dir.path);
    } finally {
      other.cleanup();
    }
  });
});

describe('PATCH /api/config — maxBodyBytes', () => {
  it('accepts a positive integer and persists it', async () => {
    const r = await ctx.request.patch('/api/config').send({ settings: { maxBodyBytes: 1024 * 1024 } });
    expect(r.status).toBe(200);
    expect(r.body.settings.maxBodyBytes).toBe(1024 * 1024);
    expect(store.config.settings.maxBodyBytes).toBe(1024 * 1024);
  });

  it('rejects zero, negative, and non-integer values with 400 INVALID_VALUE', async () => {
    for (const bad of [0, -1, 1.5, NaN, 'lots', null, [], {}]) {
      const r = await ctx.request.patch('/api/config').send({ settings: { maxBodyBytes: bad } });
      expect(r.status, `value ${JSON.stringify(bad)}`).toBe(400);
      expect(r.body.code, `value ${JSON.stringify(bad)}`).toBe('INVALID_VALUE');
    }
  });

  it('omitting maxBodyBytes leaves existing value intact', async () => {
    store.config.settings.maxBodyBytes = 7777;
    const r = await ctx.request.patch('/api/config').send({ settings: { uiPort: 6060 } });
    expect(r.status).toBe(200);
    expect(r.body.settings.maxBodyBytes).toBe(7777);
    expect(r.body.settings.uiPort).toBe(6060);
  });
});

describe('PATCH /api/config — theme', () => {
  it('PATCH /api/config 接受合法 theme 并持久化', async () => {
    const res = await ctx.request.patch('/api/config').send({ settings: { theme: 'light' } });
    expect(res.status).toBe(200);
    const cfg = await ctx.request.get('/api/config');
    expect(cfg.body.settings.theme).toBe('light');
  });

  it('PATCH /api/config 拒绝非法 theme 值', async () => {
    const res = await ctx.request.patch('/api/config').send({ settings: { theme: 'neon' } });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_VALUE');
  });

  it('新配置默认 theme 为 system', async () => {
    const cfg = await ctx.request.get('/api/config');
    expect(cfg.body.settings.theme).toBe('system');
  });
});

describe('GET /api/config — services wsdl strip', () => {
  it('返回的 service 不含 wsdl 原文，替换为 hasWsdl 标志', async () => {
    await ctx.request.post('/api/services').send({ port: 8083, path: '/ws/U', wsdl: '<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" targetNamespace="urn:u"><wsdl:portType name="P"/></wsdl:definitions>' });
    const cfg = (await ctx.request.get('/api/config')).body;
    const svc = cfg.services.find((s) => s.path === '/ws/U');
    expect(svc.wsdl).toBeUndefined();
    expect(svc.hasWsdl).toBe(true);
    // 存储层仍是完整 wsdl
    expect(store.config.services.find((s) => s.path === '/ws/U').wsdl).toContain('targetNamespace="urn:u"');
  });
});

describe('PATCH /api/config — allowLan', () => {
  it('接受布尔值并持久化（重新加载后仍为 true）', async () => {
    const r = await ctx.request.patch('/api/config').send({ settings: { allowLan: true } });
    expect(r.status).toBe(200);
    expect(r.body.settings.allowLan).toBe(true);
    expect(store.config.settings.allowLan).toBe(true);
    const reloaded = new ConfigStore({ storagePath: dir.path });
    await reloaded.load();
    expect(reloaded.config.settings.allowLan).toBe(true);
  });

  it('拒绝非布尔值 400 INVALID_VALUE', async () => {
    for (const bad of ['yes', 1, null, [], {}]) {
      const r = await ctx.request.patch('/api/config').send({ settings: { allowLan: bad } });
      expect(r.status, `value ${JSON.stringify(bad)}`).toBe(400);
      expect(r.body.code, `value ${JSON.stringify(bad)}`).toBe('INVALID_VALUE');
    }
  });

  it('新配置不含 allowLan（缺省即关闭），不改 schema 版本', async () => {
    const cfg = await ctx.request.get('/api/config');
    expect(cfg.body.settings.allowLan).toBeUndefined();
    expect(cfg.body.version).toBe(3);
  });

  it('未传 allowLan 的保存保持原值', async () => {
    await ctx.request.patch('/api/config').send({ settings: { allowLan: true } });
    const r = await ctx.request.patch('/api/config').send({ settings: { theme: 'light' } });
    expect(r.body.settings.allowLan).toBe(true);
    expect(r.body.settings.theme).toBe('light');
  });
});

describe('PATCH /api/config — allowLan 联动引擎', () => {
  const PORT = 19170;
  let rtDir, rtStore, rtEngine, rtCtx;

  beforeEach(async () => {
    rtDir = tempDir('mock-lan-rt-');
    rtStore = new ConfigStore({ storagePath: rtDir.path });
    await rtStore.load();
    rtEngine = new MockEngine({ logBuffer: new LogBuffer(10), configStore: rtStore });
    rtCtx = buildApp({
      storagePath: rtDir.path,
      configStore: rtStore,
      logBuffer: { push: () => {}, subscribe: () => () => {} },
      mockEngine: rtEngine,
    });
    await rtCtx.request.post('/api/endpoints').send({ port: PORT, method: 'GET', path: '/a', statusCode: 200, response: { ok: 1 } });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rtEngine.stop();
    rtDir.cleanup();
  });

  const boundAddress = () => rtEngine.servers.get(PORT).server.address().address;

  it('引擎运行中打开开关 → 立即重监听到 0.0.0.0', async () => {
    await rtCtx.request.post('/api/runtime/start');
    expect(boundAddress()).toBe('127.0.0.1');
    const r = await rtCtx.request.patch('/api/config').send({ settings: { allowLan: true } });
    expect(r.status).toBe(200);
    expect(boundAddress()).toBe('0.0.0.0');
    expect(rtEngine.running).toBe(true);
  });

  it('引擎运行中关闭开关 → 回到 127.0.0.1', async () => {
    await rtCtx.request.patch('/api/config').send({ settings: { allowLan: true } });
    await rtCtx.request.post('/api/runtime/start');
    expect(boundAddress()).toBe('0.0.0.0');
    await rtCtx.request.patch('/api/config').send({ settings: { allowLan: false } });
    expect(boundAddress()).toBe('127.0.0.1');
  });

  it('开关值未变的保存不触发重监听（不掐断 SFTP/TCP 连接）', async () => {
    await rtCtx.request.patch('/api/config').send({ settings: { allowLan: true } });
    await rtCtx.request.post('/api/runtime/start');
    const spy = vi.spyOn(rtEngine, 'start');
    // 设置面板每次保存都会带上全部字段
    await rtCtx.request.patch('/api/config').send({ settings: { allowLan: true, theme: 'light', maxBodyBytes: 1024 } });
    expect(spy).not.toHaveBeenCalled();
    await rtCtx.request.patch('/api/config').send({ settings: { allowLan: false } });
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('缺省（从未设置）→ 首次保存 allowLan:false 不触发重监听', async () => {
    await rtCtx.request.post('/api/runtime/start');
    const spy = vi.spyOn(rtEngine, 'start');
    const r = await rtCtx.request.patch('/api/config').send({ settings: { allowLan: false } });
    expect(r.status).toBe(200);
    expect(spy).not.toHaveBeenCalled();
    expect(boundAddress()).toBe('127.0.0.1');
  });

  it('关→关 的保存同样不触发重监听', async () => {
    await rtCtx.request.patch('/api/config').send({ settings: { allowLan: false } });
    await rtCtx.request.post('/api/runtime/start');
    const spy = vi.spyOn(rtEngine, 'start');
    const r = await rtCtx.request.patch('/api/config').send({ settings: { allowLan: false, theme: 'dark' } });
    expect(r.status).toBe(200);
    expect(spy).not.toHaveBeenCalled();
    expect(boundAddress()).toBe('127.0.0.1');
  });

  it('引擎未运行时切换：不启动引擎，下次启动按新地址监听', async () => {
    const r = await rtCtx.request.patch('/api/config').send({ settings: { allowLan: true } });
    expect(r.status).toBe(200);
    expect(rtEngine.running).toBe(false);
    await rtCtx.request.post('/api/runtime/start');
    expect(boundAddress()).toBe('0.0.0.0');
  });

  it('迁移存储目录的同时切换开关，同样联动重监听', async () => {
    await rtCtx.request.post('/api/runtime/start');
    const target = tempDir('mock-lan-target-');
    try {
      const r = await rtCtx.request.patch('/api/config').send({ settings: { storagePath: target.path, allowLan: true } });
      expect(r.status).toBe(200);
      expect(boundAddress()).toBe('0.0.0.0');
    } finally {
      target.cleanup();
    }
  });

  it('重绑到 0.0.0.0 失败（端口被占）时：开关值照常保存，端口标记失败，其他端口不受影响', async () => {
    const blockedPort = 19171;
    // 占住 0.0.0.0 上的该端口：开关打开后的 0.0.0.0 绑定在各平台都会失败
    // （回环绑定在 macOS 上可与它并存，不影响本用例）
    const blocker = http.createServer();
    await new Promise((resolve) => blocker.listen(blockedPort, '0.0.0.0', resolve));
    try {
      await rtCtx.request.post('/api/endpoints').send({ port: blockedPort, method: 'GET', path: '/b', statusCode: 200, response: { ok: 1 } });
      await rtCtx.request.post('/api/runtime/start');
      const r = await rtCtx.request.patch('/api/config').send({ settings: { allowLan: true } });
      expect(r.status).toBe(200);
      expect(r.body.settings.allowLan).toBe(true);
      expect(rtStore.config.settings.allowLan).toBe(true);
      expect(rtEngine.getStatus()[blockedPort]).toEqual({ state: 'failed', reason: 'EADDRINUSE' });
      expect(boundAddress()).toBe('0.0.0.0');
    } finally {
      await new Promise((res) => blocker.close(res));
    }
  });
});

describe('PATCH /api/config — 存储目录迁移随迁 HTTPS 证书', () => {
  const NAMES = ['auto-cert.pem', 'auto-key.pem', 'custom-cert.pem', 'custom-key.pem'];
  const seedTls = async (root) => {
    await fs.mkdir(path.join(root, 'tls'), { recursive: true });
    for (const name of NAMES) await fs.writeFile(path.join(root, 'tls', name), `content of ${name}`);
  };

  it('迁移时 tls/ 整目录随迁，旧目录的 tls/ 被删除', async () => {
    const target = tempDir('mock-config-target-');
    try {
      await seedTls(dir.path);
      const r = await ctx.request.patch('/api/config').send({ settings: { storagePath: target.path } });
      expect(r.status).toBe(200);
      for (const name of NAMES) {
        expect(await fs.readFile(path.join(target.path, 'tls', name), 'utf8')).toBe(`content of ${name}`);
      }
      await expect(fs.access(path.join(dir.path, 'tls'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      target.cleanup();
    }
  });

  it('旧目录没有 tls/ → 迁移照常成功，新目录不产生 tls/', async () => {
    const target = tempDir('mock-config-target-');
    try {
      const r = await ctx.request.patch('/api/config').send({ settings: { storagePath: target.path } });
      expect(r.status).toBe(200);
      await expect(fs.access(path.join(target.path, 'tls'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      target.cleanup();
    }
  });

  it('新目录 tls/ 已有同名文件 → 409 DATA_EXISTS；先检查后拷贝，新目录不留 data.json，storagePath 不变', async () => {
    const target = tempDir('mock-config-target-');
    try {
      await seedTls(dir.path);
      await fs.mkdir(path.join(target.path, 'tls'));
      await fs.writeFile(path.join(target.path, 'tls', 'custom-key.pem'), 'mine');
      const r = await ctx.request.patch('/api/config').send({ settings: { storagePath: target.path } });
      expect(r.status).toBe(409);
      expect(r.body.code).toBe('DATA_EXISTS');
      expect(store.storagePath).toBe(dir.path);
      await expect(fs.access(path.join(target.path, 'data.json'))).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await fs.readFile(path.join(target.path, 'tls', 'custom-key.pem'), 'utf8')).toBe('mine');
    } finally {
      target.cleanup();
    }
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('证书拷贝中途失败 → 清理新目录里本次写入的文件，storagePath 不变，迁移可重试', async () => {
    const target = tempDir('mock-config-target-');
    const unreadable = path.join(dir.path, 'tls', 'custom-key.pem');
    try {
      await seedTls(dir.path);
      await fs.chmod(unreadable, 0o000); // 读不出来的源文件让拷贝在最后一个文件上失败
      const r = await ctx.request.patch('/api/config').send({ settings: { storagePath: target.path } });
      expect(r.status).toBe(500);
      expect(store.storagePath).toBe(dir.path);
      expect(await fs.readdir(path.join(target.path, 'tls'))).toEqual([]);
      await expect(fs.access(path.join(target.path, 'data.json'))).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await fs.readFile(path.join(dir.path, 'tls', 'auto-cert.pem'), 'utf8')).toBe('content of auto-cert.pem');
    } finally {
      await fs.chmod(unreadable, 0o600).catch(() => {});
      target.cleanup();
    }
  });
});
