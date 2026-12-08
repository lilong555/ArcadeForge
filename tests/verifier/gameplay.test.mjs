import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { gameSpecSchema } from '@arcadeforge/contracts';
import { makeCandidate } from '@arcadeforge/runtime';
import { verifyCandidate } from '../../apps/verifier/dist/verify.js';

// Fixture games run in real sandboxed Chromium; this suite does not call a model.
const catalog = JSON.parse(await readFile(new URL('../../examples/fixtures/catalog.json', import.meta.url), 'utf8'));
const spec = gameSpecSchema.parse(catalog[0].spec);
const code = `export function createGame(sdk) {
  let started = false, score = 0, done = false;
  return {
    update(dt, input) {
      if (input.keysPressed.has('Enter')) started = true;
      if (!started || done) return;
      if (input.keysPressed.has(' ') || input.pointer.clicked) {
        score++; sdk.score(score);
        if (score === 3) { done = true; sdk.gameOver({outcome:'win', score}); }
      }
    },
    render() { sdk.ctx.fillStyle = done ? '#00bb77' : '#223355'; sdk.ctx.fillRect(0,0,sdk.width,sdk.height); }
  };
}`;
const key = { kind: 'key_press', key: 'Space' };
const ending = { kind: 'expect_game_over', outcome: 'win' };
const steps = [key, key, key, ending];

async function verify(source, actions = steps) {
  const gameId = randomUUID(), versionId = randomUUID();
  const candidate = await makeCandidate(gameId, versionId, spec, new Map([['game.js', Buffer.from(source)]]));
  const result = await verifyCandidate({ ...candidate, candidateHash: candidate.hash, gameId, versionId, viewport: spec.viewport, actions }, true);
  assert.equal(result.candidateHash, candidate.hash);
  return result;
}

test('真实浏览器逐帧处理连续输入，核对胜利并重开复测', async () => {
  const report = await verify(code);
  assert.equal(report.passed, true, JSON.stringify(report.errors));
  assert.equal(report.checks.find(check => check.name === 'restart').passed, true);
  assert.ok(report.checks.find(check => check.name === 'step_4').summary.includes('实际胜利'));
  assert.ok(report.firstFramePngBase64 && report.afterActionPngBase64);
  assert.notEqual(report.firstFramePngBase64, report.afterActionPngBase64);
});

test('画布结束且上报得分，遗漏 GAME_OVER 时返回具体断言失败与截图', async () => {
  const missing = code.replace("sdk.gameOver({outcome:'win', score});", '');
  const report = await verify(missing);
  assert.equal(report.passed, false);
  assert.match(report.errors.find(error => error.code === 'gameplay_expectation_failed').message, /第 4 步.*胜利.*尚未上报.*sdk.gameOver/);
  assert.ok(report.firstFramePngBase64 && report.afterActionPngBase64);
  assert.equal(report.checks.some(check => check.name === 'restart'), false);
});

test('鼠标操作获得分数、失败结算和错误目标都按实际事件验证', async () => {
  const click = { kind: 'pointer_click', x: 200, y: 200 };
  const scored = await verify(code, [click, { kind: 'expect_score', minimum: 1 }]);
  assert.equal(scored.passed, true, JSON.stringify(scored.errors));
  const loseCode = code.replace("outcome:'win'", "outcome:'lose'");
  const lost = await verify(loseCode, [key, key, key, { kind: 'expect_game_over', outcome: 'lose' }]);
  assert.equal(lost.passed, true, JSON.stringify(lost.errors));
  const wrong = await verify(loseCode);
  assert.equal(wrong.passed, false);
  assert.match(wrong.errors.find(error => error.code === 'gameplay_expectation_failed').message, /期望胜利结算，实际失败/);
});

test('拒绝开始前结算，异常检查后可继续验证下一候选', async () => {
  const early = await verify(code.replace('let started = false,', "sdk.gameOver({outcome:'win'}); let started = false,"));
  assert.equal(early.passed, false);
  assert.ok(early.errors.some(error => error.code === 'ended_before_input'));
  const broken = await verify(code.replace('score++;', "throw new Error('GAMEPLAY_TEST_FAULT'); score++;"));
  assert.equal(broken.passed, false);
  assert.ok(broken.errors.some(error => error.message.includes('GAMEPLAY_TEST_FAULT')));
  const recovered = await verify(code);
  assert.equal(recovered.passed, true, JSON.stringify(recovered.errors));
});
