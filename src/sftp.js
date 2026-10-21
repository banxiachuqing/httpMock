// SFTP 服务端：SSH 握手、固定账号密码认证、会话跟踪；SFTP 协议操作见 handleSftp。
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
// ssh2 是 CommonJS 包，其 module.exports 含 require(...) 调用与对象展开，Node ESM 的
// 静态分析识别不出 Server/utils 命名导出（会抛 "does not provide an export named 'Server'"）；
// 故用默认导入（等价于 module.exports）再解构，Node 与 Bun 运行时均可用。
import ssh2 from 'ssh2';
import { MAX_SFTP_FILE_BYTES } from './sftp-fs.js';

const { Server, utils } = ssh2;

const MAX_SESSIONS = 50;

function pushLog(logBuffer, entry) {
  logBuffer?.push({
    id: crypto.randomUUID(),
    timestamp: Date.now(),
    level: entry.level || 'info',
    ...entry,
  });
}

function digest(value) {
  return crypto.createHash('sha256').update(String(value)).digest();
}

function passwordMatches(expected, actual) {
  return crypto.timingSafeEqual(digest(expected), digest(actual));
}

function remoteOf(client) {
  const sock = client?._sock;
  const addr = sock?.remoteAddress || 'unknown';
  return sock?.remotePort ? `${addr}:${sock.remotePort}` : String(addr);
}

// ssh2 1.17 的 ed25519 keygen 有约 1/256 概率产出畸形密钥（DER 前导 0x00 被剥离）；
// 生成后必须用 parseKey 校验并重试，否则 new Server 会抛 "Malformed OpenSSH private key"
export function generateValidHostKey(generate = utils.generateKeyPairSync) {
  for (let i = 0; i < 8; i++) {
    const { private: privateKey } = generate('ed25519');
    if (!(utils.parseKey(privateKey) instanceof Error)) return privateKey;
  }
  throw new Error('failed to generate a valid ed25519 host key');
}

function loadOrCreateHostKeySync(hostKeyPath, logBuffer) {
  try {
    const key = fsSync.readFileSync(hostKeyPath, 'utf8');
    // 用 ssh2 自己的解析器校验，避免「含 PRIVATE KEY 字样但实际不可用」的文件在 Server 构造时崩溃。
    if (!(utils.parseKey(key) instanceof Error)) return key;
    throw new Error('invalid host key file');
  } catch (e) {
    if (e.code !== 'ENOENT') {
      pushLog(logBuffer, { level: 'warn', source: 'sftp', message: `host key 无效，已重新生成: ${e.message}` });
    }
  }
  const privateKey = generateValidHostKey();
  fsSync.mkdirSync(path.dirname(hostKeyPath), { recursive: true });
  fsSync.writeFileSync(hostKeyPath, privateKey, { mode: 0o600 });
  // writeFileSync 的 mode 仅在创建文件时生效；损坏场景下原文件已存在，会沿用旧权限，故强制收紧。
  fsSync.chmodSync(hostKeyPath, 0o600);
  return privateKey;
}

export function createSftpServer({
  port,
  rootDir,
  auth,
  logBuffer,
  hostKeyPath,
  maxFileBytes = MAX_SFTP_FILE_BYTES,
  maxSessions = MAX_SESSIONS,
}) {
  fsSync.mkdirSync(rootDir, { recursive: true });
  const hostKey = loadOrCreateHostKeySync(hostKeyPath, logBuffer);
  const sessions = new Set();

  const server = new Server({ hostKeys: [hostKey] }, (client) => {
    const remote = remoteOf(client);
    // 必须在容量判断之前挂：ssh2 在调用连接回调前已移除 pre-header 静默监听，
    // 超过上限被拒绝的连接同样可能收到畸形包/非 BY_APPLICATION DISCONNECT
    client.on('error', (err) => {
      pushLog(logBuffer, {
        protocol: 'sftp', port, remote, level: 'warn', source: 'sftp',
        message: `client error: ${err?.message || err}`,
      });
      try { client.end(); } catch {}
    });
    if (sessions.size >= maxSessions) {
      pushLog(logBuffer, {
        protocol: 'sftp', port, remote, level: 'warn', event: 'session_rejected',
        status: 'error', code: 'TOO_MANY_SESSIONS',
      });
      client.end();
      return;
    }
    sessions.add(client);
    client.on('close', () => sessions.delete(client));

    let username = null;
    client.on('authentication', (ctx) => {
      if (ctx.method !== 'password') {
        ctx.reject(['password']);
        return;
      }
      const okUser = ctx.username === auth.username;
      const okPass = passwordMatches(auth.password, ctx.password);
      if (okUser && okPass) {
        username = ctx.username;
        pushLog(logBuffer, {
          protocol: 'sftp', port, remote, username, event: 'auth', status: 'ok',
        });
        ctx.accept();
      } else {
        pushLog(logBuffer, {
          protocol: 'sftp', port, remote, username: ctx.username, level: 'warn',
          event: 'auth_failed', status: 'error', code: 'PERMISSION_DENIED',
        });
        ctx.reject(['password']);
      }
    });

    client.on('ready', () => {
      client.on('session', (accept) => {
        const session = accept();
        session.on('shell', (_accept, reject) => reject());
        session.on('exec', (_accept, reject) => reject());
        // sftp subsystem 在 Task 5 注册（本任务只覆盖认证与会话生命周期）
      });
    });
  });

  return { server, sessions };
}

export function buildStatvfsBuffer() {
  const buf = Buffer.alloc(11 * 8);
  const values = [
    4096,          // bsize
    4096,          // frsize
    268435456,     // blocks (1 TiB / 4096)
    134217728,     // bfree (512 GiB / 4096)
    134217728,     // bavail
    1000000,       // files
    500000,        // ffree
    500000,        // favail
    0,             // fsid
    0,             // flag
    255,           // namemax
  ];
  values.forEach((v, i) => buf.writeBigUInt64BE(BigInt(v), i * 8));
  return buf;
}
