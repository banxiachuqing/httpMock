# HTTPS mock 端口实施计划

> **执行要求：** 使用 superpowers:subagent-driven-development（推荐用于多任务）或 superpowers:executing-plans 按任务实施。步骤使用复选框跟踪。

**目标：** 「HTTP 接口」与「WebService (SOAP)」两类端口新建时可启用 HTTPS；证书默认自动生成，设置面板可查看、下载、替换、恢复；除传输层外与明文端口行为一致。

**架构：** 端口实体多一个可选字段 `tls`（仅启用时写入）。`MockEngine._doStart` 的 http/ws 分支按 `tls` 选 `https.createServer`，证书材料由新模块 `src/tls-cert.js` 从 `<storage>/tls/` 加载（自定义优先，否则自动生成）。新增 `/api/tls` 四个接口管理证书，变更后走既有的 `syncMockEngine` 重绑。前端在新建弹窗加开关、在设置面板加证书区块。

**技术栈：** Node.js 原生 ESM（下限提到 ≥20）、Express 4、原生 `node:https`、`selfsigned@^5.5.0`（自动证书）、vitest + supertest、零构建前端（原生 ESM）、ego-browser（浏览器验收）、Bun（打包）。

**设计：** `docs/superpowers/specs/2026-12-24-https-mock-ports-design.md`

## 全局约束

- `ports[].tls`：可选布尔，仅 `type` 为 `http` / `ws` 时允许；**只在为 `true` 时写入实体**；不改 schema 版本（保持 `3`）。
- 引擎只把 `portEntity.tls === true` 当作 HTTPS；其余任何值一律按明文处理，且不加载证书。
- 证书文件在 `<storage>/tls/`：`auto-cert.pem`、`auto-key.pem`、`custom-cert.pem`、`custom-key.pem`；目录 `0700`、私钥 `0600`；先写临时文件再重命名。私钥不进 `data.json`，不出现在任何响应与日志里。
- 交给 `https.createServer` 的 `cert` 一律是拼接成一段的字符串，**不得传数组**（Node 26 报 `key values mismatch`）。
- 自动证书固定配置：RSA 2048、SHA-256、生效起点回退 1 天、有效期至生成时刻起 10 年、主体 `CN=mock-tools` + `O=mock-tools`；`basicConstraints CA:TRUE`（critical）、`keyUsage = digitalSignature, keyEncipherment, keyCertSign, cRLSign`（critical）、`extendedKeyUsage = serverAuth`、`subjectAltName = DNS:localhost, IP:127.0.0.1, IP:::1, 本机非回环 IPv4`。`selfsigned` 的算法、有效期、全部扩展必须显式传（库默认是 sha1、365 天；传了 `extensions` 后默认扩展整体被替换）。
- 证书与私钥是否配对：比较「证书里的公钥」与「私钥导出的公钥」（SPKI DER）。**不得用 `X509Certificate.verify(公钥)`**——它校验的是证书签名，对 CA 签发的叶子证书恒为 `false`。
- 自定义证书文本入库前：去掉 BOM（Bun 下带 BOM 会把第二张证书当成第一张）、`\r\n` 规整为 `\n`、去首尾空白；落盘与服务都用规整后的文本。
- 错误统一用 `AppError(status, code, message)`，后端消息沿用现有英文风格：`400 INVALID_VALUE`、`400 FIELD_IMMUTABLE`、`400 / 500 INVALID_CERT`、`400 / 500 INVALID_KEY`、`400 / 500 KEY_CERT_MISMATCH`、`400 TLS_CUSTOM_ACTIVE`、`409 DATA_EXISTS`；引擎端口失败原因码 `INVALID_CERT`。
- HTTPS 请求的日志条目与 HTTP 同形态（不加 `protocol` 字段）；TLS 握手失败的 warn 把端口号写进正文（Node 下才有；Bun 不触发 `tlsClientError`，不为 Bun 另写探测逻辑）。
- 换证书后的「生效」= `await syncMockEngine(mockEngine, configStore)` + `notifyConfigChange()`；引擎未运行时不得被这些操作拉起。
- 测试端口避开本机桌面端占用的 `5050`、`2223`、`5201`、`9200`、`10000`、`11111`、`18081`、`20000`：单测用 `19190`–`19193`，浏览器验收用 `19194`–`19197`，编译产物冒烟用 `19198`。
- 改动前的基线：全量 `46 个文件 | 573 个用例` 全部通过。
- IDEA 未打开本项目时 IDEA MCP 不可用，命令在普通终端执行；`pnpm` 命令统一写成 `set -o pipefail; pnpm … 2>&1 | tail -N`，以退出码判断成败。
- 改 `public/` 后同步 `embed-assets/public/`（入库文件，整树覆盖），做法见任务 8 步骤 2。
- 每个任务只跑覆盖本次改动的测试文件；全量回归放在任务 4 步骤 6（后端完成）与任务 8 步骤 4（全部完成）。前端任务（5、6、7）的浏览器验收清单由实现者走一遍后，再由独立审查者按同一清单复查一遍。
- 代码注释与界面文案用简体中文；`server.js` 启动台提示沿用现有英文风格。
- 每个任务结束时在本地提交一次（只 `git add` 该任务提交步骤列出的文件），不推送——推送 main 会触发自动发版。提交信息用简体中文，格式 `<type>(<scope>): <描述>`。未跟踪目录 `.ua/` 不属于本次改动，不得触碰、不得加入暂存区。

## 评审重点

- `tls` 为非布尔真值（手改 `data.json` 写成 `"true"`、`1`）：接口必须拒绝 `400 INVALID_VALUE`；引擎只认 `=== true`，否则按明文处理且不加载证书。由任务 2 步骤 1 的「tls 为非布尔真值」与任务 3 步骤 1 的参数化用例覆盖。
- CA 签发的叶子证书带证书链、带 BOM / CRLF 的 PEM 文本：必须接受，并以第一张证书判配对；顺序写反、带口令的私钥、公钥当私钥：必须给出明确的 `400` 错误码。由任务 1 步骤 2 的 `validateCustomCert` 一组用例覆盖。
- 私钥泄漏面：`/api/tls` 的任何响应、`GET /api/config`、日志条目都不得含私钥正文。由任务 1 步骤 2 的「日志里不出现私钥正文」、任务 2 步骤 1 的同名用例、任务 4 步骤 1 的「私钥不出现在响应与日志里」覆盖。
- 自定义证书文件在磁盘上损坏（只剩一个文件、两半互不配对、被改坏）：HTTPS 端口必须以 `INVALID_CERT` 失败，其他端口照常，`GET /api/tls` 返回带错误码的 `500`，`DELETE /api/tls/cert` 能恢复。由任务 1 步骤 2 的「自定义证书文件损坏」、任务 2 步骤 1 的「证书不可用」、任务 4 步骤 1 的「自定义证书文件损坏」覆盖。
- 明文请求打到 HTTPS 端口、换证书时引擎未运行：进程不得崩溃；未运行时不得被证书操作拉起。由任务 2 步骤 1 的「明文请求打到 HTTPS 端口」与任务 4 步骤 1 的「引擎未运行」覆盖。
- 存储目录迁移：新目录 `tls/` 已有同名文件时必须先检查、不留半截 `data.json`；拷贝中途失败必须清理并保持 `storagePath` 不变。由任务 4 步骤 1 迁移一组里的后两条用例覆盖。

## 文件结构

| 文件 | 职责 | 任务 |
|---|---|---|
| `src/tls-cert.js`（新） | 证书生成、校验、描述、加载、落盘、恢复、重新生成 | 1 |
| `src/mock-engine.js` | 按 `tls` 建 HTTPS 监听、`?wsdl` 协议、握手失败告警、证书失败隔离 | 2 |
| `src/api-ports.js`、`src/mcp-tools.js` | `tls` 入参的校验与透传 | 3 |
| `src/api-tls.js`（新）、`src/api.js` | `/api/tls` 四个接口；存储目录迁移时随迁证书 | 4 |
| `public/views/port-cards.js`、`public/views/port-detail.js`、`public/index.html`、`public/styles.css`、`public/app.js` | 新建弹窗的开关与端口预填、卡片与页头徽标 | 5 |
| `public/views/ws-services.js`、`server.js` | WebService 复制地址跟随加密方式；启动提示与局域网说明 | 6 |
| `public/views/tls-settings.js`（新）、`public/views/port-start-fail.js`、`public/index.html`、`public/app.js` | 设置面板证书区块与替换对话框；启动失败对话框的证书类文案 | 7 |
| `README.md`、`CLAUDE.md`、`embed-assets/public/` | 文档同步与前端嵌入副本 | 8 |

---

### Task 1: 证书模块 `src/tls-cert.js` 与依赖

**文件：**
- 修改：`package.json`（`engines.node`、`dependencies`）、`.nvmrc`、`pnpm-lock.yaml`、`bun.lock`
- 新建：`src/tls-cert.js`
- 测试：新建 `test/unit/tls-cert.test.js`

**接口（后续任务依赖）：**
- 常量：`TLS_DIR_NAME = 'tls'`、`AUTO_CERT_FILES = { cert: 'auto-cert.pem', key: 'auto-key.pem' }`、`CUSTOM_CERT_FILES = { cert: 'custom-cert.pem', key: 'custom-key.pem' }`、`AUTO_CERT_VALID_YEARS = 10`、`AUTO_CERT_BACKDATE_MS = 24 * 3600 * 1000`（自动证书的生效起点回退一天，容忍局域网设备的时钟偏慢）。
- `autoAltNames(localIPv4s: string[])`：返回 `selfsigned` 的 `altNames` 数组，顺序为 DNS `localhost`、IP `127.0.0.1`、IP `::1`、传入的 IPv4。
- `generateAutoCert(localIPv4s: string[]): Promise<{ cert: string, key: string }>`。
- `validateCustomCert({ cert, key }): { cert: string, key: string }`：返回规整后的文本；不合法抛 `AppError(400, 'INVALID_CERT' | 'INVALID_KEY' | 'KEY_CERT_MISMATCH', message)`。
- `parseCertTime(text: string): number | null`；`describeCert(cert: string): { subject, issuer, validFrom, validTo, expired, san, fingerprint256 }`（`validFrom` / `validTo` 为毫秒时间戳，`san` 为扩展原文或 `null`）。
- `loadTlsMaterial({ tlsDir, logBuffer }): Promise<{ key, cert, source: 'auto' | 'custom' }>`：自定义证书不可用时抛 `AppError(500, 同上三种 code, message)`，不回退。
- `saveCustomTls({ tlsDir, cert, key }): Promise<void>`（校验通过才落盘）；`clearCustomTls({ tlsDir }): Promise<void>`（没有文件也成功）；`regenerateAutoTls({ tlsDir, logBuffer }): Promise<{ key, cert }>`。

- [ ] **步骤 1：加依赖并提高 Node 下限**

```bash
set -o pipefail; pnpm add selfsigned 2>&1 | tail -6
```

把 `package.json` 的 `engines.node` 改为 `">=20"`，`.nvmrc` 的内容改为 `20`。

`bun.lock` 在隔离目录里更新，不让 `bun install` 改写本项目由 pnpm 管理的 `node_modules`：

```bash
SCRATCH=$(mktemp -d /tmp/mock-bun-lock.XXXXXX)
cp package.json bun.lock "$SCRATCH/"
bun install --cwd "$SCRATCH" > "$SCRATCH/install.log" 2>&1; echo "bun install 退出码=$?"; tail -2 "$SCRATCH/install.log"
cp "$SCRATCH/bun.lock" ./bun.lock
mkdir -p "$SCRATCH/frozen" && cp package.json bun.lock "$SCRATCH/frozen/"
bun install --frozen-lockfile --cwd "$SCRATCH/frozen" > "$SCRATCH/frozen.log" 2>&1; echo "frozen 校验退出码=$?"; tail -2 "$SCRATCH/frozen.log"
rm -rf "$SCRATCH"
echo "pnpm-lock 中 selfsigned 出现次数: $(grep -c selfsigned pnpm-lock.yaml)"; echo "bun.lock 中 selfsigned 出现次数: $(grep -c selfsigned bun.lock)"
git diff --stat -- package.json pnpm-lock.yaml bun.lock .nvmrc
```

预期：两次安装退出码都是 `0`（`frozen` 校验通过说明锁文件与 `package.json` 一致，CI 的 `--frozen-lockfile` 不会失败）；两个锁文件里都能搜到 `selfsigned`；`bun.lock` 的差异只是新增 `selfsigned` 及其依赖的行。若 `bun.lock` 出现与 `selfsigned` 无关的大面积改写，停下来报告，不要继续。

- [ ] **步骤 2：写失败测试**

新建 `test/unit/tls-cert.test.js`：

