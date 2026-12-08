import { z } from 'zod';

export const delegationSchema = z.strictObject({
  name: z.string().trim().min(1).max(24),
  mission: z.string().trim().min(1).max(600),
  acceptance: z.string().trim().min(1).max(300),
  capability: z.enum(['analysis', 'design', 'code', 'review']),
  inputsFrom: z.array(z.string().regex(/^agent-[1-9][0-9]*$/)).max(8),
});
export type Delegation = z.infer<typeof delegationSchema>;
export interface WorkState { designed: boolean; builds: number; verified: boolean; reviewed: boolean; reviewAttempted?: boolean; tasks: number }
export function availableCapabilities(state: WorkState): Array<Delegation['capability']> {
  if (state.verified && !state.reviewAttempted) return ['review'];
  if (state.builds > 0) return ['code'];
  return state.designed ? ['code', 'design', 'analysis'] : ['design', 'analysis'];
}
export function delegationError(task: Delegation, state: WorkState, completed: ReadonlySet<string>): string | undefined {
  if (state.tasks >= 8) return '已达到 8 个专家任务的上限';
  if (task.inputsFrom.some(id => !completed.has(id))) return '输入必须引用已完成的专家任务';
  if (task.capability === 'design' && state.builds > 0) return '已有代码使用当前玩法蓝图，请委托代码专家按反馈调整';
  if (task.capability === 'code' && !state.designed) return '编写游戏前需要完整玩法蓝图';
  if (task.capability === 'code' && state.builds >= 3) return '本轮已完成初次制作及两次调整';
  if (task.capability === 'review' && !state.verified) return '画面审查需要当前候选通过浏览器检查并生成截图';
  if (!availableCapabilities(state).includes(task.capability)) return '当前候选已通过浏览器检查，请先委托画面审查，再根据实际缺陷决定调整';
  return undefined;
}
export const deliverable = (state: WorkState) => state.builds > 0 && state.verified && state.reviewed;
