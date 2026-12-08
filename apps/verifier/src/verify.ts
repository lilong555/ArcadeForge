import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import type { BrowserServer } from 'playwright';
import { hasGameplayAssertion, limits, payloadMime, runtimeMessageSchema } from '@arcadeforge/contracts';
import type { RuntimeMessage, TestAction, VerificationReport, Viewport } from '@arcadeforge/contracts';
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
  let loadId = randomUUID();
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
      window.arcadeEvents.push(data);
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
    // Keep the SDK frame loop and browser timers on the same controlled clock.
    // Native input still reaches the sandboxed canvas; IPC and rendering costs do not advance gameplay.
    const clockStart = Date.now();
    await page.clock.install({ time: clockStart });
    await page.clock.pauseAt(clockStart + 1000);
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
    async function events() {
      const raw = await page.evaluate(() => (window as unknown as { arcadeEvents: unknown[] }).arcadeEvents);
      const valid: RuntimeMessage[] = [];
      for (const value of raw) {
        const parsed = runtimeMessageSchema.safeParse(value);
        if (!parsed.success || parsed.data.loadId !== loadId || parsed.data.gameId !== gameId || parsed.data.versionId !== versionId) {
          record('invalid_runtime_message', '游戏返回了格式或版本不匹配的运行事件');
          continue;
        }
        valid.push(parsed.data);
        if (parsed.data.type === 'ERROR') record('runtime_error', parsed.data.payload.message);
      }
      return valid;
    }
    const state = (messages: RuntimeMessage[]) => {
      let score: number | undefined, outcome: 'win' | 'lose' | undefined;
      for (const event of messages) {
        if (event.type === 'SCORE') score = event.payload.score;
        if (event.type === 'GAME_OVER') { outcome = event.payload.outcome; score = event.payload.score ?? score; }
      }
      return { score, outcome };
    };
    const frames = () => page.clock.runFor(16);
    async function waitReady(restart: boolean) {
      const signal = await page.waitForFunction(() => (window as unknown as { arcadeEvents: RuntimeMessage[] }).arcadeEvents
        .some(event => event.type === 'READY' || event.type === 'ERROR'), null, { timeout: 8000 }).catch(() => null);
      if (signal) { await signal.dispose(); await frames(); }
      const messages = await events();
      const ready = messages.some(event => event.type === 'READY') && !messages.some(event => event.type === 'ERROR');
      const ended = state(messages).outcome !== undefined;
      checks.push({ name: restart ? 'restart_ready' : 'ready', passed: ready && !ended,
        summary: ready && !ended ? (restart ? '重新加载收到新实例的 READY' : '收到匹配版本的 READY') : ended ? '操作前游戏已结束' : '未收到可用的 READY' });
      if (!ready || ended) record(ended ? 'ended_before_input' : 'ready_failed', ended ? '游戏在玩家开始前已上报结算，请在实际达成目标后结束游戏' : '游戏启动失败或 READY 超时');
      return ready && !ended;
    }
    async function play(restart: boolean) {
      const prefix = restart ? '重开后 · ' : '';
      await canvas.focus();
      await page.keyboard.press('Enter');
      await frames();
      // Some existing designs include the same platform start action as their first step.
      const steps = actions[0]?.kind === 'key_press' && actions[0].key === 'Enter' ? actions.slice(1) : actions;
      for (const [index, action] of steps.entries()) {
        if (expired) return false;
        const step = `${prefix}第 ${index + 1} 步`;
        let summary = '', passed = true;
        try {
          if (action.kind === 'key_press') { await page.keyboard.press(action.key); await frames(); summary = `按下 ${action.key}`; }
          if (action.kind === 'key_hold') {
            await page.keyboard.down(action.key);
            try { await page.clock.runFor(action.durationMs); }
            finally { await page.keyboard.up(action.key); }
            await frames(); summary = `按住 ${action.key} ${action.durationMs} ms`;
          }
          if (action.kind === 'pointer_click') {
            const box = await canvas.boundingBox();
            if (!box || action.x >= viewport.width || action.y >= viewport.height) throw new Error('试玩坐标超出画布');
            await page.mouse.click(box.x + action.x * box.width / viewport.width, box.y + action.y * box.height / viewport.height);
            await frames(); summary = `点击 (${action.x}, ${action.y})`;
          }
          if (action.kind === 'wait') { await page.clock.runFor(action.durationMs); summary = `等待 ${action.durationMs} ms`; }
          if (action.kind === 'expect_score' || action.kind === 'expect_game_over') {
            let observed = state(await events());
            const matches = () => action.kind === 'expect_score' ? (observed.score !== undefined && observed.score >= action.minimum) : observed.outcome === action.outcome;
            for (let elapsed = 0; !matches() && elapsed < 1800 && !expired && !errors.length; elapsed += 50) {
              await page.clock.runFor(50);
              observed = state(await events());
            }
            passed = matches();
            summary = action.kind === 'expect_score'
              ? `期望分数 ≥ ${action.minimum}，实际${observed.score ?? '尚未上报'}`
              : `期望${action.outcome === 'win' ? '胜利' : '失败'}结算，实际${observed.outcome === 'win' ? '胜利' : observed.outcome === 'lose' ? '失败' : '尚未上报'}`;
            if (!passed) record('gameplay_expectation_failed', `${step}：${summary}。请检查达成条件、操作响应和 sdk.${action.kind === 'expect_score' ? 'score' : 'gameOver'} 调用。`);
          }
          await events();
        } catch (error) {
          passed = false; summary = (error as Error).message;
          record('action_failed', `${step}：${summary}`);
        }
        checks.push({ name: `${restart ? 'restart_' : ''}step_${index + 1}`, passed: passed && !errors.length, summary: `${step}：${summary}` });
        if (!passed || errors.length) return false;
      }
      return true;
    }

    if (!await waitReady(false)) return;
    const initial = state(await events());
    const first = await canvas.screenshot({ timeout: 5000 });
    report.firstFramePngBase64 = first.toString('base64');
    const played = await play(false);
    await page.clock.runFor(1500);
    const after = await canvas.screenshot({ timeout: 5000 });
    report.afterActionPngBase64 = after.toString('base64');
    await events();
    checks.push({ name: 'interaction', passed: played && errors.length === 0,
      summary: hasGameplayAssertion(actions) ? '按真实操作核对预期分数或胜负结果' : '完成基础操作检查；该旧版本尚未声明玩法结果断言' });
    if (!played || errors.length) return;

    loadId = randomUUID();
    await page.reload({ waitUntil: 'domcontentloaded' });
    if (!await waitReady(true)) return;
    const reset = state(await events());
    const resetPassed = reset.score === initial.score && reset.outcome === undefined;
    checks.push({ name: 'restart_reset', passed: resetPassed, summary: resetPassed ? '重开后的分数与首局初始值一致，结算状态已清空' : '重开后的初始分数或结算状态与首局不同' });
    if (!resetPassed) { record('restart_state_failed', '重新开始后请恢复初始分数与待开始状态'); return; }
    const replayed = await play(true);
    await events();
    checks.push({ name: 'restart', passed: replayed && errors.length === 0, summary: replayed ? '重新开始后再次完成相同试玩路径' : '重新开始后的试玩路径需要调整' });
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
