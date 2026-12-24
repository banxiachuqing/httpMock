import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import crypto from 'node:crypto';
import https from 'node:https';
import selfsigned from 'selfsigned';
import { ConfigStore } from '../../src/config-store.js';
import { MockEngine } from '../../src/mock-engine.js';
import { generateAutoCert, AUTO_CERT_FILES, CUSTOM_CERT_FILES } from '../../src/tls-cert.js';
import { buildApp } from '../helpers/test-server.js';
import { tempDir } from '../helpers/temp-dir.js';

let dir, store, ctx, engine, logs;
let pair, chain, encryptedKey, expiredPair;
const file = (name) => fs.readFileSync(`${dir.path}/tls/${name}`, 'utf8');
const exists = (name) => fs.existsSync(`${dir.path}/tls/${name}`);
const fp = (cert) => new crypto.X509Certificate(cert).fingerprint256;
const cannotTestFilePerms = process.platform === 'win32' || process.getuid?.() === 0;

beforeAll(async () => {
  pair = await generateAutoCert([]);
  const ca = await selfsigned.generate([{ name: 'commonName', value: 'Test Root' }], { algorithm: 'sha256', extensions: [{ name: 'basicConstraints', cA: true }] });
  const leaf = await selfsigned.generate([{ name: 'commonName', value: 'leaf' }], { algorithm: 'sha256', ca: { key: ca.private, cert: ca.cert }, extensions: [{ name: 'basicConstraints', cA: false }] });
  chain = { cert: `${leaf.cert}\n${ca.cert}`, key: leaf.private };
  encryptedKey = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: 's3cret' } }).privateKey;
  expiredPair = await selfsigned.generate([{ name: 'commonName', value: 'expired' }], { algorithm: 'sha256', notBeforeDate: new Date(Date.now() - 20 * 86400000), notAfterDate: new Date(Date.now() - 10 * 86400000) });
});

beforeEach(async () => {
  dir = tempDir('mock-tls-api-');
  store = new ConfigStore({ storagePath: dir.path });
  await store.load();
  logs = [];
  // running: true 让 syncMockEngine 真正调用 start，从而能断言「证书变更后重绑」与「未运行时不被拉起」
  engine = { running: true, start: vi.fn(async () => ({ running: [], failed: [] })), stop: vi.fn(), getStatus: () => ({}), servers: new Map() };
  ctx = buildApp({ storagePath: dir.path, configStore: store, logBuffer: { push: (e) => logs.push(e), subscribe: () => () => {} }, mockEngine: engine });
});
afterEach(() => dir.cleanup());

describe('GET /api/tls', () => {
  it('首次访问生成自动证书；再次访问不重新生成', async () => {
    const r = await ctx.request.get('/api/tls');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ source: 'auto', expired: false });
    expect(r.body.subject).toContain('mock-tools');
    expect(r.body.san).toContain('DNS:localhost');
    expect(r.body.san).toContain('IP Address:127.0.0.1');
    expect(r.body.validTo).toBeGreaterThan(Date.now());
    expect(r.body.fingerprint256).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
    expect(r.body.cert.startsWith('-----BEGIN CERTIFICATE-----')).toBe(true);
    expect(exists(AUTO_CERT_FILES.key)).toBe(true);
    expect(engine.start).not.toHaveBeenCalled();
    expect((await ctx.request.get('/api/tls')).body.fingerprint256).toBe(r.body.fingerprint256);
  });
});

