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
  const runtime = page.frameLocator('iframe[title="游戏舞台"]');
  const sound = runtime.getByRole('button', { name: '静音' });
  await expect(sound.locator('.sound-waves')).toBeVisible();
  await sound.click();
  await expect(sound).toHaveAttribute('aria-pressed', 'true');
  await expect(sound.locator('.sound-off')).toBeVisible();
  await sound.click();
  await expect(sound).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByText('点击画面后使用键盘')).toBeVisible();
  await expect(page.getByRole('button', { name: '聚焦舞台' })).toHaveCount(0);
  await page.keyboard.press('Shift+Tab');
  await expect(runtime.locator('canvas')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.frameLocator('iframe').locator('#hud-body')).toHaveText('点亮相邻花朵，最终熄灭全部灯光');
  await page.keyboard.press('Space');
  await expect(page.locator('.stage-toolbar')).toContainText('分数');
  const scoreBeforeFullscreen = await page.locator('.stage-toolbar > div > span').first().textContent();
  const canvas = runtime.locator('canvas');
  const inlineSize = await canvas.boundingBox();
  const enterFullscreen = page.getByRole('button', { name: '全屏', exact: true });
  await enterFullscreen.click();
  const exitFullscreen = page.getByRole('button', { name: '退出全屏' });
  await expect(exitFullscreen).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.fullscreenElement?.className)).toBe('stage-block');
  const fullscreenSize = await canvas.boundingBox();
  expect(fullscreenSize!.width).toBeGreaterThan(inlineSize!.width);
  expect(fullscreenSize!.width / fullscreenSize!.height).toBeCloseTo(960 / 600, 2);
  await expect(runtime.getByRole('button', { name: '静音' })).toBeVisible();
  await expect(stage).toHaveAttribute('src', first!);
  await expect(page.locator('.stage-toolbar > div > span').first()).toHaveText(scoreBeforeFullscreen!);
  await exitFullscreen.click();
  await expect(enterFullscreen).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.fullscreenElement === null)).toBe(true);
  await expect(stage).toHaveAttribute('src', first!);
  const diagnostics = page.getByRole('complementary', { name: '运行诊断' });
  await expect(diagnostics).toBeHidden();
  const height = await page.locator('.stage-block').evaluate(element => element.clientHeight);
  await page.getByRole('button', { name: '运行诊断' }).click();
  await expect(diagnostics).toBeVisible();
  await expect(diagnostics.getByText(/\d+ ms/).first()).toBeVisible();
  expect(await page.locator('.stage-block').evaluate(element => element.clientHeight)).toBe(height);
  await page.keyboard.press('Escape');
  await expect(diagnostics).toBeHidden();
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

test('高分屏与窗口缩放后按游戏逻辑坐标响应点击', async ({ browser, request }) => {
  const { games } = await request.get('/api/games').then(response => response.json());
  const garden = games.find((game: { title: string }) => game.title === '星轨花园');
  const context = await browser.newContext({ baseURL: origin, deviceScaleFactor: 2, viewport: { width: 1280, height: 900 } });
  try {
    const page = await context.newPage();
    await page.goto(garden.playUrl);
    await expect(page.locator('.stage-toolbar')).toContainText('可玩');
    const canvas = page.frameLocator('iframe').locator('canvas');
    const pixels = () => canvas.evaluate((element: HTMLCanvasElement) => {
      const box = element.getBoundingClientRect();
      return { cssWidth: box.width, cssHeight: box.height, width: element.width, height: element.height };
    });
    await expect.poll(async () => {
      const { cssWidth, width } = await pixels();
      return Math.abs(width - cssWidth * 2);
    }).toBeLessThanOrEqual(2);
    const desktop = await pixels();
    const frames = () => canvas.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const start = async () => { await canvas.focus(); await page.keyboard.press('Enter'); await frames(); };
    const solve = async () => {
      const size = await pixels();
      for (const index of [1, 3, 7, 11, 14, 17]) {
        await canvas.click({ position: { x: (236 + (index % 5) * 122) * size.cssWidth / 960,
          y: (128 + Math.floor(index / 5) * 110) * size.cssHeight / 600 } });
        await frames();
      }
      await expect(page.locator('.stage-toolbar')).toContainText('挑战成功');
    };
    await start();
    await page.setViewportSize({ width: 680, height: 900 });
    await expect.poll(async () => (await pixels()).width).toBeLessThan(desktop.width);
    const resized = await pixels();
    expect(Math.abs(resized.width - resized.cssWidth * 2)).toBeLessThanOrEqual(2);
    await solve();
    await page.setViewportSize({ width: 900, height: 900 });
    await expect.poll(async () => (await pixels()).width).toBeGreaterThan(resized.width);
    await expect.poll(() => canvas.evaluate((element: HTMLCanvasElement) => element.getContext('2d')!.getImageData(10, 10, 1, 1).data[3])).toBe(255);
    const stage = page.getByTitle('游戏舞台');
    const completed = await stage.getAttribute('src');
    await page.getByRole('button', { name: '重新开始', exact: true }).click();
    await expect(stage).not.toHaveAttribute('src', completed!);
    await expect(page.locator('.stage-toolbar > div > span').first()).toHaveText('可玩');
    await start();
    await solve();
  } finally {
    await context.close();
  }
});