```js
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import selfsigned from 'selfsigned';
import {
  TLS_DIR_NAME, AUTO_CERT_FILES, CUSTOM_CERT_FILES,
  autoAltNames, generateAutoCert, validateCustomCert, parseCertTime, describeCert,
  loadTlsMaterial, saveCustomTls, clearCustomTls, regenerateAutoTls,
} from '../../src/tls-cert.js';
import { tempDir } from '../helpers/temp-dir.js';

// PEM → 大写十六进制 DER。断言扩展内容用：Node 的 X509Certificate.keyUsage 返回的是扩展密钥用途的 OID，不是 keyUsage 位
const derHex = (pem) => Buffer.from(pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''), 'base64').toString('hex').toUpperCase();
const fx = {};
let dir, logs;
const tlsDir = () => path.join(dir.path, TLS_DIR_NAME);
const read = (name) => fs.readFileSync(path.join(tlsDir(), name), 'utf8');
const logger = () => ({ push: (e) => logs.push(e) });

beforeAll(async () => {
  // 夹具只生成一次：CA、CA 签发的叶子、自签证书、另一把私钥、带口令的私钥、已过期证书
  const ca = await selfsigned.generate([{ name: 'commonName', value: 'Test Root' }], { algorithm: 'sha256', extensions: [{ name: 'basicConstraints', cA: true }] });
  const leaf = await selfsigned.generate([{ name: 'commonName', value: 'leaf' }], { algorithm: 'sha256', ca: { key: ca.private, cert: ca.cert }, extensions: [{ name: 'basicConstraints', cA: false }, { name: 'extKeyUsage', serverAuth: true }] });
  Object.assign(fx, { ca, leaf });
  fx.self = await selfsigned.generate([{ name: 'commonName', value: 'self' }], { algorithm: 'sha256' });
  fx.otherKey = (await selfsigned.generate([{ name: 'commonName', value: 'other' }], { algorithm: 'sha256' })).private;
  fx.encryptedKey = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: 's3cret' } }).privateKey;
  fx.expired = await selfsigned.generate([{ name: 'commonName', value: 'expired' }], { algorithm: 'sha256', notBeforeDate: new Date(Date.now() - 20 * 86400000), notAfterDate: new Date(Date.now() - 10 * 86400000) });
});
beforeEach(() => { dir = tempDir('mock-tls-cert-'); logs = []; });
afterEach(() => dir.cleanup());

describe('generateAutoCert', () => {
  it('自动证书：自签、CA、keyUsage 含 keyCertSign、serverAuth、sha256 签名、有效期约 10 年', async () => {
    const { cert, key } = await generateAutoCert(['10.1.2.3']);
    const x = new crypto.X509Certificate(cert);
    expect(x.verify(x.publicKey)).toBe(true);
    expect(x.subject).toBe('CN=mock-tools\nO=mock-tools');
    expect(x.ca).toBe(true);
    expect(x.keyUsage).toEqual(['1.3.6.1.5.5.7.3.1']); // 扩展密钥用途 serverAuth
    expect(x.subjectAltName).toBe('DNS:localhost, IP Address:127.0.0.1, IP Address:0:0:0:0:0:0:0:1, IP Address:10.1.2.3');
    const hex = derHex(cert);
    expect(hex).toContain('0603551D130101FF040530030101FF');        // basicConstraints critical CA:TRUE
    expect(hex).toContain('0603551D0F0101FF0404030201A6');           // keyUsage critical：digitalSignature, keyEncipherment, keyCertSign, cRLSign
    expect(hex).toContain('0603551D25040C300A06082B06010505070301'); // extendedKeyUsage serverAuth
    expect(hex).toContain('06092A864886F70D01010B');                 // sha256WithRSAEncryption
    const days = (parseCertTime(x.validTo) - Date.now()) / 86400000;
    expect(days).toBeGreaterThan(3650);
    expect(days).toBeLessThan(3660);
    const sinceStart = Date.now() - parseCertTime(x.validFrom); // 生效起点回退一天，容忍局域网设备的时钟偏慢
    expect(sinceStart).toBeGreaterThanOrEqual(24 * 3600 * 1000);
    expect(sinceStart).toBeLessThan(25 * 3600 * 1000);
    expect(key.startsWith('-----BEGIN PRIVATE KEY-----')).toBe(true);
  });

  it('autoAltNames：回环地址在前，局域网 IPv4 在后', () => {
    expect(autoAltNames(['10.1.2.3'])).toEqual([
      { type: 2, value: 'localhost' }, { type: 7, ip: '127.0.0.1' }, { type: 7, ip: '::1' }, { type: 7, ip: '10.1.2.3' },
    ]);
  });
});

describe('validateCustomCert', () => {
  it('接受自签证书、CA 签发的证书链、EC 密钥', async () => {
    expect(validateCustomCert({ cert: fx.self.cert, key: fx.self.private })).toEqual({ cert: fx.self.cert.trim(), key: fx.self.private.trim() });
    expect(validateCustomCert({ cert: `${fx.leaf.cert}\n${fx.ca.cert}`, key: fx.leaf.private }).cert.startsWith('-----BEGIN CERTIFICATE-----')).toBe(true);
    const ec = await selfsigned.generate([{ name: 'commonName', value: 'ec' }], { keyType: 'ec', curve: 'P-256', algorithm: 'sha256' });
    expect(() => validateCustomCert({ cert: ec.cert, key: ec.private })).not.toThrow();
  });

  it('去掉 BOM、CRLF 与首尾空白后入库', () => {
    const dirty = (s) => `\uFEFF${s.replace(/\n/g, '\r\n')}\n  `;
    expect(validateCustomCert({ cert: dirty(fx.self.cert), key: dirty(fx.self.private) })).toEqual({ cert: fx.self.cert.trim(), key: fx.self.private.trim() });
  });

  // 表格行在收集阶段求值，早于 beforeAll 生成夹具，所以「输入」写成函数、用例执行时再取
  it.each([
    ['证书不是 PEM', () => ({ cert: 'hello', key: fx.self.private }), 'INVALID_CERT'],
    ['证书缺失', () => ({ key: fx.self.private }), 'INVALID_CERT'],
    ['私钥不是 PEM', () => ({ cert: fx.self.cert, key: 'hello' }), 'INVALID_KEY'],
    ['私钥缺失', () => ({ cert: fx.self.cert }), 'INVALID_KEY'],
    ['私钥带口令', () => ({ cert: fx.self.cert, key: fx.encryptedKey }), 'INVALID_KEY'],
    ['公钥当私钥', () => ({ cert: fx.self.cert, key: fx.ca.public }), 'INVALID_KEY'],
    ['证书与私钥不配', () => ({ cert: fx.self.cert, key: fx.otherKey }), 'KEY_CERT_MISMATCH'],
    ['证书链顺序写反（根在前）', () => ({ cert: `${fx.ca.cert}\n${fx.leaf.cert}`, key: fx.leaf.private }), 'KEY_CERT_MISMATCH'],
    ['叶子证书配 CA 的私钥', () => ({ cert: fx.leaf.cert, key: fx.ca.private }), 'KEY_CERT_MISMATCH'],
  ])('%s → 400 %s', (_label, makeInput, code) => {
    expect(() => validateCustomCert(makeInput())).toThrow(expect.objectContaining({ status: 400, code }));
  });

  it('带口令的私钥给出指向口令的文案', () => {
    expect(() => validateCustomCert({ cert: fx.self.cert, key: fx.encryptedKey })).toThrow(/passphrase/);
  });
});

describe('parseCertTime / describeCert', () => {
  it('parseCertTime 把 X509 的 GMT 文本解析成毫秒时间戳', () => {
    expect(parseCertTime('Dec 23 18:25:15 2036 GMT')).toBe(Date.UTC(2036, 11, 23, 18, 25, 15));
    expect(parseCertTime('Jan  1 00:00:00 2036 GMT')).toBe(Date.UTC(2036, 0, 1));
    expect(parseCertTime('not a date')).toBeNull();
  });

  it('describeCert：有效证书、过期证书、无 SAN 的证书；多张证书以第一张为准', () => {
    const live = describeCert(fx.self.cert);
    expect(live).toMatchObject({ subject: 'CN=self', issuer: 'CN=self', expired: false });
    expect(live.validTo).toBeGreaterThan(Date.now());
    expect(live.fingerprint256).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
    expect(describeCert(fx.expired.cert).expired).toBe(true);
    expect(describeCert(fx.ca.cert).san).toBeNull();
    expect(describeCert(`${fx.leaf.cert}\n${fx.ca.cert}`).subject).toBe('CN=leaf');
  });
});

describe('loadTlsMaterial / saveCustomTls / clearCustomTls / regenerateAutoTls', () => {
  it('目录为空 → 生成自动证书并落盘；再次加载不重新生成', async () => {
    const first = await loadTlsMaterial({ tlsDir: tlsDir(), logBuffer: logger() });
    expect(first.source).toBe('auto');
    expect(read(AUTO_CERT_FILES.cert)).toBe(first.cert);
    expect(fs.statSync(tlsDir()).mode & 0o777).toBe(0o700);
    expect(fs.statSync(path.join(tlsDir(), AUTO_CERT_FILES.key)).mode & 0o777).toBe(0o600);
    expect((await loadTlsMaterial({ tlsDir: tlsDir(), logBuffer: logger() })).cert).toBe(first.cert);
    expect(logs.filter((e) => e.level === 'info' && /已生成/.test(e.message))).toHaveLength(1);
  });

  it('自动证书文件损坏 → 记 warn 并重新生成', async () => {
    const first = await loadTlsMaterial({ tlsDir: tlsDir(), logBuffer: logger() });
    fs.writeFileSync(path.join(tlsDir(), AUTO_CERT_FILES.cert), 'not a cert');
    const second = await loadTlsMaterial({ tlsDir: tlsDir(), logBuffer: logger() });
    expect(second.cert).not.toBe(first.cert);
    expect(logs.some((e) => e.level === 'warn' && /重新生成/.test(e.message))).toBe(true);
  });

  it('自定义证书有效 → 优先使用，自动证书原样保留', async () => {
    const auto = await loadTlsMaterial({ tlsDir: tlsDir(), logBuffer: logger() });
    await saveCustomTls({ tlsDir: tlsDir(), cert: `${fx.leaf.cert}\n${fx.ca.cert}`, key: fx.leaf.private });
    const custom = await loadTlsMaterial({ tlsDir: tlsDir(), logBuffer: logger() });
    expect(custom).toMatchObject({ source: 'custom', cert: `${fx.leaf.cert}\n${fx.ca.cert}`, key: fx.leaf.private.trim() });
    expect(read(AUTO_CERT_FILES.cert)).toBe(auto.cert);
  });

  it('saveCustomTls 校验不通过 → 400 且不落盘', async () => {
    await expect(saveCustomTls({ tlsDir: tlsDir(), cert: fx.self.cert, key: fx.otherKey })).rejects.toMatchObject({ status: 400, code: 'KEY_CERT_MISMATCH' });
    expect(fs.existsSync(tlsDir())).toBe(false);
  });

  it('自定义证书文件损坏 → 抛 500 且不回退到自动证书', async () => {
    const auto = await loadTlsMaterial({ tlsDir: tlsDir(), logBuffer: logger() });
    fs.writeFileSync(path.join(tlsDir(), CUSTOM_CERT_FILES.cert), 'broken'); // 只剩一个自定义文件
    await expect(loadTlsMaterial({ tlsDir: tlsDir(), logBuffer: logger() })).rejects.toMatchObject({ status: 500, code: 'INVALID_CERT' });
    fs.writeFileSync(path.join(tlsDir(), CUSTOM_CERT_FILES.key), fx.leaf.private); // 两个文件都在但互不配对
    fs.writeFileSync(path.join(tlsDir(), CUSTOM_CERT_FILES.cert), fx.self.cert);
    await expect(loadTlsMaterial({ tlsDir: tlsDir(), logBuffer: logger() })).rejects.toMatchObject({ status: 500, code: 'KEY_CERT_MISMATCH' });
    expect(logs.filter((e) => e.level === 'warn')).toHaveLength(2);
    expect(read(AUTO_CERT_FILES.cert)).toBe(auto.cert);
  });

  it('clearCustomTls 回到自动证书（没有自定义证书时也成功）；regenerateAutoTls 只换自动证书', async () => {
    const auto = await loadTlsMaterial({ tlsDir: tlsDir(), logBuffer: logger() });
    await saveCustomTls({ tlsDir: tlsDir(), cert: fx.self.cert, key: fx.self.private });
    const next = await regenerateAutoTls({ tlsDir: tlsDir(), logBuffer: logger() });
    expect(next.cert).not.toBe(auto.cert);
    expect(read(CUSTOM_CERT_FILES.cert)).toBe(fx.self.cert.trim());
    await clearCustomTls({ tlsDir: tlsDir() });
    expect(fs.existsSync(path.join(tlsDir(), CUSTOM_CERT_FILES.cert))).toBe(false);
    expect(await loadTlsMaterial({ tlsDir: tlsDir(), logBuffer: logger() })).toMatchObject({ source: 'auto', cert: next.cert });
    await expect(clearCustomTls({ tlsDir: tlsDir() })).resolves.toBeUndefined();
  });

  it('日志里不出现私钥正文', async () => {
    const { key } = await loadTlsMaterial({ tlsDir: tlsDir(), logBuffer: logger() });
    const secret = key.split('\n')[1].slice(0, 24);
    expect(secret.length).toBe(24);
    expect(JSON.stringify(logs)).not.toContain(secret);
  });
});
```

- [ ] **步骤 3：运行测试，确认失败**

运行：`set -o pipefail; pnpm vitest run test/unit/tls-cert.test.js 2>&1 | tail -15`
预期：FAIL，报找不到 `../../src/tls-cert.js`。

- [ ] **步骤 4：实现 `src/tls-cert.js`**

签名与常量照「接口」。导入 `crypto`、`path`、`fs/promises`、`selfsigned`、`AppError`（`./errors.js`）、`listLocalIPv4s`（`./network.js`）。日志条目形态与引擎一致（`{ id, timestamp, level, source: 'tls', message }`），文案用中文。以下几处签名与测试定不了，照此实现。

`generateAutoCert` 的函数体（参数全部显式给出）：

```js
const pems = await selfsigned.generate(
  [{ name: 'commonName', value: 'mock-tools' }, { name: 'organizationName', value: 'mock-tools' }],
  {
    keyType: 'rsa', keySize: 2048, algorithm: 'sha256',
    // 生效起点回退一天：局域网设备的时钟比本机慢时，刚生成的证书在它看来「尚未生效」
    notBeforeDate: new Date(Date.now() - AUTO_CERT_BACKDATE_MS),
    notAfterDate: new Date(Date.now() + AUTO_CERT_VALID_YEARS * 365.25 * 86400000),
    extensions: [
      { name: 'basicConstraints', cA: true, critical: true },
      { name: 'keyUsage', digitalSignature: true, keyEncipherment: true, keyCertSign: true, cRLSign: true, critical: true },
      { name: 'extKeyUsage', serverAuth: true },
      { name: 'subjectAltName', altNames: autoAltNames(localIPv4s) },
    ],
  },
);
return { cert: pems.cert, key: pems.private };
```

`validateCustomCert`：先判类型（`cert` 不是字符串 → `INVALID_CERT`，文案 `cert must be PEM text containing at least one certificate`；`key` 不是字符串 → `INVALID_KEY`，文案 `key must be a PEM private key`），再做规整 `normalize = (s) => s.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trim()`，规整之后的主体是：

```js
let leaf;
try { leaf = new X509Certificate(cleanCert); } catch { throw new AppError(400, 'INVALID_CERT', 'cert must be PEM text containing at least one certificate'); }
let privateKey;
try { privateKey = createPrivateKey(cleanKey); }
catch {
  throw new AppError(400, 'INVALID_KEY', cleanKey.includes('ENCRYPTED PRIVATE KEY')
    ? 'key must be an unencrypted PEM private key (passphrase-protected keys are not supported)'
    : 'key must be a PEM private key');
}
// 配对判定比较公钥：X509Certificate.verify 校验的是证书签名，CA 签发的叶子证书用它恒为 false
const spki = (k) => createPublicKey(k).export({ type: 'spki', format: 'der' });
let paired = false;
try { paired = spki(privateKey).equals(leaf.publicKey.export({ type: 'spki', format: 'der' })); } catch { paired = false; }
if (!paired) throw new AppError(400, 'KEY_CERT_MISMATCH', 'cert does not match key');
return { cert: cleanCert, key: cleanKey };
```

`parseCertTime`：`X509Certificate.validFrom / validTo` 的文本形如 `Dec 23 18:25:15 2036 GMT`，手工解析，不依赖各运行时对非 ISO 日期的宽松解析：

```js
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function parseCertTime(text) {
  const m = /^([A-Z][a-z]{2}) +(\d{1,2}) (\d{2}):(\d{2}):(\d{2}) (\d{4}) GMT$/.exec(text ?? '');
  const month = m ? MONTHS.indexOf(m[1]) : -1;
  return month < 0 ? null : Date.UTC(Number(m[6]), month, Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]));
}
```

`describeCert(cert)` 返回 `{ subject: x.subject, issuer: x.issuer, validFrom: parseCertTime(x.validFrom), validTo: parseCertTime(x.validTo), expired: validTo !== null && validTo < Date.now(), san: x.subjectAltName ?? null, fingerprint256: x.fingerprint256 }`。

