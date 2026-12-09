import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { Writable } from 'node:stream';
import test from 'node:test';
import { createDatabase } from '@arcadeforge/db';
import { oauthRoutes } from '../../apps/api/dist/oauth.js';
import { configuration, installErrors } from '../../apps/api/dist/context.js';

const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const fastify = require('fastify'), cookie = require('@fastify/cookie');
const origin = 'http://localhost:3000';

// Real routes and PostgreSQL; provider responses are explicitly mocked.
test('OAuth 回调的网络错误、身份校验、一次性授权和会话', async t => {
  const admin = createDatabase(process.env.DATABASE_URL);
  const schema = `oauth_test_${randomUUID().replaceAll('-', '')}`;
  const url = new URL(process.env.DATABASE_URL);
  url.searchParams.set('options', `-csearch_path=${schema}`);
  const db = createDatabase(url.href), logs = [];
  const app = fastify({ disableRequestLogging: true, logger: { level: 'warn', stream: new Writable({
    write(chunk, encoding, done) { logs.push(chunk.toString()); done(); },
  }) } });
  t.after(async () => {
    await app.close(); await db.close();
    await admin.pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await admin.close();
  });
  await admin.pool.query(`CREATE SCHEMA "${schema}"`);
  await db.migrate();
  await app.register(cookie);
  installErrors(app);
  const env = { GOOGLE_OAUTH_ENABLED: 'false', GITHUB_OAUTH_ENABLED: 'true', GITHUB_CLIENT_ID: 'test-client',
    GITHUB_CLIENT_SECRET: 'test-client-secret-private', GITHUB_REDIRECT_URI: `${origin}/api/auth/oauth/github/callback` };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  try {
    Object.assign(process.env, env);
    oauthRoutes(app, { db, objects: {}, config: configuration({ APP_ORIGIN: origin, PREVIEW_SIGNING_KEY: 'x'.repeat(32) }) });
  } finally {
    for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  }
  let mode = 'success', calls = 0;
  const json = (body, status = 200) => new globalThis.Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls++;
    assert.equal(init.redirect, 'error'); assert.ok(init.signal);
    if (url === 'https://github.com/login/oauth/access_token') {
      assert.equal(init.method, 'POST');
      assert.equal(init.body.get('client_secret'), env.GITHUB_CLIENT_SECRET);
      if (mode === 'timeout') throw new globalThis.DOMException('sensitive upstream URL', 'TimeoutError');
      if (mode === 'network') throw new TypeError('fetch failed', { cause: new Error('sensitive upstream URL') });
      if (mode === 'http') return json({ error: 'upstream' }, 503);
      if (mode === 'json') return new globalThis.Response('<html>unavailable</html>');
      if (mode === 'code') return json({ error: 'bad_verification_code', error_description: 'private provider data' });
      if (mode === 'credentials') return json({ error: 'incorrect_client_credentials' });
      return json({ access_token: 'test-access-token-private' });
    }
    assert.equal(init.headers.Authorization, 'Bearer test-access-token-private');
    if (url === 'https://api.github.com/user') return json({ id: mode === 'identity' ? 'invalid' : 123, login: 'test-player', name: null });
    assert.equal(url, 'https://api.github.com/user/emails?per_page=100');
    return json([{ email: 'player@example.test', primary: true, verified: mode !== 'email' }]);
  });
  async function start() {
    const response = await app.inject({ url: '/api/auth/oauth/github/start?next=%2Fcreate%3Fnew%3D1' });
    assert.equal(response.statusCode, 302);
    const location = new URL(response.headers.location);
    assert.equal(location.searchParams.get('code_challenge_method'), 'S256');
    return { url: `/api/auth/oauth/github/callback?state=${location.searchParams.get('state')}&code=test-code-private`,
      headers: { cookie: response.headers['set-cookie'].split(';')[0] } };
  }
  const sessions = async () => Number((await db.pool.query('SELECT count(*) AS n FROM sessions')).rows[0].n);
  for (const [failure, code, status] of [
    ['timeout', 'oauth_provider_unreachable', 502], ['network', 'oauth_provider_unreachable', 502],
    ['http', 'oauth_provider_error', 502], ['json', 'oauth_provider_response_invalid', 502],
    ['code', 'oauth_code_invalid', 403], ['credentials', 'oauth_token_rejected', 502],
    ['identity', 'oauth_identity_invalid', 502], ['email', 'oauth_missing_email', 403],
  ]) await t.test(`${failure} 返回具体错误，授权已消费且没有创建会话`, async () => {
    mode = failure;
    const flow = await start(), before = await sessions(), response = await app.inject(flow);
    assert.equal(response.statusCode, status, response.body); assert.equal(response.json().error.code, code);
    assert.equal(await sessions(), before);
    assert.ok(!response.headers['set-cookie'].includes('arcadeforge_session='));
    const count = calls;
    assert.equal((await app.inject(flow)).json().error.code, 'oauth_state_invalid');
    assert.equal(calls, count);
  });
  await t.test('浏览器绑定校验先于提供方请求，新的有效授权恢复登录与既有身份', async () => {
    mode = 'success';
    const flow = await start(), count = calls;
    const denied = await app.inject({ ...flow, headers: { cookie: 'arcadeforge_oauth=wrong-browser' } });
    assert.equal(denied.json().error.code, 'oauth_state_invalid'); assert.equal(calls, count);
    const response = await app.inject(flow);
    assert.equal(response.statusCode, 302); assert.equal(response.headers.location, '/create?new=1');
    assert.ok(response.headers['set-cookie'].some(value => value.startsWith('arcadeforge_session=')));
    assert.equal(await sessions(), 1);
    assert.equal((await app.inject(await start())).statusCode, 302);
    assert.equal(await sessions(), 2);
    assert.equal(Number((await db.pool.query('SELECT count(*) AS n FROM oauth_accounts')).rows[0].n), 1);
    assert.equal(Number((await db.pool.query('SELECT count(*) AS n FROM users')).rows[0].n), 1);
  });
  await t.test('诊断只记录提供方、阶段、错误码和请求编号', () => {
    const entries = logs.map(line => JSON.parse(line));
    assert.equal(entries.length, 8);
    assert.equal(entries[0].phase, 'token_exchange'); assert.equal(entries[6].phase, 'identity');
    assert.ok(entries.every(entry => entry.provider === 'github' && typeof entry.requestId === 'string'));
    assert.doesNotMatch(logs.join(''), /test-code-private|test-client-secret-private|test-access-token-private|private provider data|sensitive upstream URL/);
  });
});