test('账户注册、刷新会话、退出和跨来源写请求', async ({ page, request }) => {
  await page.goto('/auth?next=%2F');
  await page.getByRole('button', { name: '没有账户，去注册' }).click();
  const email = `play-${crypto.randomUUID()}@localhost`;
  await page.getByLabel('昵称').fill('   ');
  await page.getByLabel('邮箱').fill(email.toUpperCase());
  await page.getByLabel('密码', { exact: true }).fill('Local-Arcade-Pass-23');
  await page.getByRole('button', { name: '注册', exact: true }).click();
  await expect(page.getByRole('alert')).toHaveText('请输入昵称');
  await page.getByLabel('昵称').fill('本地试玩');
  await page.getByRole('button', { name: '注册', exact: true }).click();
  await expect(page.getByRole('button', { name: '退出' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: '退出' })).toBeVisible();
  await page.getByRole('button', { name: '退出' }).click();
  await expect(page.getByRole('link', { name: '登录', exact: true })).toBeVisible();
  await page.goto('/auth?next=%2F');
  await page.getByLabel('邮箱').fill(email);
  await page.getByLabel('密码', { exact: true }).fill('short');
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await expect(page.getByRole('alert')).toHaveText('邮箱或密码有误');
  await page.getByLabel('密码', { exact: true }).fill('Local-Arcade-Pass-23');
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await expect(page.getByRole('button', { name: '退出' })).toBeVisible();
  expect((await request.post('/api/auth/logout', { headers: { Origin: 'https://elsewhere.example' } })).status()).toBe(403);
});

test('月壤温室可点击开始，胜利后 Enter 与点击再试一次均进入新一局', async ({ page, request }) => {
  const { games } = await request.get('/api/games').then(response => response.json());
  const game = games.find((entry: { title: string }) => entry.title === '月壤温室');
  await page.goto(game.playUrl);
  const stage = page.getByTitle('游戏舞台');
  await expect(page.locator('.stage-toolbar')).toContainText('可玩');
  const canvas = page.frameLocator('iframe[title="游戏舞台"]').locator('canvas');
  const click = async (x: number, y: number) => {
    const box = await canvas.boundingBox();
    await canvas.click({ position: { x: x * box!.width / 960, y: y * box!.height / 600 } });
  };
  const collect = async () => {
    let score = 0;
    for (const [x, y] of [[480, 400], [270, 425], [160, 240], [385, 180], [655, 205], [780, 405]]) {
      await click(x, y);
      await expect(page.locator('.stage-toolbar')).toContainText(`分数 ${++score}`);
    }
    await expect(page.locator('.stage-toolbar')).toContainText('挑战成功');
  };
  await click(480, 430);
  await collect();
  const first = await stage.getAttribute('src');
  await page.keyboard.press('Enter');
  await expect(stage).not.toHaveAttribute('src', first!);
  await expect(page.locator('.stage-toolbar')).toContainText('可玩 · 分数 0');
  await collect();
  const second = await stage.getAttribute('src');
  await click(480, 430);
  await expect(stage).not.toHaveAttribute('src', second!);
  await expect(page.locator('.stage-toolbar')).toContainText('可玩 · 分数 0');
  await collect();
});
