// test/unit/sftp-fs.test.js
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  normalizeVirtualPath,
  resolveExisting,
  resolveForCreate,
  ensureRoot,
  SftpFsError,
} from '../../src/sftp-fs.js';

let root;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'sftp-fs-'));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe('normalizeVirtualPath', () => {
  it('归一化绝对路径并保留中文与空格', () => {
    expect(normalizeVirtualPath('/a//b/./c.txt')).toBe('/a/b/c.txt');
    expect(normalizeVirtualPath('/报表/2026 年.csv')).toBe('/报表/2026 年.csv');
  });

  it('反斜杠视为分隔符（兼容 Windows 客户端）', () => {
    expect(normalizeVirtualPath('\\a\\b.txt')).toBe('/a/b.txt');
  });

  it('拒绝逃逸虚拟根', () => {
    expect(() => normalizeVirtualPath('/../etc/passwd')).toThrow(SftpFsError);
    expect(() => normalizeVirtualPath('/a/../../etc')).toThrow(/PERMISSION_DENIED/);
  });

  it('不误杀名字里带 .. 的合法文件', () => {
    expect(normalizeVirtualPath('/a/..foo')).toBe('/a/..foo');
  });

  it('拒绝相对路径、空字节、控制字符与超长路径', () => {
    expect(() => normalizeVirtualPath('a/b')).toThrow(/INVALID_PATH/);
    expect(() => normalizeVirtualPath('/a\0b')).toThrow(/INVALID_PATH/);
    expect(() => normalizeVirtualPath('/a\nb')).toThrow(/INVALID_PATH/);
    expect(() => normalizeVirtualPath('/' + 'a'.repeat(1024))).toThrow(/INVALID_PATH/);
  });
});

describe('路径监狱', () => {
  it('允许根内路径', async () => {
    fs.writeFileSync(path.join(root, 'a.txt'), 'x');
    const r = await resolveExisting(root, '/a.txt');
    expect(r.virtual).toBe('/a.txt');
  });

  // Windows 无开发者模式时创建符号链接需要额外权限；该用例只在 POSIX 上跑（实现本身的 realpath 校验跨平台一致）
  it.skipIf(process.platform === 'win32')('拒绝指向根外的软链', async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'sftp-out-'));
    fs.writeFileSync(path.join(outside, 'secret.txt'), 's');
    fs.symlinkSync(outside, path.join(root, 'link'));
    try {
      await expect(resolveExisting(root, '/link/secret.txt')).rejects.toThrow(/PERMISSION_DENIED/);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it('创建路径时校验最近的已存在祖先', async () => {
    await expect(resolveForCreate(root, '/a/b/c.txt')).rejects.toThrow(/NO_SUCH_FILE/);
    const r = await resolveForCreate(root, '/a/b/c.txt', { createParents: true });
    expect(fs.statSync(path.join(root, 'a', 'b')).isDirectory()).toBe(true);
    expect(r.absolute).toBe(path.join(root, 'a', 'b', 'c.txt'));
  });

  it('ensureRoot 创建并返回真实根路径', async () => {
    const nested = path.join(root, 'x', 'y');
    const real = await ensureRoot(nested);
    expect(fs.realpathSync(nested)).toBe(real);
  });
});
