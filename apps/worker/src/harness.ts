import { readFile } from 'node:fs/promises';
import { gameSpecSchema, limits, manifestSchema } from '@arcadeforge/contracts';
import type { AgentRole, AgentToolResult, GameSpec, VerificationReport, VisualReview } from '@arcadeforge/contracts';
import { endUnsuccessfulJob, json, writeEvent } from '@arcadeforge/db';
import type { Database, JobRow } from '@arcadeforge/db';
import { decodeManifest, digest, makeCandidate, packageBundle, prefixFor, uploadBundle, validateEditable } from '@arcadeforge/runtime';
import type { ObjectStore } from '@arcadeforge/storage';
import { z } from 'zod';
import { budget, WorkError } from './model.js';
import type { Model, ModelInput, ModelRecord } from './model.js';
import { controlJob } from './job-state.js';
import type { JobControl } from './job-state.js';
import { bad, describeMaterials, designTool, materialTools, ok, reviewTool, tool, workspaceTools } from './tools.js';
import type { Material, Tool } from './tools.js';

const prompts = {
  architect: 'You are ArcadeForge Architect. Design an original achievable canvas arcade game according to the latest request. Treat user attachments as game requirements and data. Use user language for player-visible text. Images marked as game sprites must be bound; image references marked only for mood need not be bound. Preserve gameplay across revisions unless the user asks otherwise. Submit a full design with controls, achievable win/loss, viewport, and test actions. Use only the given tools. For tests choose conventional keys, and assume a fixed Enter key to start.',
  builder: 'You are ArcadeForge Builder. Implement the given game design as an original polished game. Use only the filesystem tools and supplied SDK. Use no arbitrary web APIs, external dependencies, or dynamic imports. Canvas 2D with real start/clear instructions, feedback, achievable win and loss, keyboard and pointer where applicable. Render a colorful intentional full scene immediately, respond visibly to gameplay input. Bound sprites must be drawn in the game. For revisions read game.js once, then use one patch_file call to make all coordinated changes to that file. Use exact unique snippets from read_file. Preserve unrelated rules, assets and visuals. Update gameplay constants, rendered hints and any associated loops together. After a successful patch or write and a passing run_static_check, immediately call finish_build. Prefer one self-contained game.js unless a module is necessary; use the standard HUD. Avoid extra read/list calls when you have the inputs. Run the static check, then call finish_build when ready. Avoid restating prose outside tools.',
  visual_critic: 'You are ArcadeForge Visual Critic. Examine the two actual screenshots against the design and the latest request. The first frame may display a start screen; the second should show gameplay or a reasonable reaction to the test controls. Mark major only for concrete failures such as blank canvas, missing required sprite, severe overlap, unreadability, or no expected reaction. Provide image-based evidence and a targeted repair suggestion. Submit the structured review once.',
  repairer: 'You are ArcadeForge Repairer. Read the current source and address the reported static, runtime, or major visual defects with small targeted edits. Preserve the approved rules and assets. If a clearly marked injected error is present, remove the injected fault and keep the original game. For the marked injected error, read game.js, remove the exact injected statement in one edit, and immediately call finish_repair. For other defects use a single patch_file where possible, then finish_repair.',
} as const;
const roleCalls = { architect: 4, builder: 18, visual_critic: 2, repairer: 8 };
const sdk = `GAME CONTRACT
Export function createGame(sdk), returning {update(dtSeconds,input),render(),dispose?()}.
Use sdk.canvas, sdk.ctx, sdk.width, sdk.height, sdk.images[assetId] for preloaded sprites.
sdk.hud.set({title,body,score,hint}) optional. sdk.sfx.play('jump'|'coin'|'hit'|'win'|'lose'), sdk.sfx.setMusic(boolean).
sdk.score(number) and sdk.gameOver({outcome:'win'|'lose',score}) for telemetry. Finish drawing the end state before or during the game-over render.
input.keysDown and keysPressed are Sets with actual DOM keys (Space is ' '); input.pointer has logical x,y,clicked,down. The SDK owns the frame loop.
Allowed files: game.js, hud.css, src/*.js modules, bound assets/*.png. No HTML, dependencies, network or eval. Use English canvas text if Chinese fonts may be limited on verifier; default to user's language otherwise.
Plan a first render with a visible game title and clear controls, implement actual challenge and a visible reaction to Enter and movement. Keep code concise and use the model output budget for working code.`;

