import type { SSEEvent } from '@arcadeforge/contracts';

const identities: Record<string, [string, string]> = {
  creator: ['你', '提出创作目标并试玩'], coordinator: ['主创', '分派任务、汇总成果并交付'],
  verifier: ['试玩测试', '独立检查运行、操作和重开'], architect: ['玩法设计', '设计玩法与规则'],
  builder: ['游戏制作', '实现游戏'], repairer: ['调优', '根据反馈修正问题'], visual_critic: ['画面检查', '检查实际截图'],
};
const valid = (id: unknown): id is string => typeof id === 'string' && /^(creator|coordinator|verifier|architect|builder|repairer|visual_critic|agent-[1-8])$/.test(id);

export function filmTeam(history: SSEEvent[], afterSeq: number) {
  const members = new Map<string, { id: string; name: string; mission: string; status: string; bornSeq: number; inputsFrom: string[] }>();
  const involved = new Set<string>();
  const handoffs: Array<{ seq: number; from: string; to: string; artifact: string; detail: string }> = [];
  function add(id: unknown, seq: number) {
    if (!valid(id)) return;
    if (!members.has(id)) members.set(id, { id, name: identities[id]?.[0] ?? id, mission: identities[id]?.[1] ?? '',
      status: '待命', bornSeq: seq, inputsFrom: [] });
    return members.get(id)!;
  }
  add('creator', 0); add('coordinator', 0);
  for (const event of history) {
    const p = event.payload ?? {}, seq = Number(event.seq), actor = p.agentId ?? p.role;
    if (event.kind === 'crew_spawned') {
      const member = add(p.id, seq);
      if (member) {
        if (typeof p.name === 'string') member.name = p.name.slice(0, 80);
        if (typeof p.mission === 'string') member.mission = p.mission.slice(0, 260);
        member.inputsFrom = Array.isArray(p.inputsFrom) ? p.inputsFrom.filter(valid) : [];
        member.status = '已接到任务';
        if (seq > afterSeq) involved.add(member.id);
      }
    }
    if (['agent_started', 'agent_finished'].includes(event.kind)) {
      const member = add(actor, seq);
      if (member) {
        member.status = event.kind === 'agent_started' ? '工作中' : p.status === 'succeeded' ? '已完成本次工作' : '已结束本次工作';
        if (seq > afterSeq) involved.add(member.id);
      }
    }
    if (event.kind === 'tool_completed' && valid(actor)) {
      add(actor, seq);
      if (seq > afterSeq) involved.add(actor);
    }
    if (event.kind === 'crew_handoff' && valid(p.from) && valid(p.to)) {
      add(p.from, seq); add(p.to, seq);
      if (seq > afterSeq) {
        involved.add(p.from); involved.add(p.to);
        handoffs.push({ seq, from: p.from, to: p.to, artifact: String(p.artifact ?? '').slice(0, 80), detail: String(p.detail ?? '').slice(0, 240) });
      }
    }
    if (event.kind === 'stage_started' && ['static_check', 'browser_check'].includes(event.stage ?? '')) {
      add('verifier', seq)!.status = '检查中'; if (seq > afterSeq) involved.add('verifier');
    }
    if (['verification_passed', 'verification_failed'].includes(event.kind)) {
      add('verifier', seq)!.status = event.kind === 'verification_passed' ? '检查通过' : '已反馈问题';
      if (seq > afterSeq) involved.add('verifier');
    }
  }
  if (!involved.size) involved.add('coordinator');
  return { members: [...members.values()], handoffs, requiredMembers: [...involved].map(id => {
    const member = members.get(id)!; return { id, name: member.name, bornSeq: member.bornSeq };
  }) };
}
