import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { chromium, expect as baseExpect } from '@playwright/test';

const expect = baseExpect.configure({ timeout: 30000 });

// Uses a private creator account and records actual cloud interactions.
// Credentials, preview capabilities and request headers stay outside evidence.
const mode = process.argv[2] ?? 'create';
assert.ok(['create', 'iterate', 'resume-create', 'resume-iterate'].includes(mode));
const account = JSON.parse(await readFile(process.env.DELIVERY_ACCOUNT_FILE ?? '.local/cloud-creator.json', 'utf8'));
const origin = account.url;
const output = 'docs/evidence/delivery';
const statePath = '.local/delivery-state.json';
await mkdir(output, { recursive: true });
await mkdir('.local/delivery-recordings', { recursive: true });
let state;
try { state = JSON.parse(await readFile(statePath, 'utf8')); } catch { state = {}; }
const saveState = () => writeFile(statePath, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
const phase = mode.includes('iterate') ? 'iterate' : 'create';
const resume = mode.startsWith('resume-');
const proxy = process.env.HTTPS_PROXY ? { server: process.env.HTTPS_PROXY } : undefined;
const browser = await chromium.launch({ chromiumSandbox: true, ...(proxy ? { proxy } : {}),
  ...(process.env.DELIVERY_LOCAL_DNS === '1' ? { args: ['--host-resolver-rules=MAP arcade.liyinlong.me 127.0.0.1, MAP games.liyinlong.me 127.0.0.1'] } : {}),
});
const context = await browser.newContext({ baseURL: origin, viewport: { width: 1440, height: 1000 }, ...(proxy ? { proxy } : {}),
  recordVideo: { dir: '.local/delivery-recordings', size: { width: 1440, height: 1000 } },
});
context.setDefaultTimeout(30000);
const page = await context.newPage();
const video = page.video();
const startedAt = Date.now();
const chapters = [];
const errors = [];
page.on('pageerror', error => errors.push(error.message));
page.on('response', response => {
  if (new URL(response.url()).pathname === '/api/assets') console.log(JSON.stringify({ uploadResponse: response.status() }));
});
const chapter = title => { chapters.push({ title, start: (Date.now() - startedAt) / 1000 }); console.log(JSON.stringify({ phase, chapter: title })); };
const pause = (ms = 1800) => page.waitForTimeout(ms);
const get = async path => {
  const response = await context.request.get('/api' + path);
  assert.equal(response.status(), 200, path);
  return response.status() === 204 ? undefined : response.json();
};
const post = async (path, data) => {
  const response = await context.request.post('/api' + path, { headers: { Origin: origin }, data });
  assert.ok(response.ok(), `${path}: HTTP ${response.status()}`);
  return response.status() === 204 ? undefined : response.json();
};
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
async function play(version) {
  const canvas = page.frameLocator('iframe[title="游戏舞台"]').locator('canvas');
  await expect(canvas).toBeVisible();
  const frames = () => canvas.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await canvas.focus();
  await page.keyboard.press('Enter');
  await frames();
  const actions = version.gameSpec.testActions;
  for (const action of actions[0]?.kind === 'key_press' && actions[0].key === 'Enter' ? actions.slice(1) : actions) {
    if (action.kind === 'key_press') { await page.keyboard.press(action.key); await frames(); }
    if (action.kind === 'key_hold') {
      await page.keyboard.down(action.key);
      try { await pause(action.durationMs); } finally { await page.keyboard.up(action.key); }
      await frames();
    }
    if (action.kind === 'wait') await pause(action.durationMs);
    if (action.kind === 'pointer_click') {
      const box = await canvas.boundingBox();
      await canvas.click({ position: { x: action.x * box.width / version.gameSpec.viewport.width, y: action.y * box.height / version.gameSpec.viewport.height } });
      await frames();
    }
    if (action.kind === 'expect_game_over') await expect(page.locator('.stage-toolbar')).toContainText(action.outcome === 'win' ? '挑战成功' : '挑战结束');
    if (action.kind === 'expect_score') await expect.poll(async () => Number((await page.locator('.stage-toolbar').textContent()).match(/分数 ([\d.]+)/)?.[1])).toBeGreaterThanOrEqual(action.minimum);
  }
  await expect(page.locator('.stage-toolbar')).toContainText('挑战成功');
  await expect(page.locator('.stage-toolbar')).toContainText('分数 1');
}
async function inspectFormats() {
  const formats = [ ['crystal.png', 'image/png'], ['crystal.jpg', 'image/jpeg'], ['crystal.webp', 'image/webp'],
    ['rules.md', 'text/markdown'], ['rules.txt', 'text/plain'], ['rules.json', 'application/json'] ];
  const results = [];
  for (const [name, mimeType] of formats) {
    const bytes = await readFile('examples/delivery-input/' + name);
    const response = await context.request.post('/api/assets', { headers: { Origin: origin }, multipart: {
      usage: name.startsWith('crystal') ? '交付验收图片' : '交付验收规则', file: { name, mimeType, buffer: bytes },
    } });
    assert.equal(response.status(), 201, name);
    const asset = await response.json();
    const restored = await context.request.get(asset.previewUrl);
    assert.equal(restored.status(), 200);
    const stored = await restored.body();
    if (name.startsWith('rules')) assert.deepEqual(stored, bytes);
    else assert.equal(stored.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    results.push({ filename: name, uploadStatus: response.status(), contentStatus: restored.status(), assetId: asset.assetId,
      mime: restored.headers()['content-type'], inputSha256: digest(bytes), storedSha256: digest(stored), bytes: stored.length });
  }
  await writeFile(output + '/formats.json', JSON.stringify({ kind: 'real_cloud_upload_and_readback', at: new Date().toISOString(), results }, null, 2) + '\n');
}
let result;
try {
  chapter('云端首页与三个来源可核验的示例');
  await page.goto('/');
  await expect(page.locator('.game-card').first()).toBeVisible();
  await pause(3500);
  const login = await context.request.post('/api/auth/login', { headers: { Origin: origin }, data: { email: account.email, password: account.password } });
  assert.equal(login.status(), 200);
  if (phase === 'create' && !resume) await inspectFormats();
  if (phase === 'iterate') assert.ok(state.create?.jobId, '先完成 create 阶段');
  if (!resume) assert.ok(!state[phase]?.jobId, '已有任务，请使用 resume 模式');
  let accepted = state[phase];
  if (!resume) {
    chapter(phase === 'create' ? '上传 WebP 图片与 TXT、JSON 规则' : '基于已发布 v1 的真实修改要求');
    await page.goto(phase === 'create' ? '/create?new=1' : `/create/${state.create.gameId}?job=${state.create.jobId}`);
    await expect(page.getByLabel('玩法说明')).toBeVisible();
    if (phase === 'create') {
      await page.getByLabel('图片用途').selectOption('作为游戏内贴图');
      const files = ['crystal.webp', 'rules.txt', 'rules.json'];
      for (const [index, name] of files.entries()) {
        await page.locator('input[type="file"]').setInputFiles({ name,
          mimeType: name.endsWith('.webp') ? 'image/webp' : name.endsWith('.json') ? 'application/json' : 'text/plain',
          buffer: await readFile('examples/delivery-input/' + name) });
        await expect(page.locator('.attachment-list li')).toHaveCount(index + 1, { timeout: 90000 });
        await expect(page.getByText('上传中…', { exact: true })).toHaveCount(0);
      }
    }
    const message = phase === 'create'
      ? '创作中文小游戏《星晶信使》。请阅读 TXT 与 JSON 规则，实际把上传的绿色菱形 WebP 用作可收集的种晶贴图。深蓝星空、暖橙色飞船，回车开始，方向键驾驶。飞船从左侧出发，向右移动碰到同一水平线的种晶即获胜，报告 win 和分数 1；没有敌人和障碍。胜利后提示使用舞台「重新开始」，重开后可再次获胜。请实际试玩验证通关与重开。'
      : '基于当前已发布 v1 读取并修改源码：只把飞船船身改为天蓝色 #63d9ff、船窗改为 #e9fbff，尾焰保持暖橙色。保留绿色种晶贴图、方向键、碰星获胜与分数 1、舞台重新开始。复用原设计，完成后实际试玩胜利与重开。';
    await page.getByLabel('玩法说明').fill(message);
    await pause(4500);
    const responsePromise = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/jobs');
    await page.getByRole('button', { name: '发送创作', exact: true }).click();
    const response = await responsePromise;
    assert.equal(response.status(), 202);
    accepted = await response.json();
    state[phase] = accepted;
    await saveState();
    await writeFile(output + `/${phase}-request.json`, JSON.stringify({ message, ...accepted }, null, 2) + '\n');
  } else {
    assert.ok(accepted?.jobId);
    await page.goto(`/create/${accepted.gameId}?job=${accepted.jobId}`);
  }
  chapter('真实模型生成与实时协作（完整过程保留）');
  await expect(page.getByRole('button', { name: '创作现场', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '创作现场', exact: true }).click();
  const deadline = Date.now() + 630000;
  let status;
  let previous = '';
  do {
    status = await get(`/jobs/${accepted.jobId}`);
    const progress = `${status.status}:${status.stage}:${status.modelCalls}`;
    if (progress !== previous) { console.log(JSON.stringify({ jobId: accepted.jobId, progress })); previous = progress; }
    if (['pending', 'running'].includes(status.status)) await pause(2500);
  } while (['pending', 'running'].includes(status.status) && Date.now() < deadline);
  await writeFile(output + `/${phase}-job.json`, JSON.stringify(status, null, 2) + '\n');
  const events = [];
  let after = 0;
  for (;;) {
    const batch = await get(`/jobs/${accepted.jobId}/events?afterSeq=${after}`);
    if (!batch.events.length) break;
    events.push(...batch.events); after = batch.nextAfterSeq;
  }
  await writeFile(output + `/${phase}-events.jsonl`, events.map(event => JSON.stringify(event)).join('\n') + '\n');
  assert.equal(status.status, 'succeeded', status.errorCode ?? status.status);
  await pause(3000);
  await page.screenshot({ path: output + `/${phase}-crew.png` });
  await page.keyboard.press('Escape');
  if (await page.getByRole('dialog', { name: '创作现场' }).count()) await page.getByRole('dialog', { name: '创作现场' }).getByRole('button', { name: /关闭/ }).click();
  chapter('草稿试玩、胜利与重新开始');
  await expect(page.locator('.stage-toolbar')).toContainText('可玩');
  const { versions } = await get(`/games/${accepted.gameId}/versions`);
  const version = versions.find(item => item.id === accepted.versionId);
  const gameBefore = await get(`/games/${accepted.gameId}`);
  if (phase === 'iterate') assert.equal(gameBefore.publishedVersionId, state.create.versionId);
  else assert.equal(gameBefore.publishedVersionId, null);
  const preview = await post(`/games/${accepted.gameId}/versions/${accepted.versionId}/preview-token`);
  const manifestResponse = await context.request.get(preview.manifestUrl);
  assert.equal(manifestResponse.status(), 200);
  const manifest = await manifestResponse.json();
  const codeResponse = await context.request.get(new URL('game.js', preview.manifestUrl).href);
  assert.equal(codeResponse.status(), 200);
  const code = await codeResponse.body();
  await writeFile(output + `/${phase}-manifest.json`, JSON.stringify(manifest, null, 2) + '\n');
  await writeFile(output + `/${phase}-game.js.txt`, code);
  assert.ok(manifest.assets.length >= 1, '图片必须成为实际游戏素材');
  await play(version);
  await pause(2300);
  await page.screenshot({ path: output + `/${phase}-win.png` });
  await page.getByRole('button', { name: '重新开始', exact: true }).click();
  await expect(page.locator('.stage-toolbar')).toContainText('可玩');
  await play(version);
  await pause(1800);
  chapter('显式发布与匿名远端试玩');
  await page.getByRole('button', { name: '发布此版本', exact: true }).click();
  await page.getByLabel('简介', { exact: true }).fill('驾驶星际信使飞船，用方向键收集绿色种晶。回车开始，送达后再来一局。');
  await pause(2000);
  const publication = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith('/publish'));
  await page.getByRole('button', { name: '确认公开发布', exact: true }).click();
  assert.equal((await publication).status(), 200);
  const gameAfter = await get(`/games/${accepted.gameId}`);
  assert.equal(gameAfter.publishedVersionId, accepted.versionId);
  const idem = await post(`/games/${accepted.gameId}/publish`, { versionId: accepted.versionId, expectedRevision: gameBefore.revision,
    title: gameAfter.title, description: gameAfter.description, tags: gameAfter.tags });
  assert.equal(idem.revision, gameAfter.revision);
  if (phase === 'iterate') {
    chapter('旧版保留与版本切换');
    await page.locator('.studio-stage select').selectOption(state.create.versionId);
    await expect(page.locator('.stage-toolbar')).toContainText('可玩');
    await pause(2500);
    await page.locator('.studio-stage select').selectOption(accepted.versionId);
    await expect(page.locator('.stage-toolbar')).toContainText('可玩');
    await pause(2500);
    const old = await context.request.get(state.create.publicManifestUrl);
    assert.equal(old.status(), 200);
    assert.equal(digest(await old.body()), state.create.manifestSha256);
    const oldCode = await context.request.get(new URL('game.js', state.create.publicManifestUrl).href);
    assert.equal(digest(await oldCode.body()), state.create.codeSha256);
  }
  await post('/auth/logout');
  await page.goto(gameAfter.playUrl);
  await expect(page.locator('.stage-toolbar')).toContainText('可玩');
  await play(version);
  await page.getByRole('button', { name: '运行诊断', exact: true }).click();
  await pause(4000);
  await page.screenshot({ path: output + `/${phase}-public.png` });
  const publicManifestUrl = `https://games.liyinlong.me/g/${accepted.gameId}/v/${accepted.versionId}/manifest.json`;
  const publishedManifest = await context.request.get(publicManifestUrl);
  assert.equal(publishedManifest.status(), 200);
  const verification = events.filter(event => event.kind === 'verification_passed').at(-1)?.payload;
  assert.ok(verification?.checks?.some(check => check.name === 'restart' && check.passed));
  assert.deepEqual(errors, []);
  result = { kind: 'real_model_cloud_delivery', at: new Date().toISOString(), ...accepted, status: status.status,
    modelCalls: status.modelCalls, usage: status.usage, createdAt: status.createdAt, finishedAt: status.finishedAt,
    baseVersionId: status.baseVersionId, eventCount: events.length, verification, inputAssets: manifest.assets,
    publication: { before: gameBefore.publishedVersionId, after: gameAfter.publishedVersionId, revision: gameAfter.revision, idempotent: true },
    browser: { draft: 'win', restart: 'win', anonymousPublic: 'win', score: 1, errors },
    publicManifestUrl, manifestSha256: digest(await publishedManifest.body()), codeSha256: digest(code),
    ...(phase === 'iterate' ? { oldVersionPreserved: true, oldManifestSha256: state.create.manifestSha256, oldCodeSha256: state.create.codeSha256 } : {}),
  };
  await writeFile(output + `/${phase}-validation.json`, JSON.stringify(result, null, 2) + '\n');
  state[phase] = { ...accepted, publicManifestUrl, manifestSha256: result.manifestSha256, codeSha256: result.codeSha256 };
  await saveState();
  console.log(JSON.stringify({ phase, result: 'passed', jobId: accepted.jobId, modelCalls: status.modelCalls }));
} catch (error) {
  await page.screenshot({ path: `.local/delivery-recordings/${mode}-failure.png` }).catch(() => {});
  console.error(JSON.stringify({ phase, error: String(error.message).split('Call log:')[0].replace(/\/preview\/[^/]+/g, '/preview/[redacted]') }));
  process.exitCode = 1;
} finally {
  const duration = (Date.now() - startedAt) / 1000;
  await context.close();
  const videoPath = `.local/delivery-recordings/${mode}-${randomUUID()}.webm`;
  await video.saveAs(videoPath);
  await writeFile(`.local/delivery-recordings/${mode}.json`, JSON.stringify({ videoPath, startedAt: new Date(startedAt).toISOString(), duration, chapters, completed: Boolean(result) }, null, 2) + '\n');
  await browser.close();
}
