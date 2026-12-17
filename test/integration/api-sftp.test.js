import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ConfigStore } from '../../src/config-store.js';
import { MockEngine } from '../../src/mock-engine.js';
import { buildApp } from '../helpers/test-server.js';
import { tempDir } from '../helpers/temp-dir.js';

let dir, store, ctx;

beforeEach(async () => {
  dir = tempDir('mock-sftp-api-');
  store = new ConfigStore({ storagePath: dir.path });
  await store.load();
  ctx = buildApp({
    storagePath: dir.path,
    configStore: store,
    logBuffer: { push: () => {}, subscribe: () => () => {} },
    mockEngine: { running: false, start: async () => ({}), stop: async () => {}, getStatus: () => ({}), servers: new Map() },
  });
  await ctx.request.post('/api/ports').send({ port: 2222, type: 'sftp' });
});
afterEach(() => dir.cleanup());

describe('SFTP 文件 API', () => {
  it('PUT 自动补建父目录，GET 读取文本与 meta', async () => {
    const put = await ctx.request.put('/api/sftp/2222/file').send({
      path: '/报表/2026 年.csv', content: 'a,b', encoding: 'utf8',
    });
    expect(put.status).toBe(200);
    expect(put.body).toMatchObject({ path: '/报表/2026 年.csv', size: 3 });

    const get = await ctx.request.get('/api/sftp/2222/file')
      .query({ path: '/报表/2026 年.csv', encoding: 'utf8' });
    expect(get.status).toBe(200);
    expect(get.body).toMatchObject({ content: 'a,b', binary: false, encoding: 'utf8' });

    const meta = await ctx.request.get('/api/sftp/2222/meta');
    expect(meta.body).toMatchObject({ port: 2222, username: 'mock', host: '127.0.0.1' });
    expect(meta.body.rootPath).toBe(path.join(dir.path, 'sftp', 'port-2222'));
  });

  it('二进制用 base64 往返，utf8 请求返回 binary:true 且 content:null', async () => {
    const b64 = Buffer.from([0, 1, 2, 255]).toString('base64');
    await ctx.request.put('/api/sftp/2222/file').send({ path: '/b.bin', content: b64, encoding: 'base64' });
    const raw = await ctx.request.get('/api/sftp/2222/file').query({ path: '/b.bin', encoding: 'utf8' });
    expect(raw.body).toMatchObject({ binary: true, content: null });
    const b = await ctx.request.get('/api/sftp/2222/file').query({ path: '/b.bin', encoding: 'base64' });
    expect(Buffer.from(b.body.content, 'base64')).toEqual(Buffer.from([0, 1, 2, 255]));
  });

  it('目录列表、mkdir、rename 冲突、删除语义', async () => {
    await ctx.request.put('/api/sftp/2222/file').send({ path: '/a/b.txt', content: 'x' });
    const rename = await ctx.request.post('/api/sftp/2222/rename').send({ from: '/a/b.txt', to: '/a/c.txt' });
    expect(rename.status).toBe(200);
    const conflict = await ctx.request.post('/api/sftp/2222/rename').send({ from: '/a/c.txt', to: '/a/c.txt' });
    expect(conflict.status).toBe(409);
    expect(conflict.body.code).toBe('ALREADY_EXISTS');

    const mk = await ctx.request.post('/api/sftp/2222/mkdir').send({ path: '/d' });
    expect(mk.status).toBe(200);
    const mkAgain = await ctx.request.post('/api/sftp/2222/mkdir').send({ path: '/d' });
    expect(mkAgain.status).toBe(400);
    expect(mkAgain.body.code).toBe('ALREADY_EXISTS');

    const list = await ctx.request.get('/api/sftp/2222/files').query({ path: '/a' });
    expect(list.body.entries.map((e) => e.name)).toEqual(['c.txt']);

    const notEmpty = await ctx.request.delete('/api/sftp/2222/file').query({ path: '/a' });
    expect(notEmpty.status).toBe(400);
    expect(notEmpty.body.code).toBe('DIR_NOT_EMPTY');
    const recursive = await ctx.request.delete('/api/sftp/2222/file').query({ path: '/a', recursive: 'true' });
    expect(recursive.status).toBe(200);
    expect(fs.existsSync(path.join(dir.path, 'sftp', 'port-2222', 'a'))).toBe(false);
  });

  it('路径越界、未知端口、类型不匹配分别拒绝', async () => {
    const escape = await ctx.request.get('/api/sftp/2222/file').query({ path: '/../etc/passwd' });
    expect(escape.status).toBe(400);

    const missing = await ctx.request.get('/api/sftp/9999/files').query({ path: '/' });
    expect(missing.status).toBe(404);

    await ctx.request.post('/api/ports').send({ port: 8080, type: 'http' });
    const mismatch = await ctx.request.get('/api/sftp/8080/files').query({ path: '/' });
    expect(mismatch.status).toBe(400);
    expect(mismatch.body.code).toBe('PORT_TYPE_MISMATCH');
  });

  it('引擎停止时文件管理仍可用', async () => {
    const r = await ctx.request.put('/api/sftp/2222/file').send({ path: '/x.txt', content: 'ok' });
    expect(r.status).toBe(200);
  });

  it('大于 4 MiB 的文件可经 REST 上传并逐字节读回', async () => {
    const buf = crypto.randomBytes(5 * 1024 * 1024);
    const put = await ctx.request.put('/api/sftp/2222/file')
      .send({ path: '/big.bin', content: buf.toString('base64'), encoding: 'base64' });
    expect(put.status).toBe(200);
    expect(put.body.size).toBe(buf.length);
    const get = await ctx.request.get('/api/sftp/2222/file')
      .query({ path: '/big.bin', encoding: 'base64' });
    expect(get.status).toBe(200);
    expect(Buffer.from(get.body.content, 'base64').equals(buf)).toBe(true);
  });

  it('缺少 sftp 凭据的旧实体 meta 返回默认用户名', async () => {
    await store.update((cfg) => {
      cfg.ports = [...cfg.ports, { port: 2223, enabled: true, type: 'sftp', sftp: { rootDir: 'port-2223' } }];
      return cfg;
    });
    const meta = await ctx.request.get('/api/sftp/2223/meta');
    expect(meta.status).toBe(200);
    expect(meta.body.username).toBe('mock');
  });
});

describe('SFTP meta — 局域网开关', () => {
  it('allowLan 开启后 meta.host 为 0.0.0.0（SFTP 页据此显示局域网可见提示）', async () => {
    const engine = new MockEngine({ logBuffer: { push() {} }, configStore: store });
    const withEngine = buildApp({
      storagePath: dir.path,
      configStore: store,
      logBuffer: { push: () => {}, subscribe: () => () => {} },
      mockEngine: engine,
    });
    try {
      expect((await withEngine.request.get('/api/sftp/2222/meta')).body.host).toBe('127.0.0.1');
      const r = await withEngine.request.patch('/api/config').send({ settings: { allowLan: true } });
      expect(r.status).toBe(200);
      expect((await withEngine.request.get('/api/sftp/2222/meta')).body.host).toBe('0.0.0.0');
    } finally {
      await engine.stop();
    }
  });
});
