// /api/ports CRUD —— 端口一等实体
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { AppError } from './errors.js';
import { syncMockEngine } from './mock-engine.js';
import { nextPortName } from './port-name.js';

const PORT_TYPES = ['http', 'ws', 'tcp', 'udp', 'syslog', 'sftp'];

// 凭据校验 + 默认值合并：未提供的字段沿用 existing（PUT）或默认 mock/mock（POST）。
// 用户名拒绝空白与 ANSI 控制字符（避免终端注入），密码只校验长度。
function validateSftpCredentials(raw, existing = null) {
  const input = raw ?? {};
  const username = input.username ?? existing?.username ?? 'mock';
  const password = input.password ?? existing?.password ?? 'mock';
  if (typeof username !== 'string' || username.trim() === '' || username.length > 64
      || /[\u0000-\u001f\u007f]/.test(username)) {
    throw new AppError(400, 'INVALID_VALUE', 'sftp username must be 1..64 chars without control characters');
  }
  if (typeof password !== 'string' || password.length === 0 || password.length > 128) {
    throw new AppError(400, 'INVALID_VALUE', 'sftp password must be 1..128 chars');
  }
  return { username, password };
}

// 虚拟根目录名：port-<端口>，已被占用则 port-<端口>-2、-3 …（目录存在即视为占用）
function allocateRootDir(storagePath, port) {
  const base = `port-${port}`;
  for (let i = 1; ; i++) {
    const name = i === 1 ? base : `${base}-${i}`;
    if (!fsSync.existsSync(path.join(storagePath, 'sftp', name))) return name;
  }
}