落盘（`mode` 只在新建文件时生效，已有文件沿用旧权限，所以强制收紧——同 `src/sftp.js:85-88` 的主机密钥写法）：

```js
async function writeFileAtomic(file, content, mode) {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await fs.chmod(path.dirname(file), 0o700).catch(() => {});
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  await fs.writeFile(tmp, content, { mode });
  await fs.chmod(tmp, mode).catch(() => {});
  await fs.rename(tmp, file);
}
```

`regenerateAutoTls`：`generateAutoCert(listLocalIPv4s().map((i) => i.address))` → 两个文件各 `writeFileAtomic(…, 0o600)` → 记一条 `info`（含「已生成」）→ 返回 `{ key, cert }`。

`loadTlsMaterial`：

```js
async function readIfPresent(file) {
  try { return await fs.readFile(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}
export async function loadTlsMaterial({ tlsDir, logBuffer }) {
  const push = (level, message) => logBuffer?.push({ id: crypto.randomUUID(), timestamp: Date.now(), level, source: 'tls', message });
  const customCert = await readIfPresent(path.join(tlsDir, CUSTOM_CERT_FILES.cert));
  const customKey = await readIfPresent(path.join(tlsDir, CUSTOM_CERT_FILES.key));
  if (customCert !== null || customKey !== null) {
    // 自定义证书不可用不回退：宁可 HTTPS 端口启动失败并给出原因，也不静默换证书
    try {
      if (customCert === null || customKey === null) throw new AppError(500, 'INVALID_CERT', 'custom certificate files are incomplete: both custom-cert.pem and custom-key.pem are required');
      return { ...validateCustomCert({ cert: customCert, key: customKey }), source: 'custom' };
    } catch (e) {
      push('warn', `自定义证书不可用: ${e.message}`);
      throw e instanceof AppError && e.status === 500 ? e : new AppError(500, e.code, e.message);
    }
  }
  const autoCert = await readIfPresent(path.join(tlsDir, AUTO_CERT_FILES.cert));
  const autoKey = await readIfPresent(path.join(tlsDir, AUTO_CERT_FILES.key));
  if (autoCert !== null && autoKey !== null) {
    try { return { ...validateCustomCert({ cert: autoCert, key: autoKey }), source: 'auto' }; }
    catch (e) { push('warn', `自动证书无效，已重新生成: ${e.message}`); }
  }
  return { ...await regenerateAutoTls({ tlsDir, logBuffer }), source: 'auto' };
}
```

`saveCustomTls`：先 `validateCustomCert`，再写两个 `custom-*`（`0o600`）。`clearCustomTls`：`fs.rm` 两个 `custom-*`，`{ force: true }`。

- [ ] **步骤 5：运行测试，确认通过**

运行：`set -o pipefail; pnpm vitest run test/unit/tls-cert.test.js 2>&1 | tail -15`
预期：`Test Files 1 passed`，用例全部通过。

- [ ] **步骤 6：提交到本地（不推送）**

运行：`git status --short`
预期：新增 `src/tls-cert.js`、`test/unit/tls-cert.test.js`；修改 `package.json`、`.nvmrc`、`pnpm-lock.yaml`、`bun.lock`；列表里没有 `node_modules/`。

```bash
git add package.json .nvmrc pnpm-lock.yaml bun.lock src/tls-cert.js test/unit/tls-cert.test.js
git commit -m "feat(tls): 新增证书模块并引入 selfsigned，Node 下限提到 20"
```

---

### Task 2: 引擎按 `tls` 建 HTTPS 监听

**文件：**
- 修改：`src/mock-engine.js:1`（导入）、`src/mock-engine.js:195-296`（`_doStart`）、`src/mock-engine.js:456-462` 与 `:496-497`（`createWsHandler`）
- 测试：新建 `test/unit/mock-engine-tls.test.js`

**接口：**
- 依赖：任务 1 的 `loadTlsMaterial`、`TLS_DIR_NAME`。
- 产出：`createWsHandler({ port, services, logBuffer, getMax, scheme = 'http' })`；`engine.start(endpoints, ports, services)` 对 `ports[].tls === true` 的 http / ws 端口建 HTTPS 监听；证书不可用时这些端口进入 `failed` 且 `reason: 'INVALID_CERT'`，`getStatus()` 同步反映。

- [ ] **步骤 1：写失败测试**

新建 `test/unit/mock-engine-tls.test.js`：

```js
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import { ConfigStore } from '../../src/config-store.js';
import { MockEngine } from '../../src/mock-engine.js';
import { TLS_DIR_NAME, AUTO_CERT_FILES, CUSTOM_CERT_FILES } from '../../src/tls-cert.js';
import { tempDir } from '../helpers/temp-dir.js';

const TLS_PORT = 19190;
const WS_PORT = 19191;
const PLAIN_PORT = 19192;
const ENDPOINTS = [
  { id: 'w', port: TLS_PORT, method: 'GET', path: '/w/*', statusCode: 200, response: { p: '{{$path:1}}' }, enabled: true },
  { id: 'x', port: PLAIN_PORT, method: 'GET', path: '/w/*', statusCode: 200, response: { p: '{{$path:1}}' }, enabled: true },
];
const PORTS = [
  { port: TLS_PORT, enabled: true, type: 'http', name: 'API-TLS', tls: true },
  { port: WS_PORT, enabled: true, type: 'ws', name: 'WS-TLS', tls: true },
  { port: PLAIN_PORT, enabled: true, type: 'http', name: 'API-1' },
];
const SERVICE = {
  id: 'svc', port: WS_PORT, path: '/ws/UserService', name: 'UserService', enabled: true,
  targetNamespace: 'http://example.com/user', wsdl: null,
  operations: [{ id: 'op1', name: 'getUser', soapAction: 'urn:getUser', enabled: true, responseType: 'normal', status: 200,
    responseXml: '<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><tns:getUserResponse xmlns:tns="http://example.com/user"><tns:name>张三</tns:name></tns:getUserResponse></soap:Body></soap:Envelope>' }],
};
const SOAP11_ENV = (inner) => `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body>${inner}</soap:Body></soap:Envelope>`;

let dir, store, engine, logs;
const tlsPath = () => path.join(dir.path, TLS_DIR_NAME);
const autoCert = () => fs.readFileSync(path.join(tlsPath(), AUTO_CERT_FILES.cert));

function plainGet(port, path) {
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
function tlsRequest({ port, path, ca, rejectUnauthorized = true, servername, method = 'GET', body, headers = {} }) {
  return new Promise((resolve, reject) => {
    const req = https.request({ host: '127.0.0.1', port, path, method, ca, rejectUnauthorized, servername, agent: false, headers }, (res) => {
      let resp = '';
      res.on('data', (c) => (resp += c));
      res.on('end', () => resolve({ status: res.statusCode, body: resp, headers: res.headers }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

beforeEach(async () => {
  dir = tempDir('mock-tls-engine-');
  store = new ConfigStore({ storagePath: dir.path });
  await store.load();
  logs = [];
  engine = new MockEngine({ logBuffer: { push: (e) => logs.push(e) }, configStore: store, bindHost: '127.0.0.1' });
});
afterEach(async () => { await engine.stop(); dir.cleanup(); });
const start = (ports = PORTS, services = [SERVICE]) => engine.start(ENDPOINTS, ports, services);

describe('MockEngine HTTPS', () => {
  it('tls: true 的 HTTP 端口走 HTTPS：明文拿不到 mock 响应，带信任库按 IP、按域名都能访问', async () => {
    expect((await start()).failed).toEqual([]);
    // Node 对明文请求要么直接断开、要么回错误，两种都说明没有走到 mock 路由
    const plain = await plainGet(TLS_PORT, '/w/abc').catch((e) => ({ status: 0, body: String(e.code) }));
    expect(plain.body).not.toContain('"p":"abc"');
    const ca = autoCert();
    expect(await tlsRequest({ port: TLS_PORT, path: '/w/abc', ca })).toMatchObject({ status: 200, body: '{"p":"abc"}' });
    expect((await tlsRequest({ port: TLS_PORT, path: '/w/abc', ca, servername: 'localhost' })).status).toBe(200);
    expect((await tlsRequest({ port: TLS_PORT, path: '/w/abc', rejectUnauthorized: false })).status).toBe(200);
  });

  it('HTTPS 端口上的接口行为与明文端口一致（通配回显、404、日志形态）', async () => {
    await start();
    const ca = autoCert();
    const plainBody = (await plainGet(PLAIN_PORT, '/w/abc')).body;
    expect(await tlsRequest({ port: TLS_PORT, path: '/w/abc', ca })).toMatchObject({ status: 200, body: plainBody });
    const miss = await tlsRequest({ port: TLS_PORT, path: '/nope', ca });
    expect(miss.status).toBe(404);
    expect(JSON.parse(miss.body)).toEqual({ error: 'no mock for GET /nope' });
    const entry = logs.find((e) => e.method === 'GET' && e.port === TLS_PORT && e.path === '/w/abc');
    expect(entry).toMatchObject({ status: 200, matched: true });
    expect(entry).not.toHaveProperty('protocol');
  });

  it('tls: true 的 WS 端口：?wsdl 回写 https 地址，SOAP 请求经 TLS 返回', async () => {
    await start();
    const ca = autoCert();
    const wsdl = await tlsRequest({ port: WS_PORT, path: '/ws/UserService?wsdl', ca });
    expect(wsdl.status).toBe(200);
    expect(wsdl.body).toContain(`location="https://127.0.0.1:${WS_PORT}/ws/UserService"`);
    const post = await tlsRequest({ port: WS_PORT, path: '/ws/UserService', ca, method: 'POST',
      headers: { 'content-type': 'text/xml', soapaction: '"urn:getUser"' }, body: SOAP11_ENV('<tns:anything xmlns="urn:x"/>') });
    expect(post.status).toBe(200);
    expect(post.body).toContain('getUserResponse');
  });

  it('证书不可用 → HTTPS 端口 failed(INVALID_CERT)，同轮的明文端口照常', async () => {
    fs.mkdirSync(tlsPath(), { recursive: true });
    fs.writeFileSync(path.join(tlsPath(), CUSTOM_CERT_FILES.cert), 'broken');
    const { running, failed } = await start();
    expect(failed).toEqual([{ port: TLS_PORT, reason: 'INVALID_CERT' }, { port: WS_PORT, reason: 'INVALID_CERT' }]);
    expect(running).toEqual([{ port: PLAIN_PORT }]);
    expect(engine.getStatus()[TLS_PORT]).toEqual({ state: 'failed', reason: 'INVALID_CERT' });
    expect((await plainGet(PLAIN_PORT, '/w/abc')).body).toBe('{"p":"abc"}');
    expect(logs.filter((e) => e.level === 'warn' && e.message.includes(`port ${TLS_PORT} bind failed`))).toHaveLength(1);
  });

  it('明文请求打到 HTTPS 端口 → 进程不崩，日志有一条带端口号的 warn', async () => {
    await start();
    await plainGet(TLS_PORT, '/w/abc').catch(() => {});
    await new Promise((r) => setTimeout(r, 200));
    expect(logs.filter((e) => e.level === 'warn' && e.message.includes(`port ${TLS_PORT} tls handshake failed`))).toHaveLength(1);
    expect((await tlsRequest({ port: TLS_PORT, path: '/w/abc', rejectUnauthorized: false })).status).toBe(200);
  });

  it('tls 为非布尔真值 → 按明文处理，且不加载证书', async () => {
    const { failed } = await start([
      { port: TLS_PORT, enabled: true, type: 'http', name: 'x', tls: 'true' },
      { port: PLAIN_PORT, enabled: true, type: 'http', name: 'y' },
    ], []);
    expect(failed).toEqual([]);
    expect((await plainGet(TLS_PORT, '/w/abc')).body).toBe('{"p":"abc"}');
    expect(fs.existsSync(tlsPath())).toBe(false);
  });

  it('没有 HTTPS 端口时不生成证书；日志里不出现私钥正文', async () => {
    await start([{ port: PLAIN_PORT, enabled: true, type: 'http', name: 'API-1' }], []);
    expect(fs.existsSync(tlsPath())).toBe(false);
    await engine.stop();
    await start();
    const key = fs.readFileSync(path.join(tlsPath(), AUTO_CERT_FILES.key), 'utf8');
    const secret = key.split('\n')[1].slice(0, 24);
    await plainGet(PLAIN_PORT, '/w/abc');
    await tlsRequest({ port: TLS_PORT, path: '/w/abc', rejectUnauthorized: false });
    expect(secret.length).toBe(24);
    expect(JSON.stringify(logs)).not.toContain(secret);
  });
});
```

- [ ] **步骤 2：运行测试，确认失败**

运行：`set -o pipefail; pnpm vitest run test/unit/mock-engine-tls.test.js 2>&1 | tail -25`
预期：FAIL——HTTPS 端口当前仍是明文，`tlsRequest` 握手失败，证书目录没有生成。

- [ ] **步骤 3：实现**

`src/mock-engine.js:1` 之后导入 `https`（`node:https`）与 `{ loadTlsMaterial, TLS_DIR_NAME }`（`./tls-cert.js`）。

`_doStart`：`byPort` 组装完之后、`await this._doStop()` 之前加载证书。只在本轮有 HTTPS 端口时加载，明文配置零开销；加载失败不在这里抛，证书问题只影响 HTTPS 端口：

```js
const enabledTls = Array.isArray(ports)
  && [...byPort.keys()].some((p) => ports.find((x) => x.port === p)?.tls === true);
let tlsMaterial = null;
let tlsError = null;
if (enabledTls) {
  try {
    tlsMaterial = await loadTlsMaterial({
      tlsDir: path.join(this.configStore.storagePath, TLS_DIR_NAME), logBuffer: this.logBuffer,
    });
  } catch (e) {
    tlsError = e;
  }
}
```

循环里的 http / ws 分支（原 `:258-265`）改为：

```js
const useTls = portEntity?.tls === true;
if (useTls && !tlsMaterial) {
  throw Object.assign(new Error(`https cert unavailable: ${tlsError?.message || 'unknown'}`), { code: 'INVALID_CERT' });
}
const handler = type === 'ws'
  ? createWsHandler({ port, services: services.filter((s) => s.port === port), logBuffer: this.logBuffer, getMax, scheme: useTls ? 'https' : 'http' })
  : createHttpHandler({ port, router: buildRouter(eps), logBuffer: this.logBuffer, getMax });
let server;
try {
  // cert 一律传拼接字符串：数组写法在 Node 26 报 key values mismatch
  server = useTls ? https.createServer({ key: tlsMaterial.key, cert: tlsMaterial.cert }, handler) : http.createServer(handler);
} catch (e) {
  throw Object.assign(new Error(`https cert invalid: ${e.message}`), { code: 'INVALID_CERT' });
}
if (useTls) {
  // 握手失败（明文请求打到 HTTPS 端口、客户端拒绝证书等）不会进入 handler，不记日志就成了盲区。
  // 实测 Node 触发 tlsClientError；Bun 不触发任何事件，这行在 Bun 下没有效果。
  // 端口号必须写进正文：前端系统日志行的端口列固定显示「—」。
  server.on('tlsClientError', (err, tlsSocket) => {
    const remote = tlsSocket?.remoteAddress ? ` from ${tlsSocket.remoteAddress}` : '';
    const detail = String(err?.code || err?.message || 'unknown').slice(0, 200);
    this.logBuffer?.push({ id: crypto.randomUUID(), timestamp: Date.now(), level: 'warn', source: 'engine',
      message: `port ${port} tls handshake failed: ${detail}${remote}` });
  });
}
record = { kind: 'http', server };
await listenOrFail(server, port, this.bindHost);
```

