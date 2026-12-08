import { z } from 'zod';
import type { CreateJobRequest, GameManifest, GameSpec, PlayEvent, PublishRequest, RuntimeMessage, TestAction, VisualReview } from './index.js';

export const limits = {
  payloadFiles: 32,
  payloadBytes: 10 * 1024 * 1024,
  codeBytes: 512 * 1024,
  manifestBytes: 128 * 1024,
  imageBytes: 5 * 1024 * 1024,
  imagePixels: 16_000_000,
  imageCount: 5,
  imageTotalBytes: 8 * 1024 * 1024,
  documentBytes: 256 * 1024,
  documentCount: 3,
  documentTotalBytes: 512 * 1024,
} as const;

export const assetPath = /^assets\/[A-Za-z0-9_-]+\.png$(?![\s\S])/;
export const editablePath = /^(?:game\.js|hud\.css|src\/[A-Za-z0-9_-]+\.js)$(?![\s\S])/;
export const payloadPath = /^(?:index\.html|runtime-sdk\.js|style\.css|game\.js|hud\.css|cover\.png|src\/[A-Za-z0-9_-]+\.js|assets\/[A-Za-z0-9_-]+\.png)$(?![\s\S])/;
export const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
export const uuid = z.uuid();

const viewport = z.strictObject({ width: z.int().min(320).max(1920), height: z.int().min(240).max(1080) });
const keyName = z.string().min(1).max(32);
const controls = z.array(z.strictObject({
  kind: z.enum(['keyboard', 'pointer']), keys: z.array(keyName).max(12).optional(), hint: z.string().trim().min(1).max(300),
})).min(1).max(6);
const sentence = z.string().trim().min(1).max(1600);
export const actionSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('key_press'), key: keyName }),
  z.strictObject({ kind: z.literal('key_hold'), key: keyName, durationMs: z.int().min(50).max(2000) }),
  z.strictObject({ kind: z.literal('pointer_click'), x: z.number().min(0).max(1920), y: z.number().min(0).max(1080) }),
  z.strictObject({ kind: z.literal('wait'), durationMs: z.int().min(50).max(2000) }),
  z.strictObject({ kind: z.literal('expect_score'), minimum: z.number().positive().max(1e9) }),
  z.strictObject({ kind: z.literal('expect_game_over'), outcome: z.enum(['win', 'lose']) }),
]);
export const hasGameplayAssertion = (actions: readonly TestAction[]) => actions.some(action => action.kind === 'expect_score' || action.kind === 'expect_game_over');
export const testActionsSchema = z.array(actionSchema).max(12).refine(actions => {
  const terminal = actions.findIndex(action => action.kind === 'expect_game_over');
  return terminal < 0 || terminal === actions.length - 1;
}, '胜负断言应放在试玩步骤末尾');
export const gameplayTestSchema = testActionsSchema.refine(hasGameplayAssertion, '请提供获得分数或结束游戏的可验证结果')
  .refine(actions => actions.some(action => ['key_press', 'key_hold', 'pointer_click'].includes(action.kind)), '请提供实际试玩操作')
  .refine(actions => actions.reduce((sum, action) => sum + ('durationMs' in action ? action.durationMs : 0), 0) <= 12000,
    '试玩等待和持续按键合计最多 12 秒');
