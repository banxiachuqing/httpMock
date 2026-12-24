// HTTPS 证书模块：自动证书的生成、自定义证书的校验与描述、证书材料的加载与落盘。
// 证书文件存放在 <storage>/tls/：私钥不进 data.json，也不进日志。
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
// selfsigned 是 CommonJS 包（exports.generate = …），用默认导入取 module.exports
import selfsigned from 'selfsigned';
import { AppError } from './errors.js';
import { listLocalIPv4s } from './network.js';

export const TLS_DIR_NAME = 'tls';
export const AUTO_CERT_FILES = { cert: 'auto-cert.pem', key: 'auto-key.pem' };
export const CUSTOM_CERT_FILES = { cert: 'custom-cert.pem', key: 'custom-key.pem' };
export const AUTO_CERT_VALID_YEARS = 10;
// 自动证书的生效起点回退一天：局域网设备的时钟可能比本机慢，起点取生成时刻的话，刚生成的证书在它看来「尚未生效」
export const AUTO_CERT_BACKDATE_MS = 24 * 60 * 60 * 1000;

const INVALID_CERT_MESSAGE = 'cert must be PEM text containing at least one certificate';
const INVALID_KEY_MESSAGE = 'key must be a PEM private key';
const ENCRYPTED_KEY_MESSAGE = 'key must be an unencrypted PEM private key (passphrase-protected keys are not supported)';

/** `selfsigned` 的 `altNames`（type 2 = DNS，7 = IP）：回环地址在前，本机非回环 IPv4 在后 */
export function autoAltNames(localIPv4s) {
  return [
    { type: 2, value: 'localhost' },
    { type: 7, ip: '127.0.0.1' },
    { type: 7, ip: '::1' },
    ...localIPv4s.map((ip) => ({ type: 7, ip })),
  ];
}

/**
 * 生成自动证书。算法、有效期、全部扩展必须显式传：库默认是 sha1、365 天，
 * 且一旦传入 extensions，默认扩展整体被替换（不会与默认值合并）。
 * @returns {Promise<{ cert: string, key: string }>}
 */
