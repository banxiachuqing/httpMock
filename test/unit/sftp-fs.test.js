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
  assertPathInside,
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

  it('拒绝与根目录同前缀的兄弟目录（root-evil 不算 root 内）', async () => {
    const sibling = `${root}-evil`;
    fs.mkdirSync(sibling, { recursive: true });
    fs.writeFileSync(path.join(sibling, 'x.txt'), 'x');
    try {
      // 虚拟路径不能带 .. 逃出根
      await expect(resolveExisting(root, `/../${path.basename(sibling)}/x.txt`)).rejects.toThrow(/PERMISSION_DENIED/);
      // 前缀边界：兄弟目录只差一个后缀，不在根内
      expect(() => assertPathInside(fs.realpathSync(root), fs.realpathSync(path.join(sibling, 'x.txt'))))
        .toThrow(/PERMISSION_DENIED/);
    } finally {
      fs.rmSync(sibling, { recursive: true, force: true });
    }
  });

  it('ensureRoot 创建并返回真实根路径', async () => {
    const nested = path.join(root, 'x', 'y');
    const real = await ensureRoot(nested);
    expect(fs.realpathSync(nested)).toBe(real);
  });
});

describe('assertPathInside', () => {
  it('根目录本身与根内路径通过', () => {
    expect(() => assertPathInside(root, root)).not.toThrow();
    expect(() => assertPathInside(root, path.join(root, 'a', 'b.txt'))).not.toThrow();
  });

  it('根外路径拒绝', () => {
    expect(() => assertPathInside(root, path.join(root, '..', 'outside.txt'))).toThrow(/PERMISSION_DENIED/);
  });

  it('同前缀兄弟目录拒绝', () => {
    expect(() => assertPathInside(root, `${root}-evil`)).toThrow(/PERMISSION_DENIED/);
    expect(() => assertPathInside(root, path.join(`${root}-evil`, 'x.txt'))).toThrow(/PERMISSION_DENIED/);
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

  // POSIX 语义：remove/rename 作用于链接本身，不解引用目标（否则会误删目标文件）
  it.skipIf(process.platform === 'win32')('删除软链只删链接，目标文件内容保留', async () => {
    fs.writeFileSync(path.join(root, 'target.txt'), 'keep');
    fs.symlinkSync(path.join(root, 'target.txt'), path.join(root, 'link.txt'));
    await removeVirtual(root, '/link.txt');
    expect(fs.existsSync(path.join(root, 'link.txt'))).toBe(false);
    expect(fs.readFileSync(path.join(root, 'target.txt'), 'utf8')).toBe('keep');
  });

  it.skipIf(process.platform === 'win32')('重命名软链移动链接本身，目标文件内容保留', async () => {
    fs.writeFileSync(path.join(root, 'target.txt'), 'keep');
    fs.symlinkSync(path.join(root, 'target.txt'), path.join(root, 'link.txt'));
    await renameVirtual(root, '/link.txt', '/moved.txt');
    expect(fs.existsSync(path.join(root, 'link.txt'))).toBe(false);
    expect(fs.lstatSync(path.join(root, 'moved.txt')).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(path.join(root, 'target.txt'), 'utf8')).toBe('keep');
  });

  it.skipIf(process.platform === 'win32')('删除指向根外的软链只影响链接，根外文件内容不变', async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'sftp-out-rm-'));
    const target = path.join(outside, 'secret.txt');
    fs.writeFileSync(target, 'secret');
    fs.symlinkSync(target, path.join(root, 'out-link.txt'));
    try {
      await removeVirtual(root, '/out-link.txt');
      expect(fs.existsSync(path.join(root, 'out-link.txt'))).toBe(false);
      expect(fs.readFileSync(target, 'utf8')).toBe('secret');
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });
});
