// /api/sftp/:port/* —— SFTP 虚拟目录的文件管理（直接操作磁盘，不依赖引擎运行状态）。
import path from 'node:path';
import { AppError } from './errors.js';
import {
  MAX_SFTP_FILE_BYTES, SftpFsError, listDir, readFileContent, writeFileContent,
  mkdirVirtual, removeVirtual, renameVirtual,
} from './sftp-fs.js';

function mapError(err) {
  if (err instanceof AppError) return err;
  if (err instanceof SftpFsError) {
    const status = err.code === 'NO_SUCH_FILE' ? 404
      : err.code === 'ALREADY_EXISTS' ? 409
      : err.code === 'FILE_TOO_LARGE' ? 413
      : 400;
    return new AppError(status, err.code, err.message);
  }
  if (err?.code === 'ENOENT') return new AppError(404, 'NOT_FOUND', 'file not found');
  if (err?.code === 'EEXIST') return new AppError(400, 'ALREADY_EXISTS', 'target already exists');
  // 未知 fs 错误统一收敛为通用消息，避免把宿主绝对路径带进响应
  return new AppError(500, 'FS_ERROR', 'file operation failed');
}

function requireSftpPort(configStore, rawPort) {
  const port = Number(rawPort);
  const entity = configStore.config.ports.find((p) => p.port === port);
  if (!entity) throw new AppError(404, 'NOT_FOUND', 'port not found');
  if (entity.type !== 'sftp') {
    throw new AppError(400, 'PORT_TYPE_MISMATCH', `port ${port} is a ${entity.type} port`);
  }
  // 兼容手工导入等缺少 rootDir 的旧实体：回落到 port-<端口号>
  const rootDir = entity.sftp?.rootDir || `port-${entity.port}`;
  if (!/^[A-Za-z0-9._-]+$/.test(rootDir) || rootDir === 'host_key'
      || rootDir === '.' || rootDir === '..') {
    throw new AppError(500, 'INVALID_CONFIG', 'invalid sftp rootDir');
  }
  return { entity, root: path.join(configStore.storagePath, 'sftp', rootDir) };
}

function parseEncoding(value) {
  if (value === undefined) return 'utf8';
  if (value !== 'utf8' && value !== 'base64') {
    throw new AppError(400, 'INVALID_VALUE', "encoding must be 'utf8' or 'base64'");
  }
  return value;
}

export function registerSftpRoutes(app, { configStore, mockEngine }) {
  app.get('/api/sftp/:port/files', async (req, res, next) => {
    try {
      const { root } = requireSftpPort(configStore, req.params.port);
      res.json(await listDir(root, req.query.path ?? '/'));
    } catch (e) { next(mapError(e)); }
  });

  app.get('/api/sftp/:port/file', async (req, res, next) => {
    try {
      const { root } = requireSftpPort(configStore, req.params.port);
      if (typeof req.query.path !== 'string') throw new AppError(400, 'INVALID_PATH', 'path required');
      res.json(await readFileContent(root, req.query.path, {
        encoding: parseEncoding(req.query.encoding),
        maxFileBytes: MAX_SFTP_FILE_BYTES,
      }));
    } catch (e) { next(mapError(e)); }
  });

  app.put('/api/sftp/:port/file', async (req, res, next) => {
    try {
      const { root } = requireSftpPort(configStore, req.params.port);
      const { path: vpath, content, encoding } = req.body || {};
      if (typeof vpath !== 'string') throw new AppError(400, 'INVALID_PATH', 'path required');
      res.json(await writeFileContent(root, vpath, content, {
        encoding: parseEncoding(encoding),
        maxFileBytes: MAX_SFTP_FILE_BYTES,
      }));
    } catch (e) { next(mapError(e)); }
  });

  app.delete('/api/sftp/:port/file', async (req, res, next) => {
    try {
      const { root } = requireSftpPort(configStore, req.params.port);
      if (typeof req.query.path !== 'string') throw new AppError(400, 'INVALID_PATH', 'path required');
      res.json(await removeVirtual(root, req.query.path, { recursive: req.query.recursive === 'true' }));
    } catch (e) { next(mapError(e)); }
  });

  app.post('/api/sftp/:port/mkdir', async (req, res, next) => {
    try {
      const { root } = requireSftpPort(configStore, req.params.port);
      if (typeof req.body?.path !== 'string') throw new AppError(400, 'INVALID_PATH', 'path required');
      try {
        res.json(await mkdirVirtual(root, req.body.path));
      } catch (e) {
        // 设计约定：mkdir 目标已存在 → 400，rename 目标已存在才是 409（mapError 保持通用映射）
        if (e instanceof SftpFsError && e.code === 'ALREADY_EXISTS') {
          throw new AppError(400, 'ALREADY_EXISTS', e.message);
        }
        throw e;
      }
    } catch (e) { next(mapError(e)); }
  });

  app.post('/api/sftp/:port/rename', async (req, res, next) => {
    try {
      const { root } = requireSftpPort(configStore, req.params.port);
      const { from, to } = req.body || {};
      if (typeof from !== 'string' || typeof to !== 'string') {
        throw new AppError(400, 'INVALID_PATH', 'from/to required');
      }
      res.json(await renameVirtual(root, from, to, { overwrite: false }));
    } catch (e) { next(mapError(e)); }
  });

  app.get('/api/sftp/:port/meta', (req, res, next) => {
    try {
      const { entity, root } = requireSftpPort(configStore, req.params.port);
      res.json({
        port: entity.port,
        username: entity.sftp?.username || 'mock',
        rootPath: root,
        host: mockEngine?.bindHost || '127.0.0.1',
      });
    } catch (e) { next(mapError(e)); }
  });
}
