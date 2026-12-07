import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { limits, manifestSchema, payloadPath, playEventSchema, publishSchema, uuid } from '@arcadeforge/contracts';
import { json } from '@arcadeforge/db';
import { decodeManifest, digest, prefixFor, runtimeHeaders } from '@arcadeforge/runtime';
import { z } from 'zod';
import { requireUser, userFor } from './auth.js';
import { checkOrigin, HttpError, missing, rateLimiter } from './context.js';
import type { Services } from './context.js';

const gamePath = z.object({ id: uuid });
const versionPath = gamePath.extend({ vid: uuid });
const listing = z.object({ limit: z.coerce.number().int().min(1).max(100).default(24), offset: z.coerce.number().int().min(0).max(100000).default(0) });
interface GameRow { id: string; owner_id: string; title: string; description: string; tags: string[]; status: string; author: string; published_version_id: string | null; revision: number; published_at: Date | null }
interface ArtifactRow { artifact_prefix: string; manifest_sha256: string; manifest_json: unknown; released_at: Date | null; revoked_at: Date | null; controls_hint: string | null }

const runtimeBase = (origin: string, gameId: string, versionId: string, token?: string) =>
  `${origin}${token ? `/preview/${token}` : ''}/g/${gameId}/v/${versionId}/`;

function access(services: Services, gameId: string, versionId: string, manifestSha256: string, token?: string) {
  const base = runtimeBase(services.config.runtime, gameId, versionId, token);
  return { versionId, runtimeUrl: `${base}index.html`, manifestUrl: `${base}manifest.json`, manifestSha256 };
}

function card(game: GameRow, services: Services) {
  return { id: game.id, title: game.title, description: game.description, tags: game.tags, author: game.author,
    publishedAt: game.published_at, coverUrl: game.published_version_id ? `${runtimeBase(services.config.runtime, game.id, game.published_version_id)}cover.png` : null,
    playUrl: `/play/${game.id}`, publishedVersionId: game.published_version_id, revision: game.revision, status: game.status,
  };
}

function signature(key: string, body: string) {
  return createHmac('sha256', key).update(`arcadeforge-preview:${body}`).digest('base64url');
}

function checkPreview(untrusted: string, key: string, gameId: string, versionId: string) {
  if (!/^[a-z0-9]{1,12}\.[A-Za-z0-9_-]{43}$/.test(untrusted)) return false;
  const [time, supplied] = untrusted.split('.');
  const expected = signature(key, `${gameId}:${versionId}:${time}`);
  return timingSafeEqual(Buffer.from(expected), Buffer.from(supplied)) && Number.parseInt(time, 36) > Date.now();
}

