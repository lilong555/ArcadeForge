import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';

const app = new URL(process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:3000');
if (!['localhost', '127.0.0.1', '[::1]'].includes(app.hostname)) throw new Error('实测脚本需要本地演示环境');
const local = new URL('../.local/', import.meta.url);
const stateFile = new URL('live-smoke-state.json', local);
const mode = process.argv[2] ?? 'generate';
const evidence = new URL(`../docs/evidence/real-create-${new Date().toISOString().replace(/[.:]/g, '-')}/`, import.meta.url);
await mkdir(evidence, { recursive: true });
await mkdir(local, { recursive: true, mode: 0o700 });
const email = 'arcadeforge-live-demo@example.test';
let cookie = '';
let state;
try { state = JSON.parse(await readFile(stateFile, 'utf8')); }
catch (error) {
  if (error.code !== 'ENOENT' || mode !== 'generate') throw error;
  state = { password: `Local-${randomBytes(26).toString('base64url')}` };
  await writeFile(stateFile, JSON.stringify(state), { mode: 0o600 });
}

async function request(route, { body, form, method = 'GET', headers = {}, raw = false } = {}) {
  const response = await fetch(new URL(route, app), { method, redirect: 'error',
    headers: { Origin: app.origin, ...(cookie ? { Cookie: cookie } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
    body: form ?? (body === undefined ? undefined : JSON.stringify(body)), signal: AbortSignal.timeout(30_000),
  });
  if (response.headers.has('Set-Cookie')) cookie = response.headers.get('Set-Cookie').split(';')[0];
  if (raw && response.ok) return response;
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`HTTP ${response.status} ${data.error?.code ?? ''} ${data.error?.message ?? ''}`);
  return data;
}
const submit = (route, body) => request(route, { method: 'POST', body });
try { await submit('/api/auth/login', { email, password: state.password }); }
catch (error) {
  if (!String(error.message).startsWith('HTTP 401')) throw error;
  await submit('/api/auth/register', { email, password: state.password, displayName: '温室工作室' });
}

async function upload(path, mime, usage) {
  const location = new URL(`../examples/live-input/${path}`, import.meta.url);
  const upload = new FormData();
  upload.set('usage', usage);
  upload.set('file', new Blob([await readFile(location)], { type: mime }), path);
  return request('/api/assets', { method: 'POST', form: upload });
}

const resuming = mode === 'resume';
const isNew = mode === 'generate' || resuming;
let payload;
if (resuming) {
  if (!process.argv[3]) throw new Error('恢复需要已有任务 ID');
} else if (isNew) {
  const assets = await Promise.all([
    upload('seed-crystal.png', 'image/png', '实际游戏种晶贴图，显示在开始介绍和采集场景'),
    upload('rules.md', 'text/markdown', '玩法规则'),
  ]);
  payload = { clientRequestId: randomUUID(), message: '创作一款原创月面温室采集小游戏，标题「月壤温室」。严格按附件规则，用绿色菱形贴图画出真正可收集的种晶。中文界面，聚焦收集与躲避。',
    assets: assets.map(({ assetId, usage }) => ({ assetId, usage })) };
} else {
  if (!state.gameId || !state.versionId) throw new Error('先完成首个真实版本');
  payload = { clientRequestId: randomUUID(), gameId: state.gameId, baseVersionId: state.versionId,
    message: `请基于现有版本读取并修改实际源码：改为收集 8 颗种晶获胜，游戏时间增加到 50 秒。保留贴图、操作、陨石和其他玩法。${mode === 'repair' ? ' [fault-injection]' : ''}`, assets: [] };
}

const accepted = resuming ? await request(`/api/jobs/${process.argv[3]}`) : await submit('/api/jobs', payload);
console.log(JSON.stringify({ accepted, mode }));
if (!resuming) {
  const idempotent = await submit('/api/jobs', payload);
  if (idempotent.jobId !== accepted.jobId || idempotent.versionId !== accepted.versionId) throw new Error('任务幂等标识不一致');
}
const received = [];
let cursor = 0;
let job;
for (let attempts = 0; attempts < 430; attempts++) {
  const history = await request(`/api/jobs/${accepted.jobId}/events?afterSeq=${cursor}`);
  received.push(...history.events);
  cursor = history.nextAfterSeq;
  for (const event of history.events) console.log(JSON.stringify({ seq: event.seq, kind: event.kind, stage: event.stage, action: event.payload?.name, code: event.payload?.code }));
  job = await request(`/api/jobs/${accepted.jobId}`);
  if (['succeeded', 'failed', 'canceled'].includes(job.status) && received.some(event => ['job_succeeded', 'job_failed', 'job_canceled'].includes(event.kind))) break;
  await pause(1500);
}
await writeFile(new URL('job.json', evidence), JSON.stringify(job, null, 2) + '\n');
await writeFile(new URL('agent-events.jsonl', evidence), received.map(event => JSON.stringify(event)).join('\n') + '\n');
for (const event of received) {
  for (const id of [event.payload?.firstEvidenceId, event.payload?.afterEvidenceId]) {
    if (!id) continue;
    const file = await request(`/api/jobs/${job.jobId}/evidence/${id}`, { raw: true });
    await writeFile(new URL(id, evidence), Buffer.from(await file.arrayBuffer()));
  }
}
if (job.status !== 'succeeded') throw new Error(`任务 ${job.status} ${job.errorCode ?? ''}`);
const before = await request(`/api/games/${accepted.gameId}`);
const preview = await submit(`/api/games/${accepted.gameId}/versions/${accepted.versionId}/preview-token`);
const manifestResponse = await fetch(preview.manifestUrl);
const codeResponse = await fetch(new URL('game.js', preview.manifestUrl));
if (!manifestResponse.ok || !codeResponse.ok) {
  console.log(JSON.stringify({ manifestStatus: manifestResponse.status, codeStatus: codeResponse.status, manifestError: (await manifestResponse.json().catch(() => ({}))).error?.code }));
  throw new Error('预览文件加载请求失败');
}
const previewManifest = await manifestResponse.json();
const previewCode = await codeResponse.text();
if (previewManifest.versionId !== accepted.versionId || !previewCode.includes('createGame')) throw new Error('草稿清单或源码读取失败');
if (isNew) {
  const chat = await request(`/api/games/${accepted.gameId}/chat`);
  const images = chat.messages.find(message => message.jobId === accepted.jobId)?.attachments.filter(asset => asset.kind === 'image') ?? [];
  if (!images.length || !images.every(image => previewManifest.assets.some(asset => asset.id === image.assetId))) throw new Error('真实贴图未进入产物');
}
if (!isNew && before.publishedVersionId !== state.versionId) throw new Error('新草稿更改了公开版本');
await writeFile(new URL('manifest.json', evidence), JSON.stringify(previewManifest, null, 2) + '\n');
await writeFile(new URL('game.js.txt', evidence), previewCode);
if (isNew) {
  const publication = { versionId: accepted.versionId, expectedRevision: before.revision, title: '月壤温室', description: '在月面温室拾取种晶并避开陨石。', tags: ['太空', '动作'] };
  const published = await submit(`/api/games/${accepted.gameId}/publish`, publication);
  const replay = await submit(`/api/games/${accepted.gameId}/publish`, publication);
  const session = await submit(`/api/games/${accepted.gameId}/play-sessions`);
  if (replay.revision !== published.revision || session.versionId !== accepted.versionId) throw new Error('发布幂等或 Play 版本不一致');
  await writeFile(stateFile, JSON.stringify({ ...state, ...accepted }), { mode: 0o600 });
  console.log(JSON.stringify({ published, runtimeHost: new URL(session.runtimeUrl).hostname }));
}
console.log(JSON.stringify({ evidence: evidence.pathname, completed: job.status, mode }));