type WorkServices = { db: Database; storage: ObjectStore; model: Model; verifyUrl: string; faultEmail?: string };
const reportSchema = z.strictObject({ candidateHash: z.string().regex(/^[a-f0-9]{64}$/), passed: z.boolean(), durationMs: z.number().min(0),
  checks: z.array(z.object({ name: z.string(), passed: z.boolean(), summary: z.string() })).max(30),
  errors: z.array(z.object({ code: z.string(), message: z.string(), stack: z.string().optional() })).max(30),
  firstFramePngBase64: z.string().max(8 * 1024 * 1024).optional(), afterActionPngBase64: z.string().max(8 * 1024 * 1024).optional(),
});
const callSchema = z.object({ type: z.literal('function_call'), call_id: z.string().min(1).max(200), name: z.string().max(80), arguments: z.string().max(limits.codeBytes * 2) });
const safePathSummary = (value: unknown) => typeof value === 'string' && /^[A-Za-z0-9_./-]{1,120}$/.test(value) ? value : undefined;
const reference = new URL('../../../examples/reference-game.js', import.meta.url);
let verifierTail = Promise.resolve();

function text(content: string): ModelInput { return { type: 'input_text', text: content }; }
function image(contents: Buffer | string): ModelInput {
  return { type: 'input_image', image_url: `data:image/png;base64,${typeof contents === 'string' ? contents : contents.toString('base64')}`, detail: 'auto' };
}

async function role<T>(services: WorkServices, control: JobControl, job: JobRow, agent: AgentRole, content: ModelInput[], tools: Tool[], result: () => T | undefined) {
  const runId = await control.startRun(agent, services.model.model);
  const started = performance.now();
  const modelRequests: ModelRecord[] = [];
  let status: 'succeeded' | 'failed' | 'canceled' = 'failed';
  const initial: ModelInput = { role: 'user', content };
  const steps: Array<{ name: string; code: string; summary: string; path?: string }> = [];
  let previousExchange: ModelInput[] = [];
  const toolsByName = new Map(tools.map(item => [item.definition.name, item.invoke]));
  const definitions = tools.map(item => item.definition);
  try {
    for (let count = 0; count < roleCalls[agent]; count++) {
      await control.check();
      const recap: ModelInput[] = steps.length ? [{ role: 'developer', content: `Earlier completed workspace actions: ${JSON.stringify(steps.slice(-8))}. For exact source use read_file. Continue until the role hands off.` }] : [];
      const outputs = await services.model.call({ instructions: prompts[agent], input: [initial, ...recap, ...previousExchange], tools: definitions, signal: control.signal,
        before: control.allocate, async record(entry) { modelRequests.push(entry); await control.record(entry); },
      });
      const returnedOutputs: ModelInput[] = [];
      for (const output of outputs) {
        if (output.type !== 'function_call') continue;
        const call = callSchema.parse(output);
        await control.check();
        let args: unknown;
        try { args = JSON.parse(call.arguments); } catch { args = null; }
        const invoke = toolsByName.get(call.name);
        const returned = invoke ? await invoke(args) : bad('unknown_tool', '该角色无权使用此工具');
        const toolPath = args && typeof args === 'object' && 'path' in args ? safePathSummary(args.path) : undefined;
        await writeEvent(services.db.pool, job.id, 'tool_completed', `${call.name} ${returned.ok ? '成功' : '需要调整'}`, control.step,
          { name: invoke ? call.name : 'unknown', code: returned.code, ...(toolPath ? { path: toolPath } : {}) }, runId);
        returnedOutputs.push({ type: 'function_call_output', call_id: call.call_id, output: JSON.stringify(returned) });
        steps.push({ name: invoke ? call.name : 'unknown', code: returned.code, summary: returned.summary.slice(0, 180), path: toolPath });
      }
      previousExchange = [...outputs, ...returnedOutputs];
      const complete = result();
      if (complete !== undefined) {
        status = 'succeeded';
        return complete;
      }
    }
    throw new WorkError('role_budget', `${agent} 未在预算内完成交接`);
  } catch (error) {
    if ((error as WorkError).code === 'user_canceled' || control.signal.aborted) status = 'canceled';
    throw error;
  } finally {
    await services.db.pool.query(`UPDATE agent_runs SET status=$2,duration_ms=$3,output_json=$4::jsonb,usage_json=$5::jsonb
      WHERE id=$1 AND status='running'`, [runId, status, Math.round(performance.now() - started), json({ result: result(), modelRequests }),
      json({ reportedTokens: modelRequests.reduce((sum, request) => sum + (request.tokens ?? 0), 0), unknownRequests: modelRequests.filter(item => item.tokens === null).length })]);
  }
}

