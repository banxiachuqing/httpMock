import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { Client } from 'ssh2';
import { ConfigStore } from '../../src/config-store.js';
import { MockEngine } from '../../src/mock-engine.js';
import { tempDir } from '../helpers/temp-dir.js';

let dir, store, engine, logs;

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

function connect(port) {
  return new Promise((resolve, reject) => {
    const conn = new Client();
    conn.on('ready', () => resolve(conn)).on('error', reject)
      .connect({ host: '127.0.0.1', port, username: 'mock', password: 'mock' });
  });
}

beforeEach(async () => {
  dir = tempDir('mock-sftp-engine-');
  store = new ConfigStore({ storagePath: dir.path });
  await store.load();
  logs = [];
  engine = new MockEngine({
    logBuffer: { push: (e) => logs.push(e) },
    configStore: store,
    bindHost: '127.0.0.1',
  });
});
afterEach(async () => {
  await engine.stop();
  dir.cleanup();
});

describe('MockEngine sftp 端口', () => {
  it('启动绑定、创建虚拟目录与主机密钥，客户端可连接', async () => {
    const port = await freePort();
    const r = await engine.start([], [{
      port, enabled: true, type: 'sftp',
      sftp: { username: 'mock', password: 'mock', rootDir: `port-${port}` },
    }], []);
    expect(r.failed).toEqual([]);
    expect(engine.getStatus()[port].state).toBe('running');
    expect(fs.existsSync(path.join(dir.path, 'sftp', `port-${port}`))).toBe(true);
    expect(fs.existsSync(path.join(dir.path, 'sftp', 'host_key'))).toBe(true);
    const conn = await connect(port);
    conn.end();
  });

  it('stop 关闭监听与活动会话，状态置 stopped', async () => {
    const port = await freePort();
    await engine.start([], [{
      port, enabled: true, type: 'sftp',
      sftp: { username: 'mock', password: 'mock', rootDir: `port-${port}` },
    }], []);
    const conn = await connect(port);
    const closed = new Promise((resolve) => conn.on('close', resolve));
    await engine.stop();
    await closed;
    expect(engine.getStatus()[port].state).toBe('stopped');
    conn.end();
  });

  it('一个 sftp 端口 bind 失败不影响其他端口', async () => {
    const blocker = net.createServer();
    const badPort = await freePort();
    await new Promise((r) => blocker.listen(badPort, '127.0.0.1', r));
    const goodPort = await freePort();
    try {
      const r = await engine.start([], [
        { port: badPort, enabled: true, type: 'sftp', sftp: { username: 'mock', password: 'mock', rootDir: `port-${badPort}` } },
        { port: goodPort, enabled: true, type: 'sftp', sftp: { username: 'mock', password: 'mock', rootDir: `port-${goodPort}` } },
      ], []);
      expect(r.failed.find((f) => f.port === badPort)).toBeTruthy();
      expect(r.running.find((x) => x.port === goodPort)).toBeTruthy();
    } finally {
      await new Promise((r) => blocker.close(r));
    }
  });

  it.each(['..', '.', 'host_key'])('非法 rootDir %s 拒绝绑定', async (rootDir) => {
    const port = await freePort();
    const r = await engine.start([], [{ port, enabled: true, type: 'sftp',
      sftp: { username: 'mock', password: 'mock', rootDir } }], []);
    expect(r.failed.find((f) => f.port === port)?.reason).toBe('INVALID_CONFIG');
  });
});
