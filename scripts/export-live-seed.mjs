import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gameSpecSchema, limits, uuid } from '@arcadeforge/contracts';
import { createDatabase } from '@arcadeforge/db';
import { decodeManifest, digest, prefixFor } from '@arcadeforge/runtime';
import { objectStoreFromEnv, requireEnv } from '@arcadeforge/storage';

const jobId = uuid.parse(process.argv[2] ?? process.env.ARCADEFORGE_EXPORT_JOB);
const db = createDatabase(requireEnv('DATABASE_URL'));
const storage = objectStoreFromEnv();
const output = fileURLToPath(new URL('../examples/imported-live/', import.meta.url));
try {
  const { rows: [source] } = await db.pool.query(`SELECT j.id AS job_id,j.status,j.finished_at,g.id AS game_id,g.title,g.description,g.tags,v.id AS version_id,
    v.version_no,v.artifact_prefix,v.manifest_sha256,v.game_spec,v.verification_summary,v.provenance_json
    FROM generation_jobs j JOIN games g ON g.id=j.game_id JOIN game_versions v ON v.id=j.version_id
    WHERE j.id=$1 AND j.status='succeeded' AND v.status='ready' AND v.provenance_kind='live' AND g.published_version_id=v.id AND v.revoked_at IS NULL`, [jobId]);
  if (!source || source.provenance_json.faultInjection) throw new Error('请选择已公开且完成真实生成的常规任务');
  const manifestBytes = await storage.get(`${source.artifact_prefix}manifest.json`, limits.manifestBytes);
  const manifest = decodeManifest(manifestBytes, source.manifest_sha256, source.game_id, source.version_id);
  if (prefixFor(manifest) !== source.artifact_prefix) throw new Error('存储前缀与清单不匹配');
  const version = gameSpecSchema.parse(source.game_spec);
  const { rows: runs } = await db.pool.query(`SELECT role,model,status,duration_ms,usage_json,output_json->'modelRequests' AS requests
    FROM agent_runs WHERE job_id=$1 ORDER BY created_at,id`, [jobId]);
  if (!['architect', 'builder', 'visual_critic'].every(role => runs.some(run => run.role === role && run.status === 'succeeded' && run.requests?.length))) {
    throw new Error('真实角色调用证据不完整');
  }
  const { rows: attachments } = await db.pool.query(`SELECT a.id,a.kind,a.mime,a.bytes,a.sha256 FROM chat_messages m
    CROSS JOIN LATERAL jsonb_array_elements(m.attachments_json) link JOIN assets a ON a.id=(link->>'assetId')::uuid
    WHERE m.job_id=$1 AND m.role='user' ORDER BY a.kind`, [jobId]);
  const downloaded = new Map();
  for (const file of manifest.files) {
    const bytes = await storage.get(`${source.artifact_prefix}${file.path}`, file.bytes);
    if (bytes.length !== file.bytes || digest(bytes) !== file.sha256) throw new Error(`存储摘要不一致 ${file.path}`);
    downloaded.set(file.path, bytes);
  }
  try {
    const existing = JSON.parse(await readFile(join(output, 'provenance.json'), 'utf8'));
    if (existing.sourceJobId !== jobId) throw new Error('该目录已有另一份已验收的真实游戏');
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  for (const [path, bytes] of downloaded) {
    const destination = join(output, path);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, bytes);
  }
  await writeFile(join(output, 'manifest.json'), manifestBytes);
  const record = { provenanceKind: 'imported_live', sourceJobId: jobId, sourceModel: source.provenance_json.model,
    sourceVersionId: source.version_id, originalVersionNo: source.version_no, sourceGameId: source.game_id,
    manifestSha256: source.manifest_sha256, finishedAt: source.finished_at, release: { title: source.title, description: source.description, tags: source.tags },
    spec: version, verification: source.verification_summary, attachments, runs,
  };
  await writeFile(join(output, 'provenance.json'), JSON.stringify(record, null, 2) + '\n');
  console.log(JSON.stringify({ exported: source.game_id, versionId: source.version_id, manifestSha256: source.manifest_sha256, files: manifest.files.length }));
} finally {
  await db.close();
  storage.close();
}
