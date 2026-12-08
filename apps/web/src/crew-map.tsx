import type { CrewAgent, CrewHandoff, CrewMember } from '@arcadeforge/contracts';

export type Handoff = CrewHandoff & { seq: number };
type Point = readonly [number, number];

export interface CrewNode { name: string; work: string; position: Point; icon: string; born?: number; capability?: CrewAgent['capability'] }
export type CrewRoster = Record<string, CrewNode>;
export const crewText = (value: string) => value.replace(/(?:选定(?:基版|版本)|基版|版本)\s*[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '当前版本')
  .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '当前版本');
export const legacyCrew: CrewRoster = {
  creator: { name: '你', work: '提出创意，试玩草稿', position: [.50, .14], icon: 'M8 11 6 9 8 7m8 4 2-2-2-2M7 15h10M4 4h16v14h-6l-3 3v-3H4z' },
  coordinator: { name: '主创', work: '整理创意，安排团队并交付草稿', position: [.50, .39], icon: 'M12 2 14.6 9.4 22 12l-7.4 2.6L12 22l-2.6-7.4L2 12l7.4-2.6z' },
  architect: { name: '玩法设计', work: '设计规则、目标和操作', position: [.16, .36], icon: 'M3 4h18v16H3zM3 9h11v11M14 13h7M8 9v6' },
  builder: { name: '游戏制作', work: '把玩法蓝图变成可运行的游戏', position: [.16, .80], icon: 'm12 3 9 5v9l-9 5-9-5V8zM3 8l9 5 9-5m-9 5v9' },
  verifier: { name: '试玩测试', work: '启动游戏，测试操作并截图', position: [.50, .80], icon: 'M7 7h10l3 3 1 6c0 2-2 3-4 1l-2-2H9l-2 2c-2 2-4 1-4-1l1-6zM7 10v4m-2-2h4m7 0h.01m2-2h.01' },
  visual_critic: { name: '画面检查', work: '查看截图，检查画面与操作反馈', position: [.84, .80], icon: 'M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6zM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0z' },
  repairer: { name: '调优', work: '处理检查发现的问题，交回团队复验', position: [.84, .14], icon: 'M4 7h16M4 12h16M4 17h16M9 4v6m6-1v6m-7-1v6' },
};

export const roleOf = (value: unknown): CrewMember | undefined => typeof value === 'string' && (Object.hasOwn(legacyCrew, value) || /^agent-[1-9][0-9]*$/.test(value)) ? value as CrewMember : undefined;
const places: Point[] = [[.18, .26], [.17, .58], [.31, .82], [.69, .82], [.83, .58], [.82, .26], [.69, .13], [.31, .13]];
export function makeRoster(agents: Array<CrewAgent & { born: number }>, used: Set<string>): CrewRoster {
  if (!agents.length) return Object.fromEntries(Object.entries(legacyCrew).filter(([id]) => used.has(id) || id === 'creator' || id === 'coordinator'));
  const roster: CrewRoster = { creator: { ...legacyCrew.creator, position: [.5, .12] }, coordinator: { ...legacyCrew.coordinator, position: [.5, .46] } };
  if (used.has('verifier')) roster.verifier = { ...legacyCrew.verifier, position: [.5, .82] };
  const layout: Point[] = agents.length === 1 ? [[.18, .46]]
    : agents.length === 2 ? [[.16, .46], [.84, .46]]
    : agents.length === 3 ? [[.16, .26], [.16, .65], [.84, .46]]
    : agents.length === 4 ? [[.16, .26], [.16, .65], [.84, .65], [.84, .26]] : places;
  for (const [index, agent] of agents.entries()) roster[agent.id] = {
    name: agent.name, capability: agent.capability, work: crewText(`${agent.mission}\n交付要求：${agent.acceptance}`), born: agent.born,
    position: layout[index % layout.length], icon: legacyCrew[{ analysis: 'repairer', design: 'architect', code: 'builder', review: 'visual_critic' }[agent.capability]].icon,
  };
  return roster;
}
