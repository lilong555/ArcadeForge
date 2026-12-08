import assert from 'node:assert/strict';
import test from 'node:test';
import { availableCapabilities, delegationError, delegationSchema, deliverable } from '../../apps/worker/src/delegation.ts';

const task = { name: '关卡构思', mission: '规划镜面解谜的目标', acceptance: '给出可通关的规则', capability: 'design' as const, inputsFrom: [] };
const state = { designed: false, builds: 0, verified: false, reviewed: false, tasks: 0 };
test('动态专家的输入、能力和任务预算由执行器校验', () => {
  assert.equal(delegationSchema.safeParse(task).success, true);
  assert.equal(delegationSchema.safeParse({ ...task, capability: 'shell' }).success, false);
  assert.match(delegationError({ ...task, inputsFrom: ['agent-1'] }, state, new Set())!, /已完成/);
  assert.match(delegationError({ ...task, capability: 'code' }, state, new Set())!, /蓝图/);
  assert.match(delegationError({ ...task, capability: 'review' }, state, new Set())!, /浏览器/);
  assert.match(delegationError(task, { ...state, tasks: 8 }, new Set())!, /上限/);
  assert.match(delegationError({ ...task, capability: 'code' }, { ...state, designed: true, builds: 3 }, new Set())!, /两次/);
  assert.equal(delegationError({ ...task, capability: 'code', inputsFrom: ['agent-1'] }, { ...state, designed: true }, new Set(['agent-1'])), undefined);
});
test('草稿交付同时要求候选、浏览器验证和画面审查', () => {
  assert.equal(deliverable({ ...state, builds: 1, reviewed: true }), false);
  assert.equal(deliverable({ ...state, builds: 1, verified: true }), false);
  assert.equal(deliverable({ ...state, builds: 1, verified: true, reviewed: true }), true);
});
test('浏览器通过后先审查画面，实际缺陷才开启下一轮制作', () => {
  const verified = { ...state, designed: true, builds: 1, verified: true };
  assert.deepEqual(availableCapabilities(verified), ['review']);
  assert.match(delegationError({ ...task, capability: 'code' }, verified, new Set())!, /先委托画面审查/);
  assert.equal(delegationError({ ...task, capability: 'review' }, verified, new Set()), undefined);
  assert.equal(delegationError({ ...task, capability: 'code' }, { ...verified, reviewAttempted: true }, new Set()), undefined);
  assert.equal(delegationError({ ...task, capability: 'code' }, { ...verified, verified: false }, new Set()), undefined);
});
