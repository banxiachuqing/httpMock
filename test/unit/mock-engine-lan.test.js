import { describe, it, expect, afterEach } from 'vitest';
import http from 'node:http';
import { MockEngine, syncMockEngine } from '../../src/mock-engine.js';

const PORT = 19160;
const logBuffer = { push() {} };
const endpoint = { id: 'lan', port: PORT, method: 'GET', path: '/x', statusCode: 200, response: { ok: 1 }, enabled: true };
const ports = [{ port: PORT, enabled: true }];
// undefined 表示 settings 里没有 allowLan 字段（旧 data.json / 新配置）；
// endpoints/ports/services 需齐全：syncMockEngine 会以它们调 start() 重绑
const storeWith = (allowLan) => ({
  config: {
    settings: allowLan === undefined ? {} : { allowLan },
    endpoints: [endpoint],
    ports,
    services: [],
  },
});

let engine;
const boundAddress = () => engine.servers.get(PORT).server.address().address;

afterEach(async () => {
  if (engine) await engine.stop();
});

function get(port, path) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method: 'GET' }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('MockEngine 绑定地址（settings.allowLan）', () => {
  it('开关缺省或关闭时，绑定启动地址', () => {
    engine = new MockEngine({ logBuffer });
    expect(engine.bindHost).toBe('127.0.0.1');
    engine = new MockEngine({ logBuffer, configStore: storeWith(undefined) });
    expect(engine.bindHost).toBe('127.0.0.1');
    engine = new MockEngine({ logBuffer, configStore: storeWith(false) });
    expect(engine.bindHost).toBe('127.0.0.1');
  });

  it('非布尔值不视为开启（与 mcpEnabled 同一口径）', () => {
    for (const bad of ['yes', 1, null]) {
      engine = new MockEngine({ logBuffer, configStore: storeWith(bad) });
      expect(engine.bindHost, `allowLan=${JSON.stringify(bad)}`).toBe('127.0.0.1');
    }
  });

  it('开关开启且启动地址为回环 → 0.0.0.0', () => {
    for (const base of ['127.0.0.1', 'localhost', '::1']) {
      engine = new MockEngine({ logBuffer, bindHost: base, configStore: storeWith(true) });
      expect(engine.bindHost, `base=${base}`).toBe('0.0.0.0');
    }
  });

  it('开关开启但显式指定了非回环启动地址 → 原样保留，MOCK_HOST 既有行为不变', () => {
    for (const base of ['0.0.0.0', '::', '10.0.0.5']) {
      engine = new MockEngine({ logBuffer, bindHost: base, configStore: storeWith(true) });
      expect(engine.bindHost, `base=${base}`).toBe(base);
    }
  });

  it('开关开启时端口真实监听在 0.0.0.0，本机回环仍可访问', async () => {
    engine = new MockEngine({ logBuffer, configStore: storeWith(true) });
    const { failed } = await engine.start([endpoint], ports);
    expect(failed).toEqual([]);
    expect(boundAddress()).toBe('0.0.0.0');
    expect((await get(PORT, '/x')).status).toBe(200);
  });

  it('关闭开关后 syncMockEngine 把端口重绑回回环地址', async () => {
    const cs = storeWith(true);
    engine = new MockEngine({ logBuffer, configStore: cs });
    await engine.start([endpoint], ports);
    expect(boundAddress()).toBe('0.0.0.0');
    cs.config.settings.allowLan = false;
    await syncMockEngine(engine, cs);
    expect(boundAddress()).toBe('127.0.0.1');
    expect((await get(PORT, '/x')).status).toBe(200);
  });
});