// 删除虚拟目录：rootDir 来自持久化配置，仍做白名单校验防路径穿越；
// host_key 是共享的密钥文件，. / .. 会越出 sftp 根，一并拒绝。尽力而为，失败返回 false。
async function removeSftpRoot(storagePath, rootDir) {
  if (!/^[A-Za-z0-9._-]+$/.test(rootDir || '') || rootDir === 'host_key'
      || rootDir === '.' || rootDir === '..') return false;
  try {
    await fs.rm(path.join(storagePath, 'sftp', rootDir), { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

function parsePortNumber(value) {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new AppError(400, 'INVALID_PORT', 'port must be 1..65535');
  }
  return port;
}

function sorted(ports) {
  return [...ports].sort((a, b) => a.port - b.port);
}

// 解析请求里的 name：返回 undefined=未提供；null=空白（需自动生成默认名）；string=合法自定义名。
// 非法输入（非字符串 / 超 50 字符）抛 INVALID_VALUE。名称仅作展示标签，不要求唯一。
function resolvePortNameInput(value) {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new AppError(400, 'INVALID_VALUE', 'name must be a string');
  const trimmed = value.trim();
  if (trimmed === '') return null;
  if (trimmed.length > 50) throw new AppError(400, 'INVALID_VALUE', 'name too long (max 50)');
  return trimmed;
}

/**
 * @param {import('express').Express} app
 * @param {{ configStore: import('./config-store.js').ConfigStore }} deps
 */
export function registerPortRoutes(app, { configStore, mockEngine, notifyConfigChange, logBuffer }) {
  app.get('/api/ports', (_req, res) => res.json(configStore.config.ports));

  app.post('/api/ports', async (req, res, next) => {
    try {
      const port = parsePortNumber(req.body?.port);
      const type = req.body?.type ?? 'http';
      if (!PORT_TYPES.includes(type)) {
        throw new AppError(400, 'INVALID_VALUE', `type must be one of ${PORT_TYPES.join(' | ')}`);
      }
      const tls = req.body?.tls;
      if (tls !== undefined) {
        if (typeof tls !== 'boolean') throw new AppError(400, 'INVALID_VALUE', 'tls must be a boolean');
        if (type !== 'http' && type !== 'ws') throw new AppError(400, 'INVALID_VALUE', 'tls is only allowed for http and ws ports');
      }
      if (configStore.config.ports.some((p) => p.port === port)) {
        throw new AppError(400, 'DUPLICATE_PORT', `port ${port} already exists`);
      }
      const inputName = resolvePortNameInput(req.body?.name);
      // 名称选填：未提供或空白 → 按类型生成默认名（API-N / WS-N / …）；
      // tls 只在为 true 时写入实体（false/缺省不写该键，保持既有实体形状）
      const entity = { port, enabled: true, type, name: inputName ?? nextPortName(configStore.config.ports, type), ...(tls ? { tls: true } : {}) };
      if (type === 'sftp') {
        if (req.body?.sftp?.rootDir !== undefined) {
          throw new AppError(400, 'FIELD_IMMUTABLE', 'sftp.rootDir cannot be set');
        }
        const creds = validateSftpCredentials(req.body?.sftp, null);
        entity.sftp = { ...creds, rootDir: allocateRootDir(configStore.storagePath, port) };
      } else if (req.body?.sftp !== undefined) {
        throw new AppError(400, 'INVALID_VALUE', 'sftp config is only allowed for sftp ports');
      }
      await configStore.update((cfg) => {
        cfg.ports = sorted([...cfg.ports, entity]);
        return cfg;
      });
      // 引擎运行中：新建端口立即绑定（空端口也监听，全 404）
      await syncMockEngine(mockEngine, configStore);
      notifyConfigChange();
      res.status(201).json(entity);
    } catch (e) { next(e); }
  });

  app.put('/api/ports/:port', async (req, res, next) => {
    try {
      const oldPort = Number(req.params.port);
      const current = configStore.config.ports.find((p) => p.port === oldPort);
      if (!current) throw new AppError(404, 'NOT_FOUND', 'port not found');

      const { port: newPortRaw, enabled, type, name: nameRaw, sftp: sftpRaw, tls: tlsRaw } = req.body || {};
      if (type !== undefined) {
        throw new AppError(400, 'FIELD_IMMUTABLE', 'port type cannot be changed');
      }
      // tls 可选：缺省保持原值；非布尔或非 http/ws 类型拒绝（与 POST 同口径）
      let tlsUpdate;
      if (tlsRaw !== undefined) {
        if (typeof tlsRaw !== 'boolean') throw new AppError(400, 'INVALID_VALUE', 'tls must be a boolean');
        if (current.type !== 'http' && current.type !== 'ws') {
          throw new AppError(400, 'INVALID_VALUE', 'tls is only allowed for http and ws ports');
        }
        tlsUpdate = tlsRaw;
      }
      let newPort = oldPort;
      if (newPortRaw !== undefined) {
        newPort = parsePortNumber(newPortRaw);
        if (newPort !== oldPort && configStore.config.ports.some((p) => p.port === newPort)) {
          throw new AppError(400, 'DUPLICATE_PORT', `port ${newPort} already exists`);
        }
      }
      const newEnabled = enabled === undefined ? current.enabled : enabled !== false;
      // 改名：undefined=保持不变；空白→按当前类型重新生成默认名；否则采用所给值
      const inputName = resolvePortNameInput(nameRaw);
      let renamedTo; // undefined = 不变
      if (inputName === null) renamedTo = nextPortName(configStore.config.ports, current.type);
      else if (inputName !== undefined) renamedTo = inputName;

      // sftp 凭据部分更新：只允许改 username/password；rootDir 固定（改端口号也不变）
      let sftpUpdate = null;
      if (sftpRaw !== undefined) {
        if (current.type !== 'sftp') {
          throw new AppError(400, 'INVALID_VALUE', 'sftp config is only allowed for sftp ports');
        }
        if (sftpRaw?.rootDir !== undefined && sftpRaw.rootDir !== current.sftp.rootDir) {
          throw new AppError(400, 'FIELD_IMMUTABLE', 'sftp.rootDir cannot be changed');
        }
        sftpUpdate = validateSftpCredentials(sftpRaw, current.sftp);
      }

      let updated;
      await configStore.update((cfg) => {
        cfg.ports = sorted(cfg.ports.map((p) => {
          if (p.port !== oldPort) return p;
          const next = { ...p, port: newPort, enabled: newEnabled };
          if (renamedTo !== undefined) next.name = renamedTo;
          if (sftpUpdate) next.sftp = { ...p.sftp, ...sftpUpdate };
          if (tlsUpdate === true) next.tls = true;
          else if (tlsUpdate === false) delete next.tls;
          return next;
        }));
        if (newPort !== oldPort) {
          cfg.endpoints = cfg.endpoints.map((e) =>
            e.port === oldPort ? { ...e, port: newPort } : e);
          cfg.services = (cfg.services || []).map((s) =>
            s.port === oldPort ? { ...s, port: newPort } : s);
        }
        updated = cfg.ports.find((p) => p.port === newPort);
        return cfg;
      });
      // 引擎运行中：配置变更（改号/停用）立即同步——旧监听释放、新端口生效。
      // 门控用 running（而非 servers.size）：上次全端口绑定失败时 servers 为空，
      // 用户的改号/停用仍应触发一次重建重试
      await syncMockEngine(mockEngine, configStore);
      notifyConfigChange();
      res.json(updated);
    } catch (e) { next(e); }
  });

  app.delete('/api/ports/:port', async (req, res, next) => {
    try {
      const port = Number(req.params.port);
      const target = configStore.config.ports.find((p) => p.port === port);
      if (!target) {
        throw new AppError(404, 'NOT_FOUND', 'port not found');
      }
      await configStore.update((cfg) => {
        cfg.ports = cfg.ports.filter((p) => p.port !== port);
        cfg.endpoints = cfg.endpoints.filter((e) => e.port !== port);
        cfg.services = (cfg.services || []).filter((s) => s.port !== port);
        return cfg;
      });
      // 引擎运行中：删除端口立即释放旧监听（否则旧 http.Server 泄漏并继续响应已删端点）
      await syncMockEngine(mockEngine, configStore);
      notifyConfigChange();
      // sftp 端口连带清理虚拟目录（尽力而为：失败只记 warn，不影响删除结果）
      if (target.type === 'sftp' && target.sftp?.rootDir) {
        const ok = await removeSftpRoot(configStore.storagePath, target.sftp.rootDir);
        if (!ok) {
          logBuffer?.push({
            id: crypto.randomUUID(), timestamp: Date.now(), level: 'warn', source: 'engine',
            message: `端口 ${port} 的虚拟目录删除失败: ${target.sftp.rootDir}`,
          });
        }
      }
      res.status(204).end();
    } catch (e) { next(e); }
  });
}
