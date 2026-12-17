# 局域网访问开关实施计划

> **执行要求：** 使用 superpowers:subagent-driven-development（推荐用于多任务）或 superpowers:executing-plans 按任务实施。步骤使用复选框跟踪。

**目标：** 在设置面板加「允许局域网访问」开关，开启后同一网络中的其他设备可通过本机局域网 IP 访问全部 mock 端口，管理界面仍只在本机可用，保存即生效。

**架构：** `MockEngine` 的 `bindHost` 从启动时定死的属性改为 getter：启动地址存为 `baseHost`，每次读取按 `settings.allowLan` 实时求值，因此 `_doStart` 的四处监听与 `/api/sftp/:port/meta` 的读取处都不用改。`PATCH /api/config` 仅在开关值变化时调用既有的 `syncMockEngine` 重监听。新增 `src/network.js` 承载 `listLocalIPv4s`，供启动提示与新接口 `GET /api/lan-addresses` 共用。Tauri 侧不改。

**技术栈：** Node.js 原生 ESM、Express 4、原生 `node:http`、vitest + supertest、零构建前端（原生 ESM）、ego-browser（浏览器验收）。

**设计：** `docs/superpowers/specs/2026-12-16-lan-access-switch-design.md`

## 全局约束

- `settings.allowLan` 为可选布尔：仅 `=== true` 视为开启；缺省即关闭；不改 schema 版本（保持 `3`），默认配置不写入该字段。
- mock 端口实际绑定地址：`allowLan === true` 且启动地址属于 `['127.0.0.1', 'localhost', '::1']` 时为 `'0.0.0.0'`，否则为启动地址。
- 管理界面（控制平面：WebUI、`/api/*`、`/events`、`/mcp`）的监听地址不受开关影响。
- 只有开关值发生变化的 `PATCH /api/config` 才调用 `syncMockEngine`。
- 错误统一用 `AppError(status, code, message)`；新增校验失败返回 `400 INVALID_VALUE`。
- 不修改 `src/api-sftp.js`、`src-tauri/`、WS 服务卡片的地址拼法。
- 新增测试避开本机桌面端占用的端口（`2223-2225`、`5201`、`9200`、`10000`、`11111`、`18081`、`20000`），本计划统一用 `19160`、`19170`、`19171`，浏览器验收另用 `19180`、`2299`。
- 改 `public/` 后必须整树同步 `embed-assets/public/`。
- 代码注释与界面文案用简体中文；`server.js` 启动台提示沿用现有英文风格。
- IDEA 未打开本项目时 IDEA MCP 不可用，命令一律在普通终端执行；`pnpm` 命令统一写成 `set -o pipefail; pnpm … 2>&1 | tail -N`，以退出码判断成败。
- 未经用户另行明确要求，不执行 git commit 或 push；已有未跟踪目录 `.ua/` 不属于本次改动，不得触碰。
- 已知基线失败（与本次改动无关）：`test/unit/mock-engine.test.js` 的「starts a server per unique port and dispatches by method+path」用例写死端口 `18081`，本机桌面端 mock 正监听 `127.0.0.1:18081`，改动前全量即为 `1 failed | 545 passed`。判定回归时以「除该用例外全部通过」为准，并在汇报中如实列出；要取得完整全绿，需在桌面端停用 18081 端口（或退出桌面端）后重跑一次全量。

## 评审重点

- `allowLan` 为非布尔真值（`'yes'`、`1`、`null`）时应被拒绝、引擎视为关闭；由任务 1 步骤 1 与任务 2 步骤 1 的参数化用例覆盖。
- 显式指定非回环启动地址（`0.0.0.0`、具体 IP、`::`）且开关开启时，绑定地址必须原样保留，`MOCK_HOST` 既有行为不得回归；由任务 1 步骤 1 的「非回环启动地址」用例覆盖。
- 值未变的保存（设置面板每次带全部字段）不得触发重监听，否则会掐断 SFTP 会话与 TCP 抓包连接；由任务 2 步骤 1 的「开关值未变」用例覆盖。
- 重绑到 `0.0.0.0` 失败（端口被占用）时，开关值必须照常保存、端口按现有机制标记为启动失败且不影响其他端口；由任务 2 步骤 1 的「重绑失败」用例覆盖。
- 没有非回环 IPv4 的机器（离线、CI）：`listLocalIPv4s()` 返回 `[]`、启动日志不打印「所有网卡」标题、面板显示「未检测到局域网地址」而不是空白；前两项由任务 3 步骤 1 覆盖，面板空态无法稳定复现，由任务 4 步骤 6 的代码审查确认。

迁移存储目录的同一请求里切换开关时联动仍须执行，由任务 2 步骤 1 的「迁移存储目录的同时切换开关」用例覆盖。

---

### Task 1: 引擎按开关求值 mock 端口绑定地址

**文件：**
- 修改：`src/mock-engine.js:25-28`（常量区）、`src/mock-engine.js:136-150`（构造函数）
- 测试：新建 `test/unit/mock-engine-lan.test.js`

**接口：**
- 保持：`new MockEngine({ logBuffer, bindHost = '127.0.0.1', configStore })` 签名不变。
- 新增实例属性：`baseHost: string`，构造参数原值，进程生命周期内不变。
- 变更：`bindHost` 由普通属性变为 getter，返回 `string`，即 mock 端口实际绑定地址。
- 不新增导出；`LOOPBACK_HOSTS`、`LAN_BIND_HOST` 为模块内常量。

