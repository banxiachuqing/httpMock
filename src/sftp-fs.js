// SFTP 虚拟文件系统：路径归一化、路径监狱与文件操作。
// 纯 Node fs 实现，不依赖 ssh2；SFTP 协议层与 REST 层共用同一套解析函数。
import fs from 'node:fs/promises';
import path from 'node:path';

export const MAX_SFTP_FILE_BYTES = 64 * 1024 * 1024;
const MAX_PATH_LENGTH = 1024;

export class SftpFsError extends Error {
  constructor(code, message) {
    // 错误消息统一带错误码前缀：调用方与测试可按消息识别错误类型，code 字段仍是权威来源。
    super(`${code}: ${message}`);
    this.name = 'SftpFsError';
    this.code = code;
  }
}

function invalid(message) {
  return new SftpFsError('INVALID_PATH', message);
}

/** 归一化客户端虚拟路径；拒绝逃逸、控制字符与超长路径。 */
export function normalizeVirtualPath(input) {
  if (typeof input !== 'string') throw invalid('path must be a string');
  if (input.length > MAX_PATH_LENGTH) throw invalid(`path too long (max ${MAX_PATH_LENGTH})`);
  if (input.includes('\0')) throw invalid('path contains NUL');
  if (/[\u0000-\u001f\u007f]/.test(input)) throw invalid('path contains control characters');
  const posixish = input.replace(/\\/g, '/');
  let depth = 0;
  for (const seg of posixish.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (depth === 0) throw new SftpFsError('PERMISSION_DENIED', 'path escapes root');
      depth -= 1;
    } else {
      depth += 1;
    }
  }
  const normalized = path.posix.normalize(posixish);
  if (!normalized.startsWith('/')) throw invalid('path must be absolute');
  return normalized;
}

export function assertPathInside(rootReal, targetReal) {
  if (targetReal !== rootReal && !targetReal.startsWith(rootReal + path.sep)) {
    throw new SftpFsError('PERMISSION_DENIED', 'path escapes root');
  }
}

/** 确保虚拟根存在，返回其真实路径。 */
export async function ensureRoot(root) {
  await fs.mkdir(root, { recursive: true });
  return fs.realpath(root);
}

function absoluteFor(root, virtual) {
  return path.join(root, ...virtual.split('/').filter(Boolean));
}

async function nearestExistingAncestor(start) {
  let cur = start;
  while (true) {
    try {
      return await fs.realpath(cur);
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      const up = path.dirname(cur);
      if (up === cur) throw new SftpFsError('NO_SUCH_FILE', 'root not found');
      cur = up;
    }
  }
}

export async function resolveExisting(root, vpath) {
  const virtual = normalizeVirtualPath(vpath);
  const absolute = absoluteFor(root, virtual);
  const realRoot = await ensureRoot(root);
  let real;
  try {
    real = await fs.realpath(absolute);
  } catch (e) {
    if (e.code === 'ENOENT') throw new SftpFsError('NO_SUCH_FILE', 'no such file');
    throw e;
  }
  assertPathInside(realRoot, real);
  return { virtual, absolute, real };
}

/**
 * 按字面路径解析：只校验父目录的 realpath 在根内，不解引用最终组件。
 * 用于「操作链接本身」的场景（remove/rename 软链），避免误删/误移链接指向的目标文件。
 */
export async function resolveLiteral(root, vpath) {
  const virtual = normalizeVirtualPath(vpath);
  const absolute = absoluteFor(root, virtual);
  const realRoot = await ensureRoot(root);
  const isRoot = path.resolve(absolute) === path.resolve(root);
  if (!isRoot) {
    let realParent;
    try {
      realParent = await fs.realpath(path.dirname(absolute));
    } catch (e) {
      if (e.code === 'ENOENT') throw new SftpFsError('NO_SUCH_FILE', 'parent directory not found');
      throw e;
    }
    assertPathInside(realRoot, realParent);
  }
  return { virtual, absolute };
}

