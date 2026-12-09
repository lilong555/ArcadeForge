/* global AbortController */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createDatabase } from '@arcadeforge/db';
import { produceFilm, runFilmWorker } from '../../apps/worker/dist/crew-film.js';

// Real PostgreSQL, explicitly synthetic model output for lifecycle fault injection.
const drawing = { title: '合成连续运动', duration: 6, elements: [{ id: 'idea', parent: null, member: 'coordinator', kind: 'rect',
  width: 80, height: 80, radius: 20, fill: '#abcdef', stroke: 'none', strokeWidth: 0, path: '', text: '', fontSize: 24, weight: '400', align: 'start',
  pose: { x: 100, y: 200, scale: 1, rotation: 0, opacity: 0, draw: 1 } }],
tracks: [{ target: 'idea', property: 'x', keys: [{ at: 0, value: 100, ease: 'none' }, { at: 6, value: 400, ease: 'none' }] },
  { target: 'idea', property: 'opacity', keys: [{ at: 0, value: 0, ease: 'none' }, { at: 1, value: 1, ease: 'none' }] }], cues: [{ at: 0, seq: 1 }] };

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
    return [{ type: 'function_call', name: 'append_film', arguments: JSON.stringify(clip) }];
  } });
  const signal = new AbortController().signal;
  const firstSeq = await event(); drawing.cues[0].seq = firstSeq;
  await produceFilm(db, fake(drawing), await state(), signal);
  assert.equal(Number((await state()).last_source_seq), firstSeq);
  const secondSeq = await event();
  const continuation = { ...structuredClone(drawing), elements: [], tracks: [{ target: 'idea', property: 'x',
    keys: [{ at: 0, value: 400, ease: 'none' }, { at: 6, value: 700, ease: 'none' }] }], cues: [{ at: 0, seq: secondSeq }] };
  await produceFilm(db, fake(continuation), await state(), signal);
  const clips = (await db.pool.query('SELECT start_seconds,clip_json FROM crew_film_clips ORDER BY id')).rows;
  assert.deepEqual(clips.map(clip => clip.start_seconds), [0, 6]);
  assert.equal((await state()).reported_tokens, 22);
  assert.equal((await db.pool.query('SELECT model_calls FROM generation_jobs WHERE id=$1', [job.id])).rows[0].model_calls, 0);
  const thirdSeq = await event();
  for (let i = 0; i < 3; i++) await produceFilm(db, fake({ invalid: true }), await state(), signal);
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
  await produceFilm(db, fake(continuation), await state(), signal);
  assert.equal((await state()).error_code, 'film_budget_exhausted');
  assert.equal((await state()).model_calls, 32);
  assert.equal((await db.pool.query('SELECT status FROM generation_jobs WHERE id=$1', [job.id])).rows[0].status, 'pending');
});
