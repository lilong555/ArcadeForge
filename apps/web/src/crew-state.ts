import type { CrewAgent, CrewMember, JobStatus, SSEEvent } from '@arcadeforge/contracts';
import { crewText, makeRoster, roleOf } from './crew-map.js';
import type { CrewRoster, Handoff } from './crew-map.js';

export const toolLabels: Record<string, string> = {
  delegate_task: '安排下一项任务', submit_analysis: '提交研究结论', submit_design: '提交玩法蓝图',
  list_assets: '查看素材', inspect_asset: '读取素材说明', list_files: '查看游戏文件', read_file: '读取源码',
  write_file: '更新游戏文件', patch_file: '调整现有游戏', replace_in_file: '调整源码片段', bind_asset: '加入游戏素材',
  read_reference: '查看游戏接口示例', run_static_check: '检查游戏文件', submit_visual_review: '提交画面检查结论',
  set_test_actions: '安排试玩步骤',
  finish_build: '提交制作成果', finish_repair: '提交调整成果', deliver_draft: '整理试玩说明',
};
export const isWorking = (status: JobStatus) => status === 'pending' || status === 'running';
export interface CrewState {
  status: JobStatus; headline: string; action?: string; working?: CrewMember;
  states: Record<string, string>; seq: number;
}
export interface CrewFrame { at: number; crew: CrewRoster; handoffs: Handoff[]; current: CrewState }
export interface CrewTimeline { start: number; frames: CrewFrame[] }

function readHandoff(event: SSEEvent): Handoff | undefined {
  if (event.kind !== 'crew_handoff') return;
  const { from, to, artifact, detail, evidence } = event.payload ?? {};
  const sender = roleOf(from), recipient = roleOf(to);
  if (!sender || !recipient || typeof artifact !== 'string' || typeof detail !== 'string') return;
  const frames = Array.isArray(evidence) ? evidence.filter((item): item is { id: string; label: string } =>
    item && typeof item.id === 'string' && /^round-[0-2]-(first|after)\.png$/.test(item.id) && typeof item.label === 'string') : [];
  return { from: sender, to: recipient, artifact, detail: crewText(detail), evidence: frames, seq: event.seq };
}

export function crewTimeline(events: SSEEvent[], fallback: JobStatus, start: number): CrewTimeline {
  const origin = Date.parse(events[0]?.createdAt ?? '');
  start = Number.isFinite(origin) ? origin : start;
  const agents: Array<CrewAgent & { born: number }> = [];
  const used = new Set<string>();
  const states: Record<string, string> = {};
  const handoffs: Handoff[] = [];
  let status: JobStatus = 'pending';
  let working: CrewMember | undefined, action: string | undefined, stage: SSEEvent['stage'];
  const frame = (at: number, seq: number): CrewFrame => {
    const crew = makeRoster(agents, used);
    const active = isWorking(status);
    const visibleStates = { ...states };
    if (working && !active) visibleStates[working] = status === 'succeeded' ? '已完成' : '已停止';
    if (handoffs.length) visibleStates.creator = status === 'succeeded' ? '可试玩' : '已提交';
    const headline = active ? (working ? `${crew[working]?.name ?? '团队成员'}正在工作`
      : stage === 'uploading' ? '正在保存草稿' : stage === 'finalizing' ? '正在交付草稿' : handoffs.length ? '团队正在接力' : '等待团队接手')
      : ({ succeeded: '草稿已交付', failed: '本轮创作未完成', canceled: '本轮创作已停止' } as const)[status as 'succeeded' | 'failed' | 'canceled'];
    return { at, crew, handoffs: handoffs.filter(item => crew[item.from] && crew[item.to]),
      current: { status, headline, working: active ? working : undefined, action: active && working ? action : undefined, states: visibleStates, seq } };
  };
  const frames = [frame(0, 0)];
  for (const event of events) {
    const payload = event.payload ?? {};
    for (const value of [payload.agentId ?? payload.role, payload.from, payload.to]) if (typeof value === 'string') used.add(value);
    if (event.kind === 'crew_spawned' && typeof payload.id === 'string' && /^agent-[1-9][0-9]*$/.test(payload.id)
      && typeof payload.name === 'string' && typeof payload.mission === 'string' && typeof payload.acceptance === 'string'
      && ['analysis', 'design', 'code', 'review'].includes(String(payload.capability))) agents.push({ ...payload, born: event.seq } as unknown as CrewAgent & { born: number });
    const handoff = readHandoff(event);
    if (handoff) handoffs.push(handoff);
    const role = roleOf(payload.agentId ?? payload.role);
    if (event.kind === 'stage_started') { stage = event.stage; status = 'running'; }
    if (event.kind === 'agent_started' && role) {
      if (working) states[working] = '已参与';
      working = role; action = undefined; states[role] = '工作中';
    }
    if (event.kind === 'tool_completed' && role === working && payload.code === 'ok' && typeof payload.name === 'string') action = toolLabels[payload.name] ?? action;
    if (event.kind === 'agent_finished' && role) {
      states[role] = payload.status === 'succeeded' ? '已完成' : '已结束';
      if (working === role) { working = undefined; action = undefined; }
    }
    if (event.kind === 'stage_started' && ['static_check', 'browser_check'].includes(event.stage ?? '')) {
      if (working) states[working] = '已参与';
      used.add('verifier'); working = 'verifier'; states.verifier = '工作中';
      action = event.stage === 'browser_check' ? '运行游戏并测试操作' : '检查游戏文件';
    }
    if (['verification_passed', 'verification_failed'].includes(event.kind) && working === 'verifier') {
      states.verifier = event.kind === 'verification_passed' ? '已完成' : '已反馈'; working = undefined; action = undefined;
    }
    if (event.kind === 'stage_started' && ['uploading', 'finalizing'].includes(event.stage ?? '')) {
      if (working) states[working] = '已参与';
      working = undefined; action = undefined;
    }
    if (event.kind === 'job_succeeded') status = 'succeeded';
    if (event.kind === 'job_failed') status = 'failed';
    if (event.kind === 'job_canceled') status = 'canceled';
    const stamp = (Date.parse(event.createdAt) - start) / 1000;
    frames.push(frame(Math.max(frames.at(-1)!.at, Number.isFinite(stamp) ? stamp : 0), event.seq));
  }
  // REST may already contain a terminal status while its final event is loading.
  if (isWorking(status) && !isWorking(fallback)) { status = fallback; frames[frames.length - 1] = frame(frames.at(-1)!.at, events.at(-1)?.seq ?? 0); }
  return { start, frames };
}

