import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';

const origin = process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:3000';

test('大厅分页请求去重，失败后保留卡片并从原页重试', async ({ page }) => {
  const game = (id: string) => ({ id, title: `作品${id}`, description: '点击试玩', coverUrl: null,
    playUrl: `/play/${id}`, author: '创作者', tags: ['解谜'], publishedAt: null });
  const offsets: string[] = [];
  let retry = false;
  await page.route('**/api/games?offset=*', async route => {
    const offset = new URL(route.request().url()).searchParams.get('offset')!;
    offsets.push(offset);
    if (offset === '0') return route.fulfill({ json: { games: [game('1')], nextOffset: 20 } });
    if (!retry) {
      await new Promise(resolve => setTimeout(resolve, 350));
      return route.fulfill({ status: 503, json: { error: { message: '加载暂时中断，请重试' } } });
    }
    return route.fulfill({ json: { games: [game('1'), game('2')], nextOffset: null } });
  });
  await page.goto('/');
  await expect(page.locator('.game-card')).toHaveCount(1);
  await page.getByRole('button', { name: '查看更多' }).evaluate(button => { button.click(); button.click(); });
  await expect(page.getByRole('button', { name: '正在加载…' })).toBeDisabled();
  await expect(page.getByRole('alert')).toContainText('加载暂时中断');
  await expect(page.locator('.game-card')).toHaveCount(1);
  expect(offsets).toEqual(['0', '20']);
  retry = true;
  await page.getByRole('button', { name: '重试', exact: true }).click();
  await expect(page.locator('.game-card')).toHaveCount(2);
  expect(offsets).toEqual(['0', '20', '20']);
  await page.reload();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: '跳到主要内容' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('main')).toBeFocused();
});

test('登录可检查密码、聚焦错误，并保留 OAuth 返回地址', async ({ page }) => {
  await page.route('**/api/auth/providers', route => route.fulfill({ json: { providers: ['github'] } }));
  await page.route('**/api/auth/login', route => route.fulfill({ status: 401, json: { error: { message: '邮箱或密码有误' } } }));
  await page.goto('/auth?next=%2Fcreate%3Fnew%3D1');
  await expect(page.getByRole('link', { name: '使用 GitHub 登录' })).toHaveAttribute('href', '/api/auth/oauth/github/start?next=%2Fcreate%3Fnew%3D1');
  const password = page.getByLabel('密码', { exact: true });
  await password.fill('Local-Visibility-Only');
  await page.getByRole('button', { name: '显示密码' }).click();
  await expect(password).toHaveAttribute('type', 'text');
  await page.getByRole('button', { name: '隐藏密码' }).click();
  await expect(password).toHaveAttribute('type', 'password');
  await page.getByLabel('邮箱').fill('login@example.test');
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await expect(page.getByRole('alert')).toBeFocused();
  await page.getByRole('button', { name: '没有账户，去注册' }).click();
  await expect(page.getByLabel('昵称')).toBeVisible();
  await expect(password).toHaveAttribute('autocomplete', 'new-password');
  await expect(password).toHaveAttribute('type', 'password');
});

test('创作灵感、附件校验与预览、草稿恢复和输入法快捷键', async ({ page }) => {
  const registration = await page.request.post('/api/auth/register', { headers: { Origin: origin }, data: {
    email: `ux-${crypto.randomUUID()}@example.test`, password: 'Local-Interaction-Test-901', displayName: '体验验收',
  } });
  expect(registration.status()).toBe(201);
  await page.route('**/api/config', route => route.fulfill({ json: { createEnabled: true } }));
  let submissions = 0;
  let uploads = 0;
  page.on('request', request => { if (request.url().endsWith('/api/assets') && request.method() === 'POST') uploads++; });
  await page.route('**/api/jobs', route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { jobs: [] } });
    submissions++;
    return route.fulfill({ status: 503, json: { error: { message: '测试发送失败，草稿保留' } } });
  });
  await page.goto('/create?new=1');
  await page.getByRole('button', { name: /太空闪避/ }).click();
  const message = page.getByLabel('玩法说明');
  await expect(message).toBeFocused();
  await expect(message).toHaveValue(/方向键.*60 秒/);
  const picker = page.locator('input[type=file]');
  await picker.setInputFiles({ name: 'large.txt', mimeType: 'text/plain', buffer: Buffer.alloc(256 * 1024 + 1, 'a') });
  await expect(page.getByRole('alert')).toContainText('文档最大 256 KiB');
  expect(uploads).toBe(0);
  const sprite = await readFile(new URL('../../examples/live-input/seed-crystal.png', import.meta.url));
  await picker.setInputFiles(Array.from({ length: 6 }, (_, i) => ({ name: `image-${i}.png`, mimeType: 'image/png', buffer: sprite })));
  await expect(page.getByRole('alert')).toContainText('最多添加 5 张图片和 3 份文档');
  expect(uploads).toBe(0);
  await picker.setInputFiles([
    { name: 'crystal.png', mimeType: 'image/png', buffer: sprite },
    { name: 'rules.txt', mimeType: 'text/plain', buffer: Buffer.from('方向键移动，收集星星。') },
  ]);
  await expect(page.getByRole('status')).toHaveText('已添加 2 个附件');
  const attachments = page.getByRole('list', { name: '已添加附件' });
  await expect(attachments.getByRole('listitem')).toHaveCount(2);
  await expect.poll(() => attachments.locator('img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  await page.reload();
  await expect(attachments.getByRole('listitem')).toHaveCount(2);
  await expect(message).toHaveValue(/方向键.*60 秒/);
  await page.getByRole('button', { name: '移除 rules.txt' }).click();
  await expect(attachments.getByRole('listitem')).toHaveCount(1);
  await message.evaluate(element => element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, isComposing: true, bubbles: true })));
  expect(submissions).toBe(0);
  await message.press('End');
  await message.press('Enter');
  expect(submissions).toBe(0);
  const draftBeforeSend = await message.inputValue();
  expect(draftBeforeSend).toContain('\n');
  await message.press('Control+Enter');
  await expect(page.getByRole('alert')).toHaveText('测试发送失败，草稿保留');
  expect(submissions).toBe(1);
  await expect(message).toHaveValue(draftBeforeSend);
  await expect(attachments.getByRole('listitem')).toHaveCount(1);
  await page.setViewportSize({ width: 320, height: 740 });
  await page.getByRole('link', { name: '查看草稿' }).click();
  await expect(page.getByRole('region', { name: '草稿舞台' })).toBeInViewport();
  await page.getByRole('link', { name: '编写玩法' }).click();
  await expect(page.getByRole('region', { name: '创作对话' })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('320px 窄屏和减少动态效果设置下的大厅、登录及试玩', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const path of ['/', '/auth', '/create']) {
    await page.goto(path);
    await expect(page.getByRole('main')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  await page.goto('/');
  await page.locator('.game-card').first().click();
  await expect(page.locator('.stage-toolbar')).toContainText('可玩');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const fullscreen = await page.getByRole('button', { name: '全屏', exact: true }).boundingBox();
  expect(fullscreen!.width).toBeGreaterThanOrEqual(44);
  expect(fullscreen!.height).toBeGreaterThanOrEqual(44);
});