抛出的错误落在循环已有的 `catch` 里，沿用那里对失败端口的处理（状态 `failed`、warn 日志「port N bind failed」、回收 `record`），不要另写一套。`record.kind` 保持 `'http'`，停止与回收路径不改。

`createWsHandler`（原 `:456`）增加 `scheme = 'http'` 参数，回写地址（原 `:497`）改为 `` `${scheme}://${host}${service.path}` ``。

- [ ] **步骤 4：运行测试，确认通过**

运行：`set -o pipefail; pnpm vitest run test/unit/mock-engine-tls.test.js test/unit/mock-engine.test.js test/unit/mock-engine-ws.test.js test/unit/mock-engine-lan.test.js 2>&1 | tail -15`
预期：`Test Files 4 passed`。既有引擎用例一并通过，证明明文端口行为未变。

- [ ] **步骤 5：提交到本地（不推送）**

运行：`git status --short`
预期：修改 `src/mock-engine.js`；新增 `test/unit/mock-engine-tls.test.js`；其余同任务 1。

```bash
git add src/mock-engine.js test/unit/mock-engine-tls.test.js
git commit -m "feat(engine): http/ws 端口支持按 tls 启用 HTTPS"
```

---

### Task 3: 端口接口与 MCP 的 `tls` 入参

**文件：**
- 修改：`src/api-ports.js:80-92`（`POST /api/ports`）、`src/api-ports.js:119-122`（`PUT /api/ports/:port`）、`src/mcp-tools.js:94-107`（`create_port`）
- 测试：`test/integration/api-ports.test.js`（追加）、`test/unit/mcp-tools.test.js`（追加）

**接口：**
- 产出：`POST /api/ports` 接受可选 `tls`（布尔），为 `true` 时响应体带 `tls: true`；`PUT /api/ports/:port` 的请求体出现 `tls` 即 `400 FIELD_IMMUTABLE`。MCP `create_port` 的入参增加 `tls`，原样透传。任务 5 的前端依赖这两点。

- [ ] **步骤 1：写失败测试**

`test/integration/api-ports.test.js` 末尾追加：

```js
describe('POST /api/ports — tls（启用 HTTPS）', () => {
  it('http 端口 tls:true → 实体带 tls: true', async () => {
    const r = await ctx.request.post('/api/ports').send({ port: 19190, type: 'http', tls: true });
    expect(r.status).toBe(201);
    expect(r.body).toEqual({ port: 19190, enabled: true, type: 'http', name: 'API-1', tls: true });
  });

  it('ws 端口同样可以启用', async () => {
    const r = await ctx.request.post('/api/ports').send({ port: 19191, type: 'ws', tls: true });
    expect(r.status).toBe(201);
    expect(r.body).toEqual({ port: 19191, enabled: true, type: 'ws', name: 'WS-1', tls: true });
  });

  it('tls 为 false 或缺省 → 实体不带 tls 字段（既有形状不变）', async () => {
    for (const body of [{ port: 19190, tls: false }, { port: 19191 }]) {
      const r = await ctx.request.post('/api/ports').send(body);
      expect(r.status).toBe(201);
      expect(r.body).not.toHaveProperty('tls');
    }
  });

  it.each([['字符串', 'true'], ['数字', 1], ['null', null]])('tls 为%s → 400 INVALID_VALUE', async (_label, tls) => {
    const r = await ctx.request.post('/api/ports').send({ port: 19190, tls });
    expect(r.status).toBe(400);
    expect(r.body).toEqual({ error: 'tls must be a boolean', code: 'INVALID_VALUE' });
  });

  it.each(['tcp', 'udp', 'syslog', 'sftp'])('%s 端口不允许 tls → 400 INVALID_VALUE，端口未创建', async (type) => {
    const r = await ctx.request.post('/api/ports').send({ port: 19190, type, tls: true });
    expect(r.status).toBe(400);
    expect(r.body).toEqual({ error: 'tls is only allowed for http and ws ports', code: 'INVALID_VALUE' });
    expect((await ctx.request.get('/api/ports')).body).toEqual([]);
  });
});

describe('PUT /api/ports/:port — tls 不可改', () => {
  it('请求体出现 tls → 400 FIELD_IMMUTABLE，端口不变', async () => {
    await ctx.request.post('/api/ports').send({ port: 19190, tls: true });
    for (const tls of [false, true]) {
      const r = await ctx.request.put('/api/ports/19190').send({ tls });
      expect(r.status).toBe(400);
      expect(r.body).toEqual({ error: 'port tls cannot be changed', code: 'FIELD_IMMUTABLE' });
    }
    expect((await ctx.request.get('/api/ports')).body[0].tls).toBe(true);
  });

  it('改名、启停不带 tls 字段 → HTTPS 端口照常可用', async () => {
    await ctx.request.post('/api/ports').send({ port: 19190, tls: true });
    const renamed = await ctx.request.put('/api/ports/19190').send({ name: '上游' });
    expect(renamed.status).toBe(200);
    expect(renamed.body).toMatchObject({ name: '上游', tls: true });
    const disabled = await ctx.request.put('/api/ports/19190').send({ enabled: false });
    expect(disabled.body).toMatchObject({ enabled: false, tls: true });
  });
});
```

`test/unit/mcp-tools.test.js` 的「create_port / update_port 透传可选 name」用例之后追加：

```js
it('create_port 透传 tls；schema 把 tls 声明为布尔', async () => {
  const { tools, calls } = setup();
  await tools.callTool('create_port', { port: 9001, type: 'http', tls: true });
  await tools.callTool('create_port', { port: 9002, tls: false });
  expect(calls[0].body).toEqual({ port: 9001, type: 'http', tls: true });
  expect(calls[1].body).toEqual({ port: 9002, tls: false });
  const props = tools.listTools().find((t) => t.name === 'create_port').inputSchema.properties;
  expect(props.tls).toEqual({ type: 'boolean', description: expect.any(String) });
});
```

- [ ] **步骤 2：运行测试，确认失败**

运行：`set -o pipefail; pnpm vitest run test/integration/api-ports.test.js test/unit/mcp-tools.test.js 2>&1 | tail -25`
预期：FAIL——当前 `tls` 被接口忽略，`tls: true` 的创建请求返回的实体不带该字段（`toEqual` 断言失败）；MCP 用例透传的 `body` 里没有 `tls`，`props.tls` 为 `undefined`。

- [ ] **步骤 3：实现**

`src/api-ports.js` 的 `POST /api/ports`：在 `type` 校验之后、`DUPLICATE_PORT` 检查之前加入

```js
const tls = req.body?.tls;
if (tls !== undefined) {
  if (typeof tls !== 'boolean') throw new AppError(400, 'INVALID_VALUE', 'tls must be a boolean');
  if (type !== 'http' && type !== 'ws') throw new AppError(400, 'INVALID_VALUE', 'tls is only allowed for http and ws ports');
}
```

`entity`（原 `:92`）的末尾改为 `name: inputName ?? nextPortName(configStore.config.ports, type), ...(tls ? { tls: true } : {}) }`。

`PUT /api/ports/:port`：紧跟现有的 `type` 不可改判断之后加入

```js
if (req.body?.tls !== undefined) throw new AppError(400, 'FIELD_IMMUTABLE', 'port tls cannot be changed');
```

`src/mcp-tools.js` 的 `create_port`：`description` 改为 `'创建 mock 端口（type 默认 http；创建后类型不可更改；http/ws 类型可设 tls=true 启用 HTTPS）'`；`properties` 增加 `tls: { type: 'boolean', description: '启用 HTTPS（TLS），仅 http / ws 类型可用，默认关闭' }`；`handler` 的 `pick` 键列表加 `'tls'`。`update_port` 不加 `tls`。工具数量不变（仍是 21 个）。

- [ ] **步骤 4：运行测试，确认通过**

运行：`set -o pipefail; pnpm vitest run test/integration/api-ports.test.js test/unit/mcp-tools.test.js test/integration/api-endpoints.test.js test/integration/api-sftp.test.js 2>&1 | tail -15`
预期：`Test Files 4 passed`。后两个文件精确断言端口形状，一并通过说明没有连锁失败。

- [ ] **步骤 5：提交到本地（不推送）**

运行：`git status --short`
预期：修改 `src/api-ports.js`、`src/mcp-tools.js` 与两个测试文件。

```bash
git add src/api-ports.js src/mcp-tools.js test/integration/api-ports.test.js test/unit/mcp-tools.test.js
git commit -m "feat(ports): 端口接口与 MCP create_port 支持 tls 入参"
```

---

### Task 4: `/api/tls` 证书接口与存储目录随迁

**文件：**
- 新建：`src/api-tls.js`
- 修改：`src/api.js:13-16`（导入）、`src/api.js:41-49` 之后（迁移辅助函数）、`src/api.js:186-198`（迁移流程）、`src/api.js:364-370`（挂载）
- 测试：新建 `test/integration/api-tls.test.js`；`test/integration/api-config.test.js`（追加）

**接口：**
- 依赖：任务 1 的 `TLS_DIR_NAME`、`loadTlsMaterial`、`saveCustomTls`、`clearCustomTls`、`regenerateAutoTls`、`describeCert`（测试另用 `generateAutoCert`）；`syncMockEngine`（`src/mock-engine.js:73`）。
- 产出：`registerTlsRoutes(app, { configStore, mockEngine, notifyConfigChange, logBuffer })`。四个接口都返回同一种信息对象（任务 7 的前端消费）：

```text
{ source: 'auto' | 'custom', subject, issuer, validFrom, validTo, expired, san, fingerprint256, cert }
```

| 接口 | 成功 | 失败 |
|---|---|---|
| `GET /api/tls` | `200` 信息；自动证书不存在时顺带生成 | 加载失败 `500` + 错误码 |
| `PUT /api/tls/cert`，请求体 `{ cert, key }` | `200` 信息，`source: 'custom'` | 校验失败 `400` + 错误码 |
| `DELETE /api/tls/cert` | `200` 信息，`source: 'auto'`；没有自定义证书也成功 | 同 `GET` |
| `POST /api/tls/regenerate` | `200` 信息，自动证书已更换 | 自定义证书生效时 `400 TLS_CUSTOM_ACTIVE`；加载失败同 `GET` |

- [ ] **步骤 1：写失败测试**

新建 `test/integration/api-tls.test.js`：

