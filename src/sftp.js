// SFTP 服务端：SSH 握手、固定账号密码认证、会话跟踪；SFTP 协议操作见 handleSftp。
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
// ssh2 是 CommonJS 包，其 module.exports 含 require(...) 调用与对象展开，Node ESM 的
// 静态分析识别不出 Server/utils 命名导出（会抛 "does not provide an export named 'Server'"）；
// 故用默认导入（等价于 module.exports）再解构，Node 与 Bun 运行时均可用。
import ssh2 from 'ssh2';
import {
  MAX_SFTP_FILE_BYTES, listDir, statVirtual, resolveExisting, resolveForCreate,
  normalizeVirtualPath, SftpFsError,
  mkdirVirtual, removeVirtual, renameVirtual, setStatVirtual,
} from './sftp-fs.js';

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

// 统一处理 parseKey 的单个/数组/异常结果，只返回可交给 Server 的私钥。
function parsePrivateKey(key) {
  try {
    const parsed = utils.parseKey(key);
    const keyInfo = Array.isArray(parsed) ? parsed[0] : parsed;
    if (!keyInfo || typeof keyInfo.isPrivateKey !== 'function' || !keyInfo.isPrivateKey()) return null;
    if (typeof keyInfo.getPrivatePEM !== 'function' || keyInfo.getPrivatePEM() === null) return null;
    return keyInfo;
  } catch {
    return null;
  }
}

// 生成后必须确认得到可用的 RSA 私钥；畸形结果、公钥和其他密钥类型都要重试。
// RSA 2048 可同时协商 ssh-rsa（旧客户端）与 rsa-sha2-256/512（新客户端）。
export function generateValidHostKey(generate = utils.generateKeyPairSync) {
  for (let i = 0; i < 8; i++) {
    const { private: privateKey } = generate('rsa', { bits: 2048 });
    if (parsePrivateKey(privateKey)?.type === 'ssh-rsa') return privateKey;
  }
  throw new Error('failed to generate a valid RSA host key');
}

