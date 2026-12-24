import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import { ConfigStore } from '../../src/config-store.js';
import { MockEngine } from '../../src/mock-engine.js';
import { TLS_DIR_NAME, AUTO_CERT_FILES, CUSTOM_CERT_FILES } from '../../src/tls-cert.js';
import { tempDir } from '../helpers/temp-dir.js';

const TLS_PORT = 19190;
const WS_PORT = 19191;
const PLAIN_PORT = 19192;
const ENDPOINTS = [
  { id: 'w', port: TLS_PORT, method: 'GET', path: '/w/*', statusCode: 200, response: { p: '{{$path:1}}' }, enabled: true },
  { id: 'x', port: PLAIN_PORT, method: 'GET', path: '/w/*', statusCode: 200, response: { p: '{{$path:1}}' }, enabled: true },
];
const PORTS = [
  { port: TLS_PORT, enabled: true, type: 'http', name: 'API-TLS', tls: true },
  { port: WS_PORT, enabled: true, type: 'ws', name: 'WS-TLS', tls: true },
  { port: PLAIN_PORT, enabled: true, type: 'http', name: 'API-1' },
];
const SERVICE = {
  id: 'svc', port: WS_PORT, path: '/ws/UserService', name: 'UserService', enabled: true,
  targetNamespace: 'http://example.com/user', wsdl: null,
  operations: [{ id: 'op1', name: 'getUser', soapAction: 'urn:getUser', enabled: true, responseType: 'normal', status: 200,
    responseXml: '<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><tns:getUserResponse xmlns:tns="http://example.com/user"><tns:name>张三</tns:name></tns:getUserResponse></soap:Body></soap:Envelope>' }],
};
const SOAP11_ENV = (inner) => `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body>${inner}</soap:Body></soap:Envelope>`;

let dir, store, engine, logs;
const tlsPath = () => path.join(dir.path, TLS_DIR_NAME);
const autoCert = () => fs.readFileSync(path.join(tlsPath(), AUTO_CERT_FILES.cert));