- [ ] **步骤 1：先写会失败的测试**

新建 `test/unit/mock-engine-lan.test.js`：

```js
import { describe, it, expect, afterEach } from 'vitest';
import http from 'node:http';
import { MockEngine, syncMockEngine } from '../../src/mock-engine.js';

const PORT = 19160;
const logBuffer = { push() {} };
const endpoint = { id: 'lan', port: PORT, method: 'GET', path: '/x', statusCode: 200, response: { ok: 1 }, enabled: true };
const ports = [{ port: PORT, enabled: true }];
// undefined 表示 settings 里没有 allowLan 字段（旧 data.json / 新配置）
const storeWith = (allowLan) => ({ config: { settings: allowLan === undefined ? {} : { allowLan } } });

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
```

- [ ] **步骤 2：运行测试，确认新意图在旧实现上失败**

运行：

```bash
set -o pipefail; pnpm vitest run test/unit/mock-engine-lan.test.js 2>&1 | tail -60
```

预期：「开关缺省或关闭」「非布尔值」「非回环启动地址」三个用例通过（它们锁定的是不能变的行为，旧实现本来就满足）；「回环 → 0.0.0.0」「端口真实监听」「syncMockEngine 重绑」三个用例失败，`bindHost` 仍是启动地址、`boundAddress()` 仍是 `127.0.0.1`。此步必须记录真实失败，不得先改实现再宣称测试曾经失败。

- [ ] **步骤 3：实现按开关求值的 `bindHost` getter**

在 `src/mock-engine.js` 中：

1. 在 `DEFAULT_MAX_BODY_BYTES` 之后新增两个模块内常量：`LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1'])`（「仅本机」语义的启动地址）与 `LAN_BIND_HOST = '0.0.0.0'`，各带一行中文注释。
2. 构造函数里把 `this.bindHost = bindHost;` 改为 `this.baseHost = bindHost;`，其余字段不动。
3. 在构造函数之后新增 `get bindHost()`：`configStore?.config?.settings?.allowLan !== true` 时返回 `this.baseHost`；否则 `LOOPBACK_HOSTS.has(this.baseHost) ? LAN_BIND_HOST : this.baseHost`。JSDoc 写明「mock 端口实际绑定地址，每次读取实时求值」。
4. 构造函数 JSDoc 的 `bindHost` 参数说明改为「启动地址（启动参数 / MOCK_HOST）；实际绑定地址见 `bindHost` getter」。

`_doStart` 的四处 `this.bindHost` 读取不改。

- [ ] **步骤 4：运行新测试与引擎相关回归，确认转绿**

运行：

```bash
set -o pipefail; pnpm vitest run test/unit/mock-engine-lan.test.js test/unit/mock-engine.test.js test/unit/mock-engine-sftp.test.js test/unit/mock-engine-ws.test.js test/integration/api-sftp.test.js test/integration/api-runtime.test.js 2>&1 | tail -40
```

预期：退出码 0；`mock-engine.test.js` 仅「starts a server per unique port…」一个用例失败（全局约束里的已知基线失败，原因是 18081 被占用），其余全部通过。

- [ ] **步骤 5：检查本任务差异**

运行：

```bash
git diff -- src/mock-engine.js
```

预期：只有常量、构造函数一处赋值、一个 getter 和 JSDoc 的改动，没有触碰 `_doStart`。

---

### Task 2: 设置项 allowLan 的校验、落库与引擎联动

**文件：**
- 修改：`src/api.js:41-48`（`applyConfigSettings`）、`src/api.js:133-195`（`PATCH /api/config`）
- 测试：`test/integration/api-config.test.js`（补 import，文件末尾新增两个 describe）
- 测试：`test/integration/api-sftp.test.js`（补 import，文件末尾新增一个 describe）

**接口：**
- 使用：任务 1 的 `MockEngine.bindHost` getter；既有 `syncMockEngine(mockEngine, configStore)`。
- 产出：`PATCH /api/config` 接受 `settings.allowLan: boolean`，非布尔返回 `400 INVALID_VALUE`、消息 `allowLan must be a boolean`；从未设置过时响应里没有该字段。
- 产出：`GET /api/sftp/:port/meta` 的 `host` 反映 mock 端口实际绑定地址（代码不改，由 getter 带来）。

- [ ] **步骤 1：先写会失败的测试**

在 `test/integration/api-config.test.js` 顶部把 vitest 的引入改为含 `vi`，并新增：

```js
import http from 'node:http';
import { MockEngine } from '../../src/mock-engine.js';
import { LogBuffer } from '../../src/log-buffer.js';
```

文件末尾新增：

