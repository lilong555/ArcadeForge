import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createDatabase } from '@arcadeforge/db';
import { digest } from '@arcadeforge/runtime';
import { jobRoutes } from '../../apps/api/dist/jobs.js';
import { configuration, installErrors } from '../../apps/api/dist/context.js';

const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const fastify = require('fastify');
const cookie = require('@fastify/cookie');
const origin = 'http://localhost:3000';

// Real PostgreSQL + Fastify routes, synthetic records confined to a disposable schema.
// No worker, model, object upload or published game is involved in this suite.
test('历史消息分支的迁移、事务、权限与分页', async t => {
  assert.ok(process.env.DATABASE_URL, '使用 Compose API 环境运行本集成测试');
  const admin = createDatabase(process.env.DATABASE_URL);
  const schema = `history_test_${randomUUID().replaceAll('-', '')}`;
  const url = new URL(process.env.DATABASE_URL);
  url.searchParams.set('options', `-csearch_path=${schema}`);
  const db = createDatabase(url.href);
  const app = fastify();
  t.after(async () => {
    await app.close();
    await db.close();
    await admin.pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin.close();
  });
  await admin.pool.query(`CREATE SCHEMA "${schema}"`);
  // Build existing v2 data first, then exercise the actual upgrade/backfill.
  for (const file of ['001_initial.sql', '002_coordinator_role.sql']) {
    await db.pool.query(await readFile(new URL(`../../packages/db/migrations/${file}`, import.meta.url), 'utf8'));
  }
  await db.pool.query('CREATE TABLE schema_migrations (id text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
  await db.pool.query("INSERT INTO schema_migrations(id) VALUES ('001_initial.sql'),('002_coordinator_role.sql')");

  async function account() {
    const token = randomBytes(32).toString('base64url');
    const { rows: [owner] } = await db.pool.query("INSERT INTO users(email_norm,display_name) VALUES ($1,'分支测试') RETURNING id", [`${randomUUID()}@example.test`]);
    await db.pool.query("INSERT INTO sessions(user_id,token_hash,expires_at) VALUES ($1,$2,now()+interval '1 hour')", [owner.id, digest(token)]);
    return { id: owner.id, cookie: `arcadeforge_session=${token}` };
  }
  const owner = await account(), other = await account();
  async function game(user = owner) {
    return (await db.pool.query("INSERT INTO games(owner_id,title) VALUES ($1,'分支回归 Mock') RETURNING id", [user.id])).rows[0].id;
  }
  const gameId = await game(), otherGameId = await game();
  const { rows: [asset] } = await db.pool.query(`INSERT INTO assets(owner_id,kind,status,object_key,original_name,mime,bytes,sha256,usage)
    VALUES ($1,'document','ready',$2,'rules.txt','text/plain',20,$3,'玩法规则') RETURNING id`, [owner.id, `mock/${randomUUID()}`, '0'.repeat(64)]);
  const attachment = { assetId: asset.id, usage: '玩法规则', originalName: 'rules.txt', kind: 'document', mime: 'text/plain', bytes: 20 };
  async function turn(base, message, summary, migrated = false) {
    const { rows: [version] } = await db.pool.query(`INSERT INTO game_versions(game_id,version_no,base_version_id,status,artifact_prefix,manifest_sha256,manifest_json,provenance_kind)
      SELECT $1,COALESCE(max(version_no),0)+1,$2,'ready','mock/',$3,'{}','mock' FROM game_versions WHERE game_id=$1 RETURNING id`, [gameId, base?.versionId ?? null, '0'.repeat(64)]);
    const input = { requested: { clientRequestId: randomUUID(), gameId, message, assets: [] }, message, assets: [attachment], history: [] };
    const { rows: [job] } = await db.pool.query(`INSERT INTO generation_jobs(owner_id,game_id,version_id,base_version_id,client_request_id,input_json,deadline_at,status,finished_at)
      VALUES ($1,$2,$3,$4,$5,$6,now()+interval '10 minutes','succeeded',now()) RETURNING id`, [owner.id, gameId, version.id, base?.versionId ?? null, input.requested.clientRequestId, JSON.stringify(input)]);
    const { rows: [user] } = await db.pool.query(`INSERT INTO chat_messages(game_id,role,text,attachments_json,job_id,version_id)
      VALUES ($1,'user',$2,$3,$4,$5) RETURNING id`, [gameId, message, JSON.stringify([attachment]), job.id, version.id]);
    const { rows: [assistant] } = await db.pool.query(`INSERT INTO chat_messages(game_id,role,text,job_id,version_id)
      VALUES ($1,'assistant',$2,$3,$4) RETURNING id`, [gameId, summary, job.id, version.id]);
    if (migrated) {
      await db.pool.query('UPDATE chat_messages SET parent_message_id=$2 WHERE id=$1', [user.id, base?.assistantId ?? null]);
      await db.pool.query('UPDATE chat_messages SET parent_message_id=$2 WHERE id=$1', [assistant.id, user.id]);
    }
    return { jobId: job.id, versionId: version.id, userId: user.id, assistantId: assistant.id };
  }
  const first = await turn(null, '最初的要求', '第一版结果');
  const second = await turn(first, '旧要求：增加星星', '第二版结果');
  const third = await turn(second, '后来的要求：改成蓝色', '第三版结果');
  const originals = [first, second, third].flatMap(turn => [turn.userId, turn.assistantId]);
  await t.test('现有数据按真实版本回填父链，重复迁移保持幂等', async () => {
    assert.deepEqual(await db.migrate(), ['003_conversation_branches.sql', '004_crew_films.sql']);
    assert.deepEqual(await db.migrate(), []);
    const { rows } = await db.pool.query('SELECT id,parent_message_id FROM chat_messages WHERE id=ANY($1::uuid[])', [originals]);
    const parent = id => rows.find(row => row.id === id).parent_message_id;
    assert.equal(parent(first.userId), null);
    assert.equal(parent(second.userId), first.assistantId);
    assert.equal(parent(third.assistantId), third.userId);
  });
  await t.test('空数据库结构可顺序应用全部迁移', async () => {
    const cleanSchema = `${schema}_clean`, cleanUrl = new URL(process.env.DATABASE_URL);
    cleanUrl.searchParams.set('options', `-csearch_path=${cleanSchema}`);
    const clean = createDatabase(cleanUrl.href);
    await admin.pool.query(`CREATE SCHEMA "${cleanSchema}"`);
    try {
      assert.deepEqual(await clean.migrate(), ['001_initial.sql', '002_coordinator_role.sql', '003_conversation_branches.sql', '004_crew_films.sql']);
      assert.deepEqual(await clean.migrate(), []);
    } finally {
      await clean.close();
      await admin.pool.query(`DROP SCHEMA "${cleanSchema}" CASCADE`);
    }
  });
  const snapshot = (await db.pool.query('SELECT * FROM chat_messages WHERE id=ANY($1::uuid[]) ORDER BY id', [originals])).rows;
  await app.register(cookie);
  installErrors(app);
  jobRoutes(app, { db, objects: {}, config: configuration({ APP_ORIGIN: origin, PREVIEW_SIGNING_KEY: 'x'.repeat(32), CREATE_MODEL_CONFIGURED: 'true' }) });
  const inject = (method, path, payload, user = owner) => app.inject({ method, url: `/api${path}`, payload, headers: { origin, cookie: user.cookie } });
  const submit = (extra, user = owner) => inject('POST', '/jobs', { clientRequestId: randomUUID(), gameId, message: '新的要求', assets: [], ...extra }, user);
  const readJob = async id => (await db.pool.query('SELECT * FROM generation_jobs WHERE id=$1', [id])).rows[0];
  const chat = async id => (await inject('GET', `/games/${gameId}/chat?jobId=${id}`)).json();
  const cancel = async id => assert.equal((await inject('POST', `/jobs/${id}/cancel`)).statusCode, 200);
  let edited;

  await t.test('编辑旧要求固定其基础版本、附件及祖先，原记录保持完整', async () => {
    const input = { clientRequestId: randomUUID(), historyFrom: { messageId: second.userId, mode: 'edit' }, assets: [{ assetId: asset.id, usage: '玩法规则' }] };
    const response = await submit(input);
    assert.equal(response.statusCode, 202, response.body);
    edited = response.json();
    const job = await readJob(edited.jobId);
    assert.equal(job.base_version_id, first.versionId);
    assert.deepEqual(job.input_json.history.map(item => item.text), ['最初的要求', '第一版结果']);
    assert.deepEqual(job.input_json.assets, [attachment]);
    const messages = (await chat(edited.jobId)).messages;
    assert.deepEqual(messages.slice(0, -1).map(item => item.id), originals.slice(0, 2));
    assert.equal(messages.at(-1).parentMessageId, first.assistantId);
    assert.equal(messages.at(-1).baseVersionId, first.versionId);
    assert.deepEqual(messages.at(-1).historyFrom, input.historyFrom);
    assert.deepEqual((await submit(input)).json(), edited);
    assert.equal((await submit({ ...input, message: '相同编号的另一条要求' })).statusCode, 409);
    assert.equal((await submit({ message: '重复提交' })).statusCode, 429);
    assert.deepEqual((await chat(third.jobId)).messages.map(item => item.id), originals);
    await cancel(edited.jobId);
  });

  await t.test('影片请求去重、所有权、来源校验、追加分页与有界重试', async () => {
    assert.equal((await inject('POST', `/jobs/${edited.jobId}/film`)).statusCode, 202);
    assert.equal((await inject('POST', `/jobs/${edited.jobId}/film`)).statusCode, 202);
    assert.equal(Number((await db.pool.query('SELECT count(*) FROM crew_film_jobs WHERE job_id=$1', [edited.jobId])).rows[0].count), 1);
    for (const method of ['GET', 'POST']) assert.equal((await inject(method, `/jobs/${edited.jobId}/film`, undefined, other)).statusCode, 404);
    assert.equal((await app.inject({ method: 'POST', url: `/api/jobs/${edited.jobId}/film`, headers: { cookie: owner.cookie, origin: 'https://wrong.example' } })).statusCode, 403);
    const before = (await readJob(edited.jobId)).status;
    const { rows: [clip] } = await db.pool.query(`INSERT INTO crew_film_clips(job_id,source_seq,start_seconds,clip_json,model_request_json)
      VALUES ($1,1,0,'{"title":"集成测试"}','{"requestId":"private"}') RETURNING id`, [edited.jobId]);
    const response = await inject('GET', `/jobs/${edited.jobId}/film?afterId=0`);
    assert.equal(response.json().clips.length, 1);
    assert.ok(!response.body.includes('private'));
    assert.equal(response.headers['cache-control'], 'private, no-store');
    assert.equal((await inject('GET', `/jobs/${edited.jobId}/film?afterId=${clip.id}`)).json().clips.length, 0);
    for (let i = 0; i < 3; i++) {
      await db.pool.query("UPDATE crew_film_jobs SET status='failed' WHERE job_id=$1", [edited.jobId]);
      await inject('POST', `/jobs/${edited.jobId}/film`, { retry: true });
      const stored = (await db.pool.query('SELECT status,retries FROM crew_film_jobs WHERE job_id=$1', [edited.jobId])).rows[0];
      assert.equal(stored.status, i < 2 ? 'pending' : 'failed');
      assert.equal(stored.retries, Math.min(i + 1, 2));
    }
    assert.equal((await readJob(edited.jobId)).status, before);
  });

  await t.test('失败或取消后重试继承分支起点与上下文', async () => {
    const response = await submit({ message: '', retryOfJobId: edited.jobId });
    assert.equal(response.statusCode, 202, response.body);
    const retry = response.json(), original = await readJob(edited.jobId), job = await readJob(retry.jobId);
    assert.equal(job.base_version_id, original.base_version_id);
    assert.deepEqual(job.input_json.history, original.input_json.history);
    assert.deepEqual(job.input_json.historyFrom, original.input_json.historyFrom);
    assert.deepEqual(job.input_json.assets, original.input_json.assets);
    assert.equal((await chat(retry.jobId)).messages.at(-1).parentMessageId, first.assistantId);
    await cancel(retry.jobId);
    assert.equal((await submit({ message: '', retryOfJobId: edited.jobId, baseVersionId: third.versionId })).statusCode, 409);
    // Pre-migration snapshots may contain chronological messages from other branches.
    // The immutable parent chain is the source for retries as well.
    await db.pool.query(`UPDATE generation_jobs SET input_json=jsonb_set(input_json,'{history}',$2::jsonb) WHERE id=$1`,
      [edited.jobId, JSON.stringify([{ role: 'user', text: '其他分支的后续要求' }])]);
    const legacyRetry = await submit({ message: '', retryOfJobId: edited.jobId });
    assert.equal(legacyRetry.statusCode, 202, legacyRetry.body);
    const legacyJob = await readJob(legacyRetry.json().jobId);
    assert.deepEqual(legacyJob.input_json.history.map(item => item.text), ['最初的要求', '第一版结果']);
    await cancel(legacyJob.id);
  });

  await t.test('从回复继续包含该回复，编辑第一条要求回到空起点', async () => {
    const continued = await submit({ historyFrom: { messageId: second.assistantId, mode: 'continue' } });
    assert.equal(continued.statusCode, 202, continued.body);
    const job = await readJob(continued.json().jobId);
    assert.equal(job.base_version_id, second.versionId);
    assert.deepEqual(job.input_json.history.map(item => item.text), ['最初的要求', '第一版结果', '旧要求：增加星星', '第二版结果']);
    assert.deepEqual((await chat(job.id)).messages.slice(0, -1).map(item => item.id), originals.slice(0, 4));
    await cancel(job.id);
    const root = await submit({ historyFrom: { messageId: first.userId, mode: 'edit' } });
    assert.equal(root.statusCode, 202, root.body);
    const rootJob = await readJob(root.json().jobId);
    assert.equal(rootJob.base_version_id, null);
    assert.deepEqual(rootJob.input_json.history, []);
    assert.equal((await chat(rootJob.id)).messages.length, 1);
    assert.equal((await chat(rootJob.id)).messages[0].parentMessageId, null);
    await cancel(rootJob.id);
  });

  await t.test('校验所有者、同游戏来源、角色、版本状态与伪造基础版本', async () => {
    const historyFrom = { messageId: second.userId, mode: 'edit' };
    assert.equal((await submit({ historyFrom }, other)).statusCode, 404);
    assert.equal((await submit({ gameId: otherGameId, historyFrom })).statusCode, 404);
    assert.equal((await inject('GET', `/games/${otherGameId}/chat?jobId=${first.jobId}`)).statusCode, 404);
    assert.equal((await inject('GET', `/games/${gameId}/chat?jobId=${first.jobId}`, undefined, other)).statusCode, 404);
    assert.equal((await submit({ historyFrom: { messageId: second.assistantId, mode: 'edit' } })).statusCode, 409);
    assert.equal((await submit({ historyFrom: { messageId: second.userId, mode: 'continue' } })).statusCode, 409);
    assert.equal((await submit({ historyFrom, baseVersionId: third.versionId })).statusCode, 409);
    assert.equal((await submit({ historyFrom: { messageId: first.userId, mode: 'edit' }, baseVersionId: first.versionId })).statusCode, 409);
    await db.pool.query('UPDATE game_versions SET revoked_at=now() WHERE id=$1', [first.versionId]);
    assert.equal((await submit({ historyFrom })).statusCode, 404);
    await db.pool.query('UPDATE game_versions SET revoked_at=NULL WHERE id=$1', [first.versionId]);
    assert.deepEqual((await db.pool.query('SELECT * FROM chat_messages WHERE id=ANY($1::uuid[]) ORDER BY id', [originals])).rows, snapshot);
    const { rows: [stored] } = await db.pool.query('SELECT published_version_id,revision FROM games WHERE id=$1', [gameId]);
    assert.deepEqual(stored, { published_version_id: null, revision: 0 });
  });

  await t.test('长分支完整分页，模型只读取当前祖先最近十二条', async () => {
    let base = third;
    const ids = [...originals];
    for (let index = 0; index < 49; index++) {
      base = await turn(base, `历史要求 ${index}`, `历史回复 ${index}`, true);
      ids.push(base.userId, base.assistantId);
    }
    const firstPage = await chat(base.jobId);
    assert.equal(firstPage.messages.length, 100);
    assert.equal(firstPage.nextOffset, 100);
    const secondPage = (await inject('GET', `/games/${gameId}/chat?jobId=${base.jobId}&offset=100`)).json();
    assert.equal(secondPage.nextOffset, null);
    assert.deepEqual([...firstPage.messages, ...secondPage.messages].map(item => item.id), ids);
    const submission = await submit({ baseVersionId: base.versionId });
    assert.equal(submission.statusCode, 202, submission.body);
    const job = await readJob(submission.json().jobId);
    assert.equal(job.input_json.history.length, 12);
    assert.equal(job.input_json.history[0].text, '历史要求 43');
    assert.equal(job.input_json.history.at(-1).text, '历史回复 48');
    const listed = (await inject('GET', `/jobs?gameId=${gameId}`)).json();
    assert.equal(listed.jobs.length, 50);
    assert.equal(listed.nextOffset, 50);
    await cancel(job.id);
  });
});
