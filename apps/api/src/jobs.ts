import { isDeepStrictEqual } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import type { ServerResponse } from 'node:http';
import type { FastifyInstance } from 'fastify';
import { jobRequestSchema, limits, uuid } from '@arcadeforge/contracts';
import type { CreateJobResponse, SSEEvent } from '@arcadeforge/contracts';
import { endUnsuccessfulJob, json, writeEvent } from '@arcadeforge/db';
import type { AttachmentSnapshot, JobInput, JobRow, Tx } from '@arcadeforge/db';
import { z } from 'zod';
import { requireUser } from './auth.js';
import { checkOrigin, HttpError, missing } from './context.js';
import type { Services } from './context.js';

const path = z.object({ id: uuid });
const cursor = z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const active = (status: string) => ['pending', 'running'].includes(status);
const jobResponse = (job: JobRow): CreateJobResponse => ({ jobId: job.id, gameId: job.game_id, versionId: job.version_id, status: job.status });
const presentJob = (job: JobRow) => ({ ...jobResponse(job), baseVersionId: job.base_version_id, stage: job.stage,
  cancelRequested: job.cancel_requested, deadlineAt: job.deadline_at, createdAt: job.created_at, finishedAt: job.finished_at,
  modelCalls: job.model_calls, repairCount: job.repair_count, errorCode: job.error_code, errorSummary: job.error_summary, usage: job.usage_json,
});

async function ownedJob(client: Pick<Tx, 'query'>, jobId: string, ownerId: string, lock = false) {
  const { rows: [job] } = await client.query<JobRow>(`SELECT * FROM generation_jobs WHERE id=$1 AND owner_id=$2${lock ? ' FOR UPDATE' : ''}`, [jobId, ownerId]);
  if (!job) throw missing();
  return job;
}

async function ownedGame(client: Pick<Tx, 'query'>, gameId: string, ownerId: string) {
  const { rowCount } = await client.query('SELECT 1 FROM games WHERE id=$1 AND owner_id=$2', [gameId, ownerId]);
  if (!rowCount) throw missing();
}

async function readEvents(client: Pick<Tx, 'query'>, id: string, after: number) {
  const { rows } = await client.query<SSEEvent>(`SELECT seq,job_id AS "jobId",run_id AS "runId",kind,stage,summary,payload_json AS payload,created_at AS "createdAt"
    FROM agent_events WHERE job_id=$1 AND seq>$2 ORDER BY seq LIMIT 100`, [id, after]);
  return rows.map(event => ({ ...event, seq: Number(event.seq), runId: event.runId ?? undefined, stage: event.stage ?? undefined, payload: event.payload ?? undefined }));
}

function streamWrite(stream: ServerResponse, message: string, signal: AbortSignal) {
  if (signal.aborted || stream.destroyed) return Promise.resolve();
  if (stream.write(message)) return Promise.resolve();
  return new Promise<void>(resolve => {
    function release() {
      stream.off('drain', release);
      signal.removeEventListener('abort', release);
      resolve();
    }
    stream.once('drain', release);
    signal.addEventListener('abort', release, { once: true });
  });
}

