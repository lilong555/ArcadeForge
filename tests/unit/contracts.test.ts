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