export function frameAt(frames: CrewFrame[], time: number): CrewFrame {
  let lo = 0, hi = frames.length;
  while (lo < hi) { const mid = (lo + hi) >>> 1; if (frames[mid].at <= time) lo = mid + 1; else hi = mid; }
  return frames[Math.max(0, lo - 1)];
}

export function agentActivity(event: SSEEvent, member: CrewMember, crew: CrewRoster): { title: string; detail?: string } | undefined {
  const p = event.payload ?? {};
  if (event.kind === 'crew_handoff' && (p.from === member || p.to === member)) return {
    title: `${crew[String(p.from)]?.name ?? p.from} → ${crew[String(p.to)]?.name ?? p.to} · ${p.artifact}`,
    detail: typeof p.detail === 'string' ? p.detail : undefined,
  };
  if (event.kind === 'crew_spawned' && p.id === member) return { title: '接到任务', detail: typeof p.mission === 'string' ? p.mission : undefined };
  const belongs = (p.agentId ?? p.role) === member || (member === 'verifier' && ['verification_passed', 'verification_failed'].includes(event.kind));
  if (!belongs) return;
  if (event.kind === 'agent_started') return { title: '开始工作' };
  if (event.kind === 'agent_finished') return { title: p.status === 'succeeded' ? '完成本次工作' : '本次工作已结束' };
  if (event.kind === 'verification_passed' || event.kind === 'verification_failed') {
    const checks = Array.isArray(p.checks) ? p.checks.flatMap(item => item && typeof item.summary === 'string'
      ? [`${item.passed ? '✓' : '待调整'} ${item.summary}`] : []) : [];
    const errors = Array.isArray(p.errors) ? p.errors.flatMap(item => item && typeof item.message === 'string' ? [item.message] : []) : [];
    return { title: event.summary, detail: [...checks, ...errors].join('\n') || undefined };
  }
  if (event.kind === 'tool_completed') {
    const files = Array.isArray(p.changedFiles) ? p.changedFiles.flatMap(item => item && typeof item.path === 'string' ? [item.path] : []) : [];
    const errors = Array.isArray(p.errors) ? p.errors.flatMap(item => item && typeof item.message === 'string' ? [item.message] : []) : [];
    const detail = [typeof p.path === 'string' ? p.path : files.join('、'), typeof p.detail === 'string' ? p.detail : '', ...errors].filter(Boolean).join('\n');
    return { title: `${toolLabels[String(p.name)] ?? event.summary}${p.code && p.code !== 'ok' ? ' · 正在调整' : ''}`, detail: detail || undefined };
  }
  return { title: event.summary };
}