export function jobRoutes(app: FastifyInstance, services: Services) {
  const { db, config, objects } = services;
  app.post('/api/jobs', async (request, reply) => {
    checkOrigin(request, config);
    const user = await requireUser(request, services);
    if (!config.appIsLocal && !config.allowedCreators.has(user.email)) throw new HttpError(403, 'create_restricted', '该账户未获创作许可');
    const submitted = jobRequestSchema.parse(request.body);
    const result = await db.tx(async client => {
      await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [user.id]);
      const { rows: [existing] } = await client.query<JobRow>('SELECT * FROM generation_jobs WHERE owner_id=$1 AND client_request_id=$2', [user.id, submitted.clientRequestId]);
      if (existing) {
        if (!isDeepStrictEqual(JSON.parse(json(submitted)), existing.input_json.requested)) throw new HttpError(409, 'idempotency_conflict', '该请求编号已对应另一条消息');
        return jobResponse(existing);
      }
      if (!config.modelConfigured) throw new HttpError(503, 'model_unconfigured', '请在服务端配置授权模型后再开始创作');
      const running = await client.query(`SELECT 1 FROM generation_jobs WHERE owner_id=$1 AND status IN ('pending','running')`, [user.id]);
      if (running.rowCount) throw new HttpError(429, 'job_active', '当前账户已有创作任务', true);
      let gameId = submitted.gameId;
      let baseVersionId = submitted.baseVersionId;
      let message = submitted.message;
      let assets = submitted.assets;
      if (submitted.retryOfJobId) {
        const previous = await ownedJob(client, submitted.retryOfJobId, user.id);
        if (!['failed', 'canceled'].includes(previous.status) || (gameId && gameId !== previous.game_id)) throw new HttpError(409, 'retry_conflict', '该任务当前不可重试');
        gameId = previous.game_id;
        baseVersionId ??= previous.base_version_id ?? undefined;
        message ||= previous.input_json.message;
        if (!assets.length) assets = previous.input_json.assets.map(({ assetId, usage }) => ({ assetId, usage }));
      }
      if (gameId) {
        const { rowCount } = await client.query(`SELECT 1 FROM games WHERE id=$1 AND owner_id=$2 AND status<>'archived' FOR UPDATE`, [gameId, user.id]);
        if (!rowCount) throw missing();
      } else {
        const { rows: [game] } = await client.query<{ id: string }>('INSERT INTO games(owner_id,title) VALUES ($1,$2) RETURNING id', [user.id, '未发布的游戏']);
        gameId = game.id;
      }
      if (baseVersionId) {
        const { rowCount } = await client.query(`SELECT 1 FROM game_versions WHERE game_id=$1 AND id=$2 AND status='ready' AND revoked_at IS NULL`, [gameId, baseVersionId]);
        if (!rowCount) throw missing();
      }
      const { rows } = await client.query<{ id: string; original_name: string; kind: 'image' | 'document'; mime: string; bytes: number }>(
        `SELECT id,original_name,kind,mime,bytes FROM assets WHERE id=ANY($1::uuid[]) AND owner_id=$2 AND status='ready'`, [assets.map(asset => asset.assetId), user.id]);
      const snapshot: AttachmentSnapshot[] = assets.map(({ assetId, usage }) => {
        const asset = rows.find(item => item.id === assetId);
        if (!asset) throw missing();
        return { assetId, usage, originalName: asset.original_name, kind: asset.kind, mime: asset.mime, bytes: asset.bytes };
      });
      const images = snapshot.filter(asset => asset.kind === 'image');
      const documents = snapshot.filter(asset => asset.kind === 'document');
      if (images.length > limits.imageCount || images.reduce((total, asset) => total + asset.bytes, 0) > limits.imageTotalBytes
        || documents.length > limits.documentCount || documents.reduce((total, asset) => total + asset.bytes, 0) > limits.documentTotalBytes) {
        throw new HttpError(413, 'attachments_too_large', '附件数量或总字节数超过每次创作限制');
      }
      const { rows: history } = await client.query<JobInput['history'][number]>(`SELECT role,left(text,2500) AS text FROM chat_messages
        WHERE game_id=$1 ORDER BY created_at DESC,id DESC LIMIT 12`, [gameId]);
      const input: JobInput = { requested: submitted, message, assets: snapshot, history: history.reverse() };
      const { rows: [version] } = await client.query<{ id: string }>(`INSERT INTO game_versions(game_id,version_no,base_version_id,provenance_kind)
        SELECT $1,COALESCE(max(version_no),0)+1,$2,'live' FROM game_versions WHERE game_id=$1::uuid RETURNING id`, [gameId, baseVersionId ?? null]);
      const { rows: [job] } = await client.query<JobRow>(`INSERT INTO generation_jobs(owner_id,game_id,version_id,base_version_id,client_request_id,retry_of_job_id,input_json,deadline_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,now()+interval '600 seconds') RETURNING *`,
      [user.id, gameId, version.id, baseVersionId ?? null, submitted.clientRequestId, submitted.retryOfJobId ?? null, json(input)]);
      await client.query(`INSERT INTO chat_messages(game_id,role,text,attachments_json,job_id,version_id) VALUES ($1,'user',$2,$3::jsonb,$4,$5)`,
        [gameId, message, json(snapshot), job.id, version.id]);
      await writeEvent(client, job.id, 'job_accepted', '任务已进入队列');
      return jobResponse(job);
    });
    return reply.code(202).send(result);
  });

  app.get('/api/jobs', async request => {
    const user = await requireUser(request, services);
    const { gameId, offset } = z.object({ gameId: uuid.optional(), offset: cursor.default(0) }).parse(request.query);
    const { rows } = await db.pool.query<JobRow>(`SELECT * FROM generation_jobs WHERE owner_id=$1 AND ($2::uuid IS NULL OR game_id=$2)
      ORDER BY created_at DESC,id DESC LIMIT 51 OFFSET $3`, [user.id, gameId ?? null, offset]);
    return { jobs: rows.slice(0, 50).map(presentJob), nextOffset: rows.length > 50 ? offset + 50 : null };
  });
  app.get('/api/jobs/:id', async request => presentJob(await ownedJob(db.pool, path.parse(request.params).id, (await requireUser(request, services)).id)));
  app.post('/api/jobs/:id/cancel', async request => {
    checkOrigin(request, config);
    const user = await requireUser(request, services);
    const { id } = path.parse(request.params);
    return db.tx(async client => {
      const job = await ownedJob(client, id, user.id, true);
      if (job.status === 'pending') {
        await endUnsuccessfulJob(client, job, 'canceled', 'user_canceled', '任务已取消');
        job.status = 'canceled';
      } else if (job.status === 'running' && !job.cancel_requested) {
        await client.query('UPDATE generation_jobs SET cancel_requested=true WHERE id=$1', [id]);
        job.cancel_requested = true;
      }
      return { ...jobResponse(job), cancelRequested: job.cancel_requested };
    });
  });

  app.get('/api/jobs/:id/events', async request => {
    const user = await requireUser(request, services);
    const { id } = path.parse(request.params);
    const { afterSeq } = z.object({ afterSeq: cursor.default(0) }).parse(request.query);
    await ownedJob(db.pool, id, user.id);
    const events = await readEvents(db.pool, id, afterSeq);
    return { events, nextAfterSeq: events.at(-1)?.seq ?? afterSeq };
  });
  app.get('/api/jobs/:id/stream', async (request, reply) => {
    const user = await requireUser(request, services);
    const { id } = path.parse(request.params);
    const { afterSeq } = z.object({ afterSeq: cursor.default(0) }).parse(request.query);
    const last = cursor.safeParse(request.headers['last-event-id']);
    let seen = Math.max(afterSeq, last.success ? last.data : 0);
    await ownedJob(db.pool, id, user.id);
    reply.hijack();
    const stream = reply.raw;
    const connection = new AbortController();
    const timeout = setTimeout(() => connection.abort(), 29_000);
    stream.once('close', () => connection.abort());
    stream.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    let lastHeartbeat = 0;
    try {
      while (!connection.signal.aborted) {
        const job = await ownedJob(db.pool, id, user.id);
        const events = await readEvents(db.pool, id, seen);
        for (const event of events) {
          await streamWrite(stream, `id: ${event.seq}\nevent: agent_event\ndata: ${JSON.stringify(event)}\n\n`, connection.signal);
          seen = event.seq;
        }
        if (events.length === 100) continue;
        if (!active(job.status)) break;
        if (Date.now() - lastHeartbeat > 10_000) {
          await streamWrite(stream, ': heartbeat\n\n', connection.signal);
          lastHeartbeat = Date.now();
        }
        await delay(500, undefined, { signal: connection.signal });
      }
    } catch (error) {
      if (!connection.signal.aborted) request.log.warn({ jobId: id, code: (error as { code?: string }).code }, 'job stream interrupted');
    } finally {
      clearTimeout(timeout);
      stream.end();
    }
  });
  app.get('/api/jobs/:id/evidence/:evidenceId', async (request, reply) => {
    const user = await requireUser(request, services);
    const { id, evidenceId } = path.extend({ evidenceId: z.string().regex(/^round-[0-2]-(?:first|after)\.png$/) }).parse(request.params);
    await ownedJob(db.pool, id, user.id);
    try {
      const bytes = await objects.get(`evidence/${id}/${evidenceId}`, 8 * 1024 * 1024);
      return reply.type('image/png').header('Cache-Control', 'private, no-store').header('X-Content-Type-Options', 'nosniff').send(bytes);
    } catch (error) {
      if ((error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404) throw missing();
      throw error;
    }
  });

  app.get('/api/games/:id/chat', async request => {
    const user = await requireUser(request, services);
    const { id } = path.parse(request.params);
    const { offset } = z.object({ offset: cursor.default(0) }).parse(request.query);
    await ownedGame(db.pool, id, user.id);
    const { rows } = await db.pool.query(`SELECT id,role,text,attachments_json AS attachments,job_id AS "jobId",version_id AS "versionId",created_at AS "createdAt"
      FROM chat_messages WHERE game_id=$1 ORDER BY created_at,id LIMIT 101 OFFSET $2`, [id, offset]);
    return { messages: rows.slice(0, 100), nextOffset: rows.length > 100 ? offset + 100 : null };
  });
  app.get('/api/games/:id/versions', async request => {
    const user = await requireUser(request, services);
    const { id } = path.parse(request.params);
    const { offset } = z.object({ offset: cursor.default(0) }).parse(request.query);
    await ownedGame(db.pool, id, user.id);
    const { rows } = await db.pool.query(`SELECT id,version_no AS "versionNo",status,base_version_id AS "baseVersionId", game_spec AS "gameSpec",
      provenance_kind AS "provenanceKind",released_at AS "releasedAt",created_at AS "createdAt" FROM game_versions WHERE game_id=$1
      ORDER BY version_no DESC LIMIT 101 OFFSET $2`, [id, offset]);
    return { versions: rows.slice(0, 100), nextOffset: rows.length > 100 ? offset + 100 : null };
  });
}
