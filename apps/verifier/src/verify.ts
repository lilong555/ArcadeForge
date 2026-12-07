import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import type { BrowserServer } from 'playwright';
import { limits, payloadMime } from '@arcadeforge/contracts';
import type { TestAction, VerificationReport, Viewport } from '@arcadeforge/contracts';
import { candidateDigest, checkFiles, runtimeHeaders } from '@arcadeforge/runtime';
import type { BundleFiles } from '@arcadeforge/runtime';

interface VerificationInput {
  files: BundleFiles;
  candidateHash: string;
  gameId: string;
  versionId: string;
  viewport: Viewport;
  actions: TestAction[];
}

function listen(server: Server) {
  return new Promise<number>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
  });
}

function send(response: ServerResponse, status: number, body: string) {
  response.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' }).end(body);
}

export async function verifyCandidate(input: VerificationInput, sandbox: boolean): Promise<VerificationReport> {
  const started = performance.now();
  const errors: VerificationReport['errors'] = [];
  const checks: VerificationReport['checks'] = [];
  function record(code: string, message: string, stack?: string) {
    if (errors.length >= 20) return;
    const safe = message.replace(/https?:\/\/[^\s)'"<>]+/g, '[url]').slice(0, 350);
    if (!errors.some(error => error.code === code && error.message === safe)) errors.push({ code, message: safe, stack: stack?.slice(0, 1000) });
  }
  const report: VerificationReport = { candidateHash: input.candidateHash, passed: false, durationMs: 0, errors, checks };
  const { files, gameId, versionId, viewport, actions } = input;
  try {
    checkFiles(files, ['index.html', 'style.css', 'runtime-sdk.js', 'game.js'], limits.payloadFiles - 1);
    if (files.has('cover.png') || candidateDigest(files) !== input.candidateHash) throw new Error('候选摘要不一致');
  } catch (error) {
    record('invalid_candidate', (error as Error).message);
    report.durationMs = Math.round(performance.now() - started);
    return report;
  }

  const directory = await mkdtemp(join(tmpdir(), 'arcadeforge-verify-'));
  const loadId = randomUUID();
  const allowedPath = `/g/${gameId}/v/${versionId}/`;
  const servers: Server[] = [];
  let browserServer: BrowserServer | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let expired = false;
  const execute = async () => {
    const hostServer = createServer((request, response) => {
      if (request.method !== 'GET' || request.url !== '/') return send(response, 404, 'Not Found');
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(`<!doctype html>
<html lang="zh-CN"><title>ArcadeForge Verifier</title><style>body{margin:0;background:#0a0e18}iframe{display:block;border:0;width:100vw;height:100vh}</style>
<script>
  window.arcadeEvents = [];
  addEventListener('message', event => {
    const data = event.data;
    if (event.origin === 'null' && event.source === document.querySelector('iframe')?.contentWindow && data?.protocol === 'arcadeforge-runtime'
      && data.schemaVersion === 1 && data.loadId === '${loadId}' && data.gameId === '${gameId}' && data.versionId === '${versionId}' && window.arcadeEvents.length < 500) {
      window.arcadeEvents.push({ type: data.type, payload: data.payload });
    }
  });
</script><iframe title="被验证游戏" sandbox="allow-scripts" src="${versionBase}index.html#loadId=${loadId}&amp;host=${encodeURIComponent(hostOrigin)}"></iframe></html>`);
    });
    servers.push(hostServer);
    const hostOrigin = `http://localhost:${await listen(hostServer)}`;
    const runtimeServer = createServer((request, response) => {
      const path = request.url?.startsWith(allowedPath) ? request.url.slice(allowedPath.length) : '';
      const contents = files.get(path);
      if (request.method !== 'GET' || !contents) return send(response, 404, 'Not Found');
      response.writeHead(200, runtimeHeaders(versionBase, hostOrigin, payloadMime(path), 'no-store')).end(contents);
    });
    servers.push(runtimeServer);
    const runtimeOrigin = `http://127.0.0.1:${await listen(runtimeServer)}`;
    const versionBase = `${runtimeOrigin}${allowedPath}`;
    const browserEnv: Record<string, string> = { HOME: directory, TMPDIR: directory, PATH: process.env.PATH ?? '/usr/bin:/bin' };
    if (process.env.PLAYWRIGHT_BROWSERS_PATH) browserEnv.PLAYWRIGHT_BROWSERS_PATH = process.env.PLAYWRIGHT_BROWSERS_PATH;
    const launched = await chromium.launchServer({ host: '127.0.0.1', headless: true, chromiumSandbox: sandbox, timeout: 10_000, env: browserEnv });
    if (expired) {
      await launched.kill();
      return;
    }
    browserServer = launched;
    const browser = await chromium.connect(launched.wsEndpoint(), { timeout: 5000 });
    const context = await browser.newContext({ serviceWorkers: 'block', viewport, deviceScaleFactor: 1 });
    context.setDefaultTimeout(8000);
    const page = await context.newPage();
    await context.route('**/*', async route => {
      const url = route.request().url();
      const file = url.startsWith(versionBase) ? url.slice(versionBase.length) : '';
      if (url === `${hostOrigin}/` || files.has(file)) return route.continue();
      record('blocked_request', '浏览器尝试加载候选清单之外的资源');
      return route.abort('blockedbyclient');
    });
    await context.routeWebSocket('**/*', socket => {
      record('blocked_request', '浏览器尝试连接 WebSocket');
      socket.close();
    });
    page.on('pageerror', error => record('page_error', error.message, error.stack));
    page.on('console', message => { if (message.type() === 'error') record('console_error', message.text()); });
    page.on('requestfailed', request => record('resource_failed', request.failure()?.errorText ?? '资源加载失败'));
    page.on('response', response => { if (response.status() >= 400) record('resource_failed', `资源返回 HTTP ${response.status()}`); });
    page.on('framenavigated', frame => {
      const target = frame.url().split('#')[0];
      if (target !== `${hostOrigin}/` && target !== `${versionBase}index.html`) record('unexpected_navigation', '检测到舞台导航');
    });
    await page.goto(hostOrigin, { waitUntil: 'domcontentloaded' });
    const canvas = page.frameLocator('iframe').locator('canvas');
    const signals = await page.waitForFunction(() => {
      const events = (window as unknown as { arcadeEvents: Array<{ type: string; payload: { message?: string } }> }).arcadeEvents;
      return events.find(event => event.type === 'READY' || event.type === 'ERROR');
    }, null, { timeout: 8000 }).catch(() => null);
    const event = await signals?.jsonValue();
    const ready = event?.type === 'READY';
    checks.push({ name: 'ready', passed: ready, summary: ready ? '收到匹配版本的 READY' : '未收到 READY' });
    if (!ready) {
      record('ready_failed', event?.payload.message ?? '首帧 READY 超时');
      return;
    }
    const first = await canvas.screenshot({ timeout: 5000 });
    report.firstFramePngBase64 = first.toString('base64');
    await canvas.focus();
    await page.keyboard.press('Enter');
    for (const action of actions) {
      if (action.kind === 'key_press') await page.keyboard.press(action.key);
      if (action.kind === 'key_hold') await page.keyboard.press(action.key, { delay: action.durationMs });
      if (action.kind === 'pointer_click') await canvas.click({ position: { x: action.x, y: action.y } });
    }
    await new Promise(resolve => setTimeout(resolve, 1500));
    const after = await canvas.screenshot({ timeout: 5000 });
    report.afterActionPngBase64 = after.toString('base64');
    const runtimeErrors = await page.evaluate(() => (window as unknown as { arcadeEvents: Array<{ type: string; payload: { message: string } }> })
      .arcadeEvents.filter(event => event.type === 'ERROR').map(event => event.payload.message));
    for (const message of runtimeErrors) record('runtime_error', message);
    checks.push({ name: 'interaction', passed: errors.length === 0, summary: '运行固定操作和 GameSpec 测试动作' });
  };

  try {
    await Promise.race([execute(), new Promise<never>((_, reject) => {
      timer = setTimeout(() => { expired = true; reject(new Error('浏览器验证超过 45 秒')); }, 45_000);
    })]);
  } catch (error) {
    record(expired ? 'verification_timeout' : 'browser_failed', (error as Error).message);
  } finally {
    clearTimeout(timer);
    await browserServer?.kill().catch(() => undefined);
    for (const server of servers) {
      server.closeAllConnections();
      server.close();
    }
    await rm(directory, { recursive: true, force: true });
  }
  report.passed = errors.length === 0 && Boolean(report.firstFramePngBase64 && report.afterActionPngBase64);
  report.durationMs = Math.round(performance.now() - started);
  return report;
}
