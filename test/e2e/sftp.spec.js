import { test, expect } from '@playwright/test';
import { bootServer } from './helpers.js';

let server;

test.beforeAll(async () => { server = await bootServer(); });
test.afterAll(async () => { if (server) await server.cleanup(); });

test('UI 创建 SFTP 端口：凭据字段、卡片徽标与详情页骨架', async ({ page }) => {
  await page.goto(server.baseURL, { waitUntil: 'load' });
  await page.waitForTimeout(800);
  await page.click('#newPortCard');
  await page.selectOption('#newPortType', 'sftp');
  await expect(page.locator('#newPortSftpFields')).toBeVisible();
  await page.fill('#newPortNumber', '19200');
  await page.fill('#newPortSftpUser', 'user');
  await page.fill('#newPortSftpPass', 'pass');
  await page.click('#newPortCreate');

  await page.waitForSelector('#portHeader:not([hidden])');
  expect(page.url()).toContain('#/port/19200');
  await expect(page.locator('#viewSftpPort')).toBeVisible();
  await expect(page.locator('#sftpList')).toBeVisible();

  await page.goto(`${server.baseURL}/#/`, { waitUntil: 'load' });
  await page.reload({ waitUntil: 'load' });
  await page.waitForTimeout(800);
  const card = page.locator('.port-card[data-port="19200"]');
  await expect(card.locator('.port-type-badge')).toHaveText('SFTP');
  await expect(card.locator('.port-card-name')).toHaveText(/^SFTP-\d+$/);

  const entity = await page.evaluate(async () => {
    const r = await fetch('/api/ports');
    return (await r.json()).find((p) => p.port === 19200);
  });
  expect(entity.sftp).toMatchObject({ username: 'user', password: 'pass' });
});
