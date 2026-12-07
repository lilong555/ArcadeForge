import { expect, test } from '@playwright/test';

const origin = process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:3000';

test('匿名首页动态加载游戏，在隔离舞台操作、重启并上报遥测', async ({ page, request }) => {
  const resources: string[] = [];
  const events: string[] = [];
  page.on('response', response => {
    if (response.ok() && new URL(response.url()).pathname.startsWith('/g/')) resources.push(response.url());
  });
  page.on('request', request => {
    if (request.url().includes('/play-sessions/') && request.url().endsWith('/events')) {
      events.push(...(request.postDataJSON() as { eventType: string }[]).map(event => event.eventType));
    }
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '游戏大厅' })).toBeVisible();
  await page.getByRole('heading', { name: '星轨花园' }).click();
  const stage = page.getByTitle('游戏舞台');
  await expect(page.locator('.stage-toolbar')).toContainText('可玩');
  await expect(stage).toHaveAttribute('sandbox', 'allow-scripts');
  const first = await stage.getAttribute('src');
  expect(new URL(first!).hostname).not.toBe(new URL(origin).hostname);
  const canvas = page.frameLocator('iframe[title="游戏舞台"]').locator('canvas');
  await canvas.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Space');
  await expect(page.locator('.stage-toolbar')).toContainText('分数');
  await page.getByText('运行诊断').click();
  await expect(page.getByText(/\d+ ms/, { exact: false }).first()).toBeVisible();
  await page.getByRole('button', { name: '重新开始' }).click();
  await expect(page.locator('.stage-toolbar')).toContainText('可玩');
  await expect(stage).not.toHaveAttribute('src', first!);
  expect(resources.some(url => url.endsWith('/game.js'))).toBe(true);
  expect(resources.some(url => url.endsWith('/manifest.json'))).toBe(true);
  expect(events).toContain('ready');
  const response = await request.get(first!);
  expect(response.headers()['content-security-policy']).toContain("connect-src 'none'");
  expect(response.headers()['access-control-allow-origin']).toBe('*');
  expect((await request.get(new URL('/api/games', first!).href)).status()).toBe(404);
});

test('账户注册、刷新会话、退出和跨来源写请求', async ({ page, request }) => {
  await page.goto('/auth?next=%2F');
  await page.getByRole('button', { name: '没有账户，去注册' }).click();
  await page.getByLabel('昵称').fill('本地试玩');
  await page.getByLabel('邮箱').fill(`play-${crypto.randomUUID()}@example.test`);
  await page.getByLabel('密码').fill('Local-Arcade-Pass-23');
  await page.getByRole('button', { name: '注册', exact: true }).click();
  await expect(page.getByRole('button', { name: '退出' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: '退出' })).toBeVisible();
  await page.getByRole('button', { name: '退出' }).click();
  await expect(page.getByRole('link', { name: '登录', exact: true })).toBeVisible();
  expect((await request.post('/api/auth/logout', { headers: { Origin: 'https://elsewhere.example' } })).status()).toBe(403);
});