export function gameRoutes(app: FastifyInstance, services: Services) {
  const { db, config } = services;
  const playLimit = rateLimiter(60, 60_000);
  const eventLimit = rateLimiter(240, 60_000);
  app.get('/api/games', async request => {
    const { limit, offset } = listing.parse(request.query);
    const { rows } = await db.pool.query<GameRow>(`SELECT g.*,u.display_name AS author FROM games g JOIN users u ON u.id=g.owner_id
      JOIN game_versions v ON v.id=g.published_version_id AND v.released_at IS NOT NULL AND v.revoked_at IS NULL AND v.status='ready'
      WHERE g.status='published' ORDER BY g.published_at DESC,g.id LIMIT $1 OFFSET $2`, [limit + 1, offset]);
    return { games: rows.slice(0, limit).map(row => card(row, services)), nextOffset: rows.length > limit ? offset + limit : null };
  });
  app.get('/api/games/:id', async request => {
    const { id } = gamePath.parse(request.params);
    const user = await userFor(request, services);
    const { rows: [game] } = await db.pool.query<GameRow>(`SELECT g.*,u.display_name AS author FROM games g JOIN users u ON u.id=g.owner_id
      LEFT JOIN game_versions v ON v.id=g.published_version_id AND v.status='ready' AND v.revoked_at IS NULL AND v.released_at IS NOT NULL
      WHERE g.id=$1 AND ((g.status='published' AND v.id IS NOT NULL) OR g.owner_id=$2)`, [id, user?.id ?? null]);
    if (!game) throw missing();
    return { ...card(game, services), isOwner: user?.id === game.owner_id };
  });
  app.post('/api/games/:id/play-sessions', async (request, reply) => {
    checkOrigin(request, config);
    playLimit(request.ip);
    const { id } = gamePath.parse(request.params);
    const user = await userFor(request, services);
    const clientToken = randomBytes(32).toString('base64url');
    const { rows: [session] } = await db.pool.query<{ id: string; version_id: string; manifest_sha256: string; manifest_json: unknown }>(`
      WITH opened AS (INSERT INTO play_sessions(game_id,version_id,user_id,client_token_hash,expires_at)
      SELECT g.id,v.id,$2,$3,now()+interval '24 hours' FROM games g JOIN game_versions v ON v.id=g.published_version_id
      WHERE g.id=$1 AND g.status='published' AND v.status='ready' AND v.released_at IS NOT NULL AND v.revoked_at IS NULL RETURNING id,version_id)
      SELECT opened.*,v.manifest_sha256,v.manifest_json FROM opened JOIN game_versions v ON v.id=opened.version_id`, [id, user?.id ?? null, digest(clientToken)]);
    if (!session) throw missing();
    const manifest = manifestSchema.parse(session.manifest_json);
    return reply.header('Cache-Control', 'no-store').send({ ...access(services, id, session.version_id, session.manifest_sha256),
      playSessionId: session.id, clientToken, controlsHint: manifest.controls.map(control => control.hint).join(' · '),
    });
  });
  app.post('/api/play-sessions/:id/events', async request => {
    checkOrigin(request, config);
    const { id } = gamePath.parse(request.params);
    const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.authorization ?? '')?.[1];
    if (!token) throw new HttpError(401, 'invalid_play_token', '游戏会话凭证无效');
    const events = Array.isArray(request.body) ? z.array(playEventSchema).min(1).max(20).parse(request.body) : [playEventSchema.parse(request.body)];
    eventLimit(`${request.ip}:${id}`, events.length);
    return db.tx(async client => {
      const { rowCount } = await client.query('SELECT 1 FROM play_sessions WHERE id=$1 AND client_token_hash=$2 AND expires_at>now() FOR UPDATE', [id, digest(token)]);
      if (!rowCount) throw new HttpError(401, 'invalid_play_token', '游戏会话已失效');
      const received: number[] = [];
      for (const event of events) {
        const written = await client.query(`INSERT INTO play_events(play_session_id,seq,event_type,elapsed_ms,payload_json)
          VALUES ($1,$2,$3,$4,$5::jsonb) ON CONFLICT(play_session_id,seq) DO NOTHING`,
        [id, event.seq, event.eventType, event.elapsedMs === undefined ? null : Math.round(event.elapsedMs), json(event.payload)]);
        if (written.rowCount && event.eventType === 'ready') await client.query('UPDATE play_sessions SET first_ready_at=now() WHERE id=$1 AND first_ready_at IS NULL', [id]);
        received.push(event.seq);
      }
      return { received };
    });
  });
  app.post('/api/games/:id/versions/:vid/preview-token', async (request, reply) => {
    checkOrigin(request, config);
    const user = await requireUser(request, services);
    const { id, vid } = versionPath.parse(request.params);
    const { rows: [version] } = await db.pool.query<ArtifactRow>(`SELECT v.manifest_sha256 FROM game_versions v JOIN games g ON g.id=v.game_id
      WHERE g.id=$1 AND v.id=$2 AND g.owner_id=$3 AND v.status='ready' AND v.revoked_at IS NULL`, [id, vid, user.id]);
    if (!version) throw missing();
    const expiresAt = Date.now() + config.previewTtl * 1000;
    const time = expiresAt.toString(36);
    const token = `${time}.${signature(config.previewKey, `${id}:${vid}:${time}`)}`;
    return reply.header('Cache-Control', 'no-store').send({ ...access(services, id, vid, version.manifest_sha256, token), expiresAt: new Date(expiresAt).toISOString() });
  });
  app.post('/api/games/:id/publish', async request => {
    checkOrigin(request, config);
    const user = await requireUser(request, services);
    if (!config.appIsLocal && !config.allowedCreators.has(user.email)) throw new HttpError(403, 'create_restricted', '该账户未获发布许可');
    const { id } = gamePath.parse(request.params);
    const input = publishSchema.parse(request.body);
    return db.tx(async client => {
      const { rows: [game] } = await client.query<GameRow>('SELECT * FROM games WHERE id=$1 AND owner_id=$2 FOR UPDATE', [id, user.id]);
      if (!game) throw missing();
      const version = await client.query(`SELECT 1 FROM game_versions WHERE game_id=$1 AND id=$2 AND status='ready' AND revoked_at IS NULL FOR UPDATE`, [id, input.versionId]);
      if (!version.rowCount) throw new HttpError(409, 'version_unavailable', '该版本暂不可发布');
      const current = game.status === 'published' && game.published_version_id === input.versionId && game.title === input.title
        && game.description === input.description && JSON.stringify(game.tags) === JSON.stringify(input.tags);
      if (current) return { gameId: id, publishedVersionId: input.versionId, revision: game.revision, publishedAt: game.published_at, playUrl: `/play/${id}` };
      if (game.revision !== input.expectedRevision) throw new HttpError(409, 'revision_changed', '公开版本已变更，请刷新后重试');
      await client.query('UPDATE game_versions SET released_at=COALESCE(released_at,now()) WHERE id=$1', [input.versionId]);
      const { rows: [updated] } = await client.query<GameRow>(`UPDATE games SET title=$2,description=$3,tags=$4::jsonb,status='published',
        published_version_id=$5,revision=revision+1,published_at=now() WHERE id=$1 RETURNING *`, [id, input.title, input.description, json(input.tags), input.versionId]);
      return { gameId: id, publishedVersionId: input.versionId, revision: updated.revision, publishedAt: updated.published_at, playUrl: `/play/${id}` };
    });
  });
}

