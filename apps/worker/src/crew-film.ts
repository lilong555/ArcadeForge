import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { filmDraftSchema, filmTail, expandFilmDraft } from '@arcadeforge/contracts';
import type { FilmClip, SSEEvent } from '@arcadeforge/contracts';
import type { Database } from '@arcadeforge/db';
import { json } from '@arcadeforge/db';
import type { Model, ModelRecord } from './model.js';
import { WorkError } from './model.js';
import { filmEvents } from './film-events.js';

import { filmInstructions, filmDesignRevision } from './film-direction.js';
import { inspectFilm } from './film-review.js';
import type { FilmReview, FilmReviewer } from './film-review.js';
export { filmInstructions } from './film-direction.js';

export const filmBudget = { calls: 32, tokens: 180000, failures: 3 };

interface FilmJob { job_id: string; last_source_seq: string; failures: number; status: string; source_status: string; message: string }


export async function produceFilm(db: Database, model: Model, job: FilmJob, signal: AbortSignal, review: FilmReviewer = inspectFilm) {
  const { rows: events } = await db.pool.query<SSEEvent>(`SELECT seq,kind,stage,summary,payload_json AS payload FROM agent_events
    WHERE job_id=$1 AND seq>$2 ORDER BY seq LIMIT 200`, [job.job_id, job.last_source_seq]);
  if (!events.length) {
    await db.pool.query(`UPDATE crew_film_jobs SET status=$2,next_attempt_at=now()+interval '0.5 seconds',updated_at=now()
      WHERE job_id=$1`, [job.job_id, ['pending', 'running'].includes(job.source_status) ? 'pending' : 'ready']);
    return;
  }
  const { rows: stored } = await db.pool.query<{ clip_json: FilmClip; start_seconds: number }>(
    'SELECT clip_json,start_seconds FROM crew_film_clips WHERE job_id=$1 ORDER BY id', [job.job_id]);
  const clips = stored.map(row => row.clip_json), tail = filmTail(clips);
  const { rows: roster } = await db.pool.query<{ payload: Record<string, unknown> }>(
    `SELECT payload_json AS payload FROM agent_events WHERE job_id=$1 AND seq<=$2
      AND kind IN ('crew_spawned','agent_started','crew_handoff') ORDER BY seq`, [job.job_id, events.at(-1)!.seq]);
  const members = new Set(['creator', 'coordinator']);
  const names: Record<string, string> = { creator: '你', coordinator: '主创', verifier: '试玩测试', architect: '玩法设计', builder: '游戏制作', repairer: '调优', visual_critic: '画面检查' };
  for (const row of roster) if (typeof row.payload?.id === 'string' && typeof row.payload?.name === 'string') names[row.payload.id] = row.payload.name;
  if (events.some(event => ['static_check', 'browser_check'].includes(event.stage ?? ''))) members.add('verifier');
  for (const row of roster) for (const key of ['id', 'agentId', 'role', 'from', 'to']) {
    const value = row.payload?.[key];
    if (typeof value === 'string' && /^(architect|builder|repairer|visual_critic|verifier|agent-[1-8])$/.test(value)) members.add(value);
  }
  const { rows: [game] } = await db.pool.query(`SELECT g.title, j.input_json->'history' AS history,
    COALESCE(v.game_spec,b.game_spec) AS spec FROM generation_jobs j JOIN games g ON g.id=j.game_id
    LEFT JOIN game_versions v ON v.id=j.version_id LEFT JOIN game_versions b ON b.id=j.base_version_id WHERE j.id=$1`, [job.job_id]);
  const spec = game?.spec;
  const gameContext = { title: game?.title, history: (game?.history ?? []).slice(-4).map((item: { role: string; text: string }) =>
    ({ role: item.role, text: item.text.slice(0, 700) })), spec: spec ? { title: spec.title, summary: spec.summary,
      artDirection: spec.artDirection?.slice(0, 900), palette: spec.palette, gameplayLoop: spec.gameplayLoop?.slice(0, 500) } : null };
  const visible = (id: string): boolean => {
    const element = tail.elements.get(id);
    return (tail.poses.get(id)?.opacity ?? 0) > 0 && (!element?.parent || visible(element.parent));
  };
  const context = { game: gameContext, design: clips[0]?.design ?? null, recommendedDurationSeconds: clips.length ? 6 : 4, brief: job.message.slice(0, 700), events: filmEvents(events),
    previousTitle: clips.at(-1)?.title ?? null, camera: tail.poses.get('camera'),
    // Invisible old objects stay in the renderer; only live objects occupy the model context.
    existing: [...tail.elements.values()].filter(element => visible(element.id))
      .map(element => ({ id: element.id, kind: element.kind, parent: element.parent, member: element.member,
        ...(element.text ? { text: element.text, fontSize: element.fontSize } : {}), fill: element.fill, stroke: element.stroke, width: element.width, height: element.height, pose: tail.poses.get(element.id) })),
    reservedIds: [...tail.elements.keys()], members: [...members].map(id => ({ id, name: names[id] ?? id })), continuation: clips.length > 0 };
  const records: ModelRecord[] = [], reviews: FilmReview[] = [];
  try {
    let clip: FilmClip | undefined, feedback: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      const output = await model.call({ instructions: filmInstructions,
        input: [{ role: 'user', content: json(context) }, ...(feedback ? [{ role: 'user', content: json(feedback) }] : [])],
        tools: [{ type: 'function', name: 'append_film', description: '追加一段继承上一末态的连续动画，包含自由场景绘制与时间轴运动。',
          parameters: z.toJSONSchema(filmDraftSchema) as Record<string, unknown>, strict: true }], signal,
        before: async () => {
          signal.throwIfAborted();
          const { rows: [allocated] } = await db.pool.query<{ model_calls: number }>(`UPDATE crew_film_jobs SET model_calls=model_calls+1,model=$2
            WHERE job_id=$1 AND model_calls<$3 AND reported_tokens<$4 AND deadline_at>now() RETURNING model_calls`,
          [job.job_id, model.model, filmBudget.calls, filmBudget.tokens]);
          if (!allocated) throw new WorkError('film_budget_exhausted', '影片生成预算已用尽');
          return allocated.model_calls;
        },
        record: async record => {
          records.push(record);
          await db.pool.query('UPDATE crew_film_jobs SET reported_tokens=reported_tokens+$2,updated_at=now() WHERE job_id=$1', [job.job_id, record.tokens ?? 0]);
        },
      });
      const call = output.find(item => item.type === 'function_call' && item.name === 'append_film');
      const draft = JSON.parse(String(call?.arguments ?? 'null'));
      try {
        clip = expandFilmDraft(draft, clips, events.map(event => Number(event.seq)), members);
      } catch (error) {
        feedback = { draft, review: [{ code: 'structure_invalid', detail: (error as Error).message.slice(0, 600) }],
          instruction: '修正本次片段的格式，每个 target/property 使用唯一轨道，将同一动作的所有关键帧按时间合并。' };
        if (attempt === 1) throw error;
        continue;
      }
      const result = await review([...clips, clip], signal);
      reviews.push(result);
      if (result.passed) break;
      feedback = { draft, review: result.issues, instruction: '修正本次片段并完整返回 append_film，已发布片段和末态保持继承。' };
      clip = undefined;
    }
    if (!clip) throw new WorkError('film_visual_invalid', '影片画面未通过可读性审查');
    const accepted = clip;
    signal.throwIfAborted();
    const start = stored.length ? stored.at(-1)!.start_seconds + clips.at(-1)!.duration : 0;
    await db.tx(async client => {
      await client.query(`INSERT INTO crew_film_clips(job_id,source_seq,start_seconds,clip_json,model_request_json) VALUES ($1,$2,$3,$4,$5)`,
        [job.job_id, events.at(-1)!.seq, start, json(accepted), json({ model: model.model, format: 'compact-v3', designGuide: filmDesignRevision, sourceEvents: events.length, contextEvents: context.events.length, records, reviews })]);
      await client.query(`UPDATE crew_film_jobs SET status='pending',last_source_seq=$2,failures=0,error_code=NULL,
        next_attempt_at=now(),updated_at=now() WHERE job_id=$1`, [job.job_id, events.at(-1)!.seq]);
    });
  } catch (error) {
    if (signal.aborted) throw error;
    const failure = error as { code?: string; message?: string };
    const code = failure.code ?? 'film_output_invalid';
    await db.pool.query(`UPDATE crew_film_jobs SET failures=failures+1,status=CASE WHEN failures+1>=$3 OR $2='film_budget_exhausted'
      THEN 'failed' ELSE 'pending' END,error_code=$2,next_attempt_at=now()+interval '3 seconds',updated_at=now() WHERE job_id=$1`,
    [job.job_id, code, filmBudget.failures]);
    // Validation messages are schema diagnostics; generated response bodies are never logged.
    console.warn(JSON.stringify({ film: job.job_id, code, reviews, validation: code === 'film_output_invalid' ? failure.message?.slice(0, 350) : undefined }));
  }
}

