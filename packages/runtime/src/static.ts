import { parse } from 'acorn';
import type { Node } from 'acorn';
import { simple } from 'acorn-walk';
import postcss from 'postcss';
import valueParser from 'postcss-value-parser';
import { assetPath, editablePath, limits } from '@arcadeforge/contracts';
import { checkFiles } from './bundle.js';
import type { BundleFiles } from './bundle.js';

const restricted = new Set([
  'eval', 'Function', 'AsyncFunction', 'GeneratorFunction', 'WebAssembly', 'fetch', 'XMLHttpRequest', 'WebSocket',
  'EventSource', 'Worker', 'SharedWorker', 'serviceWorker', 'importScripts', 'sendBeacon', 'RTCPeerConnection',
  'WebTransport', 'localStorage', 'sessionStorage', 'indexedDB', 'cookie', 'innerHTML', 'outerHTML', 'insertAdjacentHTML',
  'postMessage', 'globalThis', 'BroadcastChannel',
]);

function parseJs(path: string, contents: string, files: BundleFiles) {
  let exported = false;
  const tree = parse(contents, { sourceType: 'module', ecmaVersion: 'latest', locations: true });
  function checkModule(source: string) {
    const prefix = path === 'game.js' ? /^\.\/src\/[A-Za-z0-9_-]+\.js$/ : /^\.\/[A-Za-z0-9_-]+\.js$/;
    if (!prefix.test(source)) throw new Error(`模块引用只支持 src/ 中的相对文件 ${source.slice(0, 100)}`);
    const absolute = path === 'game.js' ? source.slice(2) : `src/${source.slice(2)}`;
    if (!files.has(absolute)) throw new Error(`模块文件不存在 ${absolute}`);
  }
  simple(tree, {
    ImportDeclaration(node) { checkModule(String(node.source.value)); },
    ExportAllDeclaration(node) { checkModule(String(node.source.value)); },
    ExportNamedDeclaration(node) {
      if (node.source) checkModule(String(node.source.value));
      const declaration = node.declaration;
      if (declaration?.type === 'FunctionDeclaration' && declaration.id?.name === 'createGame') exported = true;
      if (declaration?.type === 'VariableDeclaration' && declaration.declarations.some(item => item.id.type === 'Identifier' && item.id.name === 'createGame')) exported = true;
      if (node.specifiers.some(item => item.exported.type === 'Identifier' && item.exported.name === 'createGame')) exported = true;
    },
    ImportExpression() { throw new Error('游戏模块不支持动态 import'); },
    Identifier(node) { if (restricted.has(node.name)) throw new Error(`禁止使用 ${node.name}`); },
    MemberExpression(node) {
      const property = node.property;
      if (property.type === 'Literal' && typeof property.value === 'string' && restricted.has(property.value)) {
        throw new Error(`禁止使用 ${property.value}`);
      }
      if (property.type === 'Identifier' && !node.computed && restricted.has(property.name)) {
        throw new Error(`禁止使用 ${property.name}`);
      }
    },
    NewExpression(node: Node) {
      const type = node as Node & { callee?: { name?: string } };
      if (type.callee?.name === 'Image') throw new Error('游戏图片须通过 sdk.images 获取');
    },
  });
  if (path === 'game.js' && !exported) throw new Error('game.js 必须显式导出 createGame');
}

function parseCss(contents: string) {
  const stylesheet = postcss.parse(contents);
  const allowed = new Set(['media', 'supports', 'keyframes', 'layer', 'container']);
  stylesheet.walkAtRules(rule => {
    if (!allowed.has(rule.name.toLowerCase()) || /[\\]/.test(rule.params)) throw new Error(`HUD CSS 不支持 @${rule.name}`);
  });
  stylesheet.walkDecls(declaration => {
    if (/[\\]/.test(declaration.value)) throw new Error('HUD CSS 不支持转义资源名');
    valueParser(declaration.value).walk(node => {
      if (node.type === 'function' && ['url', 'image-set', '-webkit-image-set'].includes(node.value.toLowerCase())) {
        throw new Error('HUD CSS 不支持资源请求，游戏素材请使用 SDK');
      }
    });
  });
}

export function validateEditable(files: BundleFiles) {
  const errors: Array<{ code: string; message: string }> = [];
  try {
    checkFiles(files, ['game.js'], limits.payloadFiles - 4);
  } catch (error) {
    errors.push({ code: 'bad_bundle', message: (error as Error).message });
  }
  for (const [path, bytes] of files) {
    if (assetPath.test(path)) continue;
    if (!editablePath.test(path)) {
      errors.push({ code: 'invalid_path', message: `工作区路径不受支持 ${path.slice(0, 120)}` });
      continue;
    }
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      if (path.endsWith('.js')) parseJs(path, text, files);
      else parseCss(text);
    } catch (error) {
      errors.push({ code: 'static_check', message: `${path} ${String((error as Error).message).slice(0, 350)}` });
    }
    if (errors.length >= 12) break;
  }
  return { passed: errors.length === 0, errors };
}
