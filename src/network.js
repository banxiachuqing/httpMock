import os from 'node:os';

/** 非回环 IPv4 地址列表 `[{ name, address }]`，启动提示与 `/api/lan-addresses` 共用；离线时为空数组 */
export function listLocalIPv4s() {
  const ifaces = os.networkInterfaces();
  const out = [];
  for (const [name, list] of Object.entries(ifaces)) {
    for (const i of list || []) {
      // 169.254.x 为链路本地地址，未单独配置时其他设备无法访问，过滤掉
      if (i.family === 'IPv4' && !i.internal && !i.address.startsWith('169.254.')) out.push({ name, address: i.address });
    }
  }
  return out;
}
