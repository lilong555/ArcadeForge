import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { jobRequestSchema, runtimeMessageSchema } from '@arcadeforge/contracts';

test('提交拒绝跨游戏基础版本和重复素材', () => {
  const id = randomUUID();
  const request = { clientRequestId: randomUUID(), message: '做一个小游戏', assets: [] };
  assert.equal(jobRequestSchema.safeParse(request).success, true);
  assert.equal(jobRequestSchema.safeParse({ ...request, baseVersionId: id }).success, false);
  const image = { assetId: id, usage: '贴图' };
  assert.equal(jobRequestSchema.safeParse({ ...request, assets: [image, image] }).success, false);
});

test('运行时拒绝额外字段和非有限分数', () => {
  const message = { protocol: 'arcadeforge-runtime', schemaVersion: 1, gameId: randomUUID(), versionId: randomUUID(), loadId: randomUUID() };
  assert.equal(runtimeMessageSchema.safeParse({ ...message, type: 'READY', payload: {} }).success, true);
  assert.equal(runtimeMessageSchema.safeParse({ ...message, type: 'READY', payload: { value: 1 } }).success, false);
  assert.equal(runtimeMessageSchema.safeParse({ ...message, type: 'SCORE', payload: { score: Infinity } }).success, false);
});

test('历史起点要求指定游戏、有效模式，并与失败重试分开提交', () => {
  const request = { clientRequestId: randomUUID(), gameId: randomUUID(), message: '修改旧要求', assets: [], historyFrom: { messageId: randomUUID(), mode: 'edit' } };
  assert.equal(jobRequestSchema.safeParse(request).success, true);
  assert.equal(jobRequestSchema.safeParse({ ...request, historyFrom: { ...request.historyFrom, mode: 'continue' } }).success, true);
  assert.equal(jobRequestSchema.safeParse({ ...request, gameId: undefined }).success, false);
  assert.equal(jobRequestSchema.safeParse({ ...request, retryOfJobId: randomUUID() }).success, false);
  assert.equal(jobRequestSchema.safeParse({ ...request, historyFrom: { ...request.historyFrom, mode: 'overwrite' } }).success, false);
  assert.equal(jobRequestSchema.safeParse({ ...request, historyFrom: { messageId: 'invalid', mode: 'edit' } }).success, false);
  assert.equal(jobRequestSchema.safeParse({ ...request, message: '' }).success, false);
});
