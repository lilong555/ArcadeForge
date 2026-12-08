import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium, expect } from '@playwright/test';

const origin = new URL(process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:3000');
if (!['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)) throw new Error('面向本地验收环境');
const directory = new URL('../docs/evidence/local-demo/', import.meta.url);
await mkdir(directory, { recursive: true });
const result = new URL('capture.json', directory);
const state = JSON.parse(await readFile(new URL('../.local/live-smoke-state.json', import.meta.url), 'utf8'));
const repairJobId = process.argv[2];
if (!repairJobId) throw new Error('请指定已成功修复的任务 ID');
const browser = await chromium.launch({ chromiumSandbox: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 },
  recordVideo: { dir: fileURLToPath(new URL('../.local/', import.meta.url)), size: { width: 1280, height: 888 } }, baseURL: origin.origin,
});
const page = await context.newPage();
const entries = [];
const samples = [];
const network = [];
let audit;
let captured = false;
const video = page.video();
page.on('response', response => {
  if (!new URL(response.url()).pathname.startsWith('/g/')) return;
  const tracked = response.finished().then(async () => {
    const request = response.request();
    const timing = request.timing();
    const headers = await response.allHeaders();
    const elapsed = timing.responseEnd >= 0 ? Math.round(timing.responseEnd) : 0;
    entries.push({ startedDateTime: new Date(timing.startTime).toISOString(), time: elapsed,
      request: { method: request.method(), url: response.url(), httpVersion: '', headers: [], cookies: [], queryString: [], headersSize: -1, bodySize: -1 },
      response: { status: response.status(), statusText: response.statusText(), httpVersion: '', cookies: [],
        headers: ['cache-control', 'content-type', 'access-control-allow-origin'].filter(name => headers[name]).map(name => ({ name, value: headers[name] })),
        content: { mimeType: headers['content-type'] ?? '', size: Number(headers['content-length'] ?? 0) }, redirectURL: '', headersSize: -1, bodySize: -1 },
      cache: {}, timings: { send: 0, wait: 0, receive: elapsed },
    });
  }).catch(() => undefined);
  network.push(tracked);
});
async function screenshot(name) { await page.screenshot({ path: fileURLToPath(new URL(name, directory)), fullPage: true }); }
const pressPause = (milliseconds = 1200) => page.waitForTimeout(milliseconds);
const options = { headers: { Origin: origin.origin } };

try {
  await page.goto('/');
  await expect(page.locator('.game-card')).toHaveCount(3);
  await screenshot('home.png');
  await pressPause();
  await page.getByRole('heading', { name: '星轨花园' }).click();
  await expect(page.locator('.stage-toolbar')).toContainText('可玩');
  const frame = page.frameLocator('iframe[title="游戏舞台"]');
  const canvas = frame.locator('canvas');
  await canvas.focus();
  await page.keyboard.press('Enter');
  for (const index of [1, 3, 7, 11, 14, 17]) {
    const box = await canvas.boundingBox();
    const x = 236 + (index % 5) * 122;
    const y = 128 + Math.floor(index / 5) * 110;
    await page.mouse.click(box.x + x * box.width / 960, box.y + y * box.height / 600);
    await pressPause(130);
  }
  await expect(page.locator('.stage-toolbar')).toContainText('挑战成功');
  await screenshot('garden-win.png');
  await pressPause();
  await page.getByRole('button', { name: '重新开始' }).click();
  await expect(page.locator('.stage-toolbar')).toContainText('可玩');
  await page.getByRole('link', { name: '← 游戏大厅' }).click();
  await page.getByRole('heading', { name: '月壤温室' }).click();
  await expect(page.locator('.stage-toolbar')).toContainText('可玩');
  const diagnostics = page.getByRole('button', { name: '运行诊断' });
  await diagnostics.click();
  const firstFrame = () => page.locator('.diagnostics dd').nth(1).textContent();
  samples.push({ sample: '首次打开，浏览器会话已访问首页', elapsed: await firstFrame() });
  await pressPause();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '重新开始' }).click();
  await expect(page.locator('.stage-toolbar')).toContainText('可玩');
  await diagnostics.click();
  samples.push({ sample: '同一上下文重启', elapsed: await firstFrame() });
  await page.keyboard.press('Escape');
  await frame.locator('canvas').focus();
  await page.keyboard.press('Enter');
  await page.keyboard.down('ArrowUp');
  await expect(page.locator('.stage-toolbar')).toContainText('分数 1');
  await page.keyboard.up('ArrowUp');
  await screenshot('public-v1.png');
  await pressPause();

  const login = await context.request.post('/api/auth/login', { ...options, data: { email: 'arcadeforge-live-demo@example.test', password: state.password } });
  expect(login.ok()).toBe(true);
  const rejoined = await context.request.get(`/api/jobs/${repairJobId}/events`).then(response => response.json());
  const original = rejoined.events;
  const cursor = original[Math.floor(original.length / 2)].seq;
  const stream = await context.request.get(`/api/jobs/${repairJobId}/stream`, { headers: { 'Last-Event-ID': String(cursor) } });
  expect(stream.headers()['content-type']).toContain('text/event-stream');
  const missing = [...(await stream.text()).matchAll(/^id: (\d+)$/gm)].map(match => Number(match[1]));
  expect(missing).toEqual(original.filter(event => event.seq > cursor).map(event => event.seq));
  const originalJob = await context.request.get(`/api/jobs/${state.jobId}`).then(response => response.json());
  const fixedJob = await context.request.get(`/api/jobs/${repairJobId}`).then(response => response.json());
  const game = await context.request.get(`/api/games/${state.gameId}`).then(response => response.json());
  const stale = await context.request.post(`/api/games/${state.gameId}/publish`, { ...options, data: { versionId: fixedJob.versionId,
    expectedRevision: 0, title: '月壤温室', description: '陈旧发布测试', tags: ['太空'] } });
  expect(stale.status()).toBe(409);
  expect(game.publishedVersionId).toBe(originalJob.versionId);
  const guest = await browser.newContext({ baseURL: origin.origin });
  try {
    const signUp = await guest.request.post('/api/auth/register', { ...options, data: { email: `denied-${crypto.randomUUID()}@example.test`, password: 'Test-Arcade-1234', displayName: '权限测试' } });
    expect(signUp.status()).toBe(201);
    const denied = await Promise.all([
      guest.request.get(`/api/jobs/${state.jobId}`), guest.request.get(`/api/games/${state.gameId}/chat`),
      guest.request.post(`/api/games/${state.gameId}/versions/${fixedJob.versionId}/preview-token`, options),
      guest.request.post(`/api/games/${state.gameId}/publish`, { ...options, data: { versionId: fixedJob.versionId, expectedRevision: game.revision,
        title: '权限测试', description: '跨账号请求', tags: [] } }),
    ]);
    expect(denied.map(response => response.status())).toEqual([404, 404, 404, 404]);
    audit = { game: game.id, liveVersion: originalJob.versionId, draftVersion: fixedJob.versionId, repairJobId,
      sseResumedAfter: cursor, sseEvents: missing, stalePublishStatus: stale.status(), crossOwnerStatus: denied.map(response => response.status()) };
  } finally { await guest.close(); }

  await page.goto(`/create/${state.gameId}?job=${repairJobId}`);
  await expect(page.getByRole('button', { name: '试玩此版本' }).last()).toBeVisible();
  await expect(page.locator('.stage-toolbar')).toContainText('可玩');
  await expect(page.getByRole('combobox', { name: '版本', exact: true })).toHaveValue(fixedJob.versionId);
  await page.getByRole('button', { name: '试玩此版本' }).last().scrollIntoViewIfNeeded();
  await screenshot('conversation-result.png');
  await pressPause(1600);
  const select = page.getByRole('combobox', { name: '版本', exact: true });
  await select.selectOption(originalJob.versionId);
  await expect(page.locator('.stage-toolbar')).toContainText('可玩');
  await pressPause();
  await select.selectOption(fixedJob.versionId);
  await expect(page.locator('.stage-toolbar')).toContainText('可玩');
  await screenshot('draft-v3.png');
  await pressPause(1800);
  await Promise.allSettled(network);
  await writeFile(new URL('network.har', directory), JSON.stringify({ log: { version: '1.2', creator: { name: 'ArcadeForge Playwright', version: '1.64.1' }, entries } }, null, 2));
  await writeFile(result, JSON.stringify({ samples, ...audit }, null, 2) + '\n');
  captured = true;
} finally {
  await context.close();
  if (captured && video) await video.saveAs(fileURLToPath(new URL('demo.webm', directory)));
  await browser.close();
}