describe('PUT /api/tls/cert', () => {
  it('合法的证书链 → 生效为自定义证书，自动证书原样保留，引擎运行中则重绑', async () => {
    const auto = (await ctx.request.get('/api/tls')).body.fingerprint256;
    const r = await ctx.request.put('/api/tls/cert').send({ cert: chain.cert, key: chain.key });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ source: 'custom', subject: 'CN=leaf' });
    expect(r.body.fingerprint256).toBe(fp(chain.cert));
    expect(engine.start).toHaveBeenCalledTimes(1);
    expect(engine.start.mock.calls[0][3]).toEqual({ onlyIfRunning: true });
    expect(file(CUSTOM_CERT_FILES.cert)).toBe(chain.cert);
    expect(file(CUSTOM_CERT_FILES.key)).toBe(chain.key.trim());
    expect(fp(file(AUTO_CERT_FILES.cert))).toBe(auto);
  });

  it('引擎未运行 → 证书照常替换，但引擎不被拉起', async () => {
    engine.running = false;
    const r = await ctx.request.put('/api/tls/cert').send({ cert: chain.cert, key: chain.key });
    expect(r.status).toBe(200);
    expect(exists(CUSTOM_CERT_FILES.cert)).toBe(true);
    expect(engine.start).not.toHaveBeenCalled();
  });

  it('过期的证书允许替换（用于模拟过期），信息里标记已过期', async () => {
    const r = await ctx.request.put('/api/tls/cert').send({ cert: expiredPair.cert, key: expiredPair.private });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ source: 'custom', expired: true });
  });

  // 表格行在收集阶段求值，早于 beforeAll 生成夹具，所以「请求体」写成函数、用例执行时再取
  it.each([
    ['证书不是 PEM', () => ({ cert: 'hello', key: chain.key }), 'INVALID_CERT'],
    ['缺少证书', () => ({ key: chain.key }), 'INVALID_CERT'],
    ['私钥带口令', () => ({ cert: chain.cert, key: encryptedKey }), 'INVALID_KEY'],
    ['证书与私钥不配', () => ({ cert: chain.cert, key: pair.key }), 'KEY_CERT_MISMATCH'],
  ])('%s → 400 %s，原证书不受影响', async (_label, makeBody, code) => {
    const before = (await ctx.request.get('/api/tls')).body.fingerprint256;
    const r = await ctx.request.put('/api/tls/cert').send(makeBody());
    expect(r.status).toBe(400);
    expect(r.body.code).toBe(code);
    expect((await ctx.request.get('/api/tls')).body).toMatchObject({ source: 'auto', fingerprint256: before });
    expect(exists(CUSTOM_CERT_FILES.cert)).toBe(false);
    expect(engine.start).not.toHaveBeenCalled();
  });
});

describe('DELETE /api/tls/cert 与 POST /api/tls/regenerate', () => {
  it('恢复自动生成 → 回到自动证书并删除自定义文件；没有自定义证书时也成功', async () => {
    const auto = (await ctx.request.get('/api/tls')).body.fingerprint256;
    await ctx.request.put('/api/tls/cert').send({ cert: pair.cert, key: pair.key });
    const r = await ctx.request.delete('/api/tls/cert');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ source: 'auto', fingerprint256: auto });
    expect(exists(CUSTOM_CERT_FILES.cert)).toBe(false);
    expect(engine.start).toHaveBeenCalledTimes(2);
    expect((await ctx.request.delete('/api/tls/cert')).status).toBe(200);
    expect(engine.start).toHaveBeenCalledTimes(2);
  });

  it('没有自定义证书时 DELETE 幂等且不重绑引擎', async () => {
    await ctx.request.get('/api/tls'); // 顺带生成自动证书
    const r = await ctx.request.delete('/api/tls/cert');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ source: 'auto' });
    expect(engine.start).not.toHaveBeenCalled();
  });

  it('先 PUT 自定义证书再 DELETE → 触发重绑', async () => {
    await ctx.request.put('/api/tls/cert').send({ cert: pair.cert, key: pair.key });
    expect(engine.start).toHaveBeenCalledTimes(1);
    const r = await ctx.request.delete('/api/tls/cert');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ source: 'auto' });
    expect(engine.start).toHaveBeenCalledTimes(2);
  });

  it('自定义证书文件不完整 → DELETE 后恢复并重绑引擎', async () => {
    await ctx.request.get('/api/tls');
    fs.writeFileSync(`${dir.path}/tls/${CUSTOM_CERT_FILES.cert}`, 'broken');
    expect((await ctx.request.get('/api/tls')).status).toBe(500);
    const r = await ctx.request.delete('/api/tls/cert');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ source: 'auto' });
    expect(engine.start).toHaveBeenCalledTimes(1);
  });

  it('重新生成 → 自动证书更换；自定义证书生效时 → 400 TLS_CUSTOM_ACTIVE', async () => {
    const before = (await ctx.request.get('/api/tls')).body.fingerprint256;
    const r = await ctx.request.post('/api/tls/regenerate');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ source: 'auto' });
    expect(r.body.fingerprint256).not.toBe(before);
    await ctx.request.put('/api/tls/cert').send({ cert: pair.cert, key: pair.key });
    const rejected = await ctx.request.post('/api/tls/regenerate');
    expect(rejected.status).toBe(400);
    expect(rejected.body).toEqual({ error: 'custom certificate is active; delete it first', code: 'TLS_CUSTOM_ACTIVE' });
  });
});