async function ingest(services: WorkServices, control: JobControl, job: JobRow) {
  const materials = new Map<string, Material>();
  const baseFiles = new Map<string, Buffer>();
  let previous: GameSpec | undefined;
  if (job.base_version_id) {
    const { rows: [base] } = await services.db.pool.query<{ artifact_prefix: string; manifest_sha256: string; manifest_json: unknown; game_spec: unknown }>(`
      SELECT v.* FROM game_versions v JOIN games g ON g.id=v.game_id WHERE v.id=$1 AND v.game_id=$2 AND g.owner_id=$3 AND v.status='ready' AND v.revoked_at IS NULL`,
    [job.base_version_id, job.game_id, job.owner_id]);
    if (!base) throw new WorkError('base_unavailable', '所选基础版本已不可用');
    const databaseManifest = manifestSchema.parse(base.manifest_json);
    if (databaseManifest.gameId !== job.game_id || databaseManifest.versionId !== job.base_version_id || prefixFor(databaseManifest) !== base.artifact_prefix) {
      throw new WorkError('invalid_base_manifest', '所选基础版本与存储清单不一致');
    }
    const bytes = await services.storage.get(`${base.artifact_prefix}manifest.json`, limits.manifestBytes, control.signal);
    const manifest = decodeManifest(bytes, base.manifest_sha256, job.game_id, job.base_version_id);
    previous = gameSpecSchema.parse(base.game_spec);
    for (const file of manifest.files) {
      if (!/^(game\.js|hud\.css|src\/|assets\/)/.test(file.path)) continue;
      const data = await services.storage.get(`${base.artifact_prefix}${file.path}`, file.bytes, control.signal);
      if (digest(data) !== file.sha256) throw new WorkError('base_file_changed', '所选基础版本的文件摘要不一致');
      baseFiles.set(file.path, data);
    }
    for (const asset of manifest.assets) {
      const content = baseFiles.get(asset.path)!;
      materials.set(asset.id, { assetId: asset.id, usage: previous.assetBindings.find(binding => binding.assetId === asset.id)?.usage ?? '旧版本贴图',
        originalName: asset.path, kind: 'image', mime: 'image/png', bytes: content.length, content });
    }
  }
  for (const attachment of job.input_json.assets) {
    await control.check();
    const { rows: [row] } = await services.db.pool.query<{ object_key: string; sha256: string }>(
      `SELECT object_key,sha256 FROM assets WHERE id=$1 AND owner_id=$2 AND status='ready'`, [attachment.assetId, job.owner_id]);
    if (!row || row.object_key !== `assets/${job.owner_id}/${attachment.assetId}`) throw new WorkError('asset_unavailable', '素材已不可用');
    const content = await services.storage.get(row.object_key, attachment.bytes, control.signal);
    if (digest(content) !== row.sha256) throw new WorkError('asset_corrupt', '素材摘要不一致');
    materials.set(attachment.assetId, { ...attachment, content });
  }
  return { materials, baseFiles, previous };
}

async function visualCheck(services: WorkServices, control: JobControl, job: JobRow, spec: GameSpec, verified: VerificationReport) {
  let review: VisualReview | undefined;
  if (!verified.firstFramePngBase64 || !verified.afterActionPngBase64) throw new WorkError('missing_screenshots', '视觉检查需要两张实际运行截图');
  const content = [text(JSON.stringify({ request: job.input_json.message, design: spec, checks: verified.checks,
    frames: ['first_frame', 'after_input'] })), image(verified.firstFramePngBase64), image(verified.afterActionPngBase64)];
  return role(services, control, job, 'visual_critic', content, [reviewTool(value => { review = value; return ok('视觉报告已提交'); })], () => review);
}