export async function generateAutoCert(localIPv4s) {
  const pems = await selfsigned.generate(
    [{ name: 'commonName', value: 'mock-tools' }, { name: 'organizationName', value: 'mock-tools' }],
    {
      keyType: 'rsa', keySize: 2048, algorithm: 'sha256',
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
}

// 去掉 BOM（Bun 下带 BOM 会把第二张证书当成第一张）、CRLF 规整为 LF、去首尾空白；落盘与服务都用规整后的文本
const normalize = (s) => s.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trim();

/**
 * 校验自定义证书与私钥（以第一张证书为准判配对），返回规整后的文本。
 * 不合法抛 AppError(400, 'INVALID_CERT' | 'INVALID_KEY' | 'KEY_CERT_MISMATCH')。
 * 过期的证书允许通过：模拟过期证书是替换的用途之一。
 */
export function validateCustomCert({ cert, key }) {
  if (typeof cert !== 'string') throw new AppError(400, 'INVALID_CERT', INVALID_CERT_MESSAGE);
  if (typeof key !== 'string') throw new AppError(400, 'INVALID_KEY', INVALID_KEY_MESSAGE);
  const cleanCert = normalize(cert);
  const cleanKey = normalize(key);
  let leaf;
  try { leaf = new crypto.X509Certificate(cleanCert); } catch { throw new AppError(400, 'INVALID_CERT', INVALID_CERT_MESSAGE); }
  let privateKey;
  try {
    privateKey = crypto.createPrivateKey(cleanKey);
  } catch {
    throw new AppError(400, 'INVALID_KEY', cleanKey.includes('ENCRYPTED PRIVATE KEY') ? ENCRYPTED_KEY_MESSAGE : INVALID_KEY_MESSAGE);
  }
  // 配对判定比较公钥：X509Certificate.verify 校验的是证书签名，CA 签发的叶子证书用它恒为 false
  const spki = (k) => crypto.createPublicKey(k).export({ type: 'spki', format: 'der' });
  let paired = false;
  try { paired = spki(privateKey).equals(leaf.publicKey.export({ type: 'spki', format: 'der' })); } catch { paired = false; }
  if (!paired) throw new AppError(400, 'KEY_CERT_MISMATCH', 'cert does not match key');
  return { cert: cleanCert, key: cleanKey };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * 把 X509Certificate.validFrom / validTo 的文本（形如 `Dec 23 18:25:15 2036 GMT`）解析成毫秒时间戳。
 * 手工解析，不依赖各运行时对非 ISO 日期的宽松解析；无法解析返回 null。
 */
export function parseCertTime(text) {
  const m = /^([A-Z][a-z]{2}) +(\d{1,2}) (\d{2}):(\d{2}):(\d{2}) (\d{4}) GMT$/.exec(text ?? '');
  const month = m ? MONTHS.indexOf(m[1]) : -1;
  return month < 0 ? null : Date.UTC(Number(m[6]), month, Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]));
}

/** 证书信息（以第一张证书为准）：validFrom / validTo 为毫秒时间戳，san 为 subjectAltName 扩展原文或 null */
export function describeCert(cert) {
  const x = new crypto.X509Certificate(cert);
  const validTo = parseCertTime(x.validTo);
  return {
    subject: x.subject,
    issuer: x.issuer,
    validFrom: parseCertTime(x.validFrom),
    validTo,
    expired: validTo !== null && validTo < Date.now(),
    san: x.subjectAltName ?? null,
    fingerprint256: x.fingerprint256,
  };
}

// 先写临时文件再重命名。mode 只在新建文件时生效，已有文件沿用旧权限，所以强制收紧（同 src/sftp.js 的主机密钥写法）
async function writeFileAtomic(file, content, mode) {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await fs.chmod(path.dirname(file), 0o700).catch(() => {});
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  await fs.writeFile(tmp, content, { mode });
  await fs.chmod(tmp, mode).catch(() => {});
  await fs.rename(tmp, file);
}

// 日志条目与引擎同形态；证书私钥不进日志
function pushLog(logBuffer, level, message) {
  logBuffer?.push({ id: crypto.randomUUID(), timestamp: Date.now(), level, source: 'tls', message });
}

/** 重新签发自动证书（SAN 取当前的本机非回环 IPv4）并覆盖 auto-*，返回新的 `{ key, cert }` */
export async function regenerateAutoTls({ tlsDir, logBuffer }) {
  try {
    const { key, cert } = await generateAutoCert(listLocalIPv4s().map((i) => i.address));
    await writeFileAtomic(path.join(tlsDir, AUTO_CERT_FILES.cert), cert, 0o600);
    await writeFileAtomic(path.join(tlsDir, AUTO_CERT_FILES.key), key, 0o600);
    pushLog(logBuffer, 'info', '已生成自动 HTTPS 证书');
    return { key, cert };
  } catch (e) {
    if (e instanceof AppError) throw e;
    // 文案只用错误码，不把带绝对路径的系统错误消息透出到 API 响应或日志
    const reason = e?.code || 'unknown error';
    throw new AppError(500, 'INVALID_CERT', `failed to regenerate automatic certificate: ${reason}`);
  }
}

async function readIfPresent(file) {
  try { return await fs.readFile(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}

/**
 * 加载当前生效的证书材料：custom-* 存在则用它，否则用 auto-*，auto-* 不存在则生成。
 * 自动证书无效 → 记 warn 并重新生成；自定义证书不可用 → 抛 AppError(500)，不回退。
 * @returns {Promise<{ key: string, cert: string, source: 'auto' | 'custom' }>}
 */
export async function loadTlsMaterial({ tlsDir, logBuffer }) {
  let customCert;
  let customKey;
  try {
    customCert = await readIfPresent(path.join(tlsDir, CUSTOM_CERT_FILES.cert));
    customKey = await readIfPresent(path.join(tlsDir, CUSTOM_CERT_FILES.key));
  } catch (e) {
    // 权限、EISDIR 等系统错误：统一记为自定义证书不可用，文案只用错误码，不带路径
    const reason = e?.code || 'read failed';
    pushLog(logBuffer, 'warn', `自定义证书不可用: ${reason}`);
    throw new AppError(500, 'INVALID_CERT', `custom certificate files are unreadable: ${reason}`);
  }
  if (customCert !== null || customKey !== null) {
    // 自定义证书不可用不回退：宁可 HTTPS 端口启动失败并给出原因，也不静默换证书
    try {
      if (customCert === null || customKey === null) {
        throw new AppError(500, 'INVALID_CERT', 'custom certificate files are incomplete: both custom-cert.pem and custom-key.pem are required');
      }
      return { ...validateCustomCert({ cert: customCert, key: customKey }), source: 'custom' };
    } catch (e) {
      pushLog(logBuffer, 'warn', `自定义证书不可用: ${e.message}`);
      throw e instanceof AppError && e.status === 500 ? e : new AppError(500, e.code, e.message);
    }
  }
  let autoCert = null;
  let autoKey = null;
  let autoReadFailure = null;
  try {
    autoCert = await readIfPresent(path.join(tlsDir, AUTO_CERT_FILES.cert));
    autoKey = await readIfPresent(path.join(tlsDir, AUTO_CERT_FILES.key));
  } catch (e) {
    autoReadFailure = e?.code || 'read failed';
  }
  let autoInvalidReason = null;
  if (autoReadFailure !== null) {
    pushLog(logBuffer, 'warn', `自动证书读取失败，重新生成: ${autoReadFailure}`);
  } else if (autoCert !== null && autoKey !== null) {
    try { return { ...validateCustomCert({ cert: autoCert, key: autoKey }), source: 'auto' }; }
    catch (e) { autoInvalidReason = e.message; }
  } else if (autoCert !== null || autoKey !== null) {
    autoInvalidReason = '证书与私钥文件不完整';
  }
  const regenerated = await regenerateAutoTls({ tlsDir, logBuffer }).catch((e) => {
    const reason = e?.code || 'write failed';
    pushLog(logBuffer, 'warn', `自动证书重新生成失败: ${reason}`);
    if (e instanceof AppError) throw e;
    throw new AppError(500, 'INVALID_CERT', `failed to regenerate automatic certificate: ${reason}`);
  });
  // 重建成功后才记「已重新生成」，避免写盘失败时日志与事实相反
  if (autoInvalidReason !== null) {
    pushLog(logBuffer, 'warn', `自动证书无效，已重新生成: ${autoInvalidReason}`);
  }
  return { ...regenerated, source: 'auto' };
}

/** 校验通过才把自定义证书落盘为 custom-*（0600）；不通过抛 AppError(400)，不落盘 */
export async function saveCustomTls({ tlsDir, cert, key }) {
  const clean = validateCustomCert({ cert, key });
  await writeFileAtomic(path.join(tlsDir, CUSTOM_CERT_FILES.cert), clean.cert, 0o600);
  await writeFileAtomic(path.join(tlsDir, CUSTOM_CERT_FILES.key), clean.key, 0o600);
}

/** 删除 custom-*，回到自动证书；没有自定义证书时也成功。返回是否确实删除过文件 */
export async function clearCustomTls({ tlsDir }) {
  let removed = false;
  for (const name of Object.values(CUSTOM_CERT_FILES)) {
    try {
      await fs.rm(path.join(tlsDir, name));
      removed = true;
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
  }
  return removed;
}
