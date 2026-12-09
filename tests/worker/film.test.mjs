/* global AbortController */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import test from 'node:test';
import { createDatabase } from '@arcadeforge/db';
import { produceFilm, runFilmWorker } from '../../apps/worker/dist/crew-film.js';

test('未配置模型时 Worker 保持空闲并响应停止信号', async t => {
  const child = spawn(process.execPath, ['apps/worker/dist/index.js'], {
    env: { ...process.env, LLM_API_KEY: '', LLM_BASE_URL: '' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => { if (child.exitCode === null) child.kill('SIGKILL'); });
  const exited = new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })));
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Worker 空闲启动超时')), 5000);
    child.once('error', reject);
    child.stdout.once('data', data => { clearTimeout(timeout); assert.match(String(data), /待配置授权模型/); resolve(); });
  });
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(child.exitCode, null);
  child.kill('SIGTERM');
  assert.deepEqual(await exited, { code: 0, signal: null });
});

// Real PostgreSQL, explicitly synthetic model output for lifecycle fault injection.
const drawing = { title: '合成连续运动', duration: 6, design: { background: '#101010', ink: '#ffffff', accent: '#abcdef', treatment: '合成测试' }, elements: [
  { id: 'idea', parent: null, member: 'coordinator', kind: 'group', x: 100, y: 200 },
  { id: 'body', parent: 'idea', kind: 'rect', x: 0, y: 0, width: 80, height: 80, radius: 0, fill: '#abcdef', stroke: 'none', strokeWidth: 0 },
], tracks: [{ target: 'idea', property: 'x', ease: 'none', keys: [[6, 400]] },
  { target: 'idea', property: 'opacity', ease: 'none', keys: [[.2, 1]] }], cues: [{ at: 0, seq: 1 }] };