function plainGet(port, path) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method: 'GET' }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.end();
  });
}
function tlsRequest({ port, path, ca, rejectUnauthorized = true, servername, method = 'GET', body, headers = {} }) {
  return new Promise((resolve, reject) => {
    const req = https.request({ host: '127.0.0.1', port, path, method, ca, rejectUnauthorized, servername, agent: false, headers }, (res) => {
      let resp = '';
      res.on('data', (c) => (resp += c));
      res.on('end', () => resolve({ status: res.statusCode, body: resp, headers: res.headers }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

beforeEach(async () => {
  dir = tempDir('mock-tls-engine-');
  store = new ConfigStore({ storagePath: dir.path });
  await store.load();
  logs = [];
  engine = new MockEngine({ logBuffer: { push: (e) => logs.push(e) }, configStore: store, bindHost: '127.0.0.1' });
});
afterEach(async () => { await engine.stop(); dir.cleanup(); });
const start = (ports = PORTS, services = [SERVICE]) => engine.start(ENDPOINTS, ports, services);
// 短间隔轮询直到目标日志出现；超时时把日志快照带进错误信息，便于诊断
async function waitForLog(predicate, { timeoutMs = 1000, intervalMs = 10 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const hit = logs.find(predicate);
    if (hit) return hit;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`等待日志超时 (${timeoutMs}ms)，当前日志快照: ${JSON.stringify(logs)}`);
}

describe('MockEngine HTTPS', () => {
  it('tls: true 的 HTTP 端口走 HTTPS：明文拿不到 mock 响应，带信任库按 IP、按域名都能访问', async () => {
    expect((await start()).failed).toEqual([]);
    // Node 对明文请求要么直接断开、要么回错误，两种都说明没有走到 mock 路由
    const plain = await plainGet(TLS_PORT, '/w/abc').catch((e) => ({ status: 0, body: String(e.code) }));
    expect(plain.body).not.toContain('"p":"abc"');
    const ca = autoCert();
    expect(await tlsRequest({ port: TLS_PORT, path: '/w/abc', ca })).toMatchObject({ status: 200, body: '{"p":"abc"}' });
    expect((await tlsRequest({ port: TLS_PORT, path: '/w/abc', ca, servername: 'localhost' })).status).toBe(200);
    expect((await tlsRequest({ port: TLS_PORT, path: '/w/abc', rejectUnauthorized: false })).status).toBe(200);
  });

  it('HTTPS 端口上的接口行为与明文端口一致（通配回显、404、日志形态）', async () => {
    await start();
    const ca = autoCert();
    const plainBody = (await plainGet(PLAIN_PORT, '/w/abc')).body;
    expect(await tlsRequest({ port: TLS_PORT, path: '/w/abc', ca })).toMatchObject({ status: 200, body: plainBody });
    const miss = await tlsRequest({ port: TLS_PORT, path: '/nope', ca });
    expect(miss.status).toBe(404);
    expect(JSON.parse(miss.body)).toEqual({ error: 'no mock for GET /nope' });
    const entry = logs.find((e) => e.method === 'GET' && e.port === TLS_PORT && e.path === '/w/abc');
    expect(entry).toMatchObject({ status: 200, matched: true });
    expect(entry).not.toHaveProperty('protocol');
  });

  it('tls: true 的 WS 端口：?wsdl 回写 https 地址，SOAP 请求经 TLS 返回', async () => {
    await start();
    const ca = autoCert();
    const wsdl = await tlsRequest({ port: WS_PORT, path: '/ws/UserService?wsdl', ca });
    expect(wsdl.status).toBe(200);
    expect(wsdl.body).toContain(`location="https://127.0.0.1:${WS_PORT}/ws/UserService"`);
    const post = await tlsRequest({ port: WS_PORT, path: '/ws/UserService', ca, method: 'POST',
      headers: { 'content-type': 'text/xml', soapaction: '"urn:getUser"' }, body: SOAP11_ENV('<tns:anything xmlns="urn:x"/>') });
    expect(post.status).toBe(200);
    expect(post.body).toContain('getUserResponse');
  });

  it('证书不可用 → HTTPS 端口 failed(INVALID_CERT)，同轮的明文端口照常', async () => {
    fs.mkdirSync(tlsPath(), { recursive: true });
    fs.writeFileSync(path.join(tlsPath(), CUSTOM_CERT_FILES.cert), 'broken');
    const { running, failed } = await start();
    expect(failed).toEqual([{ port: TLS_PORT, reason: 'INVALID_CERT' }, { port: WS_PORT, reason: 'INVALID_CERT' }]);
    expect(running).toEqual([{ port: PLAIN_PORT }]);
    expect(engine.getStatus()[TLS_PORT]).toEqual({ state: 'failed', reason: 'INVALID_CERT' });
    expect((await plainGet(PLAIN_PORT, '/w/abc')).body).toBe('{"p":"abc"}');
    expect(logs.filter((e) => e.level === 'warn' && e.message.includes(`port ${TLS_PORT} bind failed`))).toHaveLength(1);
  });

  it('明文请求打到 HTTPS 端口 → 进程不崩，日志有一条带端口号的 warn', async () => {
    await start();
    await plainGet(TLS_PORT, '/w/abc').catch(() => {});
    await waitForLog((e) => e.level === 'warn' && e.message.includes(`port ${TLS_PORT} tls handshake failed`));
    expect(logs.filter((e) => e.level === 'warn' && e.message.includes(`port ${TLS_PORT} tls handshake failed`))).toHaveLength(1);
    expect((await tlsRequest({ port: TLS_PORT, path: '/w/abc', rejectUnauthorized: false })).status).toBe(200);
  });

  it('tls 为非布尔真值 → 按明文处理，且不加载证书', async () => {
    const { failed } = await start([
      { port: TLS_PORT, enabled: true, type: 'http', name: 'x', tls: 'true' },
      { port: PLAIN_PORT, enabled: true, type: 'http', name: 'y' },
    ], []);
    expect(failed).toEqual([]);
    expect((await plainGet(TLS_PORT, '/w/abc')).body).toBe('{"p":"abc"}');
    expect(fs.existsSync(tlsPath())).toBe(false);
  });

  it('没有 HTTPS 端口时不生成证书；日志里不出现私钥正文', async () => {
    await start([{ port: PLAIN_PORT, enabled: true, type: 'http', name: 'API-1' }], []);
    expect(fs.existsSync(tlsPath())).toBe(false);
    await engine.stop();
    await start();
    const key = fs.readFileSync(path.join(tlsPath(), AUTO_CERT_FILES.key), 'utf8');
    const secret = key.split('\n')[1].slice(0, 24);
    await plainGet(PLAIN_PORT, '/w/abc');
    await tlsRequest({ port: TLS_PORT, path: '/w/abc', rejectUnauthorized: false });
    expect(secret.length).toBe(24);
    expect(JSON.stringify(logs)).not.toContain(secret);
  });
});