```js
describe('PATCH /api/config — allowLan', () => {
  it('接受布尔值并持久化（重新加载后仍为 true）', async () => {
    const r = await ctx.request.patch('/api/config').send({ settings: { allowLan: true } });
    expect(r.status).toBe(200);
    expect(r.body.settings.allowLan).toBe(true);
    expect(store.config.settings.allowLan).toBe(true);
    const reloaded = new ConfigStore({ storagePath: dir.path });
    await reloaded.load();
    expect(reloaded.config.settings.allowLan).toBe(true);
  });

  it('拒绝非布尔值 400 INVALID_VALUE', async () => {
    for (const bad of ['yes', 1, null, [], {}]) {
      const r = await ctx.request.patch('/api/config').send({ settings: { allowLan: bad } });
      expect(r.status, `value ${JSON.stringify(bad)}`).toBe(400);
      expect(r.body.code, `value ${JSON.stringify(bad)}`).toBe('INVALID_VALUE');
    }
  });

  it('新配置不含 allowLan（缺省即关闭），不改 schema 版本', async () => {
    const cfg = await ctx.request.get('/api/config');
    expect(cfg.body.settings.allowLan).toBeUndefined();
    expect(cfg.body.version).toBe(3);
  });

  it('未传 allowLan 的保存保持原值', async () => {
    await ctx.request.patch('/api/config').send({ settings: { allowLan: true } });
    const r = await ctx.request.patch('/api/config').send({ settings: { theme: 'light' } });
    expect(r.body.settings.allowLan).toBe(true);
    expect(r.body.settings.theme).toBe('light');
  });
});

describe('PATCH /api/config — allowLan 联动引擎', () => {
  const PORT = 19170;
  let rtDir, rtStore, rtEngine, rtCtx;

  beforeEach(async () => {
    rtDir = tempDir('mock-lan-rt-');
    rtStore = new ConfigStore({ storagePath: rtDir.path });
    await rtStore.load();
    rtEngine = new MockEngine({ logBuffer: new LogBuffer(10), configStore: rtStore });
    rtCtx = buildApp({
      storagePath: rtDir.path,
      configStore: rtStore,
      logBuffer: { push: () => {}, subscribe: () => () => {} },
      mockEngine: rtEngine,
    });
    await rtCtx.request.post('/api/endpoints').send({ port: PORT, method: 'GET', path: '/a', statusCode: 200, response: { ok: 1 } });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rtEngine.stop();
    rtDir.cleanup();
  });

  const boundAddress = () => rtEngine.servers.get(PORT).server.address().address;

  it('引擎运行中打开开关 → 立即重监听到 0.0.0.0', async () => {
    await rtCtx.request.post('/api/runtime/start');
    expect(boundAddress()).toBe('127.0.0.1');
    const r = await rtCtx.request.patch('/api/config').send({ settings: { allowLan: true } });
    expect(r.status).toBe(200);
    expect(boundAddress()).toBe('0.0.0.0');
    expect(rtEngine.running).toBe(true);
  });

  it('引擎运行中关闭开关 → 回到 127.0.0.1', async () => {
    await rtCtx.request.patch('/api/config').send({ settings: { allowLan: true } });
    await rtCtx.request.post('/api/runtime/start');
    expect(boundAddress()).toBe('0.0.0.0');
    await rtCtx.request.patch('/api/config').send({ settings: { allowLan: false } });
    expect(boundAddress()).toBe('127.0.0.1');
  });

  it('开关值未变的保存不触发重监听（不掐断 SFTP/TCP 连接）', async () => {
    await rtCtx.request.patch('/api/config').send({ settings: { allowLan: true } });
    await rtCtx.request.post('/api/runtime/start');
    const spy = vi.spyOn(rtEngine, 'start');
    // 设置面板每次保存都会带上全部字段
    await rtCtx.request.patch('/api/config').send({ settings: { allowLan: true, theme: 'light', maxBodyBytes: 1024 } });
    expect(spy).not.toHaveBeenCalled();
    await rtCtx.request.patch('/api/config').send({ settings: { allowLan: false } });
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('引擎未运行时切换：不启动引擎，下次启动按新地址监听', async () => {
    const r = await rtCtx.request.patch('/api/config').send({ settings: { allowLan: true } });
    expect(r.status).toBe(200);
    expect(rtEngine.running).toBe(false);
    await rtCtx.request.post('/api/runtime/start');
    expect(boundAddress()).toBe('0.0.0.0');
  });

  it('迁移存储目录的同时切换开关，同样联动重监听', async () => {
    await rtCtx.request.post('/api/runtime/start');
    const target = tempDir('mock-lan-target-');
    try {
      const r = await rtCtx.request.patch('/api/config').send({ settings: { storagePath: target.path, allowLan: true } });
      expect(r.status).toBe(200);
      expect(boundAddress()).toBe('0.0.0.0');
    } finally {
      target.cleanup();
    }
  });

  it('重绑到 0.0.0.0 失败（端口被占）时：开关值照常保存，端口标记失败，其他端口不受影响', async () => {
    const blockedPort = 19171;
    // 占住 0.0.0.0 上的该端口：开关打开后的 0.0.0.0 绑定在各平台都会失败
    // （回环绑定在 macOS 上可与它并存，不影响本用例）
    const blocker = http.createServer();
    await new Promise((resolve) => blocker.listen(blockedPort, '0.0.0.0', resolve));
    try {
      await rtCtx.request.post('/api/endpoints').send({ port: blockedPort, method: 'GET', path: '/b', statusCode: 200, response: { ok: 1 } });
      await rtCtx.request.post('/api/runtime/start');
      const r = await rtCtx.request.patch('/api/config').send({ settings: { allowLan: true } });
      expect(r.status).toBe(200);
      expect(r.body.settings.allowLan).toBe(true);
      expect(rtStore.config.settings.allowLan).toBe(true);
      expect(rtEngine.getStatus()[blockedPort]).toEqual({ state: 'failed', reason: 'EADDRINUSE' });
      expect(boundAddress()).toBe('0.0.0.0');
    } finally {
      await new Promise((res) => blocker.close(res));
    }
  });
});
```