```js
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import crypto from 'node:crypto';
import https from 'node:https';
import selfsigned from 'selfsigned';
import { ConfigStore } from '../../src/config-store.js';
import { MockEngine } from '../../src/mock-engine.js';
import { generateAutoCert, AUTO_CERT_FILES, CUSTOM_CERT_FILES } from '../../src/tls-cert.js';
import { buildApp } from '../helpers/test-server.js';
import { tempDir } from '../helpers/temp-dir.js';

let dir, store, ctx, engine, logs;
let pair, chain, encryptedKey, expiredPair;
const file = (name) => fs.readFileSync(`${dir.path}/tls/${name}`, 'utf8');
const exists = (name) => fs.existsSync(`${dir.path}/tls/${name}`);
const fp = (cert) => new crypto.X509Certificate(cert).fingerprint256;

beforeAll(async () => {
  pair = await generateAutoCert([]);
  const ca = await selfsigned.generate([{ name: 'commonName', value: 'Test Root' }], { algorithm: 'sha256', extensions: [{ name: 'basicConstraints', cA: true }] });
  const leaf = await selfsigned.generate([{ name: 'commonName', value: 'leaf' }], { algorithm: 'sha256', ca: { key: ca.private, cert: ca.cert }, extensions: [{ name: 'basicConstraints', cA: false }] });
  chain = { cert: `${leaf.cert}\n${ca.cert}`, key: leaf.private };
  encryptedKey = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: 's3cret' } }).privateKey;
  expiredPair = await selfsigned.generate([{ name: 'commonName', value: 'expired' }], { algorithm: 'sha256', notBeforeDate: new Date(Date.now() - 20 * 86400000), notAfterDate: new Date(Date.now() - 10 * 86400000) });
});

beforeEach(async () => {
  dir = tempDir('mock-tls-api-');
  store = new ConfigStore({ storagePath: dir.path });
  await store.load();
  logs = [];
  // running: true 让 syncMockEngine 真正调用 start，从而能断言「证书变更后重绑」与「未运行时不被拉起」
  engine = { running: true, start: vi.fn(async () => ({ running: [], failed: [] })), stop: vi.fn(), getStatus: () => ({}), servers: new Map() };
  ctx = buildApp({ storagePath: dir.path, configStore: store, logBuffer: { push: (e) => logs.push(e), subscribe: () => () => {} }, mockEngine: engine });
});
afterEach(() => dir.cleanup());

describe('GET /api/tls', () => {
  it('首次访问生成自动证书；再次访问不重新生成', async () => {
    const r = await ctx.request.get('/api/tls');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ source: 'auto', expired: false });
    expect(r.body.subject).toContain('mock-tools');
    expect(r.body.san).toContain('DNS:localhost');
    expect(r.body.san).toContain('IP Address:127.0.0.1');
    expect(r.body.validTo).toBeGreaterThan(Date.now());
    expect(r.body.fingerprint256).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
    expect(r.body.cert.startsWith('-----BEGIN CERTIFICATE-----')).toBe(true);
    expect(exists(AUTO_CERT_FILES.key)).toBe(true);
    expect(engine.start).not.toHaveBeenCalled();
    expect((await ctx.request.get('/api/tls')).body.fingerprint256).toBe(r.body.fingerprint256);
  });
});

describe('PUT /api/tls/cert', () => {
  it('合法的证书链 → 生效为自定义证书，自动证书原样保留，引擎运行中则重绑', async () => {
    const auto = (await ctx.request.get('/api/tls')).body.fingerprint256;
    const r = await ctx.request.put('/api/tls/cert').send({ cert: chain.cert, key: chain.key });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ source: 'custom', subject: 'CN=leaf' });
    expect(r.body.fingerprint256).toBe(fp(chain.cert));
    expect(engine.start).toHaveBeenCalledTimes(1);
    expect(engine.start.mock.calls[0][3]).toEqual({ onlyIfRunning: true });
    expect(file(CUSTOM_CERT_FILES.cert)).toBe(chain.cert);
    expect(file(CUSTOM_CERT_FILES.key)).toBe(chain.key.trim());
    expect(fp(file(AUTO_CERT_FILES.cert))).toBe(auto);
  });

  it('引擎未运行 → 证书照常替换，但引擎不被拉起', async () => {
    engine.running = false;
    const r = await ctx.request.put('/api/tls/cert').send({ cert: chain.cert, key: chain.key });
    expect(r.status).toBe(200);
    expect(exists(CUSTOM_CERT_FILES.cert)).toBe(true);
    expect(engine.start).not.toHaveBeenCalled();
  });

  it('过期的证书允许替换（用于模拟过期），信息里标记已过期', async () => {
    const r = await ctx.request.put('/api/tls/cert').send({ cert: expiredPair.cert, key: expiredPair.private });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ source: 'custom', expired: true });
  });

  // 表格行在收集阶段求值，早于 beforeAll 生成夹具，所以「请求体」写成函数、用例执行时再取
  it.each([
    ['证书不是 PEM', () => ({ cert: 'hello', key: chain.key }), 'INVALID_CERT'],
    ['缺少证书', () => ({ key: chain.key }), 'INVALID_CERT'],
    ['私钥带口令', () => ({ cert: chain.cert, key: encryptedKey }), 'INVALID_KEY'],
    ['证书与私钥不配', () => ({ cert: chain.cert, key: pair.key }), 'KEY_CERT_MISMATCH'],
  ])('%s → 400 %s，原证书不受影响', async (_label, makeBody, code) => {
    const before = (await ctx.request.get('/api/tls')).body.fingerprint256;
    const r = await ctx.request.put('/api/tls/cert').send(makeBody());
    expect(r.status).toBe(400);
    expect(r.body.code).toBe(code);
    expect((await ctx.request.get('/api/tls')).body).toMatchObject({ source: 'auto', fingerprint256: before });
    expect(exists(CUSTOM_CERT_FILES.cert)).toBe(false);
    expect(engine.start).not.toHaveBeenCalled();
  });
});

describe('DELETE /api/tls/cert 与 POST /api/tls/regenerate', () => {
  it('恢复自动生成 → 回到自动证书并删除自定义文件；没有自定义证书时也成功', async () => {
    const auto = (await ctx.request.get('/api/tls')).body.fingerprint256;
    await ctx.request.put('/api/tls/cert').send({ cert: pair.cert, key: pair.key });
    const r = await ctx.request.delete('/api/tls/cert');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ source: 'auto', fingerprint256: auto });
    expect(exists(CUSTOM_CERT_FILES.cert)).toBe(false);
    expect(engine.start).toHaveBeenCalledTimes(2);
    expect((await ctx.request.delete('/api/tls/cert')).status).toBe(200);
  });

  it('重新生成 → 自动证书更换；自定义证书生效时 → 400 TLS_CUSTOM_ACTIVE', async () => {
    const before = (await ctx.request.get('/api/tls')).body.fingerprint256;
    const r = await ctx.request.post('/api/tls/regenerate');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ source: 'auto' });
    expect(r.body.fingerprint256).not.toBe(before);
    await ctx.request.put('/api/tls/cert').send({ cert: pair.cert, key: pair.key });
    const rejected = await ctx.request.post('/api/tls/regenerate');
    expect(rejected.status).toBe(400);
    expect(rejected.body).toEqual({ error: 'custom certificate is active; delete it first', code: 'TLS_CUSTOM_ACTIVE' });
  });
});

describe('证书文件损坏与私钥泄漏面', () => {
  it('自定义证书文件损坏 → GET 返回 500 并带错误码；DELETE 后恢复', async () => {
    await ctx.request.get('/api/tls');
    fs.writeFileSync(`${dir.path}/tls/${CUSTOM_CERT_FILES.cert}`, 'broken');
    const r = await ctx.request.get('/api/tls');
    expect(r.status).toBe(500);
    expect(r.body.code).toBe('INVALID_CERT');
    expect((await ctx.request.delete('/api/tls/cert')).body.source).toBe('auto');
  });

  it('私钥不出现在响应与日志里', async () => {
    await ctx.request.put('/api/tls/cert').send({ cert: chain.cert, key: chain.key });
    const secret = chain.key.split('\n')[1].slice(0, 24);
    expect(secret.length).toBe(24);
    for (const res of [await ctx.request.get('/api/tls'), await ctx.request.get('/api/config')]) {
      expect(JSON.stringify(res.body)).not.toContain('PRIVATE KEY');
      expect(JSON.stringify(res.body)).not.toContain(secret);
    }
    expect(JSON.stringify(logs)).not.toContain(secret);
  });
});

describe('替换证书后的真实重绑', () => {
  it('引擎运行中替换证书 → HTTPS 端口用新证书继续服务', async () => {
    const real = new MockEngine({ logBuffer: { push() {} }, configStore: store, bindHost: '127.0.0.1' });
    const running = buildApp({ storagePath: dir.path, configStore: store, logBuffer: { push() {}, subscribe: () => () => {} }, mockEngine: real });
    await store.update((cfg) => {
      cfg.ports = [{ port: 19193, enabled: true, type: 'http', name: 'T', tls: true }];
      cfg.endpoints = [{ id: 'e', port: 19193, method: 'GET', path: '/ping', response: { ok: true } }];
      return cfg;
    });
    await real.start(store.config.endpoints, store.config.ports, []);
    // 服务端证书指纹要在响应回调里立刻取：响应结束时 socket 已被置空
    const peerFingerprint = () => new Promise((resolve, reject) => {
      const req = https.request({ host: '127.0.0.1', port: 19193, path: '/ping', rejectUnauthorized: false, agent: false }, (res) => {
        const seen = res.socket.getPeerCertificate().fingerprint256;
        res.resume();
        res.on('end', () => resolve({ status: res.statusCode, seen }));
      });
      req.on('error', reject);
      req.end();
    });
    const before = await peerFingerprint();
    expect(before).toMatchObject({ status: 200, seen: fp(file(AUTO_CERT_FILES.cert)) });
    try {
      const r = await running.request.put('/api/tls/cert').send({ cert: chain.cert, key: chain.key });
      expect(r.status).toBe(200);
      const after = await peerFingerprint();
      expect(after).toMatchObject({ status: 200, seen: fp(chain.cert) });
      expect(after.seen).not.toBe(before.seen);
    } finally {
      await real.stop();
    }
  });
});
```

`test/integration/api-config.test.js` 末尾追加（该文件已导入 `fs`（`node:fs/promises`）与 `path`）：

```js
describe('PATCH /api/config — 存储目录迁移随迁 HTTPS 证书', () => {
  const NAMES = ['auto-cert.pem', 'auto-key.pem', 'custom-cert.pem', 'custom-key.pem'];
  const seedTls = async (root) => {
    await fs.mkdir(path.join(root, 'tls'), { recursive: true });
    for (const name of NAMES) await fs.writeFile(path.join(root, 'tls', name), `content of ${name}`);
  };

  it('迁移时 tls/ 整目录随迁，旧目录的 tls/ 被删除', async () => {
    const target = tempDir('mock-config-target-');
    try {
      await seedTls(dir.path);
      const r = await ctx.request.patch('/api/config').send({ settings: { storagePath: target.path } });
      expect(r.status).toBe(200);
      for (const name of NAMES) {
        expect(await fs.readFile(path.join(target.path, 'tls', name), 'utf8')).toBe(`content of ${name}`);
      }
      await expect(fs.access(path.join(dir.path, 'tls'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      target.cleanup();
    }
  });

  it('旧目录没有 tls/ → 迁移照常成功，新目录不产生 tls/', async () => {
    const target = tempDir('mock-config-target-');
    try {
      const r = await ctx.request.patch('/api/config').send({ settings: { storagePath: target.path } });
      expect(r.status).toBe(200);
      await expect(fs.access(path.join(target.path, 'tls'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      target.cleanup();
    }
  });

  it('新目录 tls/ 已有同名文件 → 409 DATA_EXISTS；先检查后拷贝，新目录不留 data.json，storagePath 不变', async () => {
    const target = tempDir('mock-config-target-');
    try {
      await seedTls(dir.path);
      await fs.mkdir(path.join(target.path, 'tls'));
      await fs.writeFile(path.join(target.path, 'tls', 'custom-key.pem'), 'mine');
      const r = await ctx.request.patch('/api/config').send({ settings: { storagePath: target.path } });
      expect(r.status).toBe(409);
      expect(r.body.code).toBe('DATA_EXISTS');
      expect(store.storagePath).toBe(dir.path);
      await expect(fs.access(path.join(target.path, 'data.json'))).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await fs.readFile(path.join(target.path, 'tls', 'custom-key.pem'), 'utf8')).toBe('mine');
    } finally {
      target.cleanup();
    }
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('证书拷贝中途失败 → 清理新目录里本次写入的文件，storagePath 不变，迁移可重试', async () => {
    const target = tempDir('mock-config-target-');
    const unreadable = path.join(dir.path, 'tls', 'custom-key.pem');
    try {
      await seedTls(dir.path);
      await fs.chmod(unreadable, 0o000); // 读不出来的源文件让拷贝在最后一个文件上失败
      const r = await ctx.request.patch('/api/config').send({ settings: { storagePath: target.path } });
      expect(r.status).toBe(500);
      expect(store.storagePath).toBe(dir.path);
      expect(await fs.readdir(path.join(target.path, 'tls'))).toEqual([]);
      await expect(fs.access(path.join(target.path, 'data.json'))).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await fs.readFile(path.join(dir.path, 'tls', 'auto-cert.pem'), 'utf8')).toBe('content of auto-cert.pem');
    } finally {
      await fs.chmod(unreadable, 0o600).catch(() => {});
      target.cleanup();
    }
  });
});
```

- [ ] **步骤 2：运行测试，确认失败**

运行：`set -o pipefail; pnpm vitest run test/integration/api-tls.test.js test/integration/api-config.test.js 2>&1 | tail -30`
预期：FAIL——`/api/tls` 四个接口返回 404；迁移用例里新目录没有 `tls/`。

- [ ] **步骤 3：实现 `src/api-tls.js`**

```js
// /api/tls —— 全局 HTTPS 证书的查看 / 替换 / 恢复 / 重新生成。私钥永不进入响应。
import path from 'node:path';
import { AppError } from './errors.js';
import { syncMockEngine } from './mock-engine.js';
import { TLS_DIR_NAME, loadTlsMaterial, saveCustomTls, clearCustomTls, regenerateAutoTls, describeCert } from './tls-cert.js';

export function registerTlsRoutes(app, { configStore, mockEngine, notifyConfigChange, logBuffer }) {
  const tlsDir = () => path.join(configStore.storagePath, TLS_DIR_NAME);
  // 证书不可用时 loadTlsMaterial 抛 AppError(500, …)，交给错误中间件
  async function currentInfo() {
    const { cert, source } = await loadTlsMaterial({ tlsDir: tlsDir(), logBuffer });
    return { source, ...describeCert(cert), cert };
  }
  // 生效 = 引擎运行中则重绑全部 mock 端口（未运行时 syncMockEngine 自行跳过，不会被拉起）
  async function apply() {
    await syncMockEngine(mockEngine, configStore);
    notifyConfigChange();
  }
  const wrap = (fn) => async (req, res, next) => { try { await fn(req, res); } catch (e) { next(e); } };

  app.get('/api/tls', wrap(async (_req, res) => { res.json(await currentInfo()); }));
  app.put('/api/tls/cert', wrap(async (req, res) => {
    const { cert, key } = req.body || {};
    await saveCustomTls({ tlsDir: tlsDir(), cert, key });
    await apply();
    res.json(await currentInfo());
  }));
  app.delete('/api/tls/cert', wrap(async (_req, res) => {
    await clearCustomTls({ tlsDir: tlsDir() });
    await apply();
    res.json(await currentInfo());
  }));
  app.post('/api/tls/regenerate', wrap(async (_req, res) => {
    const current = await loadTlsMaterial({ tlsDir: tlsDir(), logBuffer });
    if (current.source === 'custom') throw new AppError(400, 'TLS_CUSTOM_ACTIVE', 'custom certificate is active; delete it first');
    await regenerateAutoTls({ tlsDir: tlsDir(), logBuffer });
    await apply();
    res.json(await currentInfo());
  }));
}
```

- [ ] **步骤 4：在 `src/api.js` 挂载并实现存储目录随迁**

导入行（原 `:13-16` 一带）增加 `import { registerTlsRoutes } from './api-tls.js';`；挂载处（原 `:364` 一带）在 `registerPortRoutes(app, …)` 之后加 `registerTlsRoutes(app, { configStore, mockEngine, notifyConfigChange, logBuffer });`。

迁移辅助函数放在 `applyConfigSettings` 之后。证书目录先检查、后拷贝：检查必须在拷贝 `data.json` 之前完成，否则检查失败会在新目录留下半截 `data.json`，让下一次重试撞上 `409 DATA_EXISTS`。

```js
/** 迁移前置检查（不写任何文件）：返回源 tls/ 的文件名列表；源目录不存在 → []；目标已有同名文件 → 409 DATA_EXISTS */
async function planTlsMigration(oldDir, newDir) {
  let names;
  try { names = await fs.readdir(`${oldDir}/tls`); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  for (const name of names) {
    try { await fs.access(`${newDir}/tls/${name}`); } catch (e) { if (e.code === 'ENOENT') continue; throw e; }
    throw new AppError(409, 'DATA_EXISTS', `target directory already has tls/${name}`);
  }
  return names;
}
/** 按 plan 拷贝；中途失败时删除本次写入新目录的文件后抛出 */
async function applyTlsMigration(oldDir, newDir, names) {
  if (names.length === 0) return;
  await fs.mkdir(`${newDir}/tls`, { recursive: true, mode: 0o700 });
  const written = [];
  try {
    for (const name of names) { await fs.copyFile(`${oldDir}/tls/${name}`, `${newDir}/tls/${name}`); written.push(name); }
  } catch (e) {
    for (const name of written) await fs.rm(`${newDir}/tls/${name}`, { force: true });
    throw e;
  }
}
```

`PATCH /api/config` 的迁移分支（原 `:186-198`）按下面的顺序调整：

```js
const tlsNames = await planTlsMigration(oldDir, newDir);          // ① 在拷贝 data.json 之前
try { await fs.copyFile(oldFile, `${newDir}/data.json`); }
catch (e) { if (e.code !== 'ENOENT') throw e; }
try { await applyTlsMigration(oldDir, newDir, tlsNames); }        // ②
catch (e) {
  // 证书没迁成就不能算迁移成功：把本次拷进去的 data.json 一并撤掉，保证可以重试
  await fs.unlink(`${newDir}/data.json`).catch(() => {});
  throw e;
}
configStore.storagePath = newDir;                                 // ③ 之后与现状一致
```

现状里「写新路径失败则回滚 `storagePath`」和「最后删旧 `data.json`」两段保持不动；在删旧 `data.json` 那一行之后追加删除旧证书目录：

```js
await fs.rm(`${oldDir}/tls`, { recursive: true, force: true }).catch(() => {});   // ④ 与删旧 data.json 同一时机
```

- [ ] **步骤 5：运行测试，确认通过**

