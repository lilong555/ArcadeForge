import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';

const project = process.env.ARCADEFORGE_RECOVERY_PROJECT;
const app = new URL(process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:13300');
if (project !== 'arcadeforge-acceptance' || app.hostname !== 'localhost' || app.port !== '13300') {
  throw new Error('此故障验收只允许在独立 arcadeforge-acceptance 环境运行');
}
const compose = (...command) => execFileSync('docker', ['compose', '-p', project, ...command], { stdio: ['ignore', 'ignore', 'inherit'] });
const email = `queue-${randomUUID()}@example.test`;
let cookie;
async function request(path, method = 'GET', body) {
  const response = await fetch(new URL(path, app), { method, redirect: 'error', signal: AbortSignal.timeout(8000),
    headers: { Origin: app.origin, ...(cookie ? { Cookie: cookie } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const setCookie = response.headers.get('set-cookie');
  if (setCookie) cookie = setCookie.split(';')[0];
  if (!response.ok) throw new Error(`HTTP ${response.status} ${path}`);
  return response.json();
}
const submit = (message) => request('/api/jobs', 'POST', { clientRequestId: randomUUID(), message, assets: [] });
const jobPath = job => `/api/jobs/${job.jobId}`;
async function until(job, find) {
  for (let index = 0; index < 180; index++) {
    const current = await request(jobPath(job));
    if (find(current)) return current;
    await wait(150);
  }
  throw new Error('任务未到达预期状态');
}

await request('/api/auth/register', 'POST', { email, password: randomBytes(24).toString('base64url'), displayName: '队列验收' });
const fields = snapshot => ({ jobId: snapshot.jobId, versionId: snapshot.versionId, status: snapshot.status,
  stage: snapshot.stage, modelCalls: snapshot.modelCalls, errorCode: snapshot.errorCode });
try {
  compose('stop', 'worker');
  const queued = await submit('故障验收队列占位，请在领取前取消。');
  assert.equal((await request(jobPath(queued))).status, 'pending');
  await request(`${jobPath(queued)}/cancel`, 'POST');
  const pendingCancellation = await until(queued, result => result.status === 'canceled');
  assert.equal(pendingCancellation.modelCalls, 0);

  compose('start', 'worker');
  const running = await submit('尝试制作海滩拾贝小游戏。此任务用于验证运行时取消。');
  await until(running, result => result.status === 'running');
  const acknowledged = await request(`${jobPath(running)}/cancel`, 'POST');
  assert.equal(acknowledged.cancelRequested, true);
  const runningCancellation = await until(running, result => result.status === 'canceled');

  const interrupted = await submit('尝试制作星际停车小游戏。此任务用于验证意外退出后恢复。');
  const prior = await until(interrupted, result => result.status === 'running');
  compose('kill', '-s', 'SIGKILL', 'worker');
  compose('start', 'worker');
  const recovered = await until(interrupted, result => result.status === 'failed');
  assert.equal(recovered.errorCode, 'worker_restarted');
  const version = await request(`/api/games/${interrupted.gameId}/versions`);
  assert.equal(version.versions.find(item => item.id === interrupted.versionId)?.status, 'failed');
  const game = await request(`/api/games/${interrupted.gameId}`);
  assert.equal(game.publishedVersionId, null);
  console.log(JSON.stringify({ pendingCancellation: fields(pendingCancellation), runningCancellation: fields(runningCancellation),
    beforeKill: fields(prior), recovered: fields(recovered), staleVersionStatus: 'failed', publishedVersionId: game.publishedVersionId }, null, 2));
} finally {
  compose('start', 'worker');
}