在 `test/integration/api-sftp.test.js` 顶部新增 `import { MockEngine } from '../../src/mock-engine.js';`，文件末尾新增：

```js
describe('SFTP meta — 局域网开关', () => {
  it('allowLan 开启后 meta.host 为 0.0.0.0（SFTP 页据此显示局域网可见提示）', async () => {
    const engine = new MockEngine({ logBuffer: { push() {} }, configStore: store });
    const withEngine = buildApp({
      storagePath: dir.path,
      configStore: store,
      logBuffer: { push: () => {}, subscribe: () => () => {} },
      mockEngine: engine,
    });
    try {
      expect((await withEngine.request.get('/api/sftp/2222/meta')).body.host).toBe('127.0.0.1');
      const r = await withEngine.request.patch('/api/config').send({ settings: { allowLan: true } });
      expect(r.status).toBe(200);
      expect((await withEngine.request.get('/api/sftp/2222/meta')).body.host).toBe('0.0.0.0');
    } finally {
      await engine.stop();
    }
  });
});
```

- [ ] **步骤 2：运行测试，确认新意图在旧实现上失败**

运行：

```bash
set -o pipefail; pnpm vitest run test/integration/api-config.test.js test/integration/api-sftp.test.js 2>&1 | tail -80
```

预期：两个新 describe 里除「新配置不含 allowLan…」外全部失败——`allowLan` 被静默忽略（非布尔值返回 200、响应里没有该字段）、绑定地址始终是 `127.0.0.1`、`meta.host` 始终是 `127.0.0.1`。原有用例保持通过。

- [ ] **步骤 3：实现校验、落库与联动**

在 `src/api.js` 中：

1. `applyConfigSettings` 在 `mcpEnabled` 那行之后新增一行：`settings.allowLan !== undefined` 时写入 `cfg.settings.allowLan = settings.allowLan === true`。
2. `PATCH /api/config` 在 `mcpEnabled` 校验之后新增校验：`settings.allowLan !== undefined && typeof settings.allowLan !== 'boolean'` 时抛 `AppError(400, 'INVALID_VALUE', 'allowLan must be a boolean')`。
3. 在 `const migrating = …` 之前记录 `const lanWasOn = configStore.config.settings.allowLan === true;`。
4. 在迁移/普通保存的 `if…else` 之后、`notifyConfigChange();` 之前新增：当 `(configStore.config.settings.allowLan === true) !== lanWasOn` 时 `await syncMockEngine(mockEngine, configStore);`，并附中文注释说明「仅值变化时联动：设置面板每次保存都带全部字段，无谓重绑会掐断 SFTP/TCP 连接；引擎未运行时 `syncMockEngine` 自行跳过」。

- [ ] **步骤 4：运行两个测试文件确认转绿**

运行：

```bash
set -o pipefail; pnpm vitest run test/integration/api-config.test.js test/integration/api-sftp.test.js 2>&1 | tail -40
```

预期：退出码 0，两个文件全部用例通过。

- [ ] **步骤 5：运行依赖 `PATCH /api/config` 的回归**

运行：

```bash
set -o pipefail; pnpm vitest run test/integration/mcp-http.test.js test/integration/desktop-mode.test.js test/integration/api.test.js test/integration/api-sftp.test.js 2>&1 | tail -30
```

预期：退出码 0，全部通过。

---

### Task 3: 局域网地址接口与启动提示

**文件：**
- 新建：`src/network.js`
- 修改：`server.js:3`（移除 `node:os` 引入）、`server.js:17-27`（移除本地 `listLocalIPv4s`）、`server.js:99-116`（启动提示）
- 修改：`src/api.js`（引入 `listLocalIPv4s`；`/api/health` 路由之后新增路由）
- 测试：新建 `test/unit/network.test.js`、新建 `test/integration/api-lan-addresses.test.js`
- 测试：`test/integration/server-startup.test.js`（补 import，文件末尾新增一个 describe）

**接口：**
- 产出：`listLocalIPv4s(): { name: string, address: string }[]`，导出自 `src/network.js`；非回环 IPv4，顺序与 `os.networkInterfaces()` 一致；没有则为 `[]`。
- 产出：`GET /api/lan-addresses` → `200`，响应 `{ addresses: { name: string, address: string }[] }`。

- [ ] **步骤 1：先写会失败的测试**

新建 `test/unit/network.test.js`：

```js
import { describe, it, expect, vi, afterEach } from 'vitest';
import os from 'node:os';
import { listLocalIPv4s } from '../../src/network.js';

afterEach(() => vi.restoreAllMocks());

describe('listLocalIPv4s', () => {
  it('只返回非回环 IPv4，带网卡名，顺序与系统一致', () => {
    vi.spyOn(os, 'networkInterfaces').mockReturnValue({
      lo1: [
        { family: 'IPv4', address: '127.0.0.1', internal: true },
        { family: 'IPv6', address: '::1', internal: true },
      ],
      en0: [
        { family: 'IPv4', address: '10.100.2.31', internal: false },
        { family: 'IPv6', address: 'fe80::1', internal: false },
      ],
      utun3: [{ family: 'IPv6', address: 'fd00::1', internal: false }],
    });
    expect(listLocalIPv4s()).toEqual([{ name: 'en0', address: '10.100.2.31' }]);
  });

  it('没有任何非回环 IPv4（离线 / CI）时返回空数组', () => {
    vi.spyOn(os, 'networkInterfaces').mockReturnValue({
      lo0: [{ family: 'IPv4', address: '127.0.0.1', internal: true }],
    });
    expect(listLocalIPv4s()).toEqual([]);
  });
});
```