function loadOrCreateHostKeySync(hostKeyPath, logBuffer, port) {
  let migrating = false;
  try {
    const key = fsSync.readFileSync(hostKeyPath, 'utf8');
    // 无效内容、公钥和其它不可用作主机私钥的结果统一重建，避免 Server 构造时崩溃。
    const keyInfo = parsePrivateKey(key);
    if (!keyInfo) throw new Error('invalid host key file');
    if (keyInfo.type === 'ssh-rsa') return key;
    migrating = true;
  } catch (e) {
    if (e.code !== 'ENOENT') {
      // 带 protocol 才能在协议过滤（sftp）下与其它 sftp 告警一致地显示正文
      pushLog(logBuffer, {
        protocol: 'sftp', port, level: 'warn', source: 'sftp',
        message: `host key 无效，已重新生成: ${e.message}`,
      });
    }
  }
  const privateKey = generateValidHostKey();
  fsSync.mkdirSync(path.dirname(hostKeyPath), { recursive: true });
  fsSync.writeFileSync(hostKeyPath, privateKey, { mode: 0o600 });
  // writeFileSync 的 mode 仅在创建文件时生效；损坏场景下原文件已存在，会沿用旧权限，故强制收紧。
  fsSync.chmodSync(hostKeyPath, 0o600);
  if (migrating) {
    pushLog(logBuffer, {
      protocol: 'sftp', port, level: 'info', source: 'sftp', event: 'host_key_migrated',
      message: 'host key 已迁移为 RSA 以兼容 ssh-rsa，主机指纹已变化',
    });
  }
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
  const hostKey = loadOrCreateHostKeySync(hostKeyPath, logBuffer, port);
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
    let username = null;
    // 非 password 方法（none 探测、publickey 等）被拒时先暂存：
    // ssh2 客户端每次连接都会先发 none 探测，只有连接最终未认证成功才算「认证失败」，
    // 否则正常登录也会被记成 auth_failed。
    let pendingAuthFailure = null;
    client.on('close', () => {
      sessions.delete(client);
      if (!pendingAuthFailure) return;
      pushLog(logBuffer, {
        protocol: 'sftp', port, remote, username: pendingAuthFailure.username, level: 'warn',
        event: 'auth_failed', status: 'error', code: 'PERMISSION_DENIED', method: pendingAuthFailure.method,
      });
      pendingAuthFailure = null;
    });

    client.on('authentication', (ctx) => {
      if (ctx.method !== 'password') {
        pendingAuthFailure = { username: ctx.username, method: ctx.method };
        ctx.reject(['password']);
        return;
      }
      pendingAuthFailure = null;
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
          event: 'auth_failed', status: 'error', code: 'PERMISSION_DENIED', method: 'password',
        });
        ctx.reject(['password']);
      }
    });

    client.on('ready', () => {
      client.on('session', (accept) => {
        const session = accept();
        session.on('shell', (_accept, reject) => reject());
        session.on('exec', (_accept, reject) => reject());
        session.on('sftp', (acceptSftp) => {
          handleSftp(acceptSftp(), {
            port, rootDir, logBuffer, maxFileBytes, username, remote,
          });
        });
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

const S = {
  OK: 0, EOF: 1, NO_SUCH_FILE: 2, PERMISSION_DENIED: 3, FAILURE: 4,
  BAD_MESSAGE: 5, NO_CONNECTION: 6, CONNECTION_LOST: 7, OP_UNSUPPORTED: 8,
};
const F = { READ: 0x1, WRITE: 0x2, APPEND: 0x4, CREAT: 0x8, TRUNC: 0x10, EXCL: 0x20 };
const READDIR_BATCH = 100;

function statusFor(err) {
  switch (err?.code) {
    case 'NO_SUCH_FILE':
    case 'ENOENT': return S.NO_SUCH_FILE;
    case 'PERMISSION_DENIED':
    case 'EACCES':
    case 'EPERM': return S.PERMISSION_DENIED;
    default: return S.FAILURE;
  }
}

function attrsOf(st) {
  const secs = Math.floor((st.mtimeMs ?? Date.now()) / 1000);
  return {
    mode: (st.isDirectory ? 0o040000 : 0o100000) | (st.mode ?? 0o644),
    uid: 0, gid: 0, size: st.size ?? 0, atime: secs, mtime: secs,
  };
}

function longName(entry) {
  const kind = entry.type === 'dir' ? 'd' : '-';
  return `${kind}rwxr-xr-x 1 mock mock ${entry.size} ${new Date(entry.mtimeMs).toISOString().slice(0, 10)} ${entry.name}`;
}

function handleSftp(sftp, ctx) {
  const { port, rootDir, logBuffer, maxFileBytes, username, remote } = ctx;
  const handles = new Map();
  let nextId = 1;

  const alloc = (entry) => {
    const id = nextId++;
    const buf = Buffer.alloc(4);
    buf.writeUInt32BE(id, 0);
    handles.set(buf.toString('hex'), entry);
    return buf;
  };
  const get = (buf) => handles.get(Buffer.from(buf).toString('hex'));
  const take = (buf) => {
    const key = Buffer.from(buf).toString('hex');
    const h = handles.get(key);
    handles.delete(key);
    return h;
  };
  const logOp = (event, vpath, status, startedAt, extra = {}) => {
    pushLog(logBuffer, {
      protocol: 'sftp', port, remote, username, event, path: vpath,
      status, level: status === 'ok' ? 'info' : 'warn',
      durationMs: Date.now() - startedAt, ...extra,
    });
  };
  const replyError = (reqid, err) => {
    sftp.status(reqid, statusFor(err));
  };

  sftp.on('REALPATH', async (reqid, filename) => {
    try {
      const virtual = !filename || filename === '.' ? '/' : normalizeVirtualPath(filename);
      if (virtual !== '/') {
        await resolveForCreate(rootDir, virtual, { createParents: false }).catch((e) => {
          if (e.code === 'NO_SUCH_FILE') return null;
          throw e;
        });
      }
      sftp.name(reqid, [{ filename: virtual, longname: virtual, attrs: {} }]);
    } catch (e) { replyError(reqid, e); }
  });

  const replyStat = async (reqid, filename, follow) => {
    try {
      sftp.attrs(reqid, attrsOf(await statVirtual(rootDir, filename, { follow })));
    } catch (e) { replyError(reqid, e); }
  };
  sftp.on('STAT', (reqid, filename) => replyStat(reqid, filename, true));
  sftp.on('LSTAT', (reqid, filename) => replyStat(reqid, filename, false));

  sftp.on('FSTAT', async (reqid, handleBuf) => {
    const h = get(handleBuf);
    if (!h || h.kind !== 'file') return sftp.status(reqid, S.FAILURE);
    try {
      const st = await h.fh.stat();
      sftp.attrs(reqid, attrsOf({ isDirectory: false, size: st.size, mode: st.mode & 0o777, mtimeMs: st.mtimeMs }));
    } catch { sftp.status(reqid, S.FAILURE); }
  });

  sftp.on('OPENDIR', async (reqid, filename) => {
    try {
      const data = await listDir(rootDir, filename);
      sftp.handle(reqid, alloc({ kind: 'dir', path: data.path, entries: data.entries, index: 0 }));
    } catch (e) { replyError(reqid, e); }
  });

  sftp.on('READDIR', (reqid, handleBuf) => {
    const h = get(handleBuf);
    if (!h || h.kind !== 'dir') return sftp.status(reqid, S.FAILURE);
    if (h.index >= h.entries.length) return sftp.status(reqid, S.EOF);
    const batch = h.entries.slice(h.index, h.index + READDIR_BATCH);
    h.index += batch.length;
    sftp.name(reqid, batch.map((e) => ({
      filename: e.name,
      longname: longName(e),
      attrs: attrsOf({ isDirectory: e.type === 'dir', size: e.size, mode: e.mode, mtimeMs: e.mtimeMs }),
    })));
  });

  sftp.on('OPEN', async (reqid, filename, flags) => {
    const startedAt = Date.now();
    const intent = flags & F.WRITE ? 'upload' : 'download';
    try {
      const vpath = normalizeVirtualPath(filename);
      const isRead = !!(flags & F.READ);
      const isWrite = !!(flags & F.WRITE);
      let openFlags = isRead && isWrite ? fsSync.constants.O_RDWR
        : isWrite ? fsSync.constants.O_WRONLY : fsSync.constants.O_RDONLY;
      if (flags & F.APPEND) openFlags |= fsSync.constants.O_APPEND;
      let absolute;
      if (flags & F.CREAT) {
        const r = await resolveForCreate(rootDir, vpath, { createParents: false });
        absolute = r.absolute;
        openFlags |= fsSync.constants.O_CREAT;
        if (flags & F.TRUNC) openFlags |= fsSync.constants.O_TRUNC;
        if (flags & F.EXCL) openFlags |= fsSync.constants.O_EXCL;
      } else {
        const r = await resolveExisting(rootDir, vpath);
        absolute = r.real;
        if (flags & F.TRUNC) openFlags |= fsSync.constants.O_TRUNC;
      }
      const st = await fs.stat(absolute).catch(() => null);
      if (st?.isDirectory()) throw new SftpFsError('TYPE_MISMATCH', 'is a directory');
      const ls = await fs.lstat(absolute).catch(() => null);
      if (ls?.isSymbolicLink()) throw new SftpFsError('PERMISSION_DENIED', 'symbolic links are not supported');
      const fh = await fs.open(absolute, openFlags, 0o644);
      // APPEND 的限额必须按「文件最终大小」判断，不能只按本 handle 的写入量
      const initialSize = (flags & F.TRUNC) ? 0 : (st?.size ?? 0);
      sftp.handle(reqid, alloc({
        kind: 'file', fh, path: vpath, intent, startedAt,
        bytesRead: 0, bytesWritten: 0, initialSize,
        append: !!(flags & F.APPEND), limitHit: false, failed: false,
      }));
    } catch (e) {
      logOp(intent, filename, 'error', startedAt, { code: e.code || 'FAILURE' });
      replyError(reqid, e);
    }
  });

  sftp.on('READ', (reqid, handleBuf, offset, length) => {
    const h = get(handleBuf);
    if (!h || h.kind !== 'file') return sftp.status(reqid, S.FAILURE);
    // 客户端可请求任意 length；限制单次分配，避免本地客户端误发巨值导致内存压力
    const len = Math.min(length, 256 * 1024);
    const buf = Buffer.alloc(len);
    h.fh.read(buf, 0, len, offset).then(({ bytesRead }) => {
      if (bytesRead === 0) return sftp.status(reqid, S.EOF);
      h.bytesRead += bytesRead;
      sftp.data(reqid, buf.subarray(0, bytesRead));
    }).catch(() => sftp.status(reqid, S.FAILURE));
  });

  sftp.on('CLOSE', (reqid, handleBuf) => {
    const h = take(handleBuf);
    if (!h) return sftp.status(reqid, S.FAILURE);
    if (h.kind === 'dir') return sftp.status(reqid, S.OK);
    h.fh.close().then(() => {
      sftp.status(reqid, S.OK);
      // 失败过的 handle 不再补一条 ok：一个逻辑操作只落一条日志（spec §6）
      if (h.failed) return;
      logOp(h.intent, h.path, 'ok', h.startedAt, {
        bytes: h.intent === 'upload' ? h.bytesWritten : h.bytesRead,
      });
    }).catch(() => {
      sftp.status(reqid, S.FAILURE);
      logOp(h.intent, h.path, 'error', h.startedAt, { code: 'FAILURE' });
    });
  });

  sftp.on('WRITE', (reqid, handleBuf, offset, data) => {
    const h = get(handleBuf);
    if (!h || h.kind !== 'file') return sftp.status(reqid, S.FAILURE);
    const nextTransfer = h.append
      ? h.bytesWritten + data.length
      : Math.max(h.bytesWritten, offset + data.length);
    const nextFileSize = h.append
      ? h.initialSize + nextTransfer
      : Math.max(h.initialSize, offset + data.length);
    if (nextFileSize > maxFileBytes) {
      if (!h.limitHit) {
        h.limitHit = true;
        h.failed = true;
        logOp('upload', h.path, 'error', h.startedAt, { code: 'FILE_TOO_LARGE' });
      }
      return sftp.status(reqid, S.FAILURE);
    }
    h.fh.write(data, 0, data.length, offset).then(() => {
      h.bytesWritten = nextTransfer;
      sftp.status(reqid, S.OK);
    }).catch(() => {
      h.failed = true;
      sftp.status(reqid, S.FAILURE);
    });
  });

  sftp.on('MKDIR', async (reqid, filename) => {
    const startedAt = Date.now();
    try {
      const r = await mkdirVirtual(rootDir, filename);
      sftp.status(reqid, S.OK);
      logOp('mkdir', r.path, 'ok', startedAt);
    } catch (e) {
      replyError(reqid, e);
      logOp('mkdir', filename, 'error', startedAt, { code: e.code || 'FAILURE' });
    }
  });

  sftp.on('RMDIR', async (reqid, filename) => {
    const startedAt = Date.now();
    try {
      const st = await statVirtual(rootDir, filename, { follow: false });
      if (!st.isDirectory) throw new SftpFsError('TYPE_MISMATCH', 'not a directory');
      const r = await removeVirtual(rootDir, filename, { recursive: false });
      sftp.status(reqid, S.OK);
      logOp('rmdir', r.path, 'ok', startedAt);
    } catch (e) {
      replyError(reqid, e);
      logOp('rmdir', filename, 'error', startedAt, { code: e.code || 'FAILURE' });
    }
  });

  sftp.on('REMOVE', async (reqid, filename) => {
    const startedAt = Date.now();
    try {
      const st = await statVirtual(rootDir, filename, { follow: false });
      if (st.isDirectory) throw new SftpFsError('TYPE_MISMATCH', 'is a directory');
      const r = await removeVirtual(rootDir, filename, { recursive: false });
      sftp.status(reqid, S.OK);
      logOp('remove', r.path, 'ok', startedAt);
    } catch (e) {
      replyError(reqid, e);
      logOp('remove', filename, 'error', startedAt, { code: e.code || 'FAILURE' });
    }
  });

  sftp.on('RENAME', async (reqid, from, to) => {
    const startedAt = Date.now();
    try {
      const r = await renameVirtual(rootDir, from, to, { overwrite: true });
      sftp.status(reqid, S.OK);
      logOp('rename', r.from, 'ok', startedAt, { toPath: r.to });
    } catch (e) {
      replyError(reqid, e);
      logOp('rename', from, 'error', startedAt, { toPath: to, code: e.code || 'FAILURE' });
    }
  });

  sftp.on('SETSTAT', async (reqid, filename, attrs) => {
    try {
      await setStatVirtual(rootDir, filename, {
        size: attrs?.size,
        mode: attrs?.mode,
        atime: attrs?.atime ? new Date(attrs.atime * 1000) : undefined,
        mtime: attrs?.mtime ? new Date(attrs.mtime * 1000) : undefined,
      });
      sftp.status(reqid, S.OK);
    } catch (e) { replyError(reqid, e); }
  });

  sftp.on('FSETSTAT', async (reqid, handleBuf, attrs) => {
    const h = get(handleBuf);
    if (!h || h.kind !== 'file') return sftp.status(reqid, S.FAILURE);
    try {
      if (typeof attrs?.size === 'number') await h.fh.truncate(attrs.size);
      if (typeof attrs?.mode === 'number') await h.fh.chmod(attrs.mode & 0o777);
      if (attrs?.atime || attrs?.mtime) {
        await h.fh.utimes(
          attrs.atime ? new Date(attrs.atime * 1000) : new Date(),
          attrs.mtime ? new Date(attrs.mtime * 1000) : new Date(),
        );
      }
      sftp.status(reqid, S.OK);
    } catch { sftp.status(reqid, S.FAILURE); }
  });

  sftp.on('EXTENDED', (reqid, ext) => {
    if (ext === 'statvfs@openssh.com') return sftp.data(reqid, buildStatvfsBuffer());
    sftp.status(reqid, S.OP_UNSUPPORTED);
  });

  sftp.on('close', () => {
    for (const [, h] of handles) {
      if (h.kind === 'file') {
        h.fh.close().catch(() => {});
        const bytes = h.intent === 'upload' ? h.bytesWritten : h.bytesRead;
        if (bytes > 0) {
          logOp(h.intent, h.path, 'error', h.startedAt, { bytes, code: 'CONNECTION_LOST' });
        }
      }
    }
    handles.clear();
  });

  for (const ev of ['READLINK', 'SYMLINK']) {
    sftp.on(ev, (reqid) => sftp.status(reqid, S.OP_UNSUPPORTED));
  }
}