运行：`set -o pipefail; pnpm vitest run test/integration/api-tls.test.js test/integration/api-config.test.js 2>&1 | tail -20`
预期：`Test Files 2 passed`。

- [ ] **步骤 6：后端全量回归**

后端四个任务到此完成，跑一次全量确认没有连锁失败：

运行：`set -o pipefail; pnpm test 2>&1 | tail -12`
预期：`Test Files 49 passed (49)`（基线 46 + 新增 `tls-cert`、`mock-engine-tls`、`api-tls` 三个文件），用例全部通过。

- [ ] **步骤 7：提交到本地（不推送）**

运行：`git status --short`
预期：新增 `src/api-tls.js`、`test/integration/api-tls.test.js`；修改 `src/api.js`、`test/integration/api-config.test.js`；其余同前。

```bash
git add src/api-tls.js src/api.js test/integration/api-tls.test.js test/integration/api-config.test.js
git commit -m "feat(tls): 新增 /api/tls 证书接口，存储目录迁移时随迁证书"
```

---

### Task 5: 新建端口弹窗的 HTTPS 开关与徽标

**文件：**
- 修改：`public/index.html:716-725`（类型字段之后插入开关）、`public/index.html:106-107`（页头徽标）、`public/views/port-cards.js:233-311`（`initNewPortDialog`）、`public/views/port-cards.js:58` 与 `:126`（卡片 `aria-label` 与 `head.append`）、`public/views/port-cards.js:69-72`（卡片类型徽标）、`public/app.js:93-103`（`createPort`）、`public/app.js:402-405` 与 `:413-425`（`els`）、`public/views/port-detail.js:4-13`（`renderPortHeader`）、`public/styles.css:2166-2171`（徽标配色）
- 测试：纯 DOM 交互，无自动化测试；以步骤 3–4 的浏览器验收与命令行交叉验证为准

**接口：**
- 依赖：任务 3 的 `POST /api/ports` 的 `tls` 入参。
- 产出：`api.createPort(port, type = "http", name = "", sftp, tls = false)`（`tls` 为真时请求体带 `tls: true`）；卡片与页头的 `HTTPS` 徽标；验收环境的启动方式（任务 6、7 复用步骤 2）。

- [ ] **步骤 1：实现弹窗与徽标**

`public/index.html`：在类型字段的 `</div>`（原 `:725`）之后插入

```html
<div class="field field-wide" id="newPortTlsField" hidden>
  <label class="toggle" for="newPortTls">
    <input type="checkbox" id="newPortTls" />
    <span class="toggle-label">启用 HTTPS（TLS）</span>
  </label>
  <p class="field-hint">加密传输，接口配置与 HTTP 完全一致。证书默认自动生成，调用方需跳过证书校验；可在「设置 → HTTPS 证书」查看或替换。创建后不可更改。</p>
</div>
```

页头：`<span class="port-header-name" id="portHeaderName"></span>`（原 `:107`）之后插入 `<span class="port-type-badge port-tls-badge" id="portHeaderTls" hidden>HTTPS</span>`。

`public/app.js`：

1. `els` 的新建端口弹窗一组（原 `:413-425`）增加 `newPortTls: $("#newPortTls")`、`newPortTlsField: $("#newPortTlsField")`；页头一组（原 `:402-405`）增加 `portHeaderTls: $("#portHeaderTls")`。
2. `api.createPort` 签名改为 `async createPort(port, type = "http", name = "", sftp, tls = false)`，在 `if (sftp) body.sftp = sftp;` 之后加 `if (tls) body.tls = true;`。

`public/views/port-cards.js`：

3. `initNewPortDialog` 里的 `suggestedPort` 增加 `tls` 参数：`nextFreePort(state.ports, type === 'syslog' ? 514 : type === 'sftp' ? 2222 : tls ? 8443 : 8080)`。
4. `open()`：在 `els.newPortSftpFields.hidden = true;` 之后加 `els.newPortTls.checked = false;` 与 `els.newPortTlsField.hidden = false;`（打开时类型重置为 `http`，开关字段应显示——原写 `true` 是笔误，与验收项 1 矛盾）。
5. 类型的 `change` 处理：`els.newPortTls.checked = false;`（切换类型时开关复位）；`els.newPortTlsField.hidden = !(e.target.value === 'http' || e.target.value === 'ws');`；预填端口改为 `suggestedPort(e.target.value, false)`。
6. 新增 `els.newPortTls` 的 `change` 处理：`els.newPortError.hidden = true;`；未手改端口号时（`els.newPortNumber.dataset.userEdited !== '1'`）把 `els.newPortNumber.value` 设为 `suggestedPort(当前类型, els.newPortTls.checked)`。
7. `submit`：`const tls = (type === 'http' || type === 'ws') && els.newPortTls.checked;`，调用 `api.createPort(port, type, els.newPortName.value.trim(), sftp, tls)`。
8. `buildCard`：`p.tls === true` 时创建徽标元素（`className = 'port-type-badge port-tls-badge'`，`textContent = 'HTTPS'`），在 `head.append(toggle, num, badge, led, editBtn, deleteBtn)`（原 `:126`）里紧跟 `badge` 之后；卡片的 `aria-label`（原 `:58`）改为 `` `端口 ${p.port}${p.tls === true ? '（HTTPS）' : ''} 详情` ``。

`public/views/port-detail.js` 的 `renderPortHeader`：增加 `els.portHeaderTls.hidden = p.tls !== true;`。

`public/styles.css`：`.port-type-badge[data-type='sftp']` 之后加 `.port-tls-badge { color: var(--green, #4ade80); }`。徽标与类型徽标之间沿用所在 flex 容器的既有间距，验收时看着不足再补。

代码风格跟随 `public/app.js` 现状（双引号、分号）与 `public/views/port-cards.js` 现状（单引号），不要顺手格式化无关代码。

- [ ] **步骤 2：启动隔离的验收环境**

用临时 HOME 启动开发版，数据目录与端口回退都不影响正在运行的桌面端（`5050` 被占会回退到 `5051`）：

```bash
unset http_proxy https_proxy all_proxy HTTP_PROXY HTTPS_PROXY ALL_PROXY
export TLS_HOME=$(mktemp -d /tmp/mock-tls-verify.XXXXXX); mkdir -p "$TLS_HOME/Documents"
HOME="$TLS_HOME" MOCK_HEADLESS=1 node server.js >"$TLS_HOME/server.log" 2>&1 &
echo $! >"$TLS_HOME/pid"
for i in $(seq 1 40); do grep -q "WebUI bound" "$TLS_HOME/server.log" 2>/dev/null && break; kill -0 "$(cat "$TLS_HOME/pid")" 2>/dev/null || break; perl -e 'select(undef,undef,undef,0.25)'; done
grep -E "WebUI bound|Failed" "$TLS_HOME/server.log" | head -4; echo "pid=$(cat "$TLS_HOME/pid") home=$TLS_HOME"
```

（若所用终端工具支持后台模式，改用后台模式启动 `node server.js`，效果等同。）预期：日志出现 `[mock-server] WebUI bound to http://127.0.0.1:<端口>`；把 `<端口>` 记为 `U`。停止方式：`kill "$(cat "$TLS_HOME/pid")"`。

- [ ] **步骤 3：用 ego-browser 以用户视角验收**

先加载 ego-browser 技能。打开 `http://127.0.0.1:U/`，逐项检查，每项都要有结论，截图放系统临时目录：

1. 点「+ 新建端口」：类型默认「HTTP 接口」时出现「启用 HTTPS（TLS）」开关（未勾选），端口号预填 `8080`。
2. 类型切到 TCP 抓包 / UDP 抓包 / Syslog / SFTP：开关隐藏；切回 HTTP 接口或 WebService：开关重新出现且为未勾选。
3. 勾选开关：端口号变为 `8443`；取消勾选：变回 `8080`。先手改端口号为 `19196` 再勾选：端口号保持 `19196` 不被覆写。
4. 以「HTTP 接口 + 启用 HTTPS + 端口 `19196`」创建：抓到的 `POST /api/ports` 请求体含 `"tls":true`、响应 201 且带 `"tls":true`；创建后跳到详情页，页头的端口名之后出现 `HTTPS` 徽标。
5. 返回首页：该卡片上类型徽标 `HTTP` 之后有 `HTTPS` 徽标，颜色与类型徽标体系协调，间距与相邻元素一致。
6. 以「WebService (SOAP) + 启用 HTTPS + 端口 `19197`」创建：同 4–5。再建一个明文 HTTP 端口 `19195`：没有 `HTTPS` 徽标。
7. 在 `19196` 下新建接口 `GET /ping`（响应 `{"ok":true}`），点「▶ 启动」。进入 `19196` 的页面：页头徽标在；进入 `19195`：页头没有徽标。
8. 暗色与亮色两套主题、1440 与 1920 两种宽度各截图看一遍：弹窗、卡片、页头无错位、无换行挤压、文字没有被截断。
9. 浏览器控制台无报错；全部网络请求无 4xx / 5xx。

任何一项不通过都要先修再复验；确实无法验证的项必须在汇报里写明「未验证」，不得默认通过。

- [ ] **步骤 4：命令行交叉验证**

```bash
curl -sk --noproxy '*' "https://127.0.0.1:19196/ping"; echo
curl -s --noproxy '*' --max-time 5 "http://127.0.0.1:19196/ping" 2>&1 | head -2; echo "明文请求退出码=$?"
curl -s --noproxy '*' "http://127.0.0.1:19195/ping" 2>&1 | head -2; echo
lsof -iTCP:19196 -sTCP:LISTEN -P -n | awk 'NR>1{print $1, $9}'
```

预期：第一条输出 `{"ok":true}`；第二条拿不到 `{"ok":true}`（连接被断开或报错）；第三条返回 404 的 JSON（明文端口没有 `/ping`）；`19196` 由启动的 `node` 进程监听。

Java 默认客户端（`HttpsURLConnection`）的两种调用方式各验证一次（需要 JDK 11 及以上；本机没有 JDK 时在汇报里标「未验证」）：

```bash
export JAVA_PROBE=$(mktemp -d /tmp/mock-java-probe.XXXXXX)
cat > "$JAVA_PROBE/TlsProbe.java" <<'JAVA'
import java.io.InputStream;
import java.net.URL;

public class TlsProbe {
  public static void main(String[] args) throws Exception {
    try (InputStream in = new URL(args[0]).openStream()) {
      System.out.println("200 " + new String(in.readAllBytes()));
    } catch (Exception e) {
      Throwable c = e;
      while (c.getCause() != null) c = c.getCause();
      System.out.println("ERR " + c.getClass().getSimpleName() + ": " + c.getMessage());
    }
  }
}
JAVA
keytool -importcert -noprompt -alias mock-tools -file "$TLS_HOME/Documents/MockServer/tls/auto-cert.pem" -keystore "$JAVA_PROBE/ts.p12" -storetype PKCS12 -storepass changeit 2>&1 | tail -1
java -Djavax.net.ssl.trustStore="$JAVA_PROBE/ts.p12" -Djavax.net.ssl.trustStorePassword=changeit "$JAVA_PROBE/TlsProbe.java" "https://127.0.0.1:19196/ping"
java "$JAVA_PROBE/TlsProbe.java" "https://127.0.0.1:19196/ping"
rm -rf "$JAVA_PROBE"
```

预期：第一条输出 `200 {"ok":true}`（导入证书后开着校验能通）；第二条输出以 `ERR SunCertPathBuilderException` 开头（不导入证书时被拒绝）。

- [ ] **步骤 5：提交到本地（不推送）**

运行：`git status --short`
预期：修改 `public/index.html`、`public/views/port-cards.js`、`public/views/port-detail.js`、`public/app.js`、`public/styles.css`；`embed-assets/public/` 尚未同步（任务 8 统一同步）。验收环境先留着，任务 6、7 接着用。

```bash
git add public/index.html public/views/port-cards.js public/views/port-detail.js public/app.js public/styles.css
git commit -m "feat(ui): 新建端口弹窗支持启用 HTTPS，卡片与页头显示徽标"
```

---

### Task 6: WebService 地址复制与提示文案

**文件：**
- 修改：`public/views/ws-services.js:6-9`（`serviceAddress`）、`public/views/ws-services.js:64-65`（调用处）、`public/views/ws-detail.js:282-285`（调用处）、`server.js:108-113`（启动提示）、`public/index.html:680`（局域网说明）
- 测试：新建 `test/unit/ws-service-address.test.js`

**接口：**
- 产出：`serviceAddress(s, ports)`——第二个参数为端口实体数组；端口 `tls === true` 时协议为 `https`，否则沿用管理界面的 `location.protocol`。

- [ ] **步骤 1：写失败测试**

新建 `test/unit/ws-service-address.test.js`（该模块及其依赖在顶层不访问 DOM，可以直接引用；`location` 用全局桩替代）：

```js
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { serviceAddress } from '../../public/views/ws-services.js';

beforeEach(() => vi.stubGlobal('location', { protocol: 'http:', hostname: '127.0.0.1' }));
afterEach(() => vi.unstubAllGlobals());

describe('serviceAddress', () => {
  it('端口启用 HTTPS → https://（管理界面是 http 也不例外）', () => {
    const svc = { port: 19197, path: '/ws/UserService' };
    expect(serviceAddress(svc, [{ port: 19197, type: 'ws', tls: true }])).toBe('https://127.0.0.1:19197/ws/UserService');
  });

  it('明文端口、找不到端口实体、tls 为非布尔真值 → 沿用管理界面的协议', () => {
    const svc = { port: 19194, path: '/ws/UserService' };
    expect(serviceAddress(svc, [{ port: 19194, type: 'ws' }])).toBe('http://127.0.0.1:19194/ws/UserService');
    expect(serviceAddress(svc, [])).toBe('http://127.0.0.1:19194/ws/UserService');
    expect(serviceAddress(svc, [{ port: 19194, type: 'ws', tls: 'true' }])).toBe('http://127.0.0.1:19194/ws/UserService');
  });
});
```

- [ ] **步骤 2：运行测试，确认失败**

运行：`set -o pipefail; pnpm vitest run test/unit/ws-service-address.test.js 2>&1 | tail -15`
预期：FAIL——当前 `serviceAddress` 不看端口实体，第一条返回 `http://…`。

- [ ] **步骤 3：实现**

`serviceAddress`：