新建 `test/integration/api-lan-addresses.test.js`：

```js
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { ConfigStore } from '../../src/config-store.js';
import { buildApp } from '../helpers/test-server.js';
import { tempDir } from '../helpers/temp-dir.js';

let dir, store, ctx;

beforeEach(async () => {
  dir = tempDir('mock-lan-api-');
  store = new ConfigStore({ storagePath: dir.path });
  await store.load();
  ctx = buildApp({
    storagePath: dir.path,
    configStore: store,
    logBuffer: { push: () => {}, subscribe: () => () => {} },
    mockEngine: { running: false, start: async () => ({}), stop: async () => {}, getStatus: () => ({}), servers: new Map() },
  });
});

afterEach(() => dir.cleanup());

describe('GET /api/lan-addresses', () => {
  it('返回非回环 IPv4 地址与网卡名', async () => {
    const r = await ctx.request.get('/api/lan-addresses');
    expect(r.status).toBe(200);
    expect(Array.isArray(r.body.addresses)).toBe(true);
    expect(Object.keys(r.body)).toEqual(['addresses']);
    for (const a of r.body.addresses) {
      expect(a.name).toEqual(expect.any(String));
      expect(a.address).toMatch(/^\d{1,3}(\.\d{1,3}){3}$/);
      expect(a.address).not.toBe('127.0.0.1');
    }
  });
});
```

在 `test/integration/server-startup.test.js` 中：vitest 的引入加 `vi`，新增 `import os from 'node:os';` 与 `import { ConfigStore } from '../../src/config-store.js';`，并在第一个 `describe('startServer', …)` 之前加入辅助代码，文件末尾新增 describe：

```js
const LAN_IFACES = { en0: [{ family: 'IPv4', address: '10.100.2.31', internal: false }] };
const mockInterfaces = (ifaces) => vi.spyOn(os, 'networkInterfaces').mockReturnValue(ifaces);

// 启动一次 server 并收集期间的 console.log 行（启动提示）
async function startupLines(storagePath) {
  const lines = [];
  const logSpy = vi.spyOn(console, 'log').mockImplementation((m) => lines.push(String(m)));
  try {
    handle = await startServer({ storagePath, uiPort: 0, openBrowser: false });
  } finally {
    logSpy.mockRestore();
  }
  return lines;
}

async function seedAllowLan(storagePath) {
  const store = new ConfigStore({ storagePath });
  await store.load();
  await store.update((cfg) => {
    cfg.settings.allowLan = true;
    return cfg;
  });
}
```

```js
describe('startServer 启动提示 — 局域网访问', () => {
  afterEach(() => vi.restoreAllMocks());

  it('mock 端口监听所有网卡时，列出其他设备可用的局域网地址', async () => {
    dir = tempDir('mock-srv-');
    await seedAllowLan(dir.path);
    mockInterfaces(LAN_IFACES);
    const lines = await startupLines(dir.path);
    expect(lines).toContainEqual(expect.stringContaining('mock ports listen on all interfaces'));
    expect(lines).toContainEqual(expect.stringContaining('http://10.100.2.31:<mock port>  (en0)'));
  });

  it('仅本机监听时，提示去设置里打开开关', async () => {
    dir = tempDir('mock-srv-');
    mockInterfaces(LAN_IFACES);
    const lines = await startupLines(dir.path);
    expect(lines).toContainEqual(expect.stringContaining('turn on "允许局域网访问" in Settings'));
    expect(lines.some((l) => l.includes('mock ports listen on all interfaces'))).toBe(false);
  });

  it('没有局域网地址时不打印「所有网卡」标题', async () => {
    dir = tempDir('mock-srv-');
    await seedAllowLan(dir.path);
    mockInterfaces({});
    const lines = await startupLines(dir.path);
    expect(lines.some((l) => l.includes('mock ports listen on all interfaces'))).toBe(false);
  });
});
```

- [ ] **步骤 2：运行测试，确认新意图在旧实现上失败**

运行：

```bash
set -o pipefail; pnpm vitest run test/unit/network.test.js test/integration/api-lan-addresses.test.js test/integration/server-startup.test.js 2>&1 | tail -60
```

预期：`network.test.js` 与 `api-lan-addresses.test.js` 整体失败（找不到 `./src/network.js`、路由返回 404）；`server-startup.test.js` 新增三个用例失败（没有新提示文案），原有两个用例通过。

- [ ] **步骤 3：新建 `src/network.js` 并接入 `server.js` 与 `api.js`**

1. 新建 `src/network.js`：`import os from 'node:os'`，导出 `listLocalIPv4s()`，函数体原样从 `server.js:18-27` 挪入，JSDoc 写「非回环 IPv4 地址列表 `[{ name, address }]`，启动提示与 `/api/lan-addresses` 共用；离线时为空数组」。
2. `server.js`：删除 `import os from 'node:os'` 与本地 `listLocalIPv4s`，改为 `import { listLocalIPv4s } from './src/network.js';`。
3. `server.js` 启动提示改成下面这样（第 2、3 条提示文案与新增的最后一段是固定文案，逐字照写）：

