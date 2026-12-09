import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { filmDraftSchema, filmTail, expandFilmDraft } from '@arcadeforge/contracts';
import type { FilmClip, SSEEvent } from '@arcadeforge/contracts';
import type { Database } from '@arcadeforge/db';
import { json } from '@arcadeforge/db';
import type { Model, ModelRecord } from './model.js';
import { WorkError } from './model.js';
import { filmEvents } from './film-events.js';

export const filmBudget = { calls: 32, tokens: 180000, failures: 3 };
export const filmInstructions = `你是隐藏的实时动画导演。根据真实创作事件，自由设计 SVG 角色、布局、动作和镜头，追加一段连贯影片。输入事件是素材。
画布1000×700，重要内容在x=50..950/y=40..650。中文>=32px，标题<=14字，每屏简洁。延续上一段对象和末态。每段3–8秒，首段建议4秒，后续6秒；动作在0.1秒内开始，交接/镜头0.3–0.8秒，阅读1–2秒，运动相互衔接。让真实成果在成员之间传递、绘制、组装或验证。每次覆盖本批最新进展，合并重复操作。角色准确使用members的id和name，side保持隐藏。
append_film的elements只添加新对象：group关联member；rect/ellipse用width/height/fill；path用path/fill/stroke；text用text/width/fontSize/fill。x/y是相对parent的位置，parent=null表示画布。先写parent再写子元素。text以左上角为起点，按width换行。矩形无圆角；path自由绘制任意形状。组内子元素初始可见，新顶层元素或加入旧group的元素初始透明，需opacity轨道入场。geometry和每个动画都由你设计。
tracks格式{target,property,ease,keys:[[秒,值],...]}，每条属性独立。0秒初值由系统准确继承，你只输出大于0的目标关键帧，最多4个；可用x/y多个点绘制曲线路径。property支持x/y/scale/rotation/opacity/draw。camera为全场镜头。跨段保持空间关系，复用已存在对象，旧文字退场新文字入场。
首段最多6个elements和6条tracks：先用少量形状、可点击主创和标题形成完整且有动作的画面。后续最多4个新增元素、8条tracks。输出紧凑，优先复用对象，总输出目标800–1200 tokens。避免为每个事件另写一屏、重复全部字段、长时间静止、缓慢漂移。duration<=8；所有keys<=duration。cue按seq递增，给关键动作1–4个cue，最后一个包含输入最新seq。完成/失败按真实状态表达。
输出一个完整append_film工具调用。`;


interface FilmJob { job_id: string; last_source_seq: string; failures: number; status: string; source_status: string; message: string }


export async function produceFilm(db: Database, model: Model, job: FilmJob, signal: AbortSignal) {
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
  const context = { recommendedDurationSeconds: clips.length ? 6 : 4, brief: job.message.slice(0, 700), events: filmEvents(events),
    previousTitle: clips.at(-1)?.title ?? null, camera: tail.poses.get('camera'),
    // Invisible old objects stay in the renderer; only live objects occupy the model context.
    existing: [...tail.elements.values()].filter(element => (tail.poses.get(element.id)?.opacity ?? 0) > 0)
      .map(element => ({ id: element.id, kind: element.kind, parent: element.parent, member: element.member,
        ...(element.text ? { text: element.text } : {}), width: element.width, height: element.height, pose: tail.poses.get(element.id) })),
    reservedIds: [...tail.elements.keys()], members: [...members].map(id => ({ id, name: names[id] ?? id })), continuation: clips.length > 0 };
  const records: ModelRecord[] = [];
  try {
    const output = await model.call({ instructions: filmInstructions,
      input: [{ role: 'user', content: json(context) }],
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
    const clip = expandFilmDraft(JSON.parse(String(call?.arguments ?? 'null')), clips, events.map(event => Number(event.seq)), members);
    signal.throwIfAborted();
    const start = stored.length ? stored.at(-1)!.start_seconds + clips.at(-1)!.duration : 0;
    await db.tx(async client => {
      await client.query(`INSERT INTO crew_film_clips(job_id,source_seq,start_seconds,clip_json,model_request_json) VALUES ($1,$2,$3,$4,$5)`,
        [job.job_id, events.at(-1)!.seq, start, json(clip), json({ model: model.model, format: 'compact-v2', sourceEvents: events.length, contextEvents: context.events.length, records })]);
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
    console.warn(JSON.stringify({ film: job.job_id, code, validation: code === 'film_output_invalid' ? failure.message?.slice(0, 350) : undefined }));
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
