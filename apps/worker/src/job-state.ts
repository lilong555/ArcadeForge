import type { AgentRole, CrewAgent, JobStage } from '@arcadeforge/contracts';
import { endUnsuccessfulJob, json, writeEvent } from '@arcadeforge/db';
import type { Database, JobRow } from '@arcadeforge/db';
import { budget, WorkError } from './model.js';
import type { ModelRecord } from './model.js';

export async function recover(db: Database, stale: boolean) {
  await db.tx(async client => {
    const { rows } = await client.query<JobRow>(`SELECT * FROM generation_jobs WHERE (status='pending' AND deadline_at<=now())
      OR ($1 AND status='running') ORDER BY created_at,id LIMIT 100 FOR UPDATE SKIP LOCKED`, [stale]);
    for (const job of rows) {
      if (job.cancel_requested) await endUnsuccessfulJob(client, job, 'canceled', 'user_canceled', '任务已取消');
      else {
        const interrupted = job.status === 'running';
        await endUnsuccessfulJob(client, job, 'failed', interrupted ? 'worker_restarted' : 'job_expired', interrupted ? '执行器重启，请重试任务' : '任务排队超过总期限');
      }
    }
  });
}

export async function claimJob(db: Database) {
  return db.tx(async client => {
    const { rows: [job] } = await client.query<JobRow>(`WITH next AS (SELECT id FROM generation_jobs WHERE status='pending' AND deadline_at>now()
      ORDER BY created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED)
      UPDATE generation_jobs j SET status='running',stage='ingesting',started_at=now() FROM next WHERE j.id=next.id RETURNING j.*`);
    if (job) await writeEvent(client, job.id, 'stage_started', '正在读取对话与附件', 'ingesting');
    return job;
  });
}

export function controlJob(db: Database, job: JobRow, lifetime: AbortSignal) {
  const stop = new AbortController();
  const timeout = setTimeout(() => stop.abort(new WorkError('job_expired', '任务达到 600 秒总期限')), Math.max(0, job.deadline_at.getTime() - Date.now()));
  const signal = AbortSignal.any([stop.signal, lifetime]);
  let checking = false;
  let reported = 0;
  let unknown = 0;
  let step: JobStage = 'ingesting';

  async function check() {
    signal.throwIfAborted();
    const { rows: [state] } = await db.pool.query<{ status: string; cancel_requested: boolean; expired: boolean }>(
      'SELECT status,cancel_requested,deadline_at<=now() AS expired FROM generation_jobs WHERE id=$1', [job.id]);
    if (!state || state.status !== 'running') throw new WorkError('job_inactive', '任务已结束');
    if (state.cancel_requested) throw new WorkError('user_canceled', '任务已取消');
    if (state.expired) throw new WorkError('job_expired', '任务达到 600 秒总期限');
    signal.throwIfAborted();
  }
  const poll = setInterval(() => {
    if (checking || signal.aborted) return;
    checking = true;
    void check().catch(error => stop.abort(error)).finally(() => { checking = false; });
  }, 750);

  async function stage(next: JobStage, summary: string) {
    await check();
    await db.tx(async client => {
      const write = await client.query(`UPDATE generation_jobs SET stage=$2 WHERE id=$1 AND status='running' AND NOT cancel_requested AND deadline_at>now()`, [job.id, next]);
      if (!write.rowCount) throw new WorkError('job_inactive', '任务状态已变更');
      await writeEvent(client, job.id, 'stage_started', summary, next);
    });
    step = next;
  }

  async function allocate() {
    await check();
    if (reported >= budget.reportedTokens) throw new WorkError('token_limit', '已达到累计 Token 预算');
    const { rows: [updated] } = await db.pool.query<{ model_calls: number }>(`UPDATE generation_jobs SET model_calls=model_calls+1
      WHERE id=$1 AND status='running' AND NOT cancel_requested AND deadline_at>now() AND model_calls<$2 RETURNING model_calls`, [job.id, budget.physicalCalls]);
    if (!updated) throw new WorkError('model_call_limit', '模型请求预算耗尽或任务已结束');
    return updated.model_calls;
  }

  async function record(item: ModelRecord) {
    if (item.tokens === null) unknown++;
    else reported += item.tokens;
    await db.pool.query(`UPDATE generation_jobs SET usage_json=$2::jsonb WHERE id=$1 AND status='running'`,
      [job.id, json({ reportedTokens: reported, unknownRequests: unknown })]);
  }

  return { signal, check, stage, allocate, record, get step() { return step; }, close() { clearInterval(poll); clearTimeout(timeout); },
    async startRun(role: AgentRole, model: string, agent?: CrewAgent) {
      await check();
      return db.tx(async client => {
        const { rows: [run] } = await client.query<{ id: string }>(`INSERT INTO agent_runs(job_id,role,status,model,prompt_version,output_json)
          VALUES ($1,$2,'running',$3,'arcadeforge-supervisor-v1',$4::jsonb) RETURNING id`, [job.id, role, model, json({ agent })]);
        await writeEvent(client, job.id, 'agent_started', `${role} 已开始`, step, { role, model, ...(agent ? { agentId: agent.id } : {}) }, run.id);
        return run.id;
      });
    },
  };
}

export type JobControl = ReturnType<typeof controlJob>;
