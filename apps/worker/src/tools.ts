import { z } from 'zod';
import { assetPath, editablePath, gameSpecSchema, gameplayTestSchema, hasGameplayAssertion, limits, uuid, visualReviewSchema } from '@arcadeforge/contracts';
import type { AgentToolResult, GameSpec } from '@arcadeforge/contracts';
import { digest, validateEditable } from '@arcadeforge/runtime';
import type { AttachmentSnapshot } from '@arcadeforge/db';
import type { NativeTool } from './model.js';

export type Tool = { definition: NativeTool; invoke: (args: unknown) => Promise<AgentToolResult> };
export interface Material extends AttachmentSnapshot { content: Buffer }
export const ok = (summary: string, data?: unknown): AgentToolResult => ({ ok: true, code: 'ok', summary, ...(data === undefined ? {} : { data }) });
export const bad = (code: string, summary: string): AgentToolResult => ({ ok: false, code, summary });

export function tool<T>(name: string, description: string, schema: z.ZodType<T>, callback: (value: T) => AgentToolResult | Promise<AgentToolResult>): Tool {
  const parameters: Record<string, unknown> = { ...z.toJSONSchema(schema, { unrepresentable: 'any', io: 'input' }) };
  delete parameters.$schema;
  return { definition: { type: 'function', name, description, parameters, strict: false }, async invoke(args) {
    const parsed = schema.safeParse(args);
    if (!parsed.success) {
      const detail = parsed.error.issues.slice(0, 3).map(issue => `${issue.path.join('.') || 'arguments'} ${issue.message}`).join('、');
      return bad('invalid_arguments', detail.slice(0, 300));
    }
    return callback(parsed.data);
  } };
}

export function describeMaterials(materials: Map<string, Material>) {
  return [...materials.values()].map(({ assetId, originalName, usage, kind, mime, bytes }) => ({ assetId, originalName, usage, kind, mime, bytes }));
}

export function materialTools(materials: Map<string, Material>, embeddedCharacters = 0) {
  const readable = embeddedCharacters ? [...materials.values()].filter(asset => asset.kind === 'document' && asset.content.toString('utf8').length > embeddedCharacters) : [...materials.values()];
  if (embeddedCharacters && !readable.length) return [];
  return [
    ...(!embeddedCharacters ? [tool('list_assets', 'List the authorized image and document IDs and usage.', z.strictObject({}), () => ok('素材已列出', describeMaterials(materials)))] : []),
    tool('inspect_asset', 'Read asset metadata or a bounded document excerpt. Use offset to continue reading.',
      z.strictObject({ assetId: embeddedCharacters ? z.enum(readable.map(asset => asset.assetId)) : uuid,
        offset: z.int().min(embeddedCharacters).max(limits.documentBytes).optional() }), ({ assetId, offset = embeddedCharacters }) => {
        const asset = materials.get(assetId);
        if (!asset) return bad('asset_not_found', '该任务未授权此素材');
        const { content, ...metadata } = asset;
        if (asset.kind === 'image') return ok('图片信息', metadata);
        const text = content.toString('utf8');
        const excerpt = text.slice(offset, offset + 16000);
        return ok('规则文档片段', { ...metadata, offset, text: excerpt, nextOffset: offset + excerpt.length < text.length ? offset + excerpt.length : null });
      }),
  ];
}

export const designTool = (submit: (spec: GameSpec) => AgentToolResult) => tool('submit_design',
  'Submit the full game design with a concrete test path ending in expect_score (positive minimum) or expect_game_over (win/lose). Tests use real controls after Enter starts the game, up to 12 actions and 12 seconds of holds/waits. Use #RRGGBB palette and actual sprite IDs.',
  gameSpecSchema, value => {
    const plan = gameplayTestSchema.safeParse(value.testActions);
    return plan.success ? submit(value) : bad('missing_gameplay_test', plan.error.issues.map(issue => issue.message).join('、'));
  });
export const reviewTool = (submit: (review: z.infer<typeof visualReviewSchema>) => AgentToolResult) => tool('submit_visual_review',
  'Submit the visual verdict. Pass only when all recorded defects are minor. Use screenshots as evidence.', visualReviewSchema, submit);

const editPath = z.string().max(120).regex(editablePath);
const fileText = z.string().max(limits.codeBytes);
const replacement = z.strictObject({ oldText: fileText.min(1), newText: fileText });

