import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { chromium, expect as baseExpect } from '@playwright/test';

const expect = baseExpect.configure({ timeout: 20000 });
const origin = process.env.PLAYWRIGHT_BASE_URL ?? 'https://arcade.liyinlong.me';
const output = 'docs/evidence/delivery';
await mkdir(output, { recursive: true });
await mkdir('.local/delivery-recordings', { recursive: true });
const proxy = process.env.HTTPS_PROXY ? { server: process.env.HTTPS_PROXY } : undefined;
const browser = await chromium.launch({ chromiumSandbox: true, ...(proxy ? { proxy } : {}) });
const errors = [];
const samples = [];
const seedGames = JSON.parse(await readFile(output + '/seed-games.json', 'utf8'));
const context = await browser.newContext({ baseURL: origin, viewport: { width: 1440, height: 1000 },
  ...(proxy ? { proxy } : {}),
  recordVideo: { dir: '.local/delivery-recordings', size: { width: 1440, height: 1000 } },
});
const page = await context.newPage();
page.on('pageerror', error => errors.push(error.message));
const video = page.video();
try {
  const { games } = await context.request.get('/api/games').then(response => response.json());
  for (const expected of seedGames) {
    const game = games.find(item => item.id === expected.gameId);
    assert.equal(game.publishedVersionId, expected.versionId);
    const response = await context.request.get(new URL('manifest.json', game.coverUrl).href);
    assert.equal(response.status(), 200);
    const hash = createHash('sha256').update(await response.body()).digest('hex');
    assert.equal(hash, expected.manifestSha256);
  }
  const moon = games.find(game => game.title === '月壤温室');
  await page.goto(moon.playUrl);
  await expect(page.locator('.stage-toolbar')).toContainText('可玩');
  const iframe = page.getByTitle('游戏舞台');
  const canvas = page.frameLocator('iframe[title="游戏舞台"]').locator('canvas');
  const click = async (x, y) => {
    const box = await canvas.boundingBox();
    await canvas.click({ position: { x: x * box.width / 960, y: y * box.height / 600 } });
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
  await page.screenshot({ path: output + '/moon-first-win.png' });
  await page.waitForTimeout(1800);
  const first = await iframe.getAttribute('src');
  await page.keyboard.press('Enter');
  await expect(iframe).not.toHaveAttribute('src', first);
  await expect(page.locator('.stage-toolbar')).toContainText('可玩 · 分数 0');
  await collect();
  await page.screenshot({ path: output + '/moon-enter-win.png' });
  await page.waitForTimeout(1800);
  const second = await iframe.getAttribute('src');
  await click(480, 430);
  await expect(iframe).not.toHaveAttribute('src', second);
  await expect(page.locator('.stage-toolbar')).toContainText('可玩 · 分数 0');
  await collect();
  await page.screenshot({ path: output + '/moon-click-win.png' });
  await page.waitForTimeout(1800);
  const before = 'https://games.liyinlong.me/g/e89decc9-3624-42c3-9274-a52876e40566/v/067d1c43-5af1-45c4-85ab-d9ef49f66107/game.js';
  const oldResponse = await context.request.get(before);
  assert.equal(oldResponse.status(), 200);
  assert.equal(createHash('sha256').update(await oldResponse.body()).digest('hex'), seedGames.find(game => game.title === '月壤温室').gameCodeSha256);
  assert.deepEqual(errors, []);
  const result = { kind: 'cloud_real_game_restart', at: new Date().toISOString(), appOrigin: origin,
    gameId: moon.id, versionId: moon.publishedVersionId, pointerStart: true,
    firstGame: { outcome: 'win', score: 6 }, enterRestart: { resetScore: 0, outcome: 'win', score: 6 },
    pointerRestart: { resetScore: 0, outcome: 'win', score: 6 },
    oldGameCodePreserved: true, seedManifestHashesMatched: seedGames.length, errors };
  await writeFile(output + '/terminal-restart.json', JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify({ restart: 'passed', consecutiveWins: 3 }));
} finally {
  await context.close();
  await video.saveAs('.local/delivery-recordings/terminal-restart.webm');
}
try {
  for (const game of seedGames) {
    for (let pair = 1; pair <= 3; pair++) {
      const sampleContext = await browser.newContext({ baseURL: origin, viewport: { width: 1440, height: 1000 }, ...(proxy ? { proxy } : {}) });
      try {
        const samplePage = await sampleContext.newPage();
        for (const cache of ['cold', 'warm']) {
          const navigationStarted = performance.now();
          await samplePage.goto(`/play/${game.gameId}`);
          await expect(samplePage.locator('.stage-toolbar')).toContainText('可玩');
          const navigationToReadyMs = Math.round(performance.now() - navigationStarted);
          await samplePage.getByRole('button', { name: '运行诊断', exact: true }).click();
          const text = await samplePage.locator('.diagnostics dd').nth(1).textContent();
          const firstFrameMs = Number(text.match(/(\d+) ms/)?.[1]);
          assert.ok(Number.isFinite(firstFrameMs));
          samples.push({ title: game.title, gameId: game.gameId, versionId: game.versionId, pair, cache, firstFrameMs, navigationToReadyMs });
        }
      } finally { await sampleContext.close(); }
    }
  }
  const median = numbers => [...numbers].sort((a, b) => a - b)[Math.floor(numbers.length / 2)];
  const summary = seedGames.map(game => ({ title: game.title,
    coldMedianMs: median(samples.filter(sample => sample.gameId === game.gameId && sample.cache === 'cold').map(sample => sample.firstFrameMs)),
    warmMedianMs: median(samples.filter(sample => sample.gameId === game.gameId && sample.cache === 'warm').map(sample => sample.firstFrameMs)) }));
  await writeFile(output + '/performance.json', JSON.stringify({ at: new Date().toISOString(),
    vantage: '研发机独立容器 Chromium，经 SSH 转发访问正式 HTTPS 源站并校验证书；冷样本使用新浏览器上下文，热样本沿用同一上下文再次导航',
    metric: 'firstFrameMs 为 Scene 开始读取清单至匹配版本 READY；navigationToReadyMs 另计整页导航', samples, summary }, null, 2) + '\n');
  console.log(JSON.stringify({ performanceSamples: samples.length, summary }));
} finally { await browser.close(); }
