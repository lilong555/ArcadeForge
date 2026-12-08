import assert from 'node:assert/strict';
import test from 'node:test';
import { RoleMemory } from '../../apps/worker/src/role-memory.ts';

test('读取源码后保留未解决的检查反馈，实际修改后允许复验', () => {
  const memory = new RoleMemory();
  memory.remember('run_static_check', { ok: false, code: 'static_check_failed', summary: '候选需要修改', data: [{ code: 'parse_error', message: 'game.js:27 Unexpected token' }] });
  memory.remember('read_file', { ok: true, code: 'ok', summary: '已读取源码', data: { content: 'private source' } }, 'game.js');
  memory.remember('list_files', { ok: true, code: 'ok', summary: '候选文件已列出' });
  assert.match(memory.recap(), /game.js:27 Unexpected token/);
  assert.doesNotMatch(memory.recap(), /private source/);
  assert.equal(memory.allows('run_static_check'), false); assert.equal(memory.allows('finish_build'), false);
  assert.equal(memory.allows('patch_file'), true); assert.equal(memory.allows('read_file'), true);
  memory.remember('patch_file', { ok: false, code: 'ambiguous_replacement', summary: '片段不唯一' }, 'game.js');
  assert.equal(memory.allows('run_static_check'), false);
  memory.remember('patch_file', { ok: true, code: 'ok', summary: '文件已写入' }, 'game.js');
  assert.equal(memory.allows('run_static_check'), true);
  memory.remember('run_static_check', { ok: true, code: 'ok', summary: '静态检查通过' });
  assert.doesNotMatch(memory.recap().split('Latest static feedback:')[1], /Unexpected token/);
  assert.equal(memory.allows('finish_build'), true);
  memory.remember('set_test_actions', { ok: true, code: 'ok', summary: '试玩路径', data: [
    { kind: 'key_hold', key: 'ArrowRight', durationMs: 1800 }, { kind: 'expect_game_over', outcome: 'win' },
  ] });
  for (let index = 0; index < 10; index++) memory.remember('read_file', { ok: true, code: 'ok', summary: '源码' }, 'game.js');
  assert.match(memory.recap(), /Fixed gameplay test:.*expect_game_over.*win/);
});

test('交替读取源码和示例时保留两者，成功写入后失效旧源码并限制上下文大小', () => {
  const memory = new RoleMemory();
  const read = (path: string, content: string, offset = 0) => memory.remember('read_file', { ok: true, code: 'ok', summary: '源码', data: { content, offset } }, path);
  read('game.js', 'const sourceMarker = 1;');
  memory.remember('read_reference', { ok: true, code: 'ok', summary: 'SDK 示例', data: 'const sdkMarker = 1;' });
  assert.match(memory.workspaceContext(), /sourceMarker/);
  assert.match(memory.workspaceContext(), /sdkMarker/);
  assert.equal(memory.allows('read_reference'), false);
  memory.remember('patch_file', { ok: false, code: 'ambiguous_replacement', summary: '片段不唯一' }, 'game.js');
  assert.match(memory.workspaceContext(), /sourceMarker/);
  memory.remember('patch_file', { ok: true, code: 'ok', summary: '已写入' }, 'game.js');
  assert.doesNotMatch(memory.workspaceContext(), /sourceMarker/);
  assert.match(memory.workspaceContext(), /sdkMarker/);
  read('game.js', 'updatedMarker');
  read('game.js', 'tailMarker', 18000);
  assert.match(memory.workspaceContext(), /updatedMarker.*tailMarker/);
  for (let index = 0; index < 6; index++) read(`src/file${index}.js`, 'x'.repeat(18000));
  assert.ok(memory.workspaceContext().length < 41000);
  assert.equal(memory.allows('read_reference'), true);
});

test('多份附件及分页内容跨工具调用保留，源码修改保留规则，失败读取维持旧片段', () => {
  const memory = new RoleMemory();
  const read = (assetId: string, text: string, offset = 0) => memory.remember('inspect_asset', {
    ok: true, code: 'ok', summary: '规则文档片段', data: { assetId, originalName: `${assetId}.txt`, text, offset, nextOffset: null },
  });
  read('rules-a', '胜利需要收集一颗绿色种晶');
  read('rules-b', '分数为一，重新开始重置状态');
  read('rules-a', '方向键移动飞船', 16000);
  memory.remember('inspect_asset', { ok: false, code: 'asset_not_found', summary: '未授权' });
  memory.remember('patch_file', { ok: true, code: 'ok', summary: '已写入' }, 'game.js');
  const context = memory.workspaceContext();
  assert.match(context, /胜利需要收集一颗绿色种晶/);
  assert.match(context, /分数为一，重新开始重置状态/);
  assert.match(context, /方向键移动飞船/);
  assert.match(context, /16000/);
  assert.doesNotMatch(context, /未授权/);
});

test('完整候选修改后进入检查与交接，失败反馈继续开放定向修改', () => {
  const memory = new RoleMemory();
  const tools = ['read_file', 'patch_file', 'run_static_check', 'finish_repair'];
  for (const name of ['read_file', 'read_reference', 'patch_file', 'read_file', 'patch_file', 'read_file']) {
    memory.remember(name, { ok: true, code: 'ok', summary: '已完成' }, 'game.js');
  }
  assert.deepEqual(memory.nextTools(tools, true, true), ['run_static_check']);
  assert.deepEqual(memory.nextTools(tools, true, false), tools);
  assert.deepEqual(memory.nextTools(tools, false, true), tools);
  memory.remember('run_static_check', { ok: false, code: 'static_check_failed', summary: '语法错误', data: [{ message: 'game.js:4 缺少括号' }] });
  assert.deepEqual(memory.nextTools(tools, true, true), ['read_file', 'patch_file']);
  assert.match(memory.recap(), /game.js:4 缺少括号/);
  memory.remember('patch_file', { ok: true, code: 'ok', summary: '括号已补齐' }, 'game.js');
  assert.deepEqual(memory.nextTools(tools, true, true), ['run_static_check']);
  memory.remember('run_static_check', { ok: true, code: 'ok', summary: '静态检查通过' });
  assert.ok(memory.nextTools(tools, true, true).includes('finish_repair'));
});
