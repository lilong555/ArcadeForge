import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { gameSpecSchema, gameplayTestSchema, hasGameplayAssertion } from '@arcadeforge/contracts';
import { designTool, ok, workspaceTools } from '../../apps/worker/src/tools.ts';

const catalog = JSON.parse(await readFile(new URL('../../examples/fixtures/catalog.json', import.meta.url), 'utf8'));
const steps = [{ kind: 'key_hold' as const, key: 'ArrowRight', durationMs: 1800 }, { kind: 'expect_game_over' as const, outcome: 'win' as const }];

test('玩法计划限制输入预算、结果条件与结算后的额外动作', () => {
  assert.equal(gameplayTestSchema.safeParse(steps).success, true);
  assert.equal(gameplayTestSchema.safeParse([steps[0]]).success, false);
  assert.equal(gameplayTestSchema.safeParse([steps[1]]).success, false);
  assert.equal(gameplayTestSchema.safeParse([...steps, steps[0]]).success, false);
  assert.equal(gameplayTestSchema.safeParse([...Array.from({ length: 7 }, () => ({ kind: 'key_hold', key: 'ArrowRight', durationMs: 2000 })), steps[1]]).success, false);
  for (const minimum of [0, -1, Infinity, NaN]) {
    assert.equal(gameplayTestSchema.safeParse([steps[0], { kind: 'expect_score', minimum }]).success, false);
  }
  // Existing saved designs remain readable while new designs require a gameplay result.
  assert.equal(gameSpecSchema.safeParse(catalog[0].spec).success, true);
});

test('设计需有真实结果断言，旧设计补充一次后冻结，调整阶段保留既定断言', async () => {
  const spec = gameSpecSchema.parse(catalog[0].spec);
  const design = designTool(() => ok('accepted'));
  assert.equal((await design.invoke(spec)).code, 'missing_gameplay_test');
  assert.equal((await design.invoke({ ...spec, testActions: steps })).ok, true);
  const create = (repair: boolean) => workspaceTools(new Map(), new Map(), spec, () => {}, repair ? 'finish_repair' : 'finish_build', () => ok('accepted'));
  const plan = create(false).find(tool => tool.definition.name === 'set_test_actions')!;
  assert.equal((await plan.invoke({ actions: steps })).ok, true);
  assert.equal(hasGameplayAssertion(spec.testActions), true);
  assert.equal((await plan.invoke({ actions: [steps[0], { kind: 'expect_score', minimum: 1 }] })).code, 'test_plan_frozen');
  assert.equal(create(true).some(tool => tool.definition.name === 'set_test_actions'), false);
  assert.deepEqual(spec.testActions, steps);
});
