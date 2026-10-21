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
  listDir,
  readFileContent,
  writeFileContent,
  mkdirVirtual,
  removeVirtual,
  renameVirtual,
  statVirtual,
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

describe('文件系统操作', () => {
  it('列表：目录优先、按名称排序，中文与空格文件可用', async () => {
    fs.mkdirSync(path.join(root, '报表'));
    fs.writeFileSync(path.join(root, '报表', '2026 年.csv'), 'a,b');
    fs.writeFileSync(path.join(root, '..foo'), 'x');
    const data = await listDir(root, '/');
    expect(data.entries.map((e) => e.name)).toEqual(['报表', '..foo']);
    expect(data.entries[0].type).toBe('dir');
  });

  it('读写文本与二进制；空文件可读可写', async () => {
    await writeFileContent(root, '/a.txt', '你好');
    const text = await readFileContent(root, '/a.txt');
    expect(text).toMatchObject({ content: '你好', binary: false, size: 6 });

    await writeFileContent(root, '/empty.txt', '');
    expect((await readFileContent(root, '/empty.txt')).size).toBe(0);

    await writeFileContent(root, '/b.bin', Buffer.from([0, 1, 2]).toString('base64'), { encoding: 'base64' });
    const bin = await readFileContent(root, '/b.bin', { encoding: 'base64' });
    expect(bin.binary).toBe(true);
    expect(Buffer.from(bin.content, 'base64')).toEqual(Buffer.from([0, 1, 2]));
    const raw = await readFileContent(root, '/b.bin');
    expect(raw.content).toBe(null);
  });

  it('写入自动补建父目录，超过上限抛 FILE_TOO_LARGE', async () => {
    await writeFileContent(root, '/a/b/c.txt', 'x');
    expect(fs.existsSync(path.join(root, 'a', 'b', 'c.txt'))).toBe(true);
    await expect(writeFileContent(root, '/big.bin', 'x'.repeat(33), { maxFileBytes: 32 }))
      .rejects.toThrow(/FILE_TOO_LARGE/);
  });

  // 同 Task 2：Windows 无开发者模式时创建符号链接需要额外权限，只在 POSIX 上跑
  it.skipIf(process.platform === 'win32')('拒绝通过软链写入根外文件', async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'sftp-out-write-'));
    const target = path.join(outside, 'secret.txt');
    fs.writeFileSync(target, 's');
    fs.symlinkSync(target, path.join(root, 'link.txt'));
    try {
      await expect(writeFileContent(root, '/link.txt', 'hacked'))
        .rejects.toThrow(/PERMISSION_DENIED/);
      expect(fs.readFileSync(target, 'utf8')).toBe('s');
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it('mkdir/rename/remove 语义', async () => {
    await mkdirVirtual(root, '/dir');
    fs.writeFileSync(path.join(root, 'dir', 'a.txt'), 'x');
    await renameVirtual(root, '/dir/a.txt', '/dir/b.txt');
    expect(fs.existsSync(path.join(root, 'dir', 'b.txt'))).toBe(true);
    await expect(renameVirtual(root, '/dir/b.txt', '/dir/c.txt', { overwrite: false })).resolves.toBeTruthy();
    await expect(removeVirtual(root, '/dir', { recursive: false })).rejects.toThrow(/DIR_NOT_EMPTY/);
    await removeVirtual(root, '/dir', { recursive: true });
    expect(fs.existsSync(path.join(root, 'dir'))).toBe(false);
  });

  it('statVirtual 返回文件与目录属性', async () => {
    fs.writeFileSync(path.join(root, 'a.txt'), 'abc');
    const st = await statVirtual(root, '/a.txt');
    expect(st).toMatchObject({ isDirectory: false, size: 3 });
    expect((await statVirtual(root, '/')).isDirectory).toBe(true);
  });
});