export async function runFilmWorker(db: Database, model: Model, signal: AbortSignal) {
  await db.pool.query("UPDATE crew_film_jobs SET status='pending' WHERE status='running'");
  while (!signal.aborted) {
    let claimed: string | undefined;
    try {
      await db.pool.query(`UPDATE crew_film_jobs SET status='failed',error_code='film_deadline_exceeded',updated_at=now()
        WHERE status IN ('pending','running') AND deadline_at<=now()`);
      const { rows: [job] } = await db.pool.query<FilmJob>(`UPDATE crew_film_jobs f SET status='running',updated_at=now()
        FROM (SELECT f.job_id,g.status AS source_status,g.input_json->>'message' AS message FROM crew_film_jobs f
          JOIN generation_jobs g ON g.id=f.job_id WHERE f.status='pending' AND f.next_attempt_at<=now()
          ORDER BY f.updated_at LIMIT 1) candidate WHERE f.job_id=candidate.job_id
        RETURNING f.*,candidate.source_status,candidate.message`);
      if (job) { claimed = job.job_id; await produceFilm(db, model, job, signal); }
      else await delay(200, undefined, { signal }).catch(() => undefined);
    } catch (error) {
      if (signal.aborted) return;
      console.warn(JSON.stringify({ filmWorker: 'recovering', code: (error as { code?: string }).code }));
      if (claimed) await db.pool.query("UPDATE crew_film_jobs SET status='pending' WHERE job_id=$1 AND status='running'", [claimed]).catch(() => undefined);
      await delay(2000, undefined, { signal }).catch(() => undefined);
    }
  }
}