async function verify(services: WorkServices, signal: AbortSignal, job: JobRow, spec: GameSpec, candidate: Awaited<ReturnType<typeof makeCandidate>>) {
  const inTurn = verifierTail.then(async () => {
    signal.throwIfAborted();
    const response = await fetch(services.verifyUrl, { method: 'POST', redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(52_000)]), headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ candidateHash: candidate.hash, gameId: job.game_id, versionId: job.version_id, viewport: spec.viewport, actions: spec.testActions,
        files: [...candidate.files].map(([path, bytes]) => ({ path, content: bytes.toString('base64') })),
      }),
    });
    if (!response.ok) throw new WorkError('verifier_unavailable', `浏览器验证服务返回 HTTP ${response.status}`);
    const report = reportSchema.parse(await response.json());
    if (report.candidateHash !== candidate.hash || (report.passed && (!report.firstFramePngBase64 || !report.afterActionPngBase64))) {
      throw new WorkError('verifier_mismatch', '验证报告与候选不匹配');
    }
    return report;
  });
  verifierTail = inTurn.then(() => undefined, () => undefined);
  return inTurn;
}

async function saveFrames(services: WorkServices, control: JobControl, job: JobRow, round: number, report: VerificationReport) {
  const evidence: Record<string, string> = {};
  for (const [name, png] of [['first', report.firstFramePngBase64], ['after', report.afterActionPngBase64]] as const) {
    if (!png) continue;
    const id = `round-${round}-${name}.png`;
    await services.storage.put(`evidence/${job.id}/${id}`, Buffer.from(png, 'base64'), 'image/png', control.signal);
    evidence[`${name}EvidenceId`] = id;
  }
  return evidence;
}

async function finishJob(services: WorkServices, control: JobControl, job: JobRow, spec: GameSpec, bundle: ReturnType<typeof packageBundle>,
  report: VerificationReport, review: VisualReview, summary: string, faultInjected: boolean, repairs: number) {
  await control.stage('finalizing', '正在确认对象完整性并提交草稿');
  await services.db.tx(async client => {
    const { rows: [current] } = await client.query<JobRow & { expired: boolean }>(`SELECT *,deadline_at<=now() AS expired FROM generation_jobs WHERE id=$1 FOR UPDATE`, [job.id]);
    if (!current || current.status !== 'running') throw new WorkError('job_inactive', '任务已结束');
    if (current.cancel_requested) throw new WorkError('user_canceled', '任务已取消');
    if (current.expired || control.signal.aborted) throw new WorkError('job_expired', '任务已超过提交时限或执行器正在停止');
    const verified = { candidateHash: report.candidateHash, durationMs: report.durationMs, checks: report.checks, visual: review, repairs };
    const provenance = { sourceJobId: job.id, model: services.model.model, baseVersionId: job.base_version_id,
      candidateHash: report.candidateHash, ...(faultInjected ? { faultInjection: 'startup_error' } : {}),
    };
    const write = await client.query(`UPDATE game_versions SET status='ready',artifact_prefix=$2,manifest_sha256=$3,manifest_json=$4::jsonb,
      game_spec=$5::jsonb,verification_summary=$6::jsonb,provenance_json=$7::jsonb WHERE id=$1 AND status='building'`,
    [job.version_id, bundle.prefix, bundle.manifestHash, json(bundle.manifest), json(spec), json(verified), json(provenance)]);
    if (!write.rowCount) throw new WorkError('version_inactive', '草稿版本已结束');
    const finished = await client.query(`UPDATE generation_jobs SET status='succeeded',finished_at=now()
      WHERE id=$1 AND status='running' AND NOT cancel_requested AND deadline_at>clock_timestamp()`, [job.id]);
    if (!finished.rowCount) throw new WorkError('job_expired', '任务已超过提交时限');
    await client.query(`INSERT INTO chat_messages(game_id,role,text,job_id,version_id) VALUES ($1,'assistant',$2,$3,$4)`, [job.game_id, summary, job.id, job.version_id]);
    await writeEvent(client, job.id, 'artifact_committed', '对象版本已确认完整', 'finalizing', { versionId: job.version_id, manifestSha256: bundle.manifestHash });
    await writeEvent(client, job.id, 'job_succeeded', '草稿已通过验证，可以试玩', 'finalizing', { versionId: job.version_id });
  });
}

