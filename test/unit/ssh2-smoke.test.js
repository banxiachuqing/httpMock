import { describe, it, expect } from 'vitest';
import net from 'node:net';
// ssh2 是 CommonJS 包：纯 Node ESM 下具名导入不可用（Named export 'Server' not found），
// 故用默认导入再解构，与生产代码 src/sftp.js 保持一致。
import ssh2 from 'ssh2';

const { Server, Client, utils } = ssh2;

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

describe('ssh2 运行时冒烟', () => {
  it('服务端与客户端能在本项目运行时完成握手', async () => {
    const hostKey = utils.generateKeyPairSync('ed25519').private;
    const port = await freePort();
    let gotAuthentication = false;
    const server = new Server({ hostKeys: [hostKey] }, (client) => {
      client.on('authentication', (ctx) => {
        gotAuthentication = true;
        ctx.accept();
      });
    });
    await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
    try {
      const conn = new Client();
      await new Promise((resolve, reject) => {
        conn.on('ready', resolve).on('error', reject);
        conn.connect({ host: '127.0.0.1', port, username: 'u', password: 'p' });
      });
      // 握手成功的标志不是「对象存在」，而是服务端确实收到了认证请求
      expect(gotAuthentication).toBe(true);
      conn.end();
      await new Promise((resolve) => setTimeout(resolve, 50));
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
