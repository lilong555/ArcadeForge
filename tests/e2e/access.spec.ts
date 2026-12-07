import { test, expect } from '@playwright/test';
import type { APIRequestContext } from '@playwright/test';
import { readFile } from 'node:fs/promises';

const origin = process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:3000';
const sprite = await readFile(new URL('../../examples/live-input/seed-crystal.png', import.meta.url));
const register = (context: APIRequestContext, label: string) => context.post('/api/auth/register', {
  headers: { Origin: origin }, data: { email: `${label}-${crypto.randomUUID()}@example.test`, password: 'Local-Arcade-Test-900', displayName: '权限验收' },
});

test('真实净化 PNG、拦截非法文件与隔离账户私有素材', async ({ playwright }) => {
  const owner = await playwright.request.newContext({ baseURL: origin });
  const other = await playwright.request.newContext({ baseURL: origin });
  try {
    expect((await register(owner, 'asset-owner')).status()).toBe(201);
    expect((await register(other, 'asset-other')).status()).toBe(201);
    const good = await owner.post('/api/assets', { headers: { Origin: origin }, multipart: {
      usage: '实际内置贴图', file: { name: 'sample.png', mimeType: 'image/png', buffer: sprite },
    } });
    expect(good.status()).toBe(201);
    const { assetId, previewUrl } = await good.json();
    const content = await owner.get(previewUrl);
    expect(content.headers()['content-type']).toContain('image/png');
    expect(content.headers()['cache-control']).toContain('no-store');
    expect((await other.get(previewUrl)).status()).toBe(404);
    expect((await owner.post('/api/assets', { headers: { Origin: origin }, multipart: { file: {
      name: 'fake.png', mimeType: 'image/png', buffer: Buffer.from('not png'),
    } } })).status()).toBe(415);
    expect((await owner.post('/api/assets', { headers: { Origin: origin }, multipart: { file: {
      name: 'invalid.json', mimeType: 'application/json', buffer: Buffer.from('{'),
    } } })).status()).toBe(415);
    const config = await owner.get('/api/config').then(response => response.json());
    if (config.createEnabled) {
      expect((await other.post('/api/jobs', { headers: { Origin: origin }, data: {
        clientRequestId: crypto.randomUUID(), message: '权限验收', assets: [{ assetId, usage: '禁止跨账号读取' }],
      } })).status()).toBe(404);
    }
  } finally {
    await owner.dispose();
    await other.dispose();
  }
});

test('清洁启动导入真实游戏并从 Runtime 加载种晶贴图', async ({ page, request }) => {
  const games = await request.get('/api/games').then(response => response.json());
  const game = games.games.find((entry: { title: string }) => entry.title === '月壤温室');
  expect(games.games.length).toBeGreaterThanOrEqual(3);
  expect(game).toBeDefined();
  const texture = page.waitForResponse(response => response.url().endsWith('/assets/seed-crystal.png') && response.ok());
  await page.goto(game.playUrl);
  await expect(page.locator('.stage-toolbar')).toContainText('可玩');
  const loaded = await texture;
  expect(loaded.headers()['content-type']).toContain('image/png');
  expect(loaded.headers()['cache-control']).toContain('immutable');
  const blocked = await request.get(new URL('unlisted.png', loaded.url()).href);
  expect(blocked.status()).toBe(404);
  const frame = page.frameLocator('iframe[title="游戏舞台"]');
  await frame.locator('canvas').focus();
  await page.keyboard.press('Enter');
  await page.keyboard.down('ArrowUp');
  await expect(page.locator('.stage-toolbar')).toContainText('分数 1');
  await page.keyboard.up('ArrowUp');
});
