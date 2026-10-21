// scripts/sftp-packaged-smoke.mjs
// 打包产物 SFTP 冒烟：启动编译后的单文件可执行 → 等控制面就绪 → 建 sftp 端口
// → 用 ssh2 客户端登录 → 写文件 → 回读校验 → 退出。
//
// 用法：node scripts/sftp-packaged-smoke.mjs [binaryPath]
//   binaryPath 默认 ./mockserver（Bun 单文件产物）；也可指向 src-tauri/binaries/ 下的 sidecar。
//
// 关键约定：
//   - HOME 指向临时目录 → 存储路径隔离（默认 ~/Documents/MockServer），不污染真实配置
//   - 控制面端口兼容两种就绪信号：桌面握手行 MOCK_READY {"host","port"}
//     与服务端日志行 "[mock-server] WebUI bound to http://host:port"
//   - stdout / stderr 分开累积：避免两条流交错写坏半行 JSON
//   - MOCK_DESKTOP 由调用方通过环境变量传入：置 1 可避免弹出浏览器窗口
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import ssh2 from 'ssh2';

// ssh2 是 CJS 包：具名 import 在纯 Node ESM 下不可用，取 default 再解构
const { Client } = ssh2;

const binary = path.resolve(process.argv[2] || './mockserver');
if (!fs.existsSync(binary)) {
  console.error(`未找到产物：${binary}`);
  process.exit(1);
}

const READY_TIMEOUT_MS = Number(process.env.SMOKE_READY_TIMEOUT_MS || 30000);
const MOCK_USERNAME = 'mock';
const MOCK_PASSWORD = 'mock';

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sftp-smoke-home-'));
const child = spawn(binary, [], {
  env: { ...process.env, HOME: home, USERPROFILE: home },
  stdio: ['ignore', 'pipe', 'pipe'],
});

// stdout / stderr 分开累积：既用于解析就绪信号，也用于失败时打印诊断
let stdoutText = '';
let stderrText = '';
child.stdout.on('data', (buf) => {
  stdoutText += buf.toString();
});
child.stderr.on('data', (buf) => {
  stderrText += buf.toString();
});
// spawn 失败（产物不可执行等）时 'error' 会触发；不监听会变成未捕获异常
let spawnError = null;
child.on('error', (e) => {
  spawnError = e;
});

/** 从单条流里解析控制面 {host, port}；解析不到返回 null */
function parseControlPlane(text) {
  const ready = /MOCK_READY\s+(\{[^\n]*\})/.exec(text);
  if (ready) {
    try {
      const j = JSON.parse(ready[1]);
      if (Number.isInteger(j.port) && j.port > 0) {
        return { host: j.host || '127.0.0.1', port: j.port };
      }
    } catch {
      // JSON 解析失败 → 落到 WebUI 日志行
    }
  }
  const bound = /WebUI bound to http:\/\/([^\s:/]+):(\d+)/.exec(text);
  if (bound) return { host: bound[1], port: Number(bound[2]) };
  return null;
}

/** 监听地址归一：通配/空 host 一律回落到 127.0.0.1（与 Tauri 壳 webview_url 同口径） */
function connectHost(host) {
  return !host || host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
}

function dumpOutput() {
  return `--- stdout ---\n${stdoutText}\n--- stderr ---\n${stderrText}`;
}

async function waitFor(fn, timeoutMs, label) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const v = await fn();
    if (v) return v;
    if (spawnError) throw new Error(`产物启动失败：${spawnError.message}`);
    if (child.exitCode !== null) {
      throw new Error(`产物提前退出（exit=${child.exitCode}）\n${dumpOutput()}`);
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`等待${label}超时（${timeoutMs}ms）\n${dumpOutput()}`);
}

let exitCode = 1;
try {
  const control = await waitFor(
    () => parseControlPlane(stdoutText) || parseControlPlane(stderrText),
    READY_TIMEOUT_MS,
    '控制面就绪',
  );
  const baseURL = `http://${connectHost(control.host)}:${control.port}`;

  const sftpPort = await freePort();
  const create = await fetch(`${baseURL}/api/ports`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      port: sftpPort,
      type: 'sftp',
      sftp: { username: MOCK_USERNAME, password: MOCK_PASSWORD },
    }),
  });
  if (!create.ok) {
    throw new Error(`创建 sftp 端口失败：HTTP ${create.status} ${await create.text()}`);
  }

  // 引擎默认不随启动自动监听 mock 端口，必须显式 start（见 MEMORY：引擎由前端触发启动）
  const startRes = await fetch(`${baseURL}/api/runtime/start`, { method: 'POST' });
  if (!startRes.ok) {
    throw new Error(`启动运行时失败：HTTP ${startRes.status} ${await startRes.text()}`);
  }
  const started = await startRes.json();
  const failed = started.failed || [];
  if (failed.some((f) => f.port === sftpPort)) {
    throw new Error(`sftp 端口 ${sftpPort} 绑定失败：${JSON.stringify(failed)}`);
  }

  const conn = await new Promise((resolve, reject) => {
    const c = new Client();
    c.on('ready', () => resolve(c))
      .on('error', reject)
      .connect({
        host: connectHost(control.host),
        port: sftpPort,
        username: MOCK_USERNAME,
        password: MOCK_PASSWORD,
      });
  });
  const sftp = await new Promise((resolve, reject) =>
    conn.sftp((err, s) => (err ? reject(err) : resolve(s))));

  const payload = Buffer.from('packaged smoke ok');
  await new Promise((resolve, reject) =>
    sftp.writeFile('/smoke.txt', payload, (err) => (err ? reject(err) : resolve())));
  const back = await new Promise((resolve, reject) =>
    sftp.readFile('/smoke.txt', (err, b) => (err ? reject(err) : resolve(b))));
  conn.end();

  if (!Buffer.isBuffer(back) || !back.equals(payload)) {
    throw new Error(`回读内容不一致：期望 ${payload.toString()}，实际 ${String(back)}`);
  }
  console.log('SFTP packaged smoke: PASS');
  exitCode = 0;
} catch (e) {
  console.error(`SFTP packaged smoke: FAIL — ${e.message}`);
  exitCode = 1;
} finally {
  child.kill('SIGTERM');
  await new Promise((r) => setTimeout(r, 500));
  if (child.exitCode === null) child.kill('SIGKILL');
  fs.rmSync(home, { recursive: true, force: true });
}

// 管道写入是异步的：显式退出前先等 stdout 落盘，避免 PASS/FAIL 行被截断
await new Promise((resolve) => process.stdout.write('', resolve));
process.exit(exitCode);