```js
  // Print connection hints
  console.log(`[mock-server] WebUI bound to http://${finalHost}:${port}`);
  const lanIps = listLocalIPv4s();
  if (finalHost === '127.0.0.1') {
    console.log('[mock-server]   → accessible at: http://127.0.0.1:' + port);
    if (lanIps.length > 0) {
      console.log('[mock-server]   → other devices on your LAN cannot reach 127.0.0.1.');
      console.log('[mock-server]   → to let other devices reach your mock ports, turn on "允许局域网访问" in Settings');
      console.log('[mock-server]     or restart with: MOCK_HOST=0.0.0.0 pnpm start (exposes the WebUI too)');
      for (const { name, address } of lanIps) {
        console.log(`[mock-server]     (your ${name}: ${address})`);
      }
    }
  } else {
    console.log('[mock-server]   → accessible at: http://' + finalHost + ':' + port);
    for (const { name, address } of lanIps) {
      console.log(`[mock-server]     also: http://${address}:${port}  (${name})`);
    }
  }
  // mock 端口监听在所有网卡时（设置开关或 MOCK_HOST=0.0.0.0），列出其他设备可用的地址
  if (mockEngine.bindHost === '0.0.0.0' && lanIps.length > 0) {
    console.log('[mock-server]   → mock ports listen on all interfaces; other devices on your LAN can reach them at:');
    for (const { name, address } of lanIps) {
      console.log(`[mock-server]     http://${address}:<mock port>  (${name})`);
    }
  }
```

4. `src/api.js`：新增 `import { listLocalIPv4s } from './network.js';`；在 `/api/health` 路由之后新增 `app.get('/api/lan-addresses', (_req, res) => res.json({ addresses: listLocalIPv4s() }));`，并加中文注释说明用途（设置面板「允许局域网访问」开启时展示）。

- [ ] **步骤 4：运行本任务测试确认转绿**

运行：

```bash
set -o pipefail; pnpm vitest run test/unit/network.test.js test/integration/api-lan-addresses.test.js test/integration/server-startup.test.js 2>&1 | tail -40
```

预期：退出码 0，三个文件全部用例通过。

---

### Task 4: 设置面板开关与局域网地址展示

**文件：**
- 修改：`public/index.html:665-684`（在「请求体大小上限」与「MCP Server」两项之间插入）
- 修改：`public/app.js:26-36`（api 客户端）、`public/app.js:355-363`（`els`）、`public/app.js:1765-1774`（`openSettings`）、`public/app.js:1778-1814`（新增 `syncLanExample`、改 `saveSettings`）、`public/app.js:1859`（事件接线）
- 同步：`embed-assets/public/`

**接口：**
- 使用：任务 2 的 `settings.allowLan`；任务 3 的 `GET /api/lan-addresses`。
- 产出（仅前端内部使用）：`api.getLanAddresses()` → `Promise<{ addresses: { name: string, address: string }[] }>`；`els.lanToggle`（`#settingsLan`）、`els.lanExample`（`#settingsLanExample`）、`els.lanAddrs`（`#settingsLanAddrs`）；`syncLanExample(): Promise<void>`。

- [ ] **步骤 1：在 `public/index.html` 加入开关（固定文案，逐字照写）**

在「请求体大小上限」那个 `div.field` 之后、MCP Server 的 `div.field.field-wide` 之前插入：

```html
        <div class="field field-wide">
          <label class="toggle" for="settingsLan">
            <input type="checkbox" id="settingsLan" />
            <span class="toggle-label">允许局域网访问</span>
          </label>
          <p class="field-hint">开启后，同一网络中的其他设备可以访问全部 mock 端口（HTTP / WS / TCP / UDP / Syslog / SFTP）；管理界面仍只能在本机打开。保存后立即生效。</p>
          <div id="settingsLanExample" hidden>
            <p class="field-hint">本机局域网地址：</p>
            <p class="field-hint mono" id="settingsLanAddrs"></p>
            <p class="field-hint">其他设备通过 <span class="mono">http://&lt;局域网地址&gt;:&lt;端口&gt;</span> 访问。SFTP 端口的凭据与文件也会对局域网可见。</p>
          </div>
        </div>
```

- [ ] **步骤 2：在 `public/app.js` 接线**

1. api 客户端在 `patchConfig` 之后新增 `getLanAddresses()`，请求 `/api/lan-addresses` 并返回 JSON，写法与 `getConfig` 一致。
2. `els` 在 `mcpToggle` 之前新增三个引用：`lanToggle: $("#settingsLan")`、`lanExample: $("#settingsLanExample")`、`lanAddrs: $("#settingsLanAddrs")`。
3. `openSettings` 在 `els.mcpToggle.checked = …` 之前新增 `els.lanToggle.checked = state.config.settings.allowLan === true;`，在 `syncMcpExample();` 之后新增 `syncLanExample();`。
4. 在 `syncMcpExample` 之后新增 `async function syncLanExample()`，行为：
   - 开关关闭：`els.lanExample.hidden = true` 后直接返回。
   - 开关开启：显示说明块，`els.lanAddrs.textContent` 先置为「正在获取…」，再 `await api.getLanAddresses()`。
   - 拿到结果后，若开关已被关掉则不再写入；地址非空时显示为「`10.0.0.1（en0）`、`10.0.0.2（en1）`」这种以「、」连接的形式，为空时显示「未检测到局域网地址（本机可能未接入网络）」。
   - 请求抛错时显示「局域网地址获取失败，请刷新页面重试」，不向上抛。
   - 函数上方加中文注释，说明这块地址是给用户填到其他设备上的，参照 `syncMcpExample` 的做法。
