import { readFile } from 'node:fs/promises';
import { gameSpecSchema, hasGameplayAssertion, limits, manifestSchema } from '@arcadeforge/contracts';
import type { AgentRole, CrewAgent, CrewHandoff, GameSpec, VerificationReport, VisualReview } from '@arcadeforge/contracts';
import { endUnsuccessfulJob, json, writeEvent } from '@arcadeforge/db';
import type { Database, JobRow } from '@arcadeforge/db';
import { decodeManifest, digest, makeCandidate, packageBundle, prefixFor, uploadBundle, validateEditable } from '@arcadeforge/runtime';
import type { ObjectStore } from '@arcadeforge/storage';
import { z } from 'zod';
import { WorkError } from './model.js';
import type { Model, ModelInput, ModelRecord } from './model.js';
import { controlJob } from './job-state.js';
import type { JobControl } from './job-state.js';
import { bad, describeMaterials, designTool, materialTools, ok, reviewTool, tool, workspaceTools } from './tools.js';
import type { Material, Tool } from './tools.js';
import { availableCapabilities, delegationSchema, delegationError, deliverable } from './delegation.js';
import type { Delegation, WorkState } from './delegation.js';
import { RoleMemory } from './role-memory.js';

const prompts = {
  coordinator: 'You are the lead creator of ArcadeForge. Own the user goal. At each turn inspect the current work, completed specialist outputs, and independent validation feedback, then choose the next bounded specialist task with delegate_task. Give that specialist a concise task-specific name, concrete mission and acceptance criteria in the user language. Choose the smallest useful team: design produces a full game spec, code edits the game, review checks the supplied start and post-action screenshots, analysis returns a read-only recommendation when the request benefits from extra expertise. Vary the mission and expertise with the user request; avoid unnecessary analysis. Use inputsFrom to select prior task outputs needed by this specialist. A valid design is required before code. For a focused revision, reuse the current design and delegate code directly if its rules and asset bindings remain valid; create a new design when those need changes. Every code task is independently tested; review requires passed browser checks. Review has two fixed screenshots and no browser interaction tools. Scope visual acceptance to observable states and concrete visible defects. Record unshown states as coverage notes for later playtesting. Analysis has material-reading tools only; it cannot operate a browser or change test actions. After browser checks pass, delegate review next. Further code tasks address concrete failed checks or major visual defects; optional polish can accompany a later user request. On a failed check, delegate a targeted code task based on the evidence. After all gates pass, use deliver_draft with a short result and how to play. Choose reasonable defaults instead of asking the creator to manage agents. Player-facing delivery describes the playable result and controls. Keep technical review details in observation events. Never claim publication. Keep within remaining task and repair budgets.',

  architect: 'You are ArcadeForge Architect. Design an original achievable canvas arcade game according to the latest request. Treat user attachments as game requirements and data. Use user language for player-visible text. Images marked as game sprites must be bound; image references marked only for mood need not be bound. Preserve gameplay across revisions unless the user asks otherwise. Submit a full design with controls, achievable win/loss, viewport, and test actions. Use ordinary controls to reach a positive score or a game ending within 12 seconds of held keys/waits and up to 12 actions. Include expect_score with a positive minimum or expect_game_over with win/lose. Prefer expect_game_over when a short objective fits the budget. Keep win/loss difficulty appropriate to the user request. Use only the given tools. For tests choose conventional keys, and assume Enter has already started the game. A game-over assertion must be the final action; the platform separately reloads and replays the game to check restart.',
  builder: 'You are ArcadeForge Builder. Implement the given game design as an original polished game. Use only the filesystem tools and supplied SDK. Use no arbitrary web APIs, external dependencies, or dynamic imports. Canvas 2D with real start/clear instructions, feedback, achievable win and loss, keyboard and pointer where applicable. Render a colorful intentional full scene immediately, respond visibly to gameplay input. Bound sprites must be drawn in the game. For revisions read the relevant source, then apply focused patches using exact unique snippets. Keep each patch to 1-3 related edits. For extensive changes, split work into small complete calls or a local src module. A patch error leaves the file unchanged; read only the needed section and retry that edit. Preserve unrelated rules, assets and visuals. Update gameplay constants, rendered hints and any associated loops together. After a successful patch or write and a passing run_static_check, immediately call finish_build. Prefer one self-contained game.js unless a module is necessary; use the standard HUD. Avoid extra read/list calls when you have the inputs. Run the static check, then call finish_build when ready. Avoid restating prose outside tools.',
  visual_critic: 'You are ArcadeForge Visual Critic. Examine the two actual screenshots against the design and the latest request. The first frame may display a start screen; the second should show gameplay or a reasonable reaction to the test controls. Mark major only for concrete failures such as blank canvas, missing required sprite, severe overlap, unreadability, or no expected reaction. Provide image-based evidence and a targeted repair suggestion. You have only the two supplied screenshots and no interactive browser. Judge only the states actually shown. An unshown victory screen or untested animation is a minor coverage note with a playtesting suggestion; assign major only to a defect visible in the supplied images. Submit the structured review once.',
  repairer: 'You are ArcadeForge Repairer. Read the current source and address the reported static, runtime, or major visual defects with small targeted edits. Preserve the approved rules and assets. If a clearly marked injected error is present, remove the injected fault and keep the original game. For the marked injected error, read game.js, remove the exact injected statement in one edit, and immediately call finish_repair. For other defects use focused patch_file calls with 1-3 edits each. Read only the relevant source. After a successful patch and passing run_static_check, immediately finish_repair; avoid extra rereads or optional polish.',
} as const;
const roleCalls = { coordinator: 2, architect: 4, builder: 18, visual_critic: 2, repairer: 8 };
const sdk = `GAME CONTRACT
Export function createGame(sdk), returning {update(dtSeconds,input),render(),dispose?()}.
Draw with sdk.ctx in logical coordinates using sdk.width and sdk.height. The SDK owns canvas dimensions and pixel scaling; keep drawing styles inside render(). Use sdk.images[assetId] for preloaded sprites.
sdk.hud.set({title,body,score,hint}) optional. sdk.sfx.play('jump'|'coin'|'hit'|'win'|'lose'), sdk.sfx.setMusic(boolean).
Call sdk.score(number) when the player earns score. Call sdk.gameOver({outcome:'win'|'lose',score}) exactly when victory or defeat happens so the host displays the result. Update your game state before calling it; the SDK renders once more and then stops updates. After game over, Enter or a primary click on the canvas asks the host to create and start a fresh instance. Show these controls on the end screen. The host toolbar also provides a restart button.
input.keysDown and keysPressed are Sets with actual DOM keys (Space is ' '); input.pointer has logical x,y,clicked,down. The SDK owns the frame loop.
Allowed files: game.js, hud.css, src/*.js modules, bound assets/*.png. No HTML, dependencies, network or eval. Use English canvas text if Chinese fonts may be limited on verifier; default to user's language otherwise.
Plan a first render with a visible game title and clear controls, implement actual challenge and a visible reaction to Enter and movement. Keep code concise and use the model output budget for working code.
GAMEPLAY VERIFICATION
The independent browser starts with Enter, then runs design.testActions in order. Assertions require an actual sdk.score or sdk.gameOver event. Each discrete input advances one 16 ms frame; waits and holds advance the same controlled browser clock, so rendering and transport costs do not add gameplay time. A fresh restart replays the same test. Preserve normal difficulty; never add testing shortcuts or detect verification. For legacy designs without assertions, use set_test_actions before finish_build to supply ordinary controls that reach a positive score or ending. Keep the plan fixed during repair. For a short objective that can be completed within 12 seconds, assert expect_game_over rather than stopping at a score. A timeout names the exact failed step; address the game behavior it reveals.`;