export async function resolveForCreate(root, vpath, { createParents = false } = {}) {
  const virtual = normalizeVirtualPath(vpath);
  const absolute = absoluteFor(root, virtual);
  const realRoot = await ensureRoot(root);
  const parentAbs = path.dirname(absolute);
  let realParent;
  try {
    realParent = await fs.realpath(parentAbs);
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    if (!createParents) throw new SftpFsError('NO_SUCH_FILE', 'parent directory not found');
    const ancestor = await nearestExistingAncestor(parentAbs);
    assertPathInside(realRoot, ancestor);
    await fs.mkdir(parentAbs, { recursive: true });
    realParent = await fs.realpath(parentAbs);
  }
  assertPathInside(realRoot, realParent);
  return { virtual, absolute };
}

export async function statVirtual(root, vpath, { follow = true } = {}) {
  const virtual = normalizeVirtualPath(vpath);
  const absolute = absoluteFor(root, virtual);
  const realRoot = await ensureRoot(root);
  const isRoot = path.resolve(absolute) === path.resolve(root);
  if (!isRoot) {
    const parentReal = await fs.realpath(path.dirname(absolute));
    assertPathInside(realRoot, parentReal);
  }
  let st;
  try {
    st = follow ? await fs.stat(absolute) : await fs.lstat(absolute);
  } catch (e) {
    if (e.code === 'ENOENT') throw new SftpFsError('NO_SUCH_FILE', 'no such file');
    throw e;
  }
  if (follow && !isRoot) {
    assertPathInside(realRoot, await fs.realpath(absolute));
  }
  return {
    path: virtual,
    isDirectory: st.isDirectory(),
    size: st.size,
    mtimeMs: st.mtimeMs,
    mode: st.mode & 0o777,
  };
}

export async function listDir(root, vpath) {
  const { virtual, real } = await resolveExisting(root, vpath);
  const st = await fs.stat(real);
  if (!st.isDirectory()) throw new SftpFsError('NOT_A_DIRECTORY', 'not a directory');
  const dirents = await fs.readdir(real, { withFileTypes: true });
  const entries = [];
  for (const d of dirents) {
    if (d.name === '.' || d.name === '..') continue;
    const st2 = await fs.lstat(path.join(real, d.name));
    entries.push({
      name: d.name,
      type: st2.isDirectory() ? 'dir' : 'file',
      size: st2.size,
      mtimeMs: st2.mtimeMs,
      mode: st2.mode & 0o777,
    });
  }
  entries.sort((a, b) =>
    a.type !== b.type ? (a.type === 'dir' ? -1 : 1) : a.name.localeCompare(b.name, 'zh-CN'));
  return { path: virtual, entries };
}

export async function readFileContent(root, vpath, { encoding = 'utf8', maxFileBytes = MAX_SFTP_FILE_BYTES } = {}) {
  const { virtual, real } = await resolveExisting(root, vpath);
  const st = await fs.stat(real);
  if (!st.isFile()) throw new SftpFsError('TYPE_MISMATCH', 'not a file');
  if (st.size > maxFileBytes) throw new SftpFsError('FILE_TOO_LARGE', 'file too large');
  const buf = await fs.readFile(real);
  const binary = buf.subarray(0, 8192).includes(0);
  const content = encoding === 'base64' ? buf.toString('base64') : (binary ? null : buf.toString('utf8'));
  return { path: virtual, size: buf.length, encoding, binary, content };
}

