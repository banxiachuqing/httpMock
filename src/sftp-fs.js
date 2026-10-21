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