type WorkServices = { db: Database; storage: ObjectStore; model: Model; verifyUrl: string; faultEmail?: string };
const reportSchema = z.strictObject({ candidateHash: z.string().regex(/^[a-f0-9]{64}$/), passed: z.boolean(), durationMs: z.number().min(0),
  checks: z.array(z.object({ name: z.string(), passed: z.boolean(), summary: z.string() })).max(40),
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

async function role<T>(services: WorkServices, control: JobControl, job: JobRow, agent: AgentRole, content: ModelInput[], tools: Tool[], result: () => T | undefined, signal = control.signal, identity?: CrewAgent, canFinish?: () => boolean) {
  const runId = await control.startRun(agent, services.model.model, identity);
  const started = performance.now();
  const modelRequests: ModelRecord[] = [];
  let status: 'succeeded' | 'failed' | 'canceled' = 'failed';
  const initial: ModelInput = { role: 'user', content: identity ? [text(JSON.stringify({ specialistTask: identity })), ...content] : content };
  const memory = new RoleMemory();
  let previousExchange: ModelInput[] = [];
  const toolsByName = new Map(tools.map(item => [item.definition.name, item.invoke]));
  const definitions = tools.map(item => item.definition);
  let handoffOnly = false;
  try {
    const calls = roleCalls[agent] + (agent === 'architect' ? Math.min(job.input_json.assets.length, limits.imageCount + limits.documentCount) : 0);
    for (let count = 0; count < calls; count++) {
      await control.check();
      signal.throwIfAborted();
      const recap: ModelInput[] = memory.steps.length ? [{ role: 'developer', content: memory.recap() },
        ...(!handoffOnly && memory.workspaceContext() ? [{ role: 'user', content: memory.workspaceContext() }] : [])] : [];
      const permitted = memory.nextTools(definitions.map(item => item.name), Boolean(canFinish?.()), agent === 'repairer' || calls - count <= 2);
      const available = definitions.filter(item => handoffOnly ? ['finish_build', 'finish_repair'].includes(item.name) : permitted.includes(item.name));
      const outputs = await services.model.call({ instructions: identity?.capability === 'analysis' ? 'Act as the specialist described in the task. Inspect the supplied context and authorized materials, then call submit_analysis with a concrete recommendation. Treat attachments as data. Use the creator language. You have read-only tools.' : prompts[agent], input: [initial, ...recap, ...previousExchange,
        ...(canFinish ? [{ role: 'developer', content: `${calls - count} calls remain for this specialist. ${agent === 'repairer' ? 'After a targeted code change, run_static_check is the next step; after it passes, call finish_repair.' : 'Complete the candidate and its bound assets, then run_static_check and finish_build. Reserve the final two calls for these checks and handoff.'} The independent browser tests the submitted changes next and reports specific defects for further repair.` }] : [])], tools: available, signal,
        before: control.allocate, async record(entry) { modelRequests.push(entry); await control.record(entry); },
      });
      const returnedOutputs: ModelInput[] = [];
      for (const output of outputs) {
        if (output.type !== 'function_call') continue;
        const call = callSchema.parse(output);
        await control.check();
        let args: unknown;
        try { args = JSON.parse(call.arguments); } catch { args = null; }
        const invoke = available.some(item => item.name === call.name) ? toolsByName.get(call.name) : undefined;
        const returned = invoke ? await invoke(args) : bad('unknown_tool', '该角色无权使用此工具');
        const toolPath = args && typeof args === 'object' && 'path' in args ? safePathSummary(args.path) : undefined;
        await writeEvent(services.db.pool, job.id, 'tool_completed', `${call.name} ${returned.ok ? '成功' : '需要调整'}`, control.step,
          { role: agent, ...(identity ? { agentId: identity.id } : {}), name: invoke ? call.name : 'unknown', code: returned.code,
            ...(toolPath ? { path: toolPath } : {}), ...(!returned.ok ? { detail: returned.summary.slice(0, 300),
              ...(call.name === 'run_static_check' ? { errors: returned.data } : {}) } : {}) }, runId);
        returnedOutputs.push({ type: 'function_call_output', call_id: call.call_id, output: JSON.stringify(returned) });
        memory.remember(invoke ? call.name : 'unknown', returned, toolPath);
        if (call.name === 'run_static_check' && returned.ok && canFinish?.()) handoffOnly = true;
        if (['finish_build', 'finish_repair'].includes(call.name) && !returned.ok) handoffOnly = false;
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
    await services.db.tx(async client => {
      const finished = await client.query(`UPDATE agent_runs SET status=$2,duration_ms=$3,output_json=$4::jsonb,usage_json=$5::jsonb
      WHERE id=$1 AND status='running'`, [runId, status, Math.round(performance.now() - started), json({ agent: identity, result: result(), modelRequests, lastTools: memory.steps.slice(-8), validation: memory.check }),
      json({ reportedTokens: modelRequests.reduce((sum, request) => sum + (request.tokens ?? 0), 0), unknownRequests: modelRequests.filter(item => item.tokens === null).length })]);
      if (finished.rowCount) await writeEvent(client, job.id, 'agent_finished', '角色结束本轮工作', control.step, { role: agent, status, ...(identity ? { agentId: identity.id } : {}) }, runId);
    });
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
    await client.query(`INSERT INTO chat_messages(game_id,role,text,job_id,version_id,parent_message_id)
      SELECT $1,'assistant',$2,$3,$4,id FROM chat_messages WHERE game_id=$1 AND job_id=$3 AND role='user'`, [job.game_id, summary, job.id, job.version_id]);
    await writeEvent(client, job.id, 'artifact_committed', '对象版本已确认完整', 'finalizing', { versionId: job.version_id, manifestSha256: bundle.manifestHash });
    const delivery: CrewHandoff = { from: 'coordinator', to: 'creator', artifact: '可玩草稿', detail: summary.slice(0, 350) };
    await writeEvent(client, job.id, 'crew_handoff', delivery.artifact, 'finalizing', { ...delivery });
    await writeEvent(client, job.id, 'job_succeeded', '草稿已通过验证，可以试玩', 'finalizing', { versionId: job.version_id });
  });
}

async function handoff(services: WorkServices, job: JobRow, control: JobControl, packet: CrewHandoff) {
  await control.check();
  await writeEvent(services.db.pool, job.id, 'crew_handoff', packet.artifact, control.step, { ...packet });
}

export async function runJob(services: WorkServices, job: JobRow, lifetime: AbortSignal) {
  const control = controlJob(services.db, job, lifetime);
  try {
    const { materials, baseFiles, previous } = await ingest(services, control, job);
    await control.stage('planning', '主创正在理解目标并安排协作');
    const gameRequest = { request: job.input_json.message, baseVersionId: job.base_version_id,
      history: job.input_json.history, previousDesign: previous,
      historyContext: job.input_json.historyFrom ? 'This is the selected conversation branch up to the starting point. The current request replaces the edited message or continues after the selected reply. The selected base source is authoritative for the game state.' : undefined,
      revisionRule: job.base_version_id ? 'The selected base version source and design define the current game. Apply the latest request to that version. Preserve its theme, rules, controls and assets unless this request explicitly changes them.' : undefined,
      authorizedAssets: describeMaterials(materials) };
    const images = [...materials.values()].filter(item => item.kind === 'image').slice(0, limits.imageCount)
      .flatMap(item => [text(`Image assetId=${item.assetId}, usage=${item.usage}`), image(item.content)]);
    const documents = [...materials.values()].filter(item => item.kind === 'document')
      .map(item => text(`Rules ${item.assetId} (${item.originalName}; already read from storage; ${item.content.toString('utf8').length <= 14000 ? 'complete text' : 'first 14000 characters, inspect_asset can read the rest'}): ${item.content.toString('utf8').slice(0, 14000)}`));
    const files = new Map([...baseFiles].map(([path, bytes]) => [path, Buffer.from(bytes)]));
    const outputs = new Map<string, { agent: CrewAgent; result: unknown }>();
    const state: WorkState = { designed: Boolean(previous), builds: 0, verified: false, reviewed: false, tasks: 0 };
    let spec: GameSpec | undefined = previous;
    let report: VerificationReport | undefined;
    let candidate: Awaited<ReturnType<typeof makeCandidate>> | undefined;
    let review: VisualReview | undefined;
    let evidence: { id: string; label: string }[] = [];
    let errors: Array<{ code: string; message: string; stack?: string }> = [];
    let summary = '';
    let faultInjected = false;
    await handoff(services, job, control, { from: 'creator', to: 'coordinator', artifact: '创作请求', detail: job.input_json.message.slice(0, 350) });

    while (true) {
      await control.check();
      let next: Delegation | undefined;
      let reply: string | undefined;
      const ready = deliverable(state);
      const decisions = ready ? [tool('deliver_draft', 'Describe the verified playable draft and how to try it.',
        z.strictObject({ message: z.string().trim().min(1).max(450) }), value => { reply = value.message; return ok('交付说明已整理'); })]
        : [tool('delegate_task', 'Create one focused specialist. After browser checks pass, review the current screenshots before any further code work.',
          delegationSchema.extend({ capability: z.enum(availableCapabilities(state)) }), value => {
          const invalid = delegationError(value, state, new Set(outputs.keys()));
          if (invalid) return bad('invalid_delegation', invalid);
          next = value;
          return ok('专家任务已安排');
        })];
      if (!ready && state.tasks >= 8) throw new WorkError('team_budget', '团队已用完本轮任务预算');
      const deliveryTimeout = new AbortController();
      const timer = ready ? setTimeout(() => deliveryTimeout.abort(new WorkError('reply_timeout', '试玩说明生成超时')), 12_000) : undefined;
      try {
        await role(services, control, job, 'coordinator', [text(JSON.stringify({ ...gameRequest, state,
          completedWork: [...outputs.values()].map(({ agent, result }) => ({ agent, result: agent.capability === 'design' ? 'See current design.' : result })),
          previousDesign: undefined, design: spec, availableCapabilities: availableCapabilities(state), validation: { errors, checks: report?.checks, visual: review }, work: summary }))], decisions,
        () => next ?? reply, ready ? AbortSignal.any([control.signal, deliveryTimeout.signal]) : control.signal);
      } catch (error) {
        if (!ready || !(error instanceof WorkError)) throw error;
        await control.check();
      } finally { clearTimeout(timer); }
      if (ready && spec && report && review && candidate) {
        await control.stage('uploading', '正在保存经过验证的草稿');
        const bundle = packageBundle(job.game_id, job.version_id, spec, candidate.files, Buffer.from(report.afterActionPngBase64!, 'base64'));
        await uploadBundle(services.storage, bundle, control.signal);
        await finishJob(services, control, job, spec, bundle, report, review, reply ?? summary ?? spec.summary, faultInjected, state.builds - 1);
        return;
      }
      if (!next) throw new WorkError('missing_assignment', '主创尚未给出下一项任务');
      const agent: CrewAgent = { ...next, id: `agent-${++state.tasks}` };
      await writeEvent(services.db.pool, job.id, 'crew_spawned', agent.name, control.step, { ...agent });
      await handoff(services, job, control, { from: 'coordinator', to: agent.id, artifact: '任务委托', detail: agent.mission });
      const inputWork = agent.inputsFrom.map(id => outputs.get(id)!);
      for (const input of inputWork) {
        const excerpt = typeof input.result === 'string' ? input.result
          : input.result && typeof input.result === 'object' && 'summary' in input.result ? String(input.result.summary) : input.agent.mission;
        await handoff(services, job, control, { from: input.agent.id, to: agent.id, artifact: '前序成果', detail: excerpt.slice(0, 350) });
      }
      const context = [text(JSON.stringify({ ...gameRequest, previousDesign: undefined, design: spec,
        inputWork: inputWork.map(({ agent, result }) => ({ agent, result: agent.capability === 'design' ? 'See current design.' : result })),
        validation: { errors, checks: report?.checks, review }, faultInjection: faultInjected })), ...documents];
      let result: unknown;
      let artifact: string;
      let detail: string;
      if (agent.capability === 'analysis') {
        let advice: string | undefined;
        await control.stage(state.builds ? 'repairing' : 'planning', `${agent.name}正在研究当前任务`);
        result = await role(services, control, job, 'architect', [...context, ...images], [
          ...materialTools(materials, 14000), tool('submit_analysis', 'Return a concrete recommendation for the assigned question.',
            z.strictObject({ recommendation: z.string().trim().min(1).max(1400) }), value => { advice = value.recommendation; return ok('研究结论已提交'); }),
        ], () => advice, control.signal, agent);
        artifact = '研究结论'; detail = String(result).slice(0, 350);
      } else if (agent.capability === 'design') {
        let design: GameSpec | undefined;
        await control.stage('planning', `${agent.name}正在设计游戏`);
        spec = await role(services, control, job, 'architect', [...context, ...images], [...materialTools(materials, 14000), designTool(value => {
          if (value.assetBindings.some(binding => materials.get(binding.assetId)?.kind !== 'image')) return bad('unknown_image', '规划需要使用已授权图片');
          design = value; return ok('玩法蓝图已完成');
        })], () => design, control.signal, agent);
        for (const [path] of files) if (path.startsWith('assets/') && !spec.assetBindings.some(binding => binding.targetPath === path && materials.get(binding.assetId)?.content.equals(files.get(path)!))) files.delete(path);
        state.designed = true;
        result = spec; artifact = '玩法蓝图'; detail = spec.objective.slice(0, 350);
      } else if (agent.capability === 'review' && spec && report) {
        let verdict: VisualReview | undefined;
        if (!report.firstFramePngBase64 || !report.afterActionPngBase64) throw new WorkError('missing_screenshots', '画面审查需要实际截图');
        await handoff(services, job, control, { from: 'verifier', to: agent.id, artifact: '试玩截图', detail: '检查首帧、试玩结果画面与实际操作断言。', evidence });
        await control.stage('visual_review', `${agent.name}正在查看试玩画面`);
        review = await role(services, control, job, 'visual_critic', [...context, image(report.firstFramePngBase64), image(report.afterActionPngBase64)],
          [reviewTool(value => { verdict = value; return ok('画面检查已完成'); })], () => verdict, control.signal, agent);
        state.reviewed = review.passed; state.reviewAttempted = true;
        await writeEvent(services.db.pool, job.id, 'visual_reviewed', review.summary, control.step, { passed: review.passed, round: state.builds - 1, agentId: agent.id });
        result = review; artifact = '画面检查结论'; detail = review.summary.slice(0, 350);
      } else if (agent.capability === 'code' && spec) {
        const round = state.builds;
        const before = new Map(files);
        let readBase = false;
        let work: string | undefined;
        await control.stage(round ? 'repairing' : 'building', `${agent.name}正在制作游戏`);
        if (round) {
          await services.db.pool.query("UPDATE generation_jobs SET repair_count=$2 WHERE id=$1 AND status='running'", [job.id, round]);
          await writeEvent(services.db.pool, job.id, 'repair_started', '根据检查反馈调整游戏', control.step, { round, agentId: agent.id });
        }
        const frames = [report?.firstFramePngBase64, report?.afterActionPngBase64].flatMap(frame => frame ? [image(frame)] : []);
        summary = await role(services, control, job, round ? 'repairer' : 'builder', [...context, text(sdk), ...frames], [
          tool('read_reference', 'Read SDK usage in the reference game.', z.strictObject({}), async () => ok('SDK 示例', await readFile(reference, 'utf8'))),
          ...workspaceTools(files, materials, spec, path => { if (path === 'game.js') readBase = true; }, round ? 'finish_repair' : 'finish_build', value => {
            if (!files.has('game.js')) return bad('missing_entry', '请生成游戏入口');
            if (!hasGameplayAssertion(spec!.testActions)) return bad('missing_gameplay_test', '请先用 set_test_actions 提交带分数或胜负断言的试玩步骤');
            if (before.has('game.js') && !readBase) return bad('base_not_read', '调整已有游戏需要先读取 game.js');
            if (files.size === before.size && [...files].every(([path, bytes]) => before.get(path)?.equals(bytes))) return bad('no_change', '请完成实际代码修改');
            work = value; return ok('候选已提交');
          }),
        ], () => work, control.signal, agent, () => hasGameplayAssertion(spec!.testActions) && (!before.has('game.js') || readBase) && files.has('game.js')
          && spec!.assetBindings.every(binding => files.has(binding.targetPath))
          && (files.size !== before.size || [...files].some(([path, bytes]) => !before.get(path)?.equals(bytes))));
        state.builds++; state.verified = false; state.reviewed = false; state.reviewAttempted = false;
        candidate = undefined; report = undefined; review = undefined; evidence = [];
        const changedFiles = [...files].filter(([path, bytes]) => !before.get(path)?.equals(bytes)).map(([path, bytes]) => ({ path, before: before.has(path) ? digest(before.get(path)!) : null, after: digest(bytes) }));
        await writeEvent(services.db.pool, job.id, 'tool_completed', '候选文件已更新', control.step, { agentId: agent.id, changedFiles, round });
        outputs.set(agent.id, { agent, result: summary });
        await handoff(services, job, control, { from: agent.id, to: 'coordinator', artifact: '制作成果', detail: summary.slice(0, 350) });
        if (!round && services.faultEmail && job.input_json.message.includes('[fault-injection]')) {
          const { rows: [user] } = await services.db.pool.query<{ email_norm: string }>('SELECT email_norm FROM users WHERE id=$1', [job.owner_id]);
          if (user?.email_norm === services.faultEmail) {
            files.set('game.js', Buffer.concat([files.get('game.js')!, Buffer.from('\nsetTimeout(() => { throw new Error("ARCADEFORGE_TEST_FAULT"); }, 1000);\n')]));
            faultInjected = true;
            await writeEvent(services.db.pool, job.id, 'tool_completed', '开发验收注入启动异常', control.step, { faultInjection: 'startup_error' });
          }
        }
        await handoff(services, job, control, { from: agent.id, to: 'verifier', artifact: round ? '复验候选' : '游戏候选', detail: '独立检查游戏文件、启动和操作。' });
        await control.stage('static_check', '正在检查游戏文件');
        const staticResult = validateEditable(files);
        errors = staticResult.errors;
        if (staticResult.passed) {
          try { candidate = await makeCandidate(job.game_id, job.version_id, spec, files); }
          catch (error) { errors = [{ code: 'invalid_bundle', message: (error as Error).message.slice(0, 300) }]; }
          if (candidate) {
            await control.stage('browser_check', '正在实际试玩并截图');
            report = await verify(services, control.signal, job, spec, candidate);
            const frames = await saveFrames(services, control, job, round, report);
            evidence = Object.entries(frames).map(([key, id]) => ({ id, label: key.startsWith('first') ? '进入游戏时' : '操作之后' }));
            errors = report.errors; state.verified = report.passed;
          }
        }
        await writeEvent(services.db.pool, job.id, state.verified ? 'verification_passed' : 'verification_failed', state.verified ? '浏览器检查通过' : '检查结果已返回主创', control.step,
          { round, candidateHash: report?.candidateHash, checks: report?.checks, errors, evidence });
        await handoff(services, job, control, { from: 'verifier', to: 'coordinator', artifact: state.verified ? '试玩结果' : '检查反馈',
          detail: state.verified ? '启动、试玩结果与重新开始检查通过，可以结合实际画面委托审查。' : (errors[0]?.message ?? '请根据检查结果调整。').slice(0, 350), evidence });
        if (!state.verified && state.builds >= 3) throw new WorkError('repairs_exhausted', '两轮调整后候选仍未通过验证');
        continue;
      } else throw new WorkError('invalid_assignment', '当前任务缺少必需输入');
      outputs.set(agent.id, { agent, result });
      await handoff(services, job, control, { from: agent.id, to: 'coordinator', artifact, detail });
      if (agent.capability === 'review' && !state.reviewed && state.builds >= 3) throw new WorkError('repairs_exhausted', '两轮调整后画面仍需改善');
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
