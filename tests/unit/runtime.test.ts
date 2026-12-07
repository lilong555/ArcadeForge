import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { gameSpecSchema, editablePath, payloadPath } from '@arcadeforge/contracts';
import { decodeManifest, digest, makeCandidate, packageBundle, runtimeHeaders, validateEditable } from '@arcadeforge/runtime';

const allowed = Buffer.from('export function createGame() { return { update() {}, render() {} }; }');
const root = new URL('../../examples/fixtures/', import.meta.url);
const catalog = JSON.parse(await readFile(new URL('catalog.json', root), 'utf8'));
const spec = gameSpecSchema.parse(catalog[0].spec);

test('限制候选编写路径、动态模块和外部资源', () => {
  assert.equal(editablePath.test('src/ship.js'), true);
  assert.equal(editablePath.test('game.js\n'), false);
  assert.equal(payloadPath.test('assets/../outside.png'), false);
  for (const code of ["export const createGame = () => import('./src/not-allowed.js');", "import 'https://example.com/a.js'; export function createGame() {}", "export function createGame() { fetch('https://example.com'); }"]) {
    assert.equal(validateEditable(new Map([['game.js', Buffer.from(code)]])).passed, false);
  }
  assert.equal(validateEditable(new Map([['game.js', allowed], ['hud.css', Buffer.from('body{background:url(https://example.com/image.png)}')]])).passed, false);
  assert.equal(validateEditable(new Map([['game.js', allowed]])).passed, true);
});

test('清单必须匹配候选文件、固定版本及原始字节摘要', async () => {
  const game = randomUUID();
  const version = randomUUID();
  const files = new Map([['game.js', allowed]]);
  const candidate = await makeCandidate(game, version, spec, files);
  files.set('game.js', Buffer.from('changed'));
  const cover = await readFile(new URL(catalog[0].cover, root));
  const bundle = packageBundle(game, version, spec, candidate.files, cover);
  assert.equal(bundle.manifest.files.find(file => file.path === 'game.js')?.sha256, digest(allowed));
  assert.equal(decodeManifest(bundle.manifestBytes, bundle.manifestHash, game, version).bundleSha256, bundle.manifest.bundleSha256);
  assert.throws(() => decodeManifest(bundle.manifestBytes, bundle.manifestHash, game, randomUUID()));
  assert.throws(() => decodeManifest(Buffer.concat([bundle.manifestBytes, Buffer.from(' ')]), bundle.manifestHash, game, version));
  assert.match(runtimeHeaders('http://127.0.0.1:4100/g/version/', 'http://localhost:3000', 'text/javascript', 'no-store')['Content-Security-Policy'], /frame-ancestors http:\/\/localhost:3000/);
});
