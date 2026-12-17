import { describe, it, expect, vi, afterEach } from 'vitest';
import os from 'node:os';
import { listLocalIPv4s } from '../../src/network.js';

afterEach(() => vi.restoreAllMocks());

describe('listLocalIPv4s', () => {
  it('只返回非回环 IPv4，带网卡名，顺序与系统一致', () => {
    vi.spyOn(os, 'networkInterfaces').mockReturnValue({
      lo1: [
        { family: 'IPv4', address: '127.0.0.1', internal: true },
        { family: 'IPv6', address: '::1', internal: true },
      ],
      en0: [
        { family: 'IPv4', address: '10.100.2.31', internal: false },
        { family: 'IPv6', address: 'fe80::1', internal: false },
      ],
      utun3: [{ family: 'IPv6', address: 'fd00::1', internal: false }],
    });
    expect(listLocalIPv4s()).toEqual([{ name: 'en0', address: '10.100.2.31' }]);
  });

  it('过滤链路本地地址（169.254/16），虚拟网桥等普通私网地址保留', () => {
    vi.spyOn(os, 'networkInterfaces').mockReturnValue({
      en5: [{ family: 'IPv4', address: '10.100.2.31', internal: false }],
      en12: [{ family: 'IPv4', address: '169.254.216.237', internal: false }],
      bridge100: [{ family: 'IPv4', address: '192.168.2.1', internal: false }],
    });
    expect(listLocalIPv4s()).toEqual([
      { name: 'en5', address: '10.100.2.31' },
      { name: 'bridge100', address: '192.168.2.1' },
    ]);
  });

  it('没有任何非回环 IPv4（离线 / CI）时返回空数组', () => {
    vi.spyOn(os, 'networkInterfaces').mockReturnValue({
      lo0: [{ family: 'IPv4', address: '127.0.0.1', internal: true }],
    });
    expect(listLocalIPv4s()).toEqual([]);
  });
});
