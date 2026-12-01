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

function connect(port, username, password, extra = {}) {
  return new Promise((resolve, reject) => {
    const conn = new Client();
    const timer = setTimeout(() => reject(new Error('connect timeout')), 3000);
    conn.on('ready', () => { clearTimeout(timer); resolve(conn); })
      .on('error', (e) => { clearTimeout(timer); reject(e); })
      .connect({ host: '127.0.0.1', port, username, password, readyTimeout: 3000, ...extra });
  });
}

function privateKeyInfo(key) {
  const parsed = utils.parseKey(key);
  return Array.isArray(parsed) ? parsed[0] : parsed;
}

function privateKeyType(key) {
  return privateKeyInfo(key)?.type;
}

// ssh2 1.17 的 ed25519 生成器有小概率产出畸形密钥；测试必须预置有效旧密钥，
// 否则验证的会从「有效密钥迁移」随机变成「损坏密钥重建」。
function generateValidEd25519Key() {
  for (let i = 0; i < 8; i++) {
    const key = utils.generateKeyPairSync('ed25519').private;
    const info = privateKeyInfo(key);
    if (info?.type === 'ssh-ed25519' && info.isPrivateKey()) return key;
  }
  throw new Error('failed to prepare a valid ed25519 test key');
}

// openssh-key-v1 + cipher/kdf=none + keyCount=0；ssh2 1.17 对它返回 undefined 而非 Error。
const MALFORMED_ZERO_KEY_OPENSSH = '-----BEGIN OPENSSH PRIVATE KEY-----\n'
  + 'b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAAA\n'
  + '-----END OPENSSH PRIVATE KEY-----';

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

  it('已有 ed25519 主机密钥自动迁移为 RSA，并在重建时复用', async () => {
    const oldKey = generateValidEd25519Key();
    fs.writeFileSync(hostKeyPath, oldKey, { mode: 0o600 });

    const a = await startServer();
    server = a.server; sessions = a.sessions;
    const migrated = fs.readFileSync(hostKeyPath, 'utf8');
    expect(migrated).not.toBe(oldKey);
    expect(privateKeyType(migrated)).toBe('ssh-rsa');
    expect(logs.filter((e) => e.event === 'host_key_migrated')).toHaveLength(1);

    for (const c of sessions) c.end();
    await new Promise((r) => server.close(r));
    const b = await startServer();
    server = b.server; sessions = b.sessions;
    expect(fs.readFileSync(hostKeyPath, 'utf8')).toBe(migrated);
    expect(logs.filter((e) => e.event === 'host_key_migrated')).toHaveLength(1);
  });

  it('存量 RSA 公钥不是可用主机私钥，应告警并重建', async () => {
    const privateKey = generateValidHostKey();
    const publicKey = `ssh-rsa ${privateKeyInfo(privateKey).getPublicSSH().toString('base64')}`;
    fs.writeFileSync(hostKeyPath, publicKey, { mode: 0o600 });

    const s = await startServer();
    server = s.server; sessions = s.sessions;
    expect(fs.readFileSync(hostKeyPath, 'utf8')).not.toBe(publicKey);
    expect(privateKeyType(fs.readFileSync(hostKeyPath, 'utf8'))).toBe('ssh-rsa');
    expect(logs.some((e) => e.level === 'warn' && /host key 无效/.test(e.message || ''))).toBe(true);
  });

  it.each(['ssh-rsa', 'rsa-sha2-256', 'rsa-sha2-512'])('只允许 %s 主机密钥算法的客户端可完成握手与密码认证', async (algorithm) => {
    const s = await startServer();
    server = s.server; sessions = s.sessions;
    const conn = await connect(s.port, 'mock', 'mock', {
      algorithms: { serverHostKey: [algorithm] },
    });
    conn.end();
    expect(logs.find((e) => e.event === 'auth')).toMatchObject({
      protocol: 'sftp', username: 'mock', status: 'ok',
    });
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
    // none 探测被拒不算认证失败：正常登录不得出现 auth_failed
    expect(logs.some((e) => e.event === 'auth_failed')).toBe(false);
  });

  it('错误密码被拒绝并记 auth_failed（不含密码）', async () => {
    const s = await startServer();
    server = s.server; sessions = s.sessions;
    await expect(connect(s.port, 'mock', 'wrong')).rejects.toBeTruthy();
    const fail = logs.find((e) => e.event === 'auth_failed');
    expect(fail).toMatchObject({ username: 'mock', status: 'error', level: 'warn' });
    expect(JSON.stringify(fail)).not.toContain('wrong');
  });

  it('非 password 认证方法（none）被拒绝并记 auth_failed', async () => {
    const s = await startServer();
    server = s.server; sessions = s.sessions;
    // 不带密码：ssh2 客户端只会尝试 none 方法
    await expect(new Promise((resolve, reject) => {
      const c = new Client();
      c.on('ready', resolve).on('error', reject)
        .connect({ host: '127.0.0.1', port: s.port, username: 'mock', readyTimeout: 3000 });
    })).rejects.toBeTruthy();
    await new Promise((r) => setTimeout(r, 100));
    const fail = logs.find((e) => e.event === 'auth_failed');
    expect(fail).toMatchObject({ protocol: 'sftp', username: 'mock', status: 'error', method: 'none' });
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

  it('生成器返回有效非 RSA 私钥时仍重试直到得到 RSA', () => {
    const ed25519Key = generateValidEd25519Key();
    const rsaKey = generateValidHostKey();
    let calls = 0;
    const key = generateValidHostKey(() => {
      calls += 1;
      return { private: calls === 1 ? ed25519Key : rsaKey };
    });
    expect(calls).toBe(2);
    expect(privateKeyType(key)).toBe('ssh-rsa');
  });

  it('parseKey 返回非 Error 的畸形结果时仍重试', () => {
    const rsaKey = generateValidHostKey();
    let calls = 0;
    const key = generateValidHostKey(() => {
      calls += 1;
      return { private: calls === 1 ? MALFORMED_ZERO_KEY_OPENSSH : rsaKey };
    });
    expect(calls).toBe(2);
    expect(privateKeyType(key)).toBe('ssh-rsa');
  });

  it('跳过 ssh2 生成的畸形 RSA 主机密钥并重试', () => {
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
    expect(privateKeyType(key)).toBe('ssh-rsa');
  });

  it('连续畸形密钥超过重试上限时抛错', () => {
    expect(() => generateValidHostKey(() => ({ private: 'broken' }))).toThrow(/valid RSA/);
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
});

// test/unit/sftp.test.js —— 追加
describe('SFTP 写操作与错误语义', () => {
  let s, conn, sftp;
  beforeEach(async () => {
    s = await startServer();
    server = s.server; sessions = s.sessions;
    conn = await connect(s.port, 'mock', 'mock');
    sftp = await openSftp(conn);
  });
  afterEach(() => { if (conn) conn.end(); });

  const writeFile = (p, buf) => new Promise((resolve, reject) =>
    sftp.writeFile(p, buf, (err) => (err ? reject(err) : resolve())));

  it('1 MiB 随机二进制上传逐字节一致并记 upload 日志', async () => {
    const data = crypto.randomBytes(1024 * 1024);
    await writeFile('/up.bin', data);
    expect(fs.readFileSync(path.join(root, 'up.bin')).equals(data)).toBe(true);
    await new Promise((r) => setTimeout(r, 50));
    const entry = logs.find((e) => e.event === 'upload');
    expect(entry).toMatchObject({ path: '/up.bin', bytes: data.length, status: 'ok' });
  });

  it('空文件上传与覆盖截断', async () => {
    await writeFile('/empty.txt', Buffer.alloc(0));
    expect(fs.statSync(path.join(root, 'empty.txt')).size).toBe(0);
    await writeFile('/t.txt', Buffer.from('longer-content'));
    await writeFile('/t.txt', Buffer.from('short'));
    expect(fs.readFileSync(path.join(root, 't.txt'), 'utf8')).toBe('short');
  });

  it('追加写（append 模式）', async () => {
    await writeFile('/a.txt', Buffer.from('a'));
    await new Promise((resolve, reject) =>
      sftp.appendFile('/a.txt', Buffer.from('b'), (err) => (err ? reject(err) : resolve())));
    expect(fs.readFileSync(path.join(root, 'a.txt'), 'utf8')).toBe('ab');
  });

  it('连接中断时未关闭的写 handle 记 CONNECTION_LOST 并保留已写内容', async () => {
    const c = await connect(s.port, 'mock', 'mock');
    const sp = await openSftp(c);
    await new Promise((resolve, reject) => {
      sp.open('/partial.bin', 'w', (err, handle) => {
        if (err) return reject(err);
        const payload = Buffer.from('partial-data');
        sp.write(handle, payload, 0, payload.length, 0, (e) => {
          if (e) return reject(e);
          c.end(); // 不 CLOSE handle，直接断开
          resolve();
        });
      });
    });
    await new Promise((r) => setTimeout(r, 300));
    expect(fs.existsSync(path.join(root, 'partial.bin'))).toBe(true);
    const lost = logs.find((e) => e.code === 'CONNECTION_LOST');
    expect(lost).toMatchObject({ protocol: 'sftp', path: '/partial.bin', status: 'error' });
    expect(lost.bytes).toBeGreaterThan(0);
  });

  it('mkdir/rename/rmdir/remove 并记关键操作日志', async () => {
    await new Promise((resolve, reject) => sftp.mkdir('/dir', (e) => (e ? reject(e) : resolve())));
    await writeFile('/dir/a.txt', Buffer.from('x'));
    await new Promise((resolve, reject) => sftp.rename('/dir/a.txt', '/dir/b.txt', (e) => (e ? reject(e) : resolve())));
    await new Promise((resolve, reject) => sftp.unlink('/dir/b.txt', (e) => (e ? reject(e) : resolve())));
    await new Promise((resolve, reject) => sftp.rmdir('/dir', (e) => (e ? reject(e) : resolve())));
    await new Promise((r) => setTimeout(r, 50));
    const events = logs.map((e) => e.event);
    expect(events).toEqual(expect.arrayContaining(['mkdir', 'rename', 'remove', 'rmdir']));
    expect(logs.every((e) => e.status === 'ok')).toBe(true);
  });

  it('单文件上限：超过 maxFileBytes 的写入失败且保留已写部分', async () => {
    const small = await startServer({ maxFileBytes: 1024 });
    const smallSessions = small.sessions;
    const c = await connect(small.port, 'mock', 'mock');
    const sp = await openSftp(c);
    try {
      await expect(new Promise((resolve, reject) =>
        sp.writeFile('/big.bin', crypto.randomBytes(4096), (err) => (err ? reject(err) : resolve()))))
        .rejects.toBeTruthy();
      const st = fs.statSync(path.join(root, 'big.bin'));
      expect(st.size).toBeLessThanOrEqual(1024);
      await new Promise((r) => setTimeout(r, 50));
      expect(logs.some((e) => e.code === 'FILE_TOO_LARGE')).toBe(true);
    } finally {
      c.end();
      for (const x of smallSessions) x.end();
      await new Promise((r) => small.server.close(r));
    }
  });

  it('写超限只落一条 upload 错误日志（CLOSE 不再补一条 ok）', async () => {
    const small = await startServer({ maxFileBytes: 1024 });
    const smallSessions = small.sessions;
    const c = await connect(small.port, 'mock', 'mock');
    const sp = await openSftp(c);
    try {
      await expect(new Promise((resolve, reject) =>
        sp.writeFile('/over.bin', crypto.randomBytes(4096), (err) => (err ? reject(err) : resolve()))))
        .rejects.toBeTruthy();
      await new Promise((r) => setTimeout(r, 100));
      const uploads = logs.filter((e) => e.event === 'upload' && e.path === '/over.bin');
      expect(uploads).toHaveLength(1);
      expect(uploads[0]).toMatchObject({ status: 'error', code: 'FILE_TOO_LARGE' });
    } finally {
      c.end();
      for (const x of smallSessions) x.end();
      await new Promise((r) => small.server.close(r));
    }
  });

  it('append 到已有文件时按文件最终大小执行上限', async () => {
    const small = await startServer({ maxFileBytes: 1024 });
    const smallSessions = small.sessions;
    fs.writeFileSync(path.join(root, 'append-limit.bin'), Buffer.alloc(1000));
    const c = await connect(small.port, 'mock', 'mock');
    const sp = await openSftp(c);
    try {
      await new Promise((resolve, reject) =>
        sp.appendFile('/append-limit.bin', Buffer.alloc(10), (e) => (e ? reject(e) : resolve())));
      expect(fs.statSync(path.join(root, 'append-limit.bin')).size).toBe(1010);
      await expect(new Promise((resolve, reject) =>
        sp.appendFile('/append-limit.bin', Buffer.alloc(20), (e) => (e ? reject(e) : resolve()))))
        .rejects.toBeTruthy();
      expect(fs.statSync(path.join(root, 'append-limit.bin')).size).toBe(1010);
    } finally {
      c.end();
      for (const x of smallSessions) x.end();
      await new Promise((r) => small.server.close(r));
    }
  });

  it('SETSTAT chmod 与 statvfs 扩展不会破坏会话', async () => {
    await writeFile('/a.txt', Buffer.from('abc'));
    await new Promise((resolve, reject) => sftp.chmod('/a.txt', 0o600, (e) => (e ? reject(e) : resolve())));
    expect(fs.statSync(path.join(root, 'a.txt')).mode & 0o777).toBe(0o600);
    const st2 = await new Promise((resolve, reject) => sftp.stat('/a.txt', (e, st) => (e ? reject(e) : resolve(st))));
    expect(st2.size).toBe(3);
  });
});

describe('buildStatvfsBuffer', () => {
  it('返回 11 个 uint64 的合成容量', async () => {
    const { buildStatvfsBuffer } = await import('../../src/sftp.js');
    const buf = buildStatvfsBuffer();
    expect(buf.length).toBe(88);
    expect(buf.readBigUInt64BE(0)).toBe(4096n);
    // f_namemax 是第 11 个 uint64（偏移 80）；偏移 72 是 f_flag，按 ssh2/OpenSSH 结构应为 0
    expect(buf.readBigUInt64BE(72)).toBe(0n);
    expect(buf.readBigUInt64BE(80)).toBe(255n);
  });
});
