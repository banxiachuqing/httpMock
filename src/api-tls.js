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
    const removed = await clearCustomTls({ tlsDir: tlsDir() });
    // 没有自定义证书时按幂等处理：不重绑引擎，避免无意义地打断既有连接
    if (removed) await apply();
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
