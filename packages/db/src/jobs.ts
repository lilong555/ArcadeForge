import { json } from './index.js';
import type { Tx } from './index.js';

export interface AttachmentSnapshot { assetId: string; usage: string; originalName: string; kind: 'image' | 'document'; mime: string; bytes: number }
export interface JobInput {
  requested: { clientRequestId: string; gameId?: string; baseVersionId?: string; message: string; assets: Array<{ assetId: string; usage: string }>; retryOfJobId?: string;
    historyFrom?: { messageId: string; mode: 'edit' | 'continue' } };
  message: string;
  assets: AttachmentSnapshot[];
  history: Array<{ role: 'user' | 'assistant'; text: string }>;
  historyFrom?: { messageId: string; mode: 'edit' | 'continue' };
}
export interface JobRow {
  id: string; owner_id: string; game_id: string; version_id: string; base_version_id: string | null;
  status: 'pending' | 'running' | 'succeeded' | 'failed' | 'canceled'; stage: string | null; cancel_requested: boolean;
  input_json: JobInput; deadline_at: Date; started_at: Date | null; finished_at: Date | null;
  model_calls: number; repair_count: number; usage_json: unknown; error_code: string | null; error_summary: string | null; created_at: Date;
}

export async function writeEvent(client: Pick<Tx, 'query'>, jobId: string, kind: string, summary: string,
  stage?: string | null, payload?: Record<string, unknown>, runId?: string) {
  await client.query(`INSERT INTO agent_events(job_id,run_id,kind,stage,summary,payload_json) VALUES ($1,$2,$3,$4,$5,$6::jsonb)`,
    [jobId, runId ?? null, kind, stage ?? null, summary.slice(0, 350), payload ? json(payload) : null]);
}

export async function endUnsuccessfulJob(client: Tx, job: JobRow, status: 'failed' | 'canceled', code: string, summary: string) {
  await client.query(`UPDATE generation_jobs SET status=$2,error_code=$3,error_summary=$4,finished_at=now() WHERE id=$1`, [job.id, status, code, summary]);
  await client.query(`UPDATE game_versions SET status='failed' WHERE id=$1 AND status='building'`, [job.version_id]);
  await client.query(`UPDATE agent_runs SET status=$2,duration_ms=round(extract(epoch from (now()-created_at))*1000)::int
    WHERE job_id=$1 AND status='running'`, [job.id, status]);
  await writeEvent(client, job.id, status === 'failed' ? 'job_failed' : 'job_canceled', summary, job.stage, { code });
}