export const gameSpecSchema: z.ZodType<GameSpec> = z.strictObject({
  title: z.string().trim().min(1).max(100), summary: z.string().trim().min(1).max(500), genre: z.string().trim().min(1).max(40),
  viewport, gameplayLoop: sentence, objective: sentence, winCondition: sentence, loseCondition: sentence, artDirection: sentence,
  palette: z.array(z.string().regex(/^#[a-f0-9]{6}$/i)).min(1).max(10), controls,
  assetBindings: z.array(z.strictObject({ assetId: uuid, targetPath: z.string().max(120).regex(assetPath), usage: z.string().max(200) })).max(limits.imageCount),
  testActions: testActionsSchema,
}).refine(spec => {
  const paths = new Set(spec.assetBindings.map(binding => binding.targetPath));
  const ids = new Set(spec.assetBindings.map(binding => binding.assetId));
  return paths.size === spec.assetBindings.length && ids.size === spec.assetBindings.length
    && spec.testActions.every(action => action.kind !== 'pointer_click'
      || (action.x < spec.viewport.width && action.y < spec.viewport.height));
}, '素材绑定须唯一，点击坐标须位于画布内');

export const visualReviewSchema: z.ZodType<VisualReview> = z.strictObject({
  passed: z.boolean(), summary: z.string().trim().min(1).max(700),
  defects: z.array(z.strictObject({ severity: z.enum(['minor', 'major']),
    category: z.enum(['blank', 'asset', 'overlap', 'readability', 'response', 'other']),
    evidence: z.string().trim().min(1).max(500), suggestion: z.string().trim().min(1).max(500),
  })).max(8),
}).refine(review => review.passed === review.defects.every(defect => defect.severity === 'minor'));

export function payloadMime(path: string) {
  if (path.endsWith('.html')) return 'text/html';
  if (path.endsWith('.js')) return 'text/javascript';
  if (path.endsWith('.css')) return 'text/css';
  return 'image/png';
}

const manifestFile = z.strictObject({ path: z.string().max(120).regex(payloadPath), bytes: z.int().min(1).max(limits.payloadBytes),
  mime: z.enum(['text/html', 'text/javascript', 'text/css', 'image/png']), sha256 });
export const manifestSchema: z.ZodType<GameManifest> = z.strictObject({
  schemaVersion: z.literal(1), runtimeContract: z.literal('arcadeforge.canvas2d.v1'),
  gameId: uuid, versionId: uuid, entrypoint: z.literal('index.html'), cover: z.literal('cover.png'), viewport, controls,
  assets: z.array(z.strictObject({ id: uuid, sourceAssetId: uuid, path: z.string().max(120).regex(assetPath) })).max(limits.imageCount),
  files: z.array(manifestFile).min(5).max(limits.payloadFiles), totalBytes: z.int().min(1).max(limits.payloadBytes), bundleSha256: sha256,
}).refine(manifest => {
  const paths = new Set(manifest.files.map(file => file.path));
  const imagePaths = new Set(manifest.assets.map(asset => asset.path));
  const imageIds = new Set(manifest.assets.map(asset => asset.id));
  return paths.size === manifest.files.length && imageIds.size === manifest.assets.length && imagePaths.size === manifest.assets.length
    && ['index.html', 'runtime-sdk.js', 'style.css', 'game.js', 'cover.png'].every(path => paths.has(path))
    && manifest.assets.every(asset => asset.id === asset.sourceAssetId && paths.has(asset.path))
    && manifest.files.every(file => file.mime === payloadMime(file.path) && (!assetPath.test(file.path) || imagePaths.has(file.path)))
    && manifest.files.reduce((sum, file) => sum + file.bytes, 0) === manifest.totalBytes;
}, '清单文件、素材、MIME 或总字节数不一致');

const messageBase = { protocol: z.literal('arcadeforge-runtime'), schemaVersion: z.literal(1), gameId: uuid, versionId: uuid, loadId: uuid };
export const runtimeMessageSchema: z.ZodType<RuntimeMessage> = z.discriminatedUnion('type', [
  z.strictObject({ ...messageBase, type: z.literal('READY'), payload: z.strictObject({}) }),
  z.strictObject({ ...messageBase, type: z.literal('RESTART'), payload: z.strictObject({}) }),
  z.strictObject({ ...messageBase, type: z.literal('SCORE'), payload: z.strictObject({ score: z.number() }) }),
  z.strictObject({ ...messageBase, type: z.literal('GAME_OVER'), payload: z.strictObject({ outcome: z.enum(['win', 'lose']), score: z.number().optional() }) }),
  z.strictObject({ ...messageBase, type: z.literal('ERROR'), payload: z.strictObject({ code: z.string().max(64), message: z.string().max(300) }) }),
]);

export const attachmentsSchema = z.array(z.strictObject({ assetId: uuid, usage: z.string().trim().min(1).max(200) }))
  .max(limits.imageCount + limits.documentCount)
  .refine(items => new Set(items.map(item => item.assetId)).size === items.length, '附件重复');
export const jobRequestSchema: z.ZodType<CreateJobRequest> = z.strictObject({
  clientRequestId: uuid, gameId: uuid.optional(), baseVersionId: uuid.optional(), message: z.string().trim().max(12000),
  assets: attachmentsSchema, retryOfJobId: uuid.optional(),
  historyFrom: z.strictObject({ messageId: uuid, mode: z.enum(['edit', 'continue']) }).optional(),
}).refine(input => Boolean(input.message || input.retryOfJobId), '请输入游戏需求')
  .refine(input => !input.baseVersionId || Boolean(input.gameId), '基础版本必须属于指定游戏')
  .refine(input => !input.historyFrom || Boolean(input.gameId), '历史消息必须属于指定游戏')
  .refine(input => !(input.historyFrom && input.retryOfJobId), '请选择一个历史起点');
export const publishSchema: z.ZodType<PublishRequest> = z.strictObject({
  versionId: uuid, expectedRevision: z.int().min(0), title: z.string().trim().min(1).max(100),
  description: z.string().trim().min(1).max(500), tags: z.array(z.string().trim().min(1).max(24)).max(8),
});

export const playEventSchema: z.ZodType<PlayEvent> = z.strictObject({
  seq: z.int().min(1).max(1_000_000),
  eventType: z.enum(['load_started', 'ready', 'load_failed', 'runtime_error', 'score', 'game_over', 'exit']),
  elapsedMs: z.number().min(0).max(86_400_000).optional(), payload: z.record(z.string(), z.unknown()),
}).refine(event => JSON.stringify(event.payload).length <= 1800, '遥测数据过大');