5. `saveSettings`：`api.patchConfig({...})` 里新增 `allowLan: els.lanToggle.checked`；`closeSettings();` 之后、`flash(...)` 之前新增 `await refreshRuntimeStatus();`，让重监听结果立即显示而不用等 5 秒轮询。
6. 事件区在 `els.mcpToggle.addEventListener("change", syncMcpExample);` 之后新增 `els.lanToggle.addEventListener("change", syncLanExample);`。

代码风格跟随 `public/app.js` 现状（双引号、分号），不要顺手格式化无关代码。

- [ ] **步骤 3：同步 `embed-assets/public/`**

运行（与 `build.mjs` 的「整树覆盖，含删除已移除文件」保持一致）：

```bash
node -e "const fs=require('node:fs');fs.rmSync('embed-assets/public',{recursive:true,force:true});fs.cpSync('public','embed-assets/public',{recursive:true});console.log('Synced public/ → embed-assets/public/')" && diff -rq public embed-assets/public && echo "embed-assets 与 public 一致"
```

预期：打印「Synced…」与「embed-assets 与 public 一致」。

- [ ] **步骤 4：启动隔离的验收环境**

用临时 HOME 启动开发版，数据目录与端口回退都不影响正在运行的桌面端（5050 被占会回退到 5051）：

```bash
unset http_proxy https_proxy all_proxy HTTP_PROXY HTTPS_PROXY ALL_PROXY
export LAN_HOME=$(mktemp -d /tmp/mock-lan-verify.XXXXXX)
HOME="$LAN_HOME" MOCK_HEADLESS=1 node server.js >"$LAN_HOME/server.log" 2>&1 &
echo $! >"$LAN_HOME/pid"
for i in $(seq 1 40); do grep -q "WebUI bound" "$LAN_HOME/server.log" 2>/dev/null && break; kill -0 "$(cat "$LAN_HOME/pid")" 2>/dev/null || break; perl -e 'select(undef,undef,undef,0.25)'; done
grep -E "WebUI bound|LAN|局域网|Failed" "$LAN_HOME/server.log" | head -8; echo "pid=$(cat "$LAN_HOME/pid") home=$LAN_HOME"
```

（若所用终端工具支持后台模式，改用后台模式启动 `node server.js`，效果等同。）预期：日志出现 `[mock-server] WebUI bound to http://127.0.0.1:<端口>` 与指向设置开关的新提示；把 `<端口>` 记为 `U`。

- [ ] **步骤 5：用 ego-browser 以用户视角验收**

先加载 ego-browser 技能。打开 `http://127.0.0.1:U/`，新建 HTTP 端口 `19180` 与端点 `GET /ping`（响应 `{"ok":true}`），再新建一个 SFTP 端口 `2299`，启动引擎。逐项检查，每项都要有结论，截图放系统临时目录：

1. 打开设置弹窗：开关默认关闭、说明块隐藏；开关位于「请求体大小上限」与「MCP Server」之间，对齐与间距和相邻项一致。
2. 打开开关但不保存：说明块出现并显示本机局域网地址与网卡名；用页面内测量确认说明块在开关下方、没有溢出弹窗、文本没有被截断。
3. 点「保存」：抓到的 `PATCH /api/config` 请求体含 `allowLan: true` 且响应 200；保存后不等 5 秒轮询就出现一次 `GET /api/runtime/status`；页面提示「已保存 · 立即生效」。
4. 重新打开设置：开关保持打开、地址仍显示（回填正确）。
5. 进入 SFTP 端口 `2299` 的页面：出现「当前服务绑定在非本机地址，SFTP 凭据与虚拟目录对局域网可见」提示。
6. 浏览器控制台无报错；全部网络请求无 4xx/5xx。
7. 暗色与亮色两套主题、1440 与 1920 两种宽度各截图看一遍，无错位、无换行挤压。
8. 关闭开关并保存：`lsof -iTCP:19180 -sTCP:LISTEN -P -n` 显示 `127.0.0.1:19180`；SFTP 页提示消失。

任何一项不通过都要先修再复验；确实无法验证的项必须在汇报里写明「未验证」，不得默认通过。

- [ ] **步骤 6：端到端局域网验证与代码审查**

1. 打开开关并保存后运行（`U` 为步骤 4 的端口）：

```bash
IP=$(curl -s --noproxy '*' "http://127.0.0.1:$U/api/lan-addresses" | python3 -I -c 'import sys,json;a=json.load(sys.stdin)["addresses"];print(a[0]["address"] if a else "")')
echo "局域网 IP=$IP"
lsof -iTCP:19180 -sTCP:LISTEN -P -n | awk 'NR>1{print $9}'
curl -s --noproxy '*' -m 5 -o /dev/null -w 'mock 端口经局域网 IP -> HTTP %{http_code}\n' "http://$IP:19180/ping"
curl -s --noproxy '*' -m 5 -o /dev/null -w '管理接口经局域网 IP -> HTTP %{http_code}\n' "http://$IP:$U/api/config" || echo "管理接口经局域网 IP -> 连接被拒（exit=$?）"
curl -s --noproxy '*' -m 5 -o /dev/null -w '管理接口经回环 -> HTTP %{http_code}\n' "http://127.0.0.1:$U/api/config"
```

