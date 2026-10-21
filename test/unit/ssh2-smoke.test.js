import { describe, it, expect } from 'vitest';
import net from 'node:net';
import { Server, Client, utils } from 'ssh2';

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
    const server = new Server({ hostKeys: [hostKey] }, (client) => {
      client.on('authentication', (ctx) => ctx.accept());
    });
    await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
    try {
      const conn = new Client();
      await new Promise((resolve, reject) => {
        conn.on('ready', resolve).on('error', reject);
        conn.connect({ host: '127.0.0.1', port, username: 'u', password: 'p' });
      });
      expect(conn).toBeTruthy();
      conn.end();
      await new Promise((resolve) => setTimeout(resolve, 50));
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