```js
/** 服务的访问地址（注意：UI 端口 ≠ mock 端口，必须用 service.port）。端口启用了 HTTPS 时协议用 https */
export function serviceAddress(s, ports = []) {
  const tls = ports.find((p) => p.port === s.port)?.tls === true;
  // 注意 'https:' 要带冒号（location.protocol 自带冒号，拼出的协议后面跟 //）
  return `${tls ? 'https:' : location.protocol}//${location.hostname}:${s.port}${s.path}`;
}
```

三处调用补上端口实体：`ws-services.js:64-65` 的两处改为 `serviceAddress(s, state.ports)`（`buildServiceCard` 目前不接收 `state`——把 `state` 经 `renderServiceCards` 传进 `buildServiceCard` 的第二个参数对象里）；`ws-detail.js:284` 改为 `serviceAddress(s, state.ports)`。

文案：

- `server.js:112` 的 `console.log` 循环之后追加一行 `console.log('[mock-server]   (ports with HTTPS enabled use https://<address>:<mock port>)');`。
- `public/index.html:680` 的「其他设备通过 … 访问；」改为「其他设备通过 <span class="mono">http://&lt;局域网地址&gt;:&lt;端口&gt;</span> 访问（启用 HTTPS 的端口用 <span class="mono">https://</span>）；」。

- [ ] **步骤 4：运行测试，确认通过**

运行：`set -o pipefail; pnpm vitest run test/unit/ws-service-address.test.js 2>&1 | tail -10`
预期：`Test Files 1 passed`。

- [ ] **步骤 5：浏览器与命令行验收**

验收环境沿用任务 5（若已停止，按任务 5 步骤 2 重启，端口数据都在临时 HOME 里）。先在页面上给两个 WS 端口各建一个服务（或用接口建）：

```bash
for p in 19194 19197; do curl -s --noproxy '*' -o /dev/null -w "port $p → HTTP %{http_code}\n" -X POST "http://127.0.0.1:$U/api/services" -H 'content-type: application/json' -d "{\"port\":$p,\"path\":\"/ws/UserService\",\"name\":\"UserService\"}"; done
```

（`19194` 是明文 WS 端口，先在页面上新建：WebService (SOAP)、不勾选 HTTPS。）刷新页面后逐项检查：

1. `19197` 的服务卡片点「复制地址」、点「?wsdl」：剪贴板内容以 `https://127.0.0.1:19197/` 开头。读剪贴板的办法：先在页面里执行 `window.__copied = null; navigator.clipboard.writeText = (t) => { window.__copied = t; return Promise.resolve(); };`，点按钮后读 `window.__copied`。
2. 进入 `19197` 的服务详情页，页头「复制地址」得到 `https://…`。
3. `19194`（明文）的三处复制结果以 `http://127.0.0.1:19194/` 开头（回归）。
4. 设置面板的局域网说明里出现「启用 HTTPS 的端口用 https://」。
5. 浏览器控制台无报错；网络请求无 4xx / 5xx。

```bash
curl -sk --noproxy '*' "https://127.0.0.1:19197/ws/UserService?wsdl" | grep -o 'location="[^"]*"'
curl -s --noproxy '*' "http://127.0.0.1:19194/ws/UserService?wsdl" | grep -o 'location="[^"]*"'
```

预期：`location="https://127.0.0.1:19197/ws/UserService"` 与 `location="http://127.0.0.1:19194/ws/UserService"`。

- [ ] **步骤 6：提交到本地（不推送）**

运行：`git status --short`
预期：修改 `public/views/ws-services.js`、`public/views/ws-detail.js`、`server.js`、`public/index.html`；新增 `test/unit/ws-service-address.test.js`。

```bash
git add public/views/ws-services.js public/views/ws-detail.js server.js public/index.html test/unit/ws-service-address.test.js
git commit -m "feat(ui): WebService 复制地址跟随端口加密方式"
```

---

### Task 7: 设置面板「HTTPS 证书」区块与替换对话框

**文件：**
- 新建：`public/views/tls-settings.js`
- 修改：`public/index.html:696` 之后（设置面板新增区块）、`public/index.html:703` 之后（新增「替换证书」对话框）、`public/app.js:36-70`（`api` 客户端）、`public/app.js:351-369`（`els`）、`public/app.js:1771-1782`（`openSettings`）、`public/app.js:2029-2033` 一带（初始化）、`public/views/port-start-fail.js:5-8` 与 `:39-58`、`public/styles.css`（区块内按钮排布）
- 测试：纯 DOM 交互，无自动化测试；以步骤 3–4 的浏览器验收与命令行交叉验证为准

**接口：**
- 依赖：任务 4 的 `/api/tls` 四个接口与信息对象形状；`confirmDialog`（`public/confirm-dialog.js:20`）、`showToast`（`public/toast.js:51`）。
- 产出：`initTlsSettings({ els, api, onApplied }): { load(): Promise<void> }`——`load()` 拉取并渲染证书信息，失败时渲染错误态；`onApplied` 在证书变更成功后调用（用来刷新端口运行状态）。`api` 客户端新增四个方法：`getTls()`、`replaceTlsCert({ cert, key })`、`clearTlsCert()`、`regenerateTls()`，非 2xx 时抛 `Error`（`message` 为服务端 `error`，`code` 为服务端 `code`）。

- [ ] **步骤 1：实现**

`public/index.html`，设置弹窗里「MCP Server」那一段的 `</div>`（原 `:696`）之后、`.modal-body` 结束之前插入：

```html
<div class="field field-wide" id="settingsTls">
  <label>HTTPS 证书</label>
  <p class="field-hint">所有启用 HTTPS 的端口共用这一张证书。这里的操作立即生效，不需要点「保存」；引擎运行中时会重新监听全部 mock 端口。</p>
  <p class="field-hint" id="settingsTlsStatus">正在读取…</p>
  <p class="field-hint mono" id="settingsTlsSubject" hidden></p>
  <p class="field-hint mono" id="settingsTlsSan" hidden></p>
  <p class="field-hint mono" id="settingsTlsFingerprint" hidden></p>
  <div class="settings-tls-actions" id="settingsTlsActions" hidden>
    <button class="btn btn-ghost" type="button" id="settingsTlsDownload">下载证书</button>
    <button class="btn btn-ghost" type="button" id="settingsTlsReplace">替换证书…</button>
    <button class="btn btn-ghost" type="button" id="settingsTlsReset">重新生成</button>
  </div>
</div>
```

设置弹窗（原 `:703` 的 `</div>`）之后新增对话框，复用 `.modal` / `.modal-panel` 体系：

```html
<div class="modal" id="tlsReplaceModal" hidden>
  <div class="modal-backdrop" id="tlsReplaceBackdrop"></div>
  <div class="modal-panel" role="dialog" aria-labelledby="tlsReplaceTitle" aria-modal="true">
    <div class="modal-header">
      <h2 class="section-label" id="tlsReplaceTitle">替换 HTTPS 证书</h2>
      <button class="btn btn-icon" id="tlsReplaceClose" aria-label="关闭">×</button>
    </div>
    <div class="modal-body">
      <div class="field field-wide">
        <label for="tlsReplaceCert">证书（PEM，可含证书链）</label>
        <textarea id="tlsReplaceCert" class="input mono" rows="8" spellcheck="false"></textarea>
        <input type="file" id="tlsReplaceCertFile" accept=".pem,.crt,.cer,.cert" hidden />
        <button class="btn btn-ghost btn-sm" type="button" id="tlsReplaceCertPick">选择文件</button>
        <button class="btn btn-ghost btn-sm" type="button" id="tlsReplaceCertClear">清空</button>
      </div>
      <div class="field field-wide">
        <label for="tlsReplaceKey">私钥（PEM 明文，不支持带口令）</label>
        <textarea id="tlsReplaceKey" class="input mono" rows="8" spellcheck="false" autocomplete="off"></textarea>
        <input type="file" id="tlsReplaceKeyFile" accept=".pem,.key" hidden />
        <button class="btn btn-ghost btn-sm" type="button" id="tlsReplaceKeyPick">选择文件</button>
        <button class="btn btn-ghost btn-sm" type="button" id="tlsReplaceKeyClear">清空</button>
        <p class="field-hint">两项都必填。私钥只保存在本机数据目录，不会出现在日志里。</p>
      </div>
      <p class="field-hint field-error" id="tlsReplaceError" hidden></p>
    </div>
    <div class="modal-footer">
      <button class="btn btn-ghost" id="tlsReplaceCancel">取消</button>
      <button class="btn btn-primary" id="tlsReplaceSave">替换</button>
    </div>
  </div>
</div>
```

`public/app.js`：

1. `api` 增加 `getTls`、`replaceTlsCert`、`clearTlsCert`、`regenerateTls`，共用一个内部请求函数：非 2xx 时 `throw Object.assign(new Error(json.error || "证书操作失败"), { code: json.code })`。
2. `els` 增加上面所有 `settingsTls*`、`tlsReplace*` 元素的引用。
3. `openSettings()` 末尾（`els.settingsModal.hidden = false;` 之前）调用 `tlsSettings.load()`（不 `await`，让它自己渲染）。
4. 初始化区（`startFailDialog = initPortStartFailDialog(...)` 一带）加 `tlsSettings = initTlsSettings({ els, api, onApplied: refreshRuntimeStatus });`，并在文件上方的对话框变量声明处声明 `let tlsSettings = null;`。

`public/views/tls-settings.js`，`initTlsSettings({ els, api, onApplied })`：

- `load()`：状态行写「正在读取…」、隐藏明细与按钮 → `api.getTls()` → 成功时按下表渲染；失败时状态行写 `证书不可用：${message}`，明细隐藏，按钮区只显示「恢复自动生成」。
- 信息渲染（时间用 `new Date(ms).toLocaleString('zh-CN', { hour12: false })`，与端口卡片同一写法；`subject` 里的换行替换成 `, `）：

| 元素 | 自动证书 | 自定义证书 |
|---|---|---|
| `#settingsTlsStatus` | `来源：自动生成 · 有效期至：{validTo}` | `来源：自定义 · 有效期至：{validTo}` |
| `expired === true` | 在有效期后追加 `（已过期）` | 同左 |
| `#settingsTlsSubject` | `使用者：{subject}` | `使用者：{subject}` |
| `#settingsTlsSan` | `覆盖地址：{san}`（`san` 为 `null` 时写 `覆盖地址：无`） | 同左 |
| `#settingsTlsFingerprint` | `指纹：{fingerprint256}` | 同左 |
| `#settingsTlsReset` 的文字 | `重新生成` | `恢复自动生成` |

- 四个动作：

| 按钮 | 行为 |
|---|---|
| 下载证书 | 把 `info.cert` 做成 `Blob`（`application/x-pem-file`），文件名 `mock-tools-cert.pem`，触发下载后 `URL.revokeObjectURL`；提示「证书已下载」 |
| 替换证书… | 打开对话框：清空两个文本域、隐藏错误行。对话框里「选择文件」把所选文件读进对应文本域（`file.text()`），「清空」清空对应文本域；「替换」时任一文本域为空则显示「证书和私钥都必须填写」，否则调 `api.replaceTlsCert({ cert, key })`：成功后关闭对话框、清空文本域、提示「已替换 HTTPS 证书」、`await load()`、`await onApplied?.()`；失败则在对话框内显示服务端的错误文案 |
| 重新生成 | `confirmDialog({ title: "重新生成证书", message: "将签发一张新的自签证书，已导入旧证书的调用方需要重新导入。确认继续？", confirmText: "重新生成" })` → `api.regenerateTls()` → 提示「已重新生成自签证书」→ `load()`、`onApplied` |
| 恢复自动生成 | `confirmDialog({ title: "恢复自动生成", message: "将删除自定义证书，回到自动生成的证书。确认继续？", danger: true, confirmText: "恢复自动生成" })` → `api.clearTlsCert()` → 提示「已恢复为自动生成的证书」→ `load()`、`onApplied` |

- 失败态下点「恢复自动生成」同样走 `api.clearTlsCert()`（没有自定义文件时服务端按幂等处理，会回到正常态）。
- 对话框关闭（✕ / 遮罩 / 取消 / Esc）时清空两个文本域，不让私钥留在 DOM 里。
- 动作进行中把按钮置为 `disabled`，完成后恢复，避免重复提交。

`public/views/port-start-fail.js`：

1. `REASON_LABEL` 增加 `INVALID_CERT: 'HTTPS 证书无效'`。
2. 提示文案按原因区分：`EADDRINUSE` 维持现状；`EACCES` 维持「特权端口无法靠结束进程解决，请改为 ≥1024 的端口」；`INVALID_CERT` 显示「请到『设置 → HTTPS 证书』重新生成或恢复自动生成」；其余原因不显示提示（现状是一律显示「特权端口…」，属于顺带修正）。

`public/styles.css`：`.settings-tls-actions { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 8px; }`；对话框里的「选择文件」按钮与文本域之间留出与现有弹窗一致的间距。

- [ ] **步骤 2：准备替换用的证书**

```bash
export TLS_FIX=$(mktemp -d /tmp/mock-tls-fix.XXXXXX)
openssl req -x509 -newkey rsa:2048 -nodes -keyout "$TLS_FIX/key.pem" -out "$TLS_FIX/cert.pem" -days 2 -subj "/CN=my.internal" -addext "subjectAltName=DNS:my.internal" 2>&1 | tail -2
echo "bad" > "$TLS_FIX/bad.pem"
head -1 "$TLS_FIX/cert.pem"; head -1 "$TLS_FIX/key.pem"
```

预期：两行分别是 `-----BEGIN CERTIFICATE-----` 与 `-----BEGIN PRIVATE KEY-----`。

- [ ] **步骤 3：用 ego-browser 以用户视角验收**

验收环境沿用任务 5（前端文件改了，需要重启一次：停掉后按任务 5 步骤 2 重新启动，数据都在同一个 `$TLS_HOME` 里——重启时把 `TLS_HOME` 指向原来的目录）。打开 `http://127.0.0.1:U/`，逐项检查：

1. 打开设置弹窗：最下方出现「HTTPS 证书」区块，状态行「来源：自动生成 · 有效期至：…」，显示使用者、覆盖地址（含 `localhost`、`127.0.0.1`）、指纹；三个按钮为「下载证书」「替换证书…」「重新生成」。区块在弹窗内没有溢出，滚动到底可见。
2. 点「下载证书」：保存下来的文件以 `-----BEGIN CERTIFICATE-----` 开头。
3. 点「替换证书…」：对话框打开，两个文本域为空。直接点「替换」：出现「证书和私钥都必须填写」。
4. 证书文本域粘贴 `$TLS_FIX/bad.pem` 的内容、私钥填 `$TLS_FIX/key.pem`：点「替换」后对话框内显示服务端的错误文案，对话框不关闭；关掉设置再打开，来源仍是「自动生成」。
5. 「选择文件」分别选 `$TLS_FIX/cert.pem` 与 `$TLS_FIX/key.pem`：两个文本域被填入。点「替换」：抓到的 `PUT /api/tls/cert` 响应 200；对话框关闭；提示「已替换 HTTPS 证书」；状态行变为「来源：自定义」，按钮变为「恢复自动生成」。
6. 引擎运行中时替换：替换后立刻出现一次 `GET /api/runtime/status`（端口状态即时刷新）。
7. 关闭对话框后重新打开：两个文本域是空的（私钥没有留在页面里）。
8. 点「恢复自动生成」：出现确认框；确认后状态行回到「来源：自动生成」。
9. 点「重新生成」：出现确认框；确认后指纹与之前不同。
10. 启动失败对话框：在终端执行 `printf 'broken' > "$TLS_HOME/Documents/MockServer/tls/custom-cert.pem"` 制造证书损坏，停止引擎后点「▶ 启动」：对话框里 `19196`、`19197` 的原因是「HTTPS 证书无效」，提示为「请到『设置 → HTTPS 证书』重新生成或恢复自动生成」，没有「特权端口」字样，也没有「强制启动」按钮。
11. 同一状态下打开设置：状态行「证书不可用：…」，只有「恢复自动生成」按钮；点它并确认后恢复正常显示。
12. 暗色与亮色两套主题、1440 与 1920 两种宽度各截图看一遍；浏览器控制台无报错；网络请求无 4xx / 5xx（步骤 4 里故意触发的 `400` 除外）。

