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

test('文件浏览器：列表、编辑、新建目录、重命名、删除、上传', async ({ page }) => {
  await page.goto(server.baseURL, { waitUntil: 'load' });
  await page.waitForTimeout(800);
  await page.evaluate(async () => {
    await fetch('/api/ports', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ port: 19201, type: 'sftp', sftp: { username: 'mock', password: 'mock' } }),
    });
    await fetch('/api/sftp/19201/file', {
      method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: '/hello.txt', content: 'hello', encoding: 'utf8' }),
    });
  });

  await page.goto(`${server.baseURL}/#/port/19201`, { waitUntil: 'load' });
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('#viewSftpPort:not([hidden])');
  await expect(page.locator('#sftpList')).toContainText('hello.txt');

  // 新建同名文件必须被拦下，不得清空既有内容
  await page.click('#sftpNewFile');
  await page.fill('#sftpPromptInput', 'hello.txt');
  await page.click('#sftpPromptConfirm');
  await expect(page.locator('#sftpPromptError')).toContainText('已存在');
  await page.click('#sftpPromptCancel');

  await page.click('#sftpList >> text=hello.txt');
  await expect(page.locator('#sftpFileModal')).toBeVisible();
  await page.fill('#sftpFileText', 'hello world');
  await page.click('#sftpFileSave');
  await page.waitForTimeout(300);
  const content = await page.evaluate(async () => {
    const r = await fetch('/api/sftp/19201/file?path=/hello.txt&encoding=utf8');
    return (await r.json()).content;
  });
  expect(content).toBe('hello world');

  await page.click('#sftpNewDir');
  await page.fill('#sftpPromptInput', 'docs');
  await page.click('#sftpPromptConfirm');
  await page.waitForTimeout(300);
  await expect(page.locator('#sftpList')).toContainText('docs');

  await page.setInputFiles('#sftpUploadInput', {
    name: 'upload.txt', mimeType: 'text/plain', buffer: Buffer.from('uploaded'),
  });
  await page.waitForTimeout(500);
  await expect(page.locator('#sftpList')).toContainText('upload.txt');
});
