import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import ssh2 from 'ssh2';
const { Client, utils } = ssh2;
import { createSftpServer, generateValidHostKey } from '../../src/sftp.js';

let root, hostKeyPath, logs, server, sessions;

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

function startServer(opts = {}) {
  const rec = createSftpServer({
    port: 0,
    rootDir: root,
    auth: { username: 'mock', password: 'mock' },
    logBuffer: { push: (e) => logs.push(e) },
    hostKeyPath,
    ...opts,
  });
  return new Promise((resolve) => {
    rec.server.listen(0, '127.0.0.1', () => resolve({ ...rec, port: rec.server.address().port }));
  });
}

function connect(port, username, password) {
  return new Promise((resolve, reject) => {
    const conn = new Client();
    const timer = setTimeout(() => reject(new Error('connect timeout')), 3000);
    conn.on('ready', () => { clearTimeout(timer); resolve(conn); })
      .on('error', (e) => { clearTimeout(timer); reject(e); })
      .connect({ host: '127.0.0.1', port, username, password, readyTimeout: 3000 });
  });
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'sftp-srv-'));
  hostKeyPath = path.join(root, 'host_key');
  logs = [];
});
afterEach(async () => {
  if (server) { for (const c of sessions) c.end(); await new Promise((r) => server.close(r)); server = null; }
  fs.rmSync(root, { recursive: true, force: true });
});

describe('createSftpServer 认证与会话', () => {
  it('主机密钥持久化并在重建时复用', async () => {
    const a = await startServer();
    server = a.server; sessions = a.sessions;
    expect(fs.existsSync(hostKeyPath)).toBe(true);
    const first = fs.readFileSync(hostKeyPath, 'utf8');
    for (const c of sessions) c.end();
    await new Promise((r) => server.close(r));

    const b = await startServer();
    server = b.server; sessions = b.sessions;
    expect(fs.readFileSync(hostKeyPath, 'utf8')).toBe(first);
    expect(b.sessions.size).toBe(0);
  });

  it('正确凭据登录成功并记 auth 日志', async () => {
    const s = await startServer();
    server = s.server; sessions = s.sessions;
    const conn = await connect(s.port, 'mock', 'mock');
    conn.end();
    await new Promise((r) => setTimeout(r, 50));
    const auth = logs.find((e) => e.event === 'auth');
    expect(auth).toMatchObject({ protocol: 'sftp', username: 'mock', status: 'ok' });
    expect(auth).not.toHaveProperty('password'); // 不记录密码字段
  });

  it('错误密码被拒绝并记 auth_failed（不含密码）', async () => {
    const s = await startServer();
    server = s.server; sessions = s.sessions;
    await expect(connect(s.port, 'mock', 'wrong')).rejects.toBeTruthy();
    const fail = logs.find((e) => e.event === 'auth_failed');
    expect(fail).toMatchObject({ username: 'mock', status: 'error', level: 'warn' });
    expect(JSON.stringify(fail)).not.toContain('wrong');
  });

  it('并发会话超过上限时拒绝新连接', async () => {
    const s = await startServer({ maxSessions: 1 });
    server = s.server; sessions = s.sessions;
    const first = await connect(s.port, 'mock', 'mock');
    await expect(connect(s.port, 'mock', 'mock')).rejects.toBeTruthy();
    expect(logs.some((e) => e.event === 'session_rejected')).toBe(true);
    first.end();
    await new Promise((r) => setTimeout(r, 100));
    const third = await connect(s.port, 'mock', 'mock');
    third.end();
  });

  it('畸形包不会打挂进程，之后仍可正常登录', async () => {
    const s = await startServer();
    server = s.server; sessions = s.sessions;
    const bad = net.connect(s.port, '127.0.0.1');
    await new Promise((resolve) => bad.on('connect', resolve));
    bad.write('SSH-2.0-test\r\n');
    bad.write(Buffer.from('garbage-garbage!'));
    await new Promise((r) => setTimeout(r, 150));
    bad.destroy();
    const conn = await connect(s.port, 'mock', 'mock');
    conn.end();
    expect(logs.some((e) => e.level === 'warn' && /client error/.test(e.message || ''))).toBe(true);
  });

  it('超过会话上限被拒绝的连接收到畸形包也不会打挂进程', async () => {
    const s = await startServer({ maxSessions: 1 });
    server = s.server; sessions = s.sessions;
    const first = await connect(s.port, 'mock', 'mock');
    const bad = net.connect(s.port, '127.0.0.1');
    await new Promise((resolve) => bad.on('connect', resolve));
    bad.write('SSH-2.0-test\r\n');
    bad.write(Buffer.from('garbage-garbage!'));
    await new Promise((r) => setTimeout(r, 150));
    bad.destroy();
    first.end();
    await new Promise((r) => setTimeout(r, 100));
    const again = await connect(s.port, 'mock', 'mock');
    again.end();
    expect(logs.some((e) => e.event === 'session_rejected' || /client error/.test(e.message || ''))).toBe(true);
  });

  it('跳过 ssh2 生成的畸形 ed25519 密钥并重试', () => {
    const real = utils.generateKeyPairSync('ed25519');
    let calls = 0;
    const fake = () => {
      calls += 1;
      if (calls === 1) {
        return { private: '-----BEGIN OPENSSH PRIVATE KEY-----\nAAAA\n-----END OPENSSH PRIVATE KEY-----' };
      }
      return real;
    };
    const key = generateValidHostKey(fake);
    expect(calls).toBe(2);
    expect(utils.parseKey(key)).not.toBeInstanceOf(Error);
  });

  it('连续畸形密钥超过重试上限时抛错', () => {
    expect(() => generateValidHostKey(() => ({ private: 'broken' }))).toThrow(/valid ed25519/);
  });
});