预期：监听地址为 `*:19180`；mock 端口经局域网 IP 返回 200；管理接口经局域网 IP 连接被拒（非 200）；管理接口经回环返回 200。本机没有局域网 IP 时，如实写明「端到端局域网验证未做」。

2. 代码审查确认空态与失败态分支：`syncLanExample` 在地址数组为空时显示「未检测到…」，请求失败时显示「获取失败…」且不影响保存。

- [ ] **步骤 7：独立审查者复验**

由没有参与实现的审查者重复步骤 5 的第 1–7 项与步骤 6，重点看界面观感与请求参数，并另给结论。

- [ ] **步骤 8：清理验收环境**

```bash
kill "$(cat "$LAN_HOME/pid")" 2>/dev/null; rm -rf "$LAN_HOME"; lsof -iTCP -sTCP:LISTEN -P -n | grep -E ':(19180|2299)\b' || echo "验收端口已释放"
```

预期：打印「验收端口已释放」。

---

### Task 5: 文档同步与全量回归

**文件：**
- 修改：`CLAUDE.md:62-64`（环境变量段）、`CLAUDE.md:117` 与 `CLAUDE.md:126`（模块职责表）、`CLAUDE.md:181` 之后（关键不变量）
- 修改：`README.md:9-22`（特性列表）、`README.md:83` 之前（「使用」小节末尾）

- [ ] **步骤 1：同步 `CLAUDE.md`**

1. `MOCK_HOST` 一行改为：`` - `MOCK_HOST` — bind host（默认 `127.0.0.1`；设为 `0.0.0.0` 会连管理界面一起对局域网开放，只让 mock 端口对外请用设置开关 `settings.allowLan`） ``
2. 「请求体大小上限…」那段之后新增一段：局域网访问（`settings.allowLan`，可选布尔、缺省关闭）由 Settings 面板开关配置：开启且启动地址为回环（`127.0.0.1` / `localhost` / `::1`）时 mock 端口绑定 `0.0.0.0`，管理界面监听地址不变；`PATCH /api/config` 仅在开关值变化时经 `syncMockEngine` 重监听，保存即生效。面板开启后经 `GET /api/lan-addresses` 展示本机局域网地址。
3. 模块职责表：`src/mock-engine.js` 行的关键点末尾补「mock 端口实际绑定地址由 getter `bindHost` 按 `settings.allowLan` 实时求值，启动地址存 `baseHost`」；`src/api.js` 行的关键点末尾补「`GET /api/lan-addresses` 列非回环 IPv4」；在 `src/api.js` 行之后新增一行：`| `src/network.js` | 非回环 IPv4 地址列表 `listLocalIPv4s()` | 启动提示与 `GET /api/lan-addresses` 共用；离线时返回空数组 |`。
4. 关键不变量第 13 条之后新增第 14 条：**局域网访问开关**：`settings.allowLan === true` 且启动地址为回环时 mock 端口绑定 `0.0.0.0`，否则绑定启动地址；管理界面（控制平面）监听地址永不受开关影响。开关值变化的 `PATCH /api/config` 必须联动 `syncMockEngine`，值未变时不得重绑（重绑会掐断 SFTP/TCP 连接）。显式 `MOCK_HOST` 等非回环启动地址不受开关影响。

只改这四处，不重写其他章节。

- [ ] **步骤 2：同步 `README.md`**

1. 特性列表在「🧩 多协议端口」之后新增：`- 🌐 **局域网访问** —— 设置面板一键开关（默认关，持久化），开启后同一网络中的其他设备可直接访问本机全部 mock 端口，保存即生效；管理界面仍仅限本机，并自动列出本机局域网地址`
2. 「📖 使用」小节末尾（`## 🤖 MCP（AI 助手接入）` 之前）新增小节：

```markdown
### 局域网访问

让其他设备（服务器、容器、手机、另一台电脑）调用本机的 mock：

1. 设置 → 打开 **允许局域网访问** → 保存。开关持久化，引擎运行中会立即重新监听，无需重启。
2. 开关下方会列出本机局域网地址，其他设备用 `http://<局域网地址>:<端口>` 访问。
3. 管理界面始终只在本机可用；SFTP 端口的凭据与文件在开启期间对局域网可见。
4. macOS / Windows 开启了系统防火墙时，首次开放可能弹出「是否允许接入连接」的系统提示，选择允许即可（Windows 未实测，待核实）。

命令行下也可用 `MOCK_HOST=0.0.0.0` 启动，但那会连管理界面一起对局域网开放。
```

- [ ] **步骤 3：全量回归**

运行：

```bash
set -o pipefail; pnpm test 2>&1 | tail -50
```

预期：仅全局约束里列出的那一个已知基线失败（或在其端口不被占用时全绿），汇总里没有其他 failed；如出现 skipped，逐项报告并确认不是本次静默跳过。

- [ ] **步骤 4：检查最终差异，不自动提交**

运行：

```bash
git diff --check
git status --short
git diff --stat
```

预期：无空白错误；差异只包含本设计、计划、实现、测试、`embed-assets/public/` 同步与文档，`.ua/` 保持原状。向用户报告测试结果、未验证项（如有）以及「尚未提交」；同时提醒：桌面端需重新打包后才带上这个开关。