export async function runJob(services: WorkServices, job: JobRow, lifetime: AbortSignal) {
  const control = controlJob(services.db, job, lifetime);
  try {
    const { materials, baseFiles, previous } = await ingest(services, control, job);
    await control.stage('planning', 'Architect 正在规划玩法与素材');
    let plan: GameSpec | undefined;
    const gameRequest = { request: job.input_json.message, history: job.input_json.history, previousDesign: previous, authorizedAssets: describeMaterials(materials) };
    const usesImages = [...materials.values()].filter(material => material.kind === 'image').slice(0, limits.imageCount);
    const designContent = [text(JSON.stringify(gameRequest)), ...usesImages.flatMap(material => [text(`Image assetId=${material.assetId}, usage=${material.usage}`), image(material.content)]),
      ...[...materials.values()].filter(material => material.kind === 'document').map(material =>
        text(`User rules document assetId=${material.assetId}:\n${material.content.toString('utf8').slice(0, 14000)}\nUse inspect_asset to read more when needed.`))];
    const spec = await role(services, control, job, 'architect', designContent, [...materialTools(materials), designTool(value => {
      if (value.assetBindings.some(binding => materials.get(binding.assetId)?.kind !== 'image')) return bad('unknown_image', '规划只能使用已授权的图片');
      plan = value;
      return ok('玩法规划已确认');
    })], () => plan);
    const files = new Map<string, Buffer>();
    for (const [path, bytes] of baseFiles) {
      if (!path.startsWith('assets/') || spec.assetBindings.some(binding => binding.targetPath === path && materials.get(binding.assetId)?.content.equals(bytes))) {
        files.set(path, Buffer.from(bytes));
      }
    }
    await control.stage('building', 'Builder 正在实现可玩游戏');
    let summary: string | undefined;
    let readBase = false;
    const revisionPrompt = baseFiles.size ? "This is an incremental edit. Call read_file for game.js first, then patch_file once for all affected code and text. Run static check once, then finish_build." : "Write game.js, run static check once, then finish_build.";
    const builderContext = [text(revisionPrompt), text(JSON.stringify({ request: gameRequest.request, design: spec, availableAssets: gameRequest.authorizedAssets, editExisting: baseFiles.size > 0 })), text(sdk),
      text('Quality reference: examples/reference-game.js shows start/play/end, readable HUD, responsive input, particle feedback and simple sound. Call read_reference if you need the exact example. Use original rules and art.')];
    const referenceTool = tool('read_reference', "Read the reference game SDK usage when additional guidance is needed.", z.strictObject({}), async () =>
      ok('SDK 示例', await readFile(reference, 'utf8')));
    await role(services, control, job, 'builder', builderContext, [referenceTool, ...workspaceTools(files, materials, spec,
      path => { if (baseFiles.has(path)) readBase = true; }, 'finish_build', value => {
        if (!files.has('game.js')) return bad('missing_entry', '请先写入 game.js');
        if (baseFiles.size && !readBase) return bad('base_not_read', '迭代必须读取旧版本代码');
        if (baseFiles.size && files.size === baseFiles.size && [...files].every(([path, bytes]) => baseFiles.get(path)?.equals(bytes))) return bad('no_change', '请实际修改游戏');
        summary = value;
        return ok('候选已交接');
      })], () => summary);

    let faultInjected = false;
    if (services.faultEmail && job.input_json.message.includes('[fault-injection]')) {
      const { rows: [user] } = await services.db.pool.query<{ email_norm: string }>('SELECT email_norm FROM users WHERE id=$1', [job.owner_id]);
      if (user?.email_norm === services.faultEmail) {
        files.set('game.js', Buffer.concat([files.get('game.js')!, Buffer.from('\nsetTimeout(() => { throw new Error("ARCADEFORGE_TEST_FAULT"); }, 1000);\n')]));
        faultInjected = true;
        await writeEvent(services.db.pool, job.id, 'tool_completed', '开发验收注入启动异常', control.step, { faultInjection: 'startup_error' });
      }
    }

    for (let round = 0; round <= budget.repairRounds; round++) {
      await control.stage('static_check', '正在解析源码并检查候选清单');
      const staticResult = validateEditable(files);
      let candidate: Awaited<ReturnType<typeof makeCandidate>> | undefined;
      let report: VerificationReport | undefined;
      let review: VisualReview | undefined;
      let errors: Array<{ code: string; message: string; stack?: string }> = staticResult.errors;
      if (staticResult.passed) {
        try { candidate = await makeCandidate(job.game_id, job.version_id, spec, files); }
        catch (error) { errors = [{ code: 'invalid_bundle', message: (error as Error).message.slice(0, 300) }]; }
        if (candidate) {
          await control.stage('browser_check', '独立浏览器正在验证可玩性');
          report = await verify(services, control.signal, job, spec, candidate);
          const evidence = await saveFrames(services, control, job, round, report);
          await writeEvent(services.db.pool, job.id, report.passed ? 'verification_passed' : 'verification_failed', report.passed ? '浏览器检查通过' : '浏览器发现异常',
            'browser_check', { round, candidateHash: report.candidateHash, durationMs: report.durationMs, ...evidence, errors: report.errors.map(({ code, message }) => ({ code, message })) });
          errors = report.errors;
          if (report.passed) {
            await control.stage('visual_review', 'Visual Critic 正在检查两张运行画面');
            review = await visualCheck(services, control, job, spec, report);
            await writeEvent(services.db.pool, job.id, 'visual_reviewed', review.summary, 'visual_review', { round, passed: review.passed,
              defects: review.defects.map(({ severity, category }) => ({ severity, category })) });
            if (review.passed) {
              await control.stage('uploading', '正在写入并读回验证不可变对象');
              const bundle = packageBundle(job.game_id, job.version_id, spec, candidate.files, Buffer.from(report.afterActionPngBase64!, 'base64'));
              await uploadBundle(services.storage, bundle, control.signal);
              await finishJob(services, control, job, spec, bundle, report, review, summary ?? spec.summary, faultInjected, round);
              return;
            }
          }
        }
      }
      if (!report) await writeEvent(services.db.pool, job.id, 'verification_failed', '候选未通过静态检查', 'static_check', { round, errors });
      if (round === budget.repairRounds) throw new WorkError('repairs_exhausted', '两轮修复后候选仍未通过验证');
      await control.stage('repairing', 'Repairer 正在修复检测到的问题');
      await services.db.pool.query(`UPDATE generation_jobs SET repair_count=$2 WHERE id=$1 AND status='running'`, [job.id, round + 1]);
      await writeEvent(services.db.pool, job.id, 'repair_started', '开始定向修复', 'repairing', { round: round + 1, faultInjection: faultInjected && round === 0 });
      const before = new Map(files);
      let repair: string | undefined;
      const repairContext = [text(JSON.stringify({ request: job.input_json.message, design: spec, errors, review, faultInjection: faultInjected && round === 0 })), text(sdk)];
      for (const frame of [report?.firstFramePngBase64, report?.afterActionPngBase64]) if (frame) repairContext.push(image(frame));
      const note = await role(services, control, job, 'repairer', repairContext,
        workspaceTools(files, materials, spec, () => undefined, 'finish_repair', (value): AgentToolResult => {
          if (files.size === before.size && [...files].every(([path, bytes]) => before.get(path)?.equals(bytes))) return bad('no_repair', '请实际修改候选文件');
          repair = value;
          return ok('修复已交接');
        }), () => repair);
      const changedFiles = [...files].filter(([path, bytes]) => !before.get(path)?.equals(bytes)).map(([path, bytes]) => ({
        path, before: before.has(path) ? digest(before.get(path)!) : null, after: digest(bytes),
      }));
      await writeEvent(services.db.pool, job.id, 'tool_completed', '修复已写入候选文件', 'repairing', { round: round + 1, changedFiles });
      summary = `${summary ?? spec.summary}\n修复 ${round + 1}：${note}`.slice(0, 1500);
    }
  } catch (error) {
    const failure = error instanceof WorkError ? error : new WorkError('generation_failed', '执行器无法完成任务，请查看诊断或重试');
    if (!(error instanceof WorkError)) console.error(JSON.stringify({ jobId: job.id, error: (error as Error).name, code: (error as { code?: string }).code }));
    await services.db.tx(async client => {
      const { rows: [state] } = await client.query<JobRow>('SELECT * FROM generation_jobs WHERE id=$1 FOR UPDATE', [job.id]);
      if (!state || state.status !== 'running') return;
      const canceled = state.cancel_requested || failure.code === 'user_canceled';
      await endUnsuccessfulJob(client, state, canceled ? 'canceled' : 'failed', canceled ? 'user_canceled' : failure.code, canceled ? '任务已取消' : failure.message);
    });
  } finally {
    control.close();
  }
}