describe('证书文件损坏与私钥泄漏面', () => {
  it('自定义证书文件损坏 → GET 返回 500 并带错误码；DELETE 后恢复', async () => {
    await ctx.request.get('/api/tls');
    fs.writeFileSync(`${dir.path}/tls/${CUSTOM_CERT_FILES.cert}`, 'broken');
    const r = await ctx.request.get('/api/tls');
    expect(r.status).toBe(500);
    expect(r.body.code).toBe('INVALID_CERT');
    expect((await ctx.request.delete('/api/tls/cert')).body.source).toBe('auto');
  });

  it.skipIf(cannotTestFilePerms)('自定义证书文件不可读 → GET 500 INVALID_CERT（消息不带路径），DELETE 后恢复', async () => {
    await ctx.request.put('/api/tls/cert').send({ cert: pair.cert, key: pair.key });
    const certPath = `${dir.path}/tls/${CUSTOM_CERT_FILES.cert}`;
    fs.chmodSync(certPath, 0o000);
    try {
      const r = await ctx.request.get('/api/tls');
      expect(r.status).toBe(500);
      expect(r.body.code).toBe('INVALID_CERT');
      expect(r.body.error).toMatch(/EACCES|EPERM/);
      expect(r.body.error).not.toContain(dir.path);
      expect(r.body.error).not.toContain(CUSTOM_CERT_FILES.cert);
      expect(logs.some((e) => e.level === 'warn')).toBe(true);
      expect(JSON.stringify(logs)).not.toContain(dir.path);
      const del = await ctx.request.delete('/api/tls/cert');
      expect(del.status).toBe(200);
      expect(del.body.source).toBe('auto');
      expect(exists(CUSTOM_CERT_FILES.cert)).toBe(false);
    } finally {
      try { fs.chmodSync(certPath, 0o600); } catch {}
    }
  });

  it('私钥不出现在响应与日志里', async () => {
    const putRes = await ctx.request.put('/api/tls/cert').send({ cert: chain.cert, key: chain.key });
    const secret = chain.key.split('\n')[1].slice(0, 24);
    expect(secret.length).toBe(24);
    // 先把 custom-cert.pem 改坏再 GET，触发 warn 日志，避免 logs 为空导致断言形同虚设
    fs.writeFileSync(`${dir.path}/tls/${CUSTOM_CERT_FILES.cert}`, 'broken');
    const broken = await ctx.request.get('/api/tls');
    expect(broken.status).toBe(500);
    expect(logs.length).toBeGreaterThan(0);
    for (const res of [putRes, broken, await ctx.request.get('/api/config')]) {
      expect(JSON.stringify(res.body)).not.toContain('PRIVATE KEY');
      expect(JSON.stringify(res.body)).not.toContain(secret);
    }
    expect(JSON.stringify(logs)).not.toContain('PRIVATE KEY');
    expect(JSON.stringify(logs)).not.toContain(secret);
  });
});

describe('替换证书后的真实重绑', () => {
  it('引擎运行中替换证书 → HTTPS 端口用新证书继续服务', async () => {
    const real = new MockEngine({ logBuffer: { push() {} }, configStore: store, bindHost: '127.0.0.1' });
    const running = buildApp({ storagePath: dir.path, configStore: store, logBuffer: { push() {}, subscribe: () => () => {} }, mockEngine: real });
    await store.update((cfg) => {
      cfg.ports = [{ port: 19193, enabled: true, type: 'http', name: 'T', tls: true }];
      cfg.endpoints = [{ id: 'e', port: 19193, method: 'GET', path: '/ping', response: { ok: true } }];
      return cfg;
    });
    await real.start(store.config.endpoints, store.config.ports, []);
    // 服务端证书指纹要在响应回调里立刻取：响应结束时 socket 已被置空
    const peerFingerprint = () => new Promise((resolve, reject) => {
      const req = https.request({ host: '127.0.0.1', port: 19193, path: '/ping', rejectUnauthorized: false, agent: false }, (res) => {
        const seen = res.socket.getPeerCertificate().fingerprint256;
        res.resume();
        res.on('end', () => resolve({ status: res.statusCode, seen }));
      });
      req.on('error', reject);
      req.end();
    });
    const before = await peerFingerprint();
    expect(before).toMatchObject({ status: 200, seen: fp(file(AUTO_CERT_FILES.cert)) });
    try {
      const r = await running.request.put('/api/tls/cert').send({ cert: chain.cert, key: chain.key });
      expect(r.status).toBe(200);
      const after = await peerFingerprint();
      expect(after).toMatchObject({ status: 200, seen: fp(chain.cert) });
      expect(after.seen).not.toBe(before.seen);
    } finally {
      await real.stop();
    }
  });
});