export function workspaceTools(files: Map<string, Buffer>, materials: Map<string, Material>, spec: GameSpec, onRead: (path: string) => void,
  finishName: 'finish_build' | 'finish_repair', finish: (summary: string) => AgentToolResult) {
  function set(path: string, bytes: Buffer) {
    const old = files.get(path)?.length ?? 0;
    const size = [...files.values()].reduce((total, item) => total + item.length, -old + bytes.length);
    if ((!files.has(path) && files.size >= limits.payloadFiles - 4) || size > limits.payloadBytes) return bad('workspace_limit', '候选文件数量或总字节数超出限制');
    if (!bytes.length || (editablePath.test(path) && bytes.length > limits.codeBytes)) return bad('file_size', '代码文件为空或超过 512 KiB');
    files.set(path, Buffer.from(bytes));
    return ok('文件已写入', { path, bytes: bytes.length, sha256: digest(bytes) });
  }
  function patch(path: string, edits: Array<{ oldText: string; newText: string }>) {
    const original = files.get(path)?.toString('utf8');
    if (!original) return bad('file_not_found', '工作区没有该文件');
    const ranged = edits.map(edit => ({ ...edit, index: original.indexOf(edit.oldText) }));
    if (ranged.some(edit => edit.index < 0 || original.indexOf(edit.oldText, edit.index + 1) >= 0)) {
      return bad('ambiguous_replacement', '每个旧片段须恰好匹配一次原始文件');
    }
    ranged.sort((first, second) => first.index - second.index);
    if (ranged.some((edit, index) => index > 0 && ranged[index - 1].index + ranged[index - 1].oldText.length > edit.index)) {
      return bad('overlapping_edits', '旧片段之间须互不重叠');
    }
    let updated = original;
    for (const edit of ranged.reverse()) {
      updated = updated.slice(0, edit.index) + edit.newText + updated.slice(edit.index + edit.oldText.length);
    }
    return set(path, Buffer.from(updated));
  }
  return [
    ...materialTools(materials),
    ...(!hasGameplayAssertion(spec.testActions) && finishName === 'finish_build' ? [tool('set_test_actions',
      'Add a real gameplay test for this legacy design before finishing. Use ordinary controls to reach a score or win/lose result. End with expect_score or expect_game_over. The verifier starts with Enter and replays the same test after a fresh restart. Keep rules and difficulty unchanged. Tests are fixed once submitted.',
      z.strictObject({ actions: gameplayTestSchema }), ({ actions }) => {
        if (hasGameplayAssertion(spec.testActions)) return bad('test_plan_frozen', '试玩结果已确定，请按检查反馈调整游戏代码');
        if (actions.some(action => action.kind === 'pointer_click' && (action.x >= spec.viewport.width || action.y >= spec.viewport.height))) {
          return bad('invalid_test_position', '试玩点击坐标须位于画布内');
        }
        spec.testActions = actions;
        return ok('试玩步骤与预期结果已保存', actions);
      })] : []),
    tool('list_files', 'List editable files and already bound images.', z.strictObject({}), () => ok('候选文件已列出', [...files].map(([path, bytes]) => ({ path, bytes: bytes.length })))),
    tool('read_file', 'Read an editable file. Offset is in Unicode JS string positions, use nextOffset for more.',
      z.strictObject({ path: editPath, offset: z.int().min(0).max(limits.codeBytes).optional() }), ({ path, offset = 0 }) => {
        const bytes = files.get(path);
        if (!bytes) return bad('file_not_found', '工作区没有该文件');
        onRead(path);
        const content = bytes.toString('utf8');
        const excerpt = content.slice(offset, offset + 18000);
        return ok('已读取源码', { path, offset, content: excerpt, nextOffset: offset + excerpt.length < content.length ? offset + excerpt.length : null });
      }),
    tool('write_file', 'Write game.js, hud.css, or a local src/*.js module. Arguments contain full file text.',
      z.strictObject({ path: editPath, content: fileText }), ({ path, content }) => set(path, Buffer.from(content))),
    tool('replace_in_file', 'Replace one exact unique excerpt in an editable file.',
      z.strictObject({ path: editPath, ...replacement.shape }), ({ path, oldText, newText }) => patch(path, [{ oldText, newText }])),
    tool('patch_file', 'Apply several exact unique non-overlapping edits to one file in a single atomic write. All oldText excerpts refer to the current original file.',
      z.strictObject({ path: editPath, edits: z.array(replacement).min(1).max(16) }), ({ path, edits }) => patch(path, edits)),
    tool('bind_asset', 'Copy an authorized PNG into the exact path declared by the game design. Read it in game via sdk.images[assetId].',
      z.strictObject({ assetId: uuid, targetPath: z.string().max(120).regex(assetPath) }), ({ assetId, targetPath }) => {
        const asset = materials.get(assetId);
        if (!asset || asset.kind !== 'image' || !spec.assetBindings.some(binding => binding.assetId === assetId && binding.targetPath === targetPath)) {
          return bad('asset_not_allowed', '请使用规划里的素材 ID 和目标路径');
        }
        return set(targetPath, asset.content);
      }),
    tool('run_static_check', 'Parse the current JS/CSS and check supported files and imports.', z.strictObject({}), () => {
      const result = validateEditable(files);
      return { ok: result.passed, code: result.passed ? 'ok' : 'static_check_failed', summary: result.passed ? '静态检查通过' : '候选文件需要修改', data: result.errors };
    }),
    tool(finishName, 'Hand off the complete candidate for independent verification and summarize actual changes.',
      z.strictObject({ summary: z.string().trim().min(1).max(600) }), ({ summary }) => finish(summary)),
  ];
}