export function runtimeRoutes(app: FastifyInstance, services: Services) {
  const { db, config, objects } = services;
  const paths = ['/g/:gameId/v/:versionId/*', '/preview/:token/g/:gameId/v/:versionId/*'];
  for (const route of paths) {
    app.route({ method: ['GET', 'HEAD'], url: route, handler: async (request, reply) => {
      const params = request.params as { gameId: string; versionId: string; token?: string; '*': string };
      const gameId = uuid.safeParse(params.gameId);
      const versionId = uuid.safeParse(params.versionId);
      const path = params['*'];
      const token = params.token;
      if (!gameId.success || !versionId.success || path.length > 120 || (path !== 'manifest.json' && !payloadPath.test(path))) throw missing();
      if (token && !checkPreview(token, config.previewKey, gameId.data, versionId.data)) throw missing();
      const base = runtimeBase(config.runtime, gameId.data, versionId.data, token);
      const absolutePath = new URL(base).pathname + path;
      if (absolutePath !== request.raw.url) throw missing();
      const { rows: [version] } = await db.pool.query<ArtifactRow>(`SELECT v.* FROM game_versions v JOIN games g ON g.id=v.game_id
        WHERE v.game_id=$1 AND v.id=$2 AND v.status='ready' AND v.revoked_at IS NULL
        AND ($3 OR (v.released_at IS NOT NULL AND g.status='published'))`, [gameId.data, versionId.data, Boolean(token)]);
      if (!version) throw missing();
      const manifest = manifestSchema.parse(version.manifest_json);
      if (manifest.gameId !== gameId.data || manifest.versionId !== versionId.data || prefixFor(manifest) !== version.artifact_prefix) throw new Error('产物版本不一致');
      const info = manifest.files.find(item => item.path === path);
      if (path !== 'manifest.json' && !info) throw missing();
      const mime = info?.mime ?? 'application/json';
      const bytes = await objects.get(`${version.artifact_prefix}${path}`, info?.bytes ?? limits.manifestBytes);
      if (!info) decodeManifest(bytes, version.manifest_sha256, gameId.data, versionId.data);
      else if (digest(bytes) !== info.sha256) throw new Error('产物文件摘要不一致');
      const cache = token ? 'no-store' : path === 'index.html' || path === 'manifest.json' ? 'no-cache' : 'public, max-age=31536000, immutable';
      return reply.headers(runtimeHeaders(base, config.primary, mime, cache)).header('Content-Length', bytes.length).send(request.method === 'HEAD' ? null : bytes);
    } });
  }
}
