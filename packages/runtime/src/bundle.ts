import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { assetPath, limits, manifestSchema, payloadMime, payloadPath } from '@arcadeforge/contracts';
import type { GameFile, GameManifest, GameSpec } from '@arcadeforge/contracts';

export type BundleFiles = ReadonlyMap<string, Buffer>;
const platformFiles = ['index.html', 'runtime-sdk.js', 'style.css'];
const publicPath = new URL('../public/', import.meta.url);
export const digest = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');

export function fileInventory(files: BundleFiles): GameFile[] {
  return [...files.keys()].sort().map(path => {
    const bytes = files.get(path)!;
    return { path, bytes: bytes.byteLength, mime: payloadMime(path), sha256: digest(bytes) };
  });
}

export const inventoryDigest = (files: readonly GameFile[]) => digest(JSON.stringify(files.map(
  ({ path, bytes, mime, sha256 }) => ({ path, bytes, mime, sha256 }),
)));
export const candidateDigest = (files: BundleFiles) => inventoryDigest(fileInventory(files));
export const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');

export function checkFiles(files: BundleFiles, required: readonly string[], maxFiles: number, extraPaths: string[] = []) {
  if (files.size > maxFiles) throw new Error('文件数量超过限制');
  let total = 0;
  for (const [path, bytes] of files) {
    if (path.length > 120 || (!payloadPath.test(path) && !extraPaths.includes(path))) throw new Error(`不支持的产物路径 ${path.slice(0, 120)}`);
    if (!bytes.length) throw new Error(`文件为空 ${path}`);
    if ((path.endsWith('.js') || path.endsWith('.css')) && bytes.length > limits.codeBytes) throw new Error(`代码文件过大 ${path}`);
    if (path.endsWith('.png') && (bytes.length < 24 || !bytes.subarray(0, 8).equals(pngSignature))) throw new Error(`PNG 签名错误 ${path}`);
    total += bytes.length;
  }
  if (total > limits.payloadBytes) throw new Error('文件总大小超过 10 MiB');
  for (const name of required) if (!files.has(name)) throw new Error(`缺少 ${name}`);
  return total;
}

const escapeAttribute = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export async function makeCandidate(gameId: string, versionId: string, spec: GameSpec, editableFiles: BundleFiles) {
  const files = new Map<string, Buffer>();
  for (const [path, contents] of editableFiles) {
    if (platformFiles.includes(path) || path === 'cover.png') throw new Error(`平台文件只能由打包器生成 ${path}`);
    files.set(path, Buffer.from(contents));
  }
  const config = escapeAttribute(JSON.stringify({ gameId, versionId, viewport: spec.viewport,
    assets: spec.assetBindings.map(({ assetId, targetPath }) => ({ id: assetId, path: targetPath })) }));
  const hudStyle = files.has('hud.css') ? '<link rel="stylesheet" href="./hud.css">' : '';
  files.set('index.html', Buffer.from(`<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="arcadeforge" content="${config}"><title>ArcadeForge Runtime</title><link rel="stylesheet" href="./style.css">${hudStyle}
<script type="module" src="./runtime-sdk.js"></script></head><body>
<main id="stage"><canvas id="game" tabindex="0" aria-label="游戏画布"></canvas><div id="hud" aria-live="off"><strong id="hud-title"></strong><span id="hud-body"></span><span id="hud-score" hidden></span><span id="hud-hint"></span></div><button id="sound" type="button" aria-label="静音" aria-pressed="false" title="静音">
<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
<path d="M4 9v6h4l5 4V5L8 9H4Z"/><path class="sound-waves" d="M16 9a4.5 4.5 0 0 1 0 6m2.5-8.5a8 8 0 0 1 0 11"/><path class="sound-off" d="m16 10 5 5m0-5-5 5"/>
</svg></button></main>
</body></html>`));
  files.set('runtime-sdk.js', await readFile(new URL('runtime-sdk.js', publicPath)));
  files.set('style.css', await readFile(new URL('style.css', publicPath)));
  checkFiles(files, [...platformFiles, 'game.js'], limits.payloadFiles - 1);
  const boundAssets = new Set(spec.assetBindings.map(binding => binding.targetPath));
  if (spec.assetBindings.some(binding => !files.has(binding.targetPath))
    || [...files.keys()].some(path => assetPath.test(path) && !boundAssets.has(path))) {
    throw new Error('候选文件与素材绑定不一致');
  }
  return { files, hash: candidateDigest(files) };
}