任何一项不通过都要先修再复验；确实无法验证的项必须在汇报里写明「未验证」。

- [ ] **步骤 4：命令行交叉验证**

在设置里再执行一次「替换证书…」（「选择文件」选 `$TLS_FIX/cert.pem` 与 `$TLS_FIX/key.pem`），引擎保持运行，运行前两条；点「恢复自动生成」并确认后运行第三条：

```bash
# 自定义证书生效时：跳过校验能通；导入自定义证书并按证书里的域名访问能通
curl -sk --noproxy '*' "https://127.0.0.1:19196/ping"; echo
curl -s --noproxy '*' --cacert "$TLS_FIX/cert.pem" --resolve "my.internal:19196:127.0.0.1" "https://my.internal:19196/ping"; echo
# 恢复自动生成后：导入自动证书能通
curl -s --noproxy '*' --cacert "$TLS_HOME/Documents/MockServer/tls/auto-cert.pem" "https://127.0.0.1:19196/ping"; echo
```

预期：三条都输出 `{"ok":true}`。

- [ ] **步骤 5：停止验收环境，提交到本地（不推送）**

```bash
kill "$(cat "$TLS_HOME/pid")" 2>/dev/null; rm -rf "$TLS_HOME" "$TLS_FIX"
git status --short
git add public/views/tls-settings.js public/index.html public/app.js public/views/port-start-fail.js public/styles.css
git commit -m "feat(ui): 设置面板新增 HTTPS 证书区块与替换对话框"
```

预期：提交里新增 `public/views/tls-settings.js`，修改 `public/index.html`、`public/app.js`、`public/views/port-start-fail.js`、`public/styles.css`。

---

### Task 8: 文档同步、全量回归与编译产物冒烟

**文件：**
- 修改：`README.md`（`:15` 特性、`:16` 之后新增特性、`:84-92` 之后新增小节、`:189-206` 架构目录树）、`CLAUDE.md`（`:31` 技术栈、`:67` 之后新增段落、模块表、`:137` MCP、`:159-160` 测试布局、`:180` 不变量第 9 条、`:185` 之后新增第 15 条）、`embed-assets/public/`（同步）

- [ ] **步骤 1：同步文档**

`README.md`：

1. `:15`「多协议端口」一条的末尾追加「；HTTP / WS 端口可启用 HTTPS（自签证书，支持替换为自己的证书）」。
2. 「局域网访问」特性条目之后新增：`- 🔒 **HTTPS mock** —— HTTP 接口与 WebService 端口新建时可勾选「启用 HTTPS」，接口配置与日志与明文完全一致；证书默认自动生成（覆盖 localhost / 127.0.0.1 / ::1 / 本机局域网 IP），可在设置面板查看、下载、替换、恢复；用于模拟内网 HTTPS 调用`。
3. 「局域网访问」小节之后、`## 🤖 MCP` 之前新增小节：

```md
### HTTPS 端口

模拟内网的 HTTPS 调用：

1. 新建端口，类型选 **HTTP 接口** 或 **WebService (SOAP)**，勾选 **启用 HTTPS（TLS）**（端口预填 8443 起）。创建后不可更改；接口 / 服务的配置方式与明文端口完全相同。
2. 启动后用 `https://` 访问。证书是自签的，调用方按下面任一方式处理：
   - 跳过证书校验：`curl -k https://127.0.0.1:8443/path`、Java 客户端信任所有证书、Python `requests` 的 `verify=False`。
   - 导入证书后开着校验：设置 → **HTTPS 证书** → **下载证书**，然后
     `keytool -importcert -alias mock-tools -file mock-tools-cert.pem -keystore truststore.p12 -storetype PKCS12`，
     启动参数加 `-Djavax.net.ssl.trustStore=truststore.p12 -Djavax.net.ssl.trustStorePassword=<口令>`。
   - 证书覆盖 `localhost`、`127.0.0.1`、`::1` 和生成证书时的本机局域网 IP。换了网络、需要新的 IP 时，在设置里点「重新生成」。
3. WebService 端口启用 HTTPS 后，「复制地址」「?wsdl」给出的都是 `https://` 地址。
4. 要用自己的证书（上级的测试证书、模拟过期证书、带指定域名）：设置 → **HTTPS 证书** → **替换证书…**，填入 PEM 证书（可含证书链，叶子在前）与 PEM 明文私钥。带口令的私钥请先去掉口令；`.pfx` / `.p12` 先转成 PEM：

   ```bash
   openssl pkcs12 -in server.pfx -clcerts -nokeys -out server-cert.pem
   openssl pkcs12 -in server.pfx -nocerts -nodes -out server-key.pem
   # .jks 先转成 .p12
   keytool -importkeystore -srckeystore server.jks -destkeystore server.p12 -srcstoretype JKS -deststoretype PKCS12
   ```

证书文件在 `<存储路径>/tls/`，更换存储目录时会一并迁移。替换、恢复、重新生成在引擎运行中时会重新监听全部 mock 端口。不支持客户端证书（双向认证）。
```

4. 架构目录树的 `src/` 下新增两行（放在 `api-sftp.js` 与 `config-store.js` 两行之间）：

```text
│   ├── tls-cert.js          # HTTPS 证书：自签生成 / 自定义校验 / 加载落盘
│   ├── api-tls.js           # /api/tls 证书查看、替换、恢复、重新生成
```

`CLAUDE.md`：

1. `:31` 的 `Node ≥18` 改为 `Node ≥20`。
2. `:67` 的局域网访问段落之后新增一段：

```md
HTTPS 证书（`<storage>/tls/`）由设置面板「HTTPS 证书」区块管理：`auto-*` 是自动生成的自签证书（首次需要时生成），`custom-*` 是用户替换的证书（存在即优先）。`GET /api/tls` 查看当前信息，`PUT /api/tls/cert` 替换，`DELETE /api/tls/cert` 恢复自动生成，`POST /api/tls/regenerate` 重新生成；后三者落盘后经 `syncMockEngine` 重绑。私钥不进 `data.json`、不出现在任何响应与日志里。
```

3. 模块表：`src/api-sftp.js` 一行之后新增 `| \`src/api-tls.js\` | \`/api/tls\` 证书查看 / 替换 / 恢复 / 重新生成 | 私钥永不出响应；变更后 \`syncMockEngine\` |`；`src/sftp-fs.js` 一行之后新增 `| \`src/tls-cert.js\` | HTTPS 证书：自签生成（\`selfsigned\`）、自定义校验、加载与落盘 | 自签证书的算法 / 有效期 / 扩展必须显式传（库默认 sha1、365 天）；配对判定比较公钥，不用 \`X509Certificate.verify\`；入库前去 BOM、规整换行；Node 的 \`keyUsage\` 属性返回的是扩展密钥用途 OID |`。
4. `:137` 的 MCP 说明末尾追加「`create_port` 支持 `tls`（仅 http / ws 类型）」。
5. `:159-160` 测试布局：unit 一行的括号清单加 `tls-cert, mock-engine-tls, ws-service-address`，integration 一行加 `api-tls`。
6. `:180` 不变量第 9 条末尾追加「http / ws 端口可带可选 `tls: true` 启用 HTTPS（仅启用时写入，创建后不可改；引擎只认 `=== true`）。」。
7. `:185` 第 14 条之后新增第 15 条：

```md
15. **HTTPS 端口**：`ports[].tls === true` 的 http / ws 端口由 `https.createServer` 提供服务，接口路由与日志与明文一致；全局一张证书存于 `<storage>/tls/`（`custom-*` 优先于 `auto-*`），私钥不进 `data.json`、不出现在任何响应与日志；`?wsdl` 与界面「复制地址」对这类端口输出 `https://`；证书经 `/api/tls` 替换 / 恢复 / 重新生成后走 `syncMockEngine` 重绑；交给 `https.createServer` 的 `cert` 一律是拼接字符串，不传数组。
```

- [ ] **步骤 2：同步 `embed-assets/public/`**

运行（与 `build.mjs` 的「整树覆盖，含删除已移除文件」保持一致）：

```bash
node -e "const fs=require('node:fs');fs.rmSync('embed-assets/public',{recursive:true,force:true});fs.cpSync('public','embed-assets/public',{recursive:true});console.log('Synced public/ → embed-assets/public/')" && diff -rq public embed-assets/public && echo "embed-assets 与 public 一致"
```

预期：打印「Synced…」与「embed-assets 与 public 一致」。

- [ ] **步骤 3：实测 README 里的转换命令**

```bash
export P12=$(mktemp -d /tmp/mock-p12.XXXXXX)
openssl req -x509 -newkey rsa:2048 -nodes -keyout "$P12/key.pem" -out "$P12/cert.pem" -days 2 -subj "/CN=localhost" 2>/dev/null
openssl pkcs12 -export -inkey "$P12/key.pem" -in "$P12/cert.pem" -out "$P12/server.pfx" -passout pass:secret 2>&1 | tail -1
openssl pkcs12 -in "$P12/server.pfx" -passin pass:secret -clcerts -nokeys -out "$P12/out-cert.pem" 2>&1 | tail -1
openssl pkcs12 -in "$P12/server.pfx" -passin pass:secret -nocerts -nodes -out "$P12/out-key.pem" 2>&1 | tail -1
head -1 "$P12/out-cert.pem"; head -1 "$P12/out-key.pem"; rm -rf "$P12"
```

预期：最后两行是 `-----BEGIN CERTIFICATE-----` 与 `-----BEGIN PRIVATE KEY-----`。macOS 自带的 LibreSSL 在导入 pfx 时可能要求加 `-legacy`；若本机只有 LibreSSL 且命令报错，在汇报里把这两条命令标为「未在本机实测」，不要改 README 里给用户的写法。

- [ ] **步骤 4：全量回归**

运行：`set -o pipefail; pnpm test 2>&1 | tail -12`
预期：`Test Files 50 passed (50)`（49 + 任务 6 的 `ws-service-address`），用例全部通过。

- [ ] **步骤 5：编译产物冒烟**

```bash
unset http_proxy https_proxy all_proxy HTTP_PROXY HTTPS_PROXY ALL_PROXY
bun build.mjs > /tmp/mock-https-build.log 2>&1; echo "构建退出码=$?"; tail -3 /tmp/mock-https-build.log
export TLS_BIN=$(mktemp -d /tmp/mock-tls-bin.XXXXXX); mkdir -p "$TLS_BIN/Documents"
HOME="$TLS_BIN" MOCK_HEADLESS=1 ./mockserver >"$TLS_BIN/server.log" 2>&1 & echo $! >"$TLS_BIN/pid"
for i in $(seq 1 40); do grep -q "WebUI bound" "$TLS_BIN/server.log" 2>/dev/null && break; kill -0 "$(cat "$TLS_BIN/pid")" 2>/dev/null || break; perl -e 'select(undef,undef,undef,0.25)'; done
grep -E "WebUI bound|Failed|MOCK_ERROR" "$TLS_BIN/server.log" | head -4
```

把日志里 `WebUI bound to http://127.0.0.1:<端口>` 的 `<端口>` 记为 `B`，然后：

```bash
curl -s --noproxy '*' -o /dev/null -w "建端口 %{http_code}\n" -X POST "http://127.0.0.1:$B/api/ports" -H 'content-type: application/json' -d '{"port":19198,"type":"http","tls":true}'
curl -s --noproxy '*' -o /dev/null -w "建接口 %{http_code}\n" -X POST "http://127.0.0.1:$B/api/endpoints" -H 'content-type: application/json' -d '{"port":19198,"method":"GET","path":"/ping","response":{"ok":true}}'
curl -s --noproxy '*' -o /dev/null -w "启动引擎 %{http_code}\n" -X POST "http://127.0.0.1:$B/api/runtime/start"
curl -sk --noproxy '*' "https://127.0.0.1:19198/ping"; echo
curl -s --noproxy '*' --cacert "$TLS_BIN/Documents/MockServer/tls/auto-cert.pem" "https://127.0.0.1:19198/ping"; echo
curl -s --noproxy '*' --max-time 5 "http://127.0.0.1:19198/ping" 2>&1 | head -1; echo "明文请求退出码=$?"
curl -s --noproxy '*' "http://127.0.0.1:$B/api/tls" | head -c 200; echo
kill "$(cat "$TLS_BIN/pid")" 2>/dev/null; rm -rf "$TLS_BIN"
```

预期：三个创建 / 启动请求分别是 `201`、`201`、`200`；两条 `https` 请求都输出 `{"ok":true}`（第二条证明 Bun 运行时下自动证书能生成、导入信任库也能通）；明文请求拿不到 `{"ok":true}`；`GET /api/tls` 的输出含 `"source":"auto"`。

- [ ] **步骤 6：提交文档与嵌入副本（不推送）**

```bash
git status --short
git diff --check
git add README.md CLAUDE.md embed-assets/public
git commit -m "docs: 同步 HTTPS 端点说明与前端嵌入副本"
git status --short
```

预期：`git diff --check` 无输出（无空白错误）；提交只包含文档与 `embed-assets/public/`；提交后 `git status --short` 只剩 `.ua/`。向用户报告：全量测试结果、编译产物冒烟结果、未验证项（如有）；同时提醒：桌面版与命令行单文件需要重新打包后才带上这个功能。

---

## 自查记录

- 设计覆盖：覆盖范围与入口形式（任务 3、5）、引擎与 `?wsdl`（任务 2）、证书模块与配置（任务 1）、`/api/tls` 四接口（任务 4）、存储迁移随迁（任务 4）、设置面板四动作与替换对话框（任务 7）、WS 复制地址（任务 6）、启动失败对话框文案（任务 7）、启动提示与局域网说明（任务 6）、文档（任务 8）均有对应任务；「握手失败日志仅 Node」由任务 2 的实现注释与用例体现。
- 步骤扫描：每个测试步骤给出用例名与断言；每个实现步骤给出签名、落点与设计稿钉死的取值；前端三个任务没有自动化测试，以浏览器验收清单为准并如实写明。
- 类型一致：`loadTlsMaterial` / `TLS_DIR_NAME` / `AUTO_CERT_FILES` / `CUSTOM_CERT_FILES`（任务 1 → 2、4）、`registerTlsRoutes`（任务 4 → `src/api.js`）、`serviceAddress(s, ports)`（任务 6）、`api.createPort(..., tls)`（任务 3 → 5）、`initTlsSettings({ els, api, onApplied })`（任务 7）在各任务间一致。
- 评审重点：六条各自落到具体用例，见该节末尾的指引。
