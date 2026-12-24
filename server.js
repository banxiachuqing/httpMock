import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import fs from 'node:fs/promises';
import express from 'express';
import open from 'open';
import { ConfigStore } from './src/config-store.js';
import { LogBuffer } from './src/log-buffer.js';
import { MockEngine, ALL_INTERFACE_HOSTS } from './src/mock-engine.js';
import { createApi } from './src/api.js';
import { getVersion } from './src/version.js';
import { defaultStoragePath, ensureDir } from './src/paths.js';
import { listLocalIPv4s } from './src/network.js';
import { startParentWatchdog } from './src/parent-watchdog.js';

const __dirname = process.env.MOCK_SERVER_DIR || path.dirname(fileURLToPath(import.meta.url));

export async function startServer({ storagePath, uiPort, openBrowser = true, host, publicPath, desktop = false } = {}) {
  // Resolve bind host: param > MOCK_HOST env > 127.0.0.1
  const finalHost = host || process.env.MOCK_HOST || '127.0.0.1';

  const finalStoragePath = storagePath || defaultStoragePath();
  ensureDir(finalStoragePath);

  const finalPublicPath = publicPath || path.join(__dirname, 'public');

  const configStore = new ConfigStore({ storagePath: finalStoragePath });
  await configStore.load();

  const logBuffer = new LogBuffer(500);
  // MockEngine reads maxBodyBytes dynamically from configStore on every request
  const mockEngine = new MockEngine({ logBuffer, bindHost: finalHost, configStore });

  const app = createApi({ storagePath: finalStoragePath, configStore, logBuffer, mockEngine });
  // Serve CodeMirror ESM modules from node_modules
  for (const pkg of ['view', 'state', 'lang-json', 'lang-xml', 'lint', 'commands', 'language']) {
    app.use(`/vendor/codemirror/${pkg}`, express.static(path.join(__dirname, 'node_modules', `@codemirror/${pkg}`)));
  }
  // Serve CodeMirror transitive deps
  const transitiveMap = {
    'crelt': 'crelt',
    'style-mod': 'style-mod',
    'w3c-keyname': 'w3c-keyname',
    '@marijn/find-cluster-break': '@marijn/find-cluster-break',
    '@lezer/common': '@lezer/common',
    '@lezer/highlight': '@lezer/highlight',
    '@lezer/json': '@lezer/json',
    '@lezer/lr': '@lezer/lr',
    '@lezer/xml': '@lezer/xml',
  };
  for (const [route, pkg] of Object.entries(transitiveMap)) {
    app.use(`/vendor/${route}`, express.static(path.join(__dirname, 'node_modules', pkg)));
  }

  const pkgVersion = await getVersion();
  const indexHtmlTemplate = await fs.readFile(path.join(finalPublicPath, 'index.html'), 'utf8');
  const indexHtml = indexHtmlTemplate.replaceAll('{{VERSION}}', pkgVersion);

  // Static files (no index fallback — index.html served explicitly below)
  app.use(express.static(finalPublicPath, { index: false }));

  // Serve index.html (with version) for / and SPA-style paths.
  app.get(/^(?!\/api\/).*/, (_req, res) => {
    res.type('html').send(indexHtml);
  });

  // 404 for /api/* unmatched
  app.use((req, res) => {
    res.status(404).json({ error: 'not found', code: 'NOT_FOUND' });
  });

  const desired = uiPort ?? configStore.config.settings.uiPort ?? 5050;
  const server = await listenWithFallback(app, desired, finalHost);
  const port = server.address().port;

  // 桌面壳握手协议（spec: docs/superpowers/specs/2026-08-14-tauri-desktop-design.md §4）
  // 必须打在 hints 之前，壳拿到就绪行即可导航，其余输出进入壳的 tail 缓冲
  if (desktop) {
    // 壳被 SIGKILL（tauri dev Ctrl+C / 崩溃 / 强退）时壳侧 kill_sidecar 不会执行，
    // 看门狗检测父进程死亡并自杀，避免孤儿 sidecar 占住端口
    startParentWatchdog({
      onOrphaned: () => process.exit(0),
      log: (m) => console.log(`[mock-server] ${m}`),
    });
    process.stdout.write(`MOCK_READY ${JSON.stringify({ host: finalHost, port })}\n`);
  }

  // Print connection hints
  console.log(`[mock-server] WebUI bound to http://${finalHost}:${port}`);
  const lanIps = listLocalIPv4s();
  const mockOnAllInterfaces = ALL_INTERFACE_HOSTS.has(mockEngine.bindHost);
  if (finalHost === '127.0.0.1') {
    console.log('[mock-server]   → accessible at: http://127.0.0.1:' + port);
    // mock 端口已因开关/通配启动地址对局域网开放时，不再打印「无法访问」的自相矛盾提示
    if (lanIps.length > 0 && !mockOnAllInterfaces) {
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
  // mock 端口监听在所有网卡时（设置开关或通配启动地址），列出其他设备可用的地址
  if (mockOnAllInterfaces && lanIps.length > 0) {
    console.log('[mock-server]   → mock ports listen on all interfaces; other devices on your LAN can reach them at:');
    for (const { name, address } of lanIps) {
      console.log(`[mock-server]     http://${address}:<mock port>  (${name})`);
    }
    console.log('[mock-server]   (ports with HTTPS enabled use https://<address>:<mock port>)');
  }

  if (openBrowser) {
    const displayHost = finalHost === '127.0.0.1' ? 'localhost' : finalHost;
    const url = `http://${displayHost}:${port}`;
    open(url).catch(() => {});
  }

  return {
    configStore,
    logBuffer,
    mockEngine,
    server,
    port,
    host: finalHost,
    async close() {
      await mockEngine.stop();
      await new Promise((r) => server.close(r));
    },
  };
}

function listenWithFallback(app, startPort, host) {
  return new Promise((resolve, reject) => {
    const tryPort = (p) => {
      const s = app.listen(p, host);
      s.once('error', (err) => {
        if (err.code === 'EADDRINUSE' && p < startPort + 50) {
          tryPort(p + 1);
        } else {
          reject(err);
        }
      });
      s.once('listening', () => resolve(s));
    };
    tryPort(startPort);
  });
}

// pathToFileURL 处理平台差异：Windows 上 argv[1] 是反斜杠盘符路径，
// 手工拼 `file://${argv[1]}` 永远不等于 import.meta.url（file:///C:/...），会导致 isMain 误判
const isMain =
  import.meta.url === pathToFileURL(path.resolve(process.argv[1] || '')).href ||
  !!process.env.MOCK_SERVER_DIR;
if (isMain) {
  const desktop = !!process.env.MOCK_DESKTOP;
  // MCP 模式：stdio 归 JSON-RPC 协议专用，进程不跑 WebUI（自动拉起链路见 src/mcp-server.js）
  if (process.argv[2] === 'mcp') {
    import('./src/mcp-server.js')
      .then((m) => m.startMcpCli())
      .catch((e) => {
        console.error('Failed to start MCP server:', e.message);
        process.exit(1);
      });
  } else {
    startServer({ openBrowser: !desktop && !process.env.MOCK_HEADLESS, desktop }).catch((e) => {
      if (desktop) process.stdout.write(`MOCK_ERROR ${JSON.stringify({ message: e.message })}\n`);
      console.error('Failed to start:', e.message);
      process.exit(1);
    });
  }
}
