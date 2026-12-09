import type { CrewAgent, CrewHandoff, CrewMember } from '@arcadeforge/contracts';

export type Handoff = CrewHandoff & { seq: number };

export interface CrewNode { name: string; work: string; born?: number; capability?: CrewAgent['capability'] }
export type CrewRoster = Record<string, CrewNode>;
export const crewText = (value: string) => value.replace(/(?:选定(?:基版|版本)|基版|版本)\s*[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '当前版本')
  .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '当前版本');
export const legacyCrew: CrewRoster = {
  creator: { name: '你', work: '提出创意，试玩草稿' },
  coordinator: { name: '主创', work: '整理创意，安排团队并交付草稿' },
  architect: { name: '玩法设计', work: '设计规则、目标和操作' },
  builder: { name: '游戏制作', work: '把玩法蓝图变成可运行的游戏' },
  verifier: { name: '试玩测试', work: '启动游戏，测试操作并截图' },
  visual_critic: { name: '画面检查', work: '查看截图，检查画面与操作反馈' },
  repairer: { name: '调优', work: '处理检查发现的问题，交回团队复验' },
};

export const roleOf = (value: unknown): CrewMember | undefined => typeof value === 'string' && (Object.hasOwn(legacyCrew, value) || /^agent-[1-9][0-9]*$/.test(value)) ? value as CrewMember : undefined;
export function makeRoster(agents: Array<CrewAgent & { born: number }>, used: Set<string>): CrewRoster {
  if (!agents.length) return Object.fromEntries(Object.entries(legacyCrew).filter(([id]) => used.has(id) || id === 'creator' || id === 'coordinator'));
  const roster: CrewRoster = { creator: { ...legacyCrew.creator }, coordinator: { ...legacyCrew.coordinator } };
  if (used.has('verifier')) roster.verifier = { ...legacyCrew.verifier };
  for (const agent of agents) roster[agent.id] = {
    name: agent.name, capability: agent.capability, work: crewText(`${agent.mission}\n交付要求：${agent.acceptance}`), born: agent.born,
  };
  return roster;
}
