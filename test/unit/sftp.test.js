import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import crypto from 'node:crypto';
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
    const real = { private: generateValidHostKey() };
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

// test/unit/sftp.test.js —— 追加 helper 与用例
function openSftp(conn) {
  return new Promise((resolve, reject) => {
    conn.sftp((err, sftp) => (err ? reject(err) : resolve(sftp)));
  });
}

describe('SFTP 只读操作', () => {
  let s, conn, sftp;
  beforeEach(async () => {
    s = await startServer();
    server = s.server; sessions = s.sessions;
    conn = await connect(s.port, 'mock', 'mock');
    sftp = await openSftp(conn);
  });
  afterEach(() => { if (conn) conn.end(); });

  it('REALPATH 返回虚拟路径而非宿主路径', async () => {
    const p = await new Promise((resolve, reject) =>
      sftp.realpath('/a/b', (err, p) => (err ? reject(err) : resolve(p))));
    expect(p).toBe('/a/b');
    expect(p).not.toContain(root);
  });

  it('READDIR 列目录（中文/空格文件名）', async () => {
    fs.writeFileSync(path.join(root, '报表 2026.csv'), 'x');
    fs.mkdirSync(path.join(root, '目录'));
    const list = await new Promise((resolve, reject) =>
      sftp.readdir('/', (err, l) => (err ? reject(err) : resolve(l))));
    const names = list.map((e) => e.filename);
    expect(names).toContain('报表 2026.csv');
    expect(names).toContain('目录');
  });

  it('1 MiB 随机二进制下载逐字节一致，并记 download 日志', async () => {
    const data = crypto.randomBytes(1024 * 1024);
    fs.writeFileSync(path.join(root, 'big.bin'), data);
    const got = await new Promise((resolve, reject) =>
      sftp.readFile('/big.bin', (err, buf) => (err ? reject(err) : resolve(buf))));
    expect(got.equals(data)).toBe(true);
    await new Promise((r) => setTimeout(r, 50));
    const entry = logs.find((e) => e.event === 'download');
    expect(entry).toMatchObject({ protocol: 'sftp', path: '/big.bin', bytes: data.length, status: 'ok' });
    expect(logs.some((e) => e.event === 'list')).toBe(false);
  });

  it('空文件下载成功并记 bytes: 0', async () => {
    fs.writeFileSync(path.join(root, 'empty.txt'), '');
    const got = await new Promise((resolve, reject) =>
      sftp.readFile('/empty.txt', (err, buf) => (err ? reject(err) : resolve(buf))));
    expect(got.length).toBe(0);
    expect(logs.find((e) => e.event === 'download')).toMatchObject({ path: '/empty.txt', bytes: 0 });
  });

  it('读取不存在的文件与越狱路径返回错误', async () => {
    await expect(new Promise((resolve, reject) =>
      sftp.readFile('/nope.txt', (err, b) => (err ? reject(err) : resolve(b))))).rejects.toBeTruthy();
    await expect(new Promise((resolve, reject) =>
      sftp.readFile('/../etc/passwd', (err, b) => (err ? reject(err) : resolve(b))))).rejects.toBeTruthy();
  });

  it('STAT 返回大小与目录标记', async () => {
    fs.writeFileSync(path.join(root, 'a.txt'), 'abc');
    const st = await new Promise((resolve, reject) =>
      sftp.stat('/a.txt', (err, st) => (err ? reject(err) : resolve(st))));
    expect(st.size).toBe(3);
    const dir = await new Promise((resolve, reject) =>
      sftp.stat('/', (err, st) => (err ? reject(err) : resolve(st))));
    expect(dir.isDirectory()).toBe(true);
  });

  it('写打开在 Task 5 阶段被拒绝，且不创建/截断文件', async () => {
    fs.writeFileSync(path.join(root, 'keep.txt'), 'original');
    await expect(new Promise((resolve, reject) =>
      sftp.open('/keep.txt', 'w', (err, handle) => (err ? reject(err) : resolve(handle))))).rejects.toBeTruthy();
    await expect(new Promise((resolve, reject) =>
      sftp.open('/new.txt', 'w', (err, handle) => (err ? reject(err) : resolve(handle))))).rejects.toBeTruthy();
    expect(fs.readFileSync(path.join(root, 'keep.txt'), 'utf8')).toBe('original');
    expect(fs.existsSync(path.join(root, 'new.txt'))).toBe(false);
  });
});
