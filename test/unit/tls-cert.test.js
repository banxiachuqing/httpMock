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
const cannotTestFilePerms = process.platform === 'win32' || process.getuid?.() === 0;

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
    // 生效起点回退一天：局域网设备的时钟可能比本机慢，起点取生成时刻的话刚生成的证书在它看来「尚未生效」
    const sinceStart = Date.now() - parseCertTime(x.validFrom);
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
    expect(validateCustomCert({ cert: `${fx.leaf.cert}\n${fx.ca.cert}`, key: fx.leaf.private }).cert).toBe(`${fx.leaf.cert}\n${fx.ca.cert}`.trim());
    const ec = await selfsigned.generate([{ name: 'commonName', value: 'ec' }], { keyType: 'ec', curve: 'P-256', algorithm: 'sha256' });
    expect(() => validateCustomCert({ cert: ec.cert, key: ec.private })).not.toThrow();
  });

  it('去掉 BOM、CRLF 与首尾空白后入库', () => {
    const dirty = (s) => `\uFEFF${s.replace(/\n/g, '\r\n')}\n  `;
    expect(validateCustomCert({ cert: dirty(fx.self.cert), key: dirty(fx.self.private) })).toEqual({ cert: fx.self.cert.trim(), key: fx.self.private.trim() });
  });

  // 表格在收集阶段求值，而夹具到 beforeAll 才生成，故输入写成函数、用例执行时再取夹具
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

  it('自动证书只剩一个文件 → 记 warn 并重新生成', async () => {
    const first = await loadTlsMaterial({ tlsDir: tlsDir(), logBuffer: logger() });
    fs.rmSync(path.join(tlsDir(), AUTO_CERT_FILES.key));
    const second = await loadTlsMaterial({ tlsDir: tlsDir(), logBuffer: logger() });
    expect(second.source).toBe('auto');
    expect(second.cert).not.toBe(first.cert);
    expect(logs.some((e) => e.level === 'warn' && /不完整/.test(e.message))).toBe(true);
    expect(logs.some((e) => e.level === 'warn' && /已重新生成/.test(e.message))).toBe(true);
  });

  it.skipIf(cannotTestFilePerms)('自动证书文件不可读 → 记 warn 后重建成功', async () => {
    await loadTlsMaterial({ tlsDir: tlsDir(), logBuffer: logger() });
    const certPath = path.join(tlsDir(), AUTO_CERT_FILES.cert);
    fs.chmodSync(certPath, 0o000);
    logs = [];
    try {
      const material = await loadTlsMaterial({ tlsDir: tlsDir(), logBuffer: logger() });
      expect(material.source).toBe('auto');
      expect(() => new crypto.X509Certificate(material.cert)).not.toThrow();
      expect(read(AUTO_CERT_FILES.cert)).toBe(material.cert);
      expect(logs.some((e) => e.level === 'warn' && /自动证书读取失败/.test(e.message))).toBe(true);
      expect(logs.some((e) => e.message.includes(dir.path))).toBe(false);
      expect(logs.some((e) => e.message.includes(AUTO_CERT_FILES.cert))).toBe(false);
    } finally {
      try { fs.chmodSync(certPath, 0o600); } catch {}
    }
  });

  it.skipIf(cannotTestFilePerms)('自动证书重建写盘失败 → 500 INVALID_CERT，消息不带路径', async () => {
    fs.chmodSync(dir.path, 0o500);
    try {
      let err;
      try { await loadTlsMaterial({ tlsDir: tlsDir(), logBuffer: logger() }); } catch (e) { err = e; }
      expect(err).toMatchObject({ status: 500, code: 'INVALID_CERT' });
      expect(err.message).toMatch(/EACCES|EPERM/);
      expect(err.message).not.toContain(dir.path);
      expect(logs.some((e) => e.level === 'warn')).toBe(true);
      expect(JSON.stringify(logs)).not.toContain(dir.path);
    } finally {
      fs.chmodSync(dir.path, 0o700);
    }
  });

  it('自定义证书有效 → 优先使用，自动证书原样保留', async () => {
    const auto = await loadTlsMaterial({ tlsDir: tlsDir(), logBuffer: logger() });
    await saveCustomTls({ tlsDir: tlsDir(), cert: `${fx.leaf.cert}\n${fx.ca.cert}`, key: fx.leaf.private });
    expect(fs.statSync(path.join(tlsDir(), CUSTOM_CERT_FILES.key)).mode & 0o777).toBe(0o600);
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

  it.skipIf(cannotTestFilePerms)('自定义证书文件不可读 → 500 INVALID_CERT，warn 不带路径，不回退自动证书', async () => {
    const auto = await loadTlsMaterial({ tlsDir: tlsDir(), logBuffer: logger() });
    await saveCustomTls({ tlsDir: tlsDir(), cert: fx.self.cert, key: fx.self.private });
    const certPath = path.join(tlsDir(), CUSTOM_CERT_FILES.cert);
    fs.chmodSync(certPath, 0o000);
    try {
      let err;
      try { await loadTlsMaterial({ tlsDir: tlsDir(), logBuffer: logger() }); } catch (e) { err = e; }
      expect(err).toMatchObject({ status: 500, code: 'INVALID_CERT' });
      expect(err.message).toMatch(/EACCES|EPERM/);
      expect(err.message).not.toContain(dir.path);
      expect(err.message).not.toContain(CUSTOM_CERT_FILES.cert);
      const warns = logs.filter((e) => e.level === 'warn');
      expect(warns).toHaveLength(1);
      expect(warns[0].message).toMatch(/EACCES|EPERM/);
      expect(warns[0].message).not.toContain(dir.path);
      expect(warns[0].message).not.toContain(CUSTOM_CERT_FILES.cert);
      expect(read(AUTO_CERT_FILES.cert)).toBe(auto.cert);
    } finally {
      fs.chmodSync(certPath, 0o600);
    }
  });

  it('clearCustomTls 回到自动证书（没有自定义证书时也成功）；regenerateAutoTls 只换自动证书', async () => {
    const auto = await loadTlsMaterial({ tlsDir: tlsDir(), logBuffer: logger() });
    await saveCustomTls({ tlsDir: tlsDir(), cert: fx.self.cert, key: fx.self.private });
    const next = await regenerateAutoTls({ tlsDir: tlsDir(), logBuffer: logger() });
    expect(next.cert).not.toBe(auto.cert);
    expect(read(CUSTOM_CERT_FILES.cert)).toBe(fx.self.cert.trim());
    await expect(clearCustomTls({ tlsDir: tlsDir() })).resolves.toBe(true);
    expect(fs.existsSync(path.join(tlsDir(), CUSTOM_CERT_FILES.cert))).toBe(false);
    expect(await loadTlsMaterial({ tlsDir: tlsDir(), logBuffer: logger() })).toMatchObject({ source: 'auto', cert: next.cert });
    await expect(clearCustomTls({ tlsDir: tlsDir() })).resolves.toBe(false);
  });

  it('日志里不出现私钥正文', async () => {
    const { key } = await loadTlsMaterial({ tlsDir: tlsDir(), logBuffer: logger() });
    const secret = key.split('\n')[1].slice(0, 24);
    expect(secret.length).toBe(24);
    expect(JSON.stringify(logs)).not.toContain(secret);
  });
});