export function packageBundle(gameId: string, versionId: string, spec: GameSpec, candidate: BundleFiles, cover: Buffer) {
  const files = new Map(candidate);
  files.set('cover.png', Buffer.from(cover));
  const totalBytes = checkFiles(files, [...platformFiles, 'game.js', 'cover.png'], limits.payloadFiles);
  const inventory = fileInventory(files);
  const manifest: GameManifest = manifestSchema.parse({
    schemaVersion: 1, runtimeContract: 'arcadeforge.canvas2d.v1', gameId, versionId, entrypoint: 'index.html', cover: 'cover.png',
    viewport: spec.viewport, controls: spec.controls,
    assets: spec.assetBindings.map(({ assetId, targetPath }) => ({ id: assetId, sourceAssetId: assetId, path: targetPath })),
    files: inventory, totalBytes, bundleSha256: inventoryDigest(inventory),
  });
  const manifestBytes = Buffer.from(JSON.stringify(manifest));
  if (manifestBytes.length > limits.manifestBytes) throw new Error('清单超过字节上限');
  const prefix = prefixFor(manifest);
  return { files, manifest, manifestBytes, manifestHash: digest(manifestBytes), prefix };
}

export const prefixFor = (manifest: Pick<GameManifest, 'gameId' | 'versionId' | 'bundleSha256'>) =>
  `games/${manifest.gameId}/versions/${manifest.versionId}/${manifest.bundleSha256}/`;

export type PackagedBundle = ReturnType<typeof packageBundle>;
interface BundleStore {
  put(key: string, bytes: Uint8Array, mime: string, signal?: AbortSignal): Promise<void>;
  head(key: string, signal?: AbortSignal): Promise<{ ContentLength?: number; ContentType?: string }>;
  get(key: string, maxBytes: number, signal?: AbortSignal): Promise<Buffer>;
}

export async function uploadBundle(store: BundleStore, bundle: PackagedBundle, signal?: AbortSignal) {
  for (const file of bundle.manifest.files) {
    signal?.throwIfAborted();
    await store.put(`${bundle.prefix}${file.path}`, bundle.files.get(file.path)!, file.mime, signal);
  }
  const manifestKey = `${bundle.prefix}manifest.json`;
  await store.put(manifestKey, bundle.manifestBytes, 'application/json', signal);
  for (const file of bundle.manifest.files) {
    const key = `${bundle.prefix}${file.path}`;
    const head = await store.head(key, signal);
    if (head.ContentLength !== file.bytes || head.ContentType !== file.mime || digest(await store.get(key, file.bytes, signal)) !== file.sha256) {
      throw new Error(`对象存储校验失败 ${file.path}`);
    }
  }
  if (digest(await store.get(manifestKey, limits.manifestBytes, signal)) !== bundle.manifestHash) throw new Error('对象清单摘要不一致');
}

export function decodeManifest(bytes: Buffer, expectedHash: string, gameId: string, versionId: string) {
  if (bytes.length > limits.manifestBytes || digest(bytes) !== expectedHash) throw new Error('清单摘要不一致');
  const manifest = manifestSchema.parse(JSON.parse(bytes.toString('utf8')));
  if (manifest.gameId !== gameId || manifest.versionId !== versionId) throw new Error('清单版本不一致');
  if (inventoryDigest([...manifest.files].sort((first, second) => first.path < second.path ? -1 : first.path > second.path ? 1 : 0)) !== manifest.bundleSha256) {
    throw new Error('文件列表摘要不一致');
  }
  return manifest;
}