export async function writeFileContent(root, vpath, content, { encoding = 'utf8', maxFileBytes = MAX_SFTP_FILE_BYTES } = {}) {
  if (typeof content !== 'string') throw new SftpFsError('INVALID_CONTENT', 'content must be a string');
  const buf = Buffer.from(content, encoding === 'base64' ? 'base64' : 'utf8');
  if (buf.length > maxFileBytes) throw new SftpFsError('FILE_TOO_LARGE', `file too large (max ${maxFileBytes} bytes)`);
  const { virtual, absolute } = await resolveForCreate(root, vpath, { createParents: true });
  const ls = await fs.lstat(absolute).catch(() => null);
  if (ls?.isSymbolicLink()) throw new SftpFsError('PERMISSION_DENIED', 'symbolic links are not supported');
  const st = await fs.stat(absolute).catch(() => null);
  if (st?.isDirectory()) throw new SftpFsError('TYPE_MISMATCH', 'target is a directory');
  await fs.writeFile(absolute, buf, { mode: 0o644 });
  return { path: virtual, size: buf.length, mode: 0o644, mtimeMs: Date.now() };
}

export async function mkdirVirtual(root, vpath) {
  const { virtual, absolute } = await resolveForCreate(root, vpath, { createParents: false });
  try {
    await fs.mkdir(absolute, { mode: 0o755 });
  } catch (e) {
    if (e.code === 'EEXIST') throw new SftpFsError('ALREADY_EXISTS', 'already exists');
    if (e.code === 'ENOENT') throw new SftpFsError('NO_SUCH_FILE', 'parent directory not found');
    throw e;
  }
  return { path: virtual, type: 'dir' };
}

export async function removeVirtual(root, vpath, { recursive = false } = {}) {
  const literal = await resolveLiteral(root, vpath);
  const ls = await fs.lstat(literal.absolute).catch((e) => {
    if (e.code === 'ENOENT') throw new SftpFsError('NO_SUCH_FILE', 'no such file');
    throw e;
  });
  // 软链：删除链接本身，不解引用目标（POSIX unlink 语义）
  if (ls.isSymbolicLink()) {
    await fs.unlink(literal.absolute);
    return { path: literal.virtual, deleted: true };
  }
  const { virtual, real } = await resolveExisting(root, vpath);
  const st = await fs.lstat(real);
  if (st.isDirectory()) {
    if (!recursive) {
      const names = await fs.readdir(real);
      if (names.length > 0) throw new SftpFsError('DIR_NOT_EMPTY', 'directory is not empty');
      await fs.rmdir(real);
    } else {
      await fs.rm(real, { recursive: true, force: false });
    }
  } else {
    await fs.unlink(real);
  }
  return { path: virtual, deleted: true };
}

export async function renameVirtual(root, from, to, { overwrite = false } = {}) {
  const srcLiteral = await resolveLiteral(root, from);
  const dst = await resolveForCreate(root, to, { createParents: false });
  const srcStat = await fs.lstat(srcLiteral.absolute).catch((e) => {
    if (e.code === 'ENOENT') throw new SftpFsError('NO_SUCH_FILE', 'no such file');
    throw e;
  });
  if (!overwrite) {
    const exists = await fs.lstat(dst.absolute).then(() => true, (e) => {
      if (e.code === 'ENOENT') return false;
      throw e;
    });
    if (exists) throw new SftpFsError('ALREADY_EXISTS', 'target already exists');
  }
  // 软链：改名作用于链接本身，不解引用目标（POSIX rename 语义）
  const srcPath = srcStat.isSymbolicLink()
    ? srcLiteral.absolute
    : (await resolveExisting(root, from)).real;
  await fs.rename(srcPath, dst.absolute);
  return { from: srcLiteral.virtual, to: dst.virtual };
}

export async function setStatVirtual(root, vpath, attrs = {}) {
  const { virtual, real } = await resolveExisting(root, vpath);
  if (typeof attrs.size === 'number') await fs.truncate(real, attrs.size);
  if (typeof attrs.mode === 'number') await fs.chmod(real, attrs.mode & 0o777);
  if (attrs.atime || attrs.mtime) {
    await fs.utimes(real, attrs.atime ?? new Date(), attrs.mtime ?? new Date());
  }
  return { path: virtual };
}