test('影片独立预算、连续持久化、错误恢复与退出', async t => {
  const admin = createDatabase(process.env.DATABASE_URL), schema = `film_${randomUUID().replaceAll('-', '')}`;
  await admin.pool.query(`CREATE SCHEMA "${schema}"`);
  const url = new URL(process.env.DATABASE_URL); url.searchParams.set('options', `-csearch_path=${schema}`);
  const db = createDatabase(url.href);
  t.after(async () => { await db.close(); await admin.pool.query(`DROP SCHEMA "${schema}" CASCADE`); await admin.close(); });
  await db.migrate();
  const user = (await db.pool.query("INSERT INTO users(email_norm,display_name) VALUES ($1,'测试') RETURNING id", [`${randomUUID()}@example.test`])).rows[0];
  const game = (await db.pool.query('INSERT INTO games(owner_id,title) VALUES ($1,$2) RETURNING id', [user.id, '合成测试'])).rows[0];
  const version = (await db.pool.query("INSERT INTO game_versions(game_id,version_no,provenance_kind) VALUES ($1,1,'mock') RETURNING id", [game.id])).rows[0];
  const job = (await db.pool.query(`INSERT INTO generation_jobs(owner_id,game_id,version_id,client_request_id,input_json,deadline_at)
    VALUES ($1,$2,$3,$4,'{"message":"合成生命周期测试"}',now()+interval '10 minutes') RETURNING id`, [user.id, game.id, version.id, randomUUID()])).rows[0];
  await db.pool.query('INSERT INTO crew_film_jobs(job_id) VALUES ($1)', [job.id]);
  const event = async () => Number((await db.pool.query("INSERT INTO agent_events(job_id,kind,summary) VALUES ($1,'job_accepted','合成事件') RETURNING seq", [job.id])).rows[0].seq);
  const state = async () => ({ ...(await db.pool.query('SELECT * FROM crew_film_jobs WHERE job_id=$1', [job.id])).rows[0], source_status: 'running', message: '合成任务' });
  const fake = clip => ({ model: 'synthetic-test-provider', async call(options) {
    const sequence = await options.before();
    await options.record({ sequence, durationMs: 1, tokens: 11, requestId: 'synthetic-request' });
    return [{ type: 'function_call', name: 'append_film', arguments: JSON.stringify(typeof clip === 'function' ? clip(options) : clip) }];
  } });
  const signal = new AbortController().signal;
  const review = async () => ({ passed: true, issues: [], durationMs: 1, samples: 6 });
  const firstSeq = await event(); drawing.cues[0].seq = firstSeq;
  let drafts = 0;
  await produceFilm(db, fake(options => {
    drafts++;
    if (drafts === 1) return { ...drawing, tracks: [...drawing.tracks, drawing.tracks[0]] };
    assert.match(JSON.stringify(options.input), /structure_invalid/);
    return drawing;
  }), await state(), signal, review);
  assert.equal(drafts, 2);
  assert.equal(Number((await state()).last_source_seq), firstSeq);
  const secondSeq = await event();
  const continuation = { ...structuredClone(drawing), design: null, elements: [], tracks: [{ target: 'idea', property: 'x',
    ease: 'none', keys: [[6, 700]] }], cues: [{ at: 0, seq: secondSeq }] };
  let reviews = 0;
  const repairReview = async () => {
    reviews++;
    assert.equal(Number((await db.pool.query('SELECT count(*) FROM crew_film_clips')).rows[0].count), 1);
    return { passed: reviews > 1, issues: reviews > 1 ? [] : [{ code: 'text_overlap', ids: ['idea'], detail: 'synthetic fault' }], durationMs: 1, samples: 6 };
  };
  await produceFilm(db, fake(continuation), await state(), signal, repairReview);
  assert.equal(reviews, 2);
  const clips = (await db.pool.query('SELECT start_seconds,clip_json FROM crew_film_clips ORDER BY id')).rows;
  assert.deepEqual(clips.map(clip => clip.start_seconds), [0, 6]);
  assert.equal((await state()).reported_tokens, 44);
  const audit = (await db.pool.query('SELECT model_request_json FROM crew_film_clips ORDER BY id LIMIT 1')).rows[0].model_request_json;
  assert.match(audit.designGuide, /^[a-f0-9]{64}$/);
  assert.equal(audit.reviews[0].passed, true);
  assert.equal((await db.pool.query('SELECT model_calls FROM generation_jobs WHERE id=$1', [job.id])).rows[0].model_calls, 0);
  const thirdSeq = await event();
  for (let i = 0; i < 3; i++) await produceFilm(db, fake({ invalid: true }), await state(), signal, review);
  assert.equal((await state()).status, 'failed');
  assert.equal(Number((await state()).last_source_seq), secondSeq);
  assert.equal((await state()).failures, 3);
  assert.equal(Number((await db.pool.query('SELECT count(*) FROM crew_film_clips')).rows[0].count), 2);
  const aborted = new AbortController(); aborted.abort();
  const calls = (await state()).model_calls;
  await assert.rejects(produceFilm(db, fake(drawing), await state(), aborted.signal));
  assert.equal((await state()).model_calls, calls);
  await db.pool.query("UPDATE crew_film_jobs SET status='running',failures=0 WHERE job_id=$1", [job.id]);
  const stopping = new AbortController();
  let recovered = false;
  const model = { model: 'synthetic-test-provider', async call(options) {
    recovered = true; assert.ok(Number((await state()).last_source_seq) < thirdSeq);
    await options.before(); stopping.abort(); options.signal.throwIfAborted(); return [];
  } };
  await runFilmWorker(db, model, stopping.signal);
  assert.ok(recovered);
  assert.equal(Number((await state()).last_source_seq), secondSeq);
  await db.pool.query('UPDATE crew_film_jobs SET model_calls=32 WHERE job_id=$1', [job.id]);
  await produceFilm(db, fake(continuation), await state(), signal, review);
  assert.equal((await state()).error_code, 'film_budget_exhausted');
  assert.equal((await state()).model_calls, 32);
  assert.equal((await db.pool.query('SELECT status FROM generation_jobs WHERE id=$1', [job.id])).rows[0].status, 'pending');
});
