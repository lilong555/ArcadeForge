import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import type { JobStatus, SSEEvent } from '@arcadeforge/contracts';

const jobId = '6af89b9a-21b0-4c2c-a5b5-4308ace99910';
const gameId = '9cc82124-e29a-4fbc-85ab-1e5c9b589fc9';
const versionId = 'd8fd8719-4c2e-46f3-9a49-1cd67a73aa4c';
type FilmHost = Window & { crewStreams: Set<EventTarget>; filmDeliveries: string[] };

test.beforeEach(async ({ page }) => {
  await page.route('https://**/*', route => route.abort());
  await page.addInitScript(() => {
    const host = window as FilmHost;
    host.crewStreams = new Set(); host.filmDeliveries = [];
    document.addEventListener('runtimedataapplied', () => host.filmDeliveries.push('applied'), true);
    document.addEventListener('runtimedataerror', () => host.filmDeliveries.push('error'), true);
    class CrewStream extends EventTarget {
      constructor() { super(); host.crewStreams.add(this); }
      close() { host.crewStreams.delete(this); }
    }
    Object.defineProperty(window, 'EventSource', { value: CrewStream });
  });
});

async function workspace(page: Page, getJob: () => object, getEvents: () => SSEEvent[]) {
  await page.route('**/api/auth/session', route => route.fulfill({ json: { user: { id: 'film-test', displayName: '创作者', email: 'film@example.test' } } }));
  await page.route('**/api/config', route => route.fulfill({ json: { createEnabled: true } }));
  await page.route('**/api/jobs', route => route.fulfill({ json: { jobs: [getJob()] } }));
  await page.route(`**/api/jobs?gameId=${gameId}`, route => route.fulfill({ json: { jobs: [getJob()] } }));
  await page.route(`**/api/jobs/${jobId}/events?afterSeq=0`, route => route.fulfill({ json: { events: getEvents() } }));
  await page.route(`**/api/games/${gameId}`, route => route.fulfill({ json: { id: gameId, title: '光路', tags: [], status: 'draft', revision: 0 } }));
  await page.route(`**/api/games/${gameId}/chat*`, route => route.fulfill({ json: { messages: [] } }));
  await page.route(`**/api/games/${gameId}/versions`, route => route.fulfill({ json: { versions: [] } }));
  await page.goto(`/create/${gameId}?job=${jobId}`);
  await page.getByRole('button', { name: '创作现场', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '创作现场' });
  await expect(dialog.getByRole('slider', { name: '直播时间轴' })).toBeEnabled({ timeout: 20000 });
  return { dialog, cinema: dialog.getByRole('region', { name: '协作直播' }),
    film: dialog.locator('hyperframes-player').locator('iframe').contentFrame(), slider: dialog.getByRole('slider', { name: '直播时间轴' }) };
}

test('同一直播画面按真实时间回放，暂停保留画面并支持键盘查看成员', async ({ page }) => {
  const base = Date.now() - 30000;
  const inputs: Array<[number, SSEEvent['kind'], Record<string, unknown>]> = [
    [0, 'job_accepted', {}],
    [1, 'crew_handoff', { from: 'creator', to: 'coordinator', artifact: '创作请求', detail: '做一个镜面解谜游戏。' }],
    [4, 'crew_spawned', { id: 'agent-1', name: '光路设计师', mission: '设计镜面反射规则', acceptance: '给出可通关的路线', capability: 'design', inputsFrom: [] }],
    [5, 'crew_handoff', { from: 'coordinator', to: 'agent-1', artifact: '任务委托', detail: '<img src=x onerror=alert(1)> 作为文字展示。' }],
    [6, 'agent_started', { role: 'architect', agentId: 'agent-1' }],
    [10, 'tool_completed', { role: 'architect', agentId: 'agent-1', name: 'submit_design', code: 'ok' }],
    [12, 'agent_finished', { role: 'architect', agentId: 'agent-1', status: 'succeeded' }],
    [14, 'crew_handoff', { from: 'agent-1', to: 'coordinator', artifact: '玩法蓝图', detail: '旋转镜面让光线抵达终点。' }],
    [20, 'job_succeeded', {}],
  ];
  const events: SSEEvent[] = inputs.map(([time, kind, payload], index) => ({ kind, payload, seq: index + 1, jobId, summary: '协作记录', createdAt: new Date(base + time * 1000).toISOString() }));
  const { dialog, cinema, film, slider } = await workspace(page, () => ({ jobId, gameId, versionId, status: 'succeeded', stage: 'finalizing' }), () => events);
  await expect(film.locator('#heading')).toHaveText('草稿已交付');
  await expect(dialog.getByRole('button', { name: '观看协作影片' })).toHaveCount(0);
  await expect(slider).toHaveValue('20');
  await slider.fill('7');
  await expect(cinema).toHaveAttribute('data-following', 'false');
  await expect(film.locator('#heading')).toHaveText('光路设计师正在工作');
  await expect(film.locator('#route')).toContainText('主创 → 光路设计师');
  await film.getByRole('button', { name: '光路设计师 · 工作中' }).focus();
  await page.keyboard.press('Enter');
  const detail = dialog.getByRole('complementary', { name: '成员详情' });
  await expect(detail).toContainText('设计镜面反射规则');
  await expect(detail).toContainText('<img src=x onerror=alert(1)>');
  await expect(detail.locator('img')).toHaveCount(0);
  await expect(detail).not.toContainText('提交玩法蓝图');
  const before = await film.locator('#world').getAttribute('style');
  await slider.fill('16'); await slider.fill('7');
  await expect(film.locator('#world')).toHaveAttribute('style', before!);
  await expect(detail).not.toContainText('提交玩法蓝图');
  await slider.fill('2');
  await expect(detail).toHaveCount(0);
  await expect(film.locator('#node-agent-1')).toHaveAttribute('aria-hidden', 'true');
  await dialog.getByRole('combobox', { name: '播放速度' }).selectOption('2');
  await dialog.getByRole('button', { name: '播放', exact: true }).click();
  await expect.poll(() => slider.inputValue().then(Number)).toBeGreaterThan(2);
  await dialog.getByRole('button', { name: '暂停', exact: true }).click();
  const paused = await slider.inputValue();
  await page.waitForTimeout(250);
  await expect(slider).toHaveValue(paused);
  await dialog.getByRole('button', { name: '跳到最新', exact: true }).click();
  await expect(slider).toHaveValue('20');
  await expect(film.locator('#heading')).toHaveText('草稿已交付');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(film.locator('#film')).toHaveAttribute('data-width', '620');
  await expect(slider).toBeEnabled();
  await film.getByRole('button', { name: '光路设计师 · 已完成' }).click();
  await expect(detail).toBeVisible();
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await dialog.getByRole('button', { name: '收起详情' }).click();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});

for (const terminal of ['succeeded', 'failed', 'canceled'] as const) {
  test(`直播交互、暂停与追赶最新，${terminal} 终态和连接恢复`, async ({ page }) => {
    let status: JobStatus = 'running';
    const base = Date.now() - 20000;
    const events: SSEEvent[] = [{ jobId, seq: 1, kind: 'job_accepted', summary: '开始', createdAt: new Date(base).toISOString() }];
    const { dialog, cinema, film, slider } = await workspace(page, () => ({ jobId, gameId, versionId, status, stage: 'building' }), () => events);
    const errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
    const emit = async (kind: SSEEvent['kind'], payload: Record<string, unknown>, at?: number, stage: SSEEvent['stage'] = 'building') => {
      const event: SSEEvent = { jobId, seq: events.length + 1, kind, payload, stage, summary: '实时验收', createdAt: new Date(at === undefined ? Date.now() : base + at * 1000).toISOString() };
      events.push(event);
      await page.evaluate(event => { for (const stream of (window as FilmHost).crewStreams) stream.dispatchEvent(new MessageEvent('agent_event', { data: JSON.stringify(event) })); }, event);
    };
    await expect(cinema).toHaveAttribute('data-following', 'true');
    await expect(film.locator('#heading')).toHaveText('等待团队接手');
    await expect.poll(() => page.evaluate(() => (window as FilmHost).filmDeliveries)).toContain('applied');
    if (terminal === 'succeeded') {
      const start = await slider.inputValue().then(Number);
      await page.waitForTimeout(11000);
      await expect.poll(() => slider.inputValue().then(Number)).toBeGreaterThan(start + 10);
      expect(await page.evaluate(() => (window as FilmHost).filmDeliveries)).not.toContain('error');
    }
    await film.locator('#film').evaluate(() => { (window as Window & { samePlayer?: boolean }).samePlayer = true; });
    await page.waitForFunction(() => (window as FilmHost).crewStreams.size === 2);
    await emit('crew_handoff', { from: 'creator', to: 'coordinator', artifact: '创作请求', detail: '做个光路游戏' }, 1);
    await emit('crew_spawned', { id: 'agent-1', name: '光路制作', capability: 'code', mission: '实现光线反射', acceptance: '可以通关', inputsFrom: [] }, 4);
    await emit('crew_handoff', { from: 'coordinator', to: 'agent-1', artifact: '任务委托', detail: '先完成光线交互' }, 5);
    await emit('agent_started', { role: 'builder', agentId: 'agent-1' }, 6);
    await expect(film.locator('#heading')).toHaveText('光路制作正在工作');
    await film.getByRole('button', { name: '光路制作 · 工作中' }).click();
    const detail = dialog.getByRole('complementary', { name: '成员详情' });
    await expect(detail).toContainText('实现光线反射');
    await emit('tool_completed', { role: 'builder', agentId: 'agent-1', name: 'patch_file', path: 'game.js', code: 'ok' });
    await expect(detail).toContainText('调整现有游戏'); await expect(detail).toContainText('game.js');
    await expect(cinema).toHaveAttribute('data-following', 'true');
    await dialog.getByRole('button', { name: '暂停', exact: true }).click();
    const frozen = await slider.inputValue();
    const sequence = await film.locator('#film').getAttribute('data-sequence');
    await page.waitForTimeout(250);
    await emit('tool_completed', { role: 'builder', agentId: 'agent-1', name: 'run_static_check', code: 'ok' });
    await expect(slider).toHaveValue(frozen);
    await expect(film.locator('#film')).toHaveAttribute('data-sequence', sequence!);
    await expect(detail).not.toContainText('检查游戏文件');
    await dialog.getByRole('button', { name: '收起详情' }).click();
    await slider.fill('2');
    await expect(film.locator('#node-agent-1')).toHaveAttribute('aria-hidden', 'true');
    await expect(film.locator('#heading')).not.toContainText('光路制作');
    await dialog.getByRole('button', { name: '回到直播', exact: true }).click();
    await expect(film.locator('#heading')).toHaveText('光路制作正在工作');
    // Resume a delayed cursor at 2x; reaching the edge automatically rejoins live.
    await slider.fill(String(Math.round((Number(await slider.getAttribute('max')) - 1) * 1000) / 1000));
    await dialog.getByRole('combobox', { name: '播放速度' }).selectOption('2');
    await expect(cinema).toHaveAttribute('data-following', 'true', { timeout: 6000 });
    await page.evaluate(() => { for (const stream of (window as FilmHost).crewStreams) { const s = stream as EventSource; s.onerror?.call(s, new Event('error')); } });
    await expect(dialog.locator('.crew-live-label')).toHaveText('连接恢复中');
    await page.evaluate(() => { for (const stream of (window as FilmHost).crewStreams) { const s = stream as EventSource; s.onopen?.call(s, new Event('open')); } });
    await expect(dialog.locator('.crew-live-label')).toHaveText('直播');
    await emit('agent_finished', { role: 'builder', agentId: 'agent-1', status: 'succeeded' });
    await emit('crew_handoff', { from: 'agent-1', to: 'verifier', artifact: '游戏候选', detail: '开始验证' });
    await emit('stage_started', {}, undefined, 'browser_check');
    await expect(film.locator('#heading')).toHaveText('试玩测试正在工作');
    await emit('verification_passed', { checks: [
      { name: 'step_2', passed: true, summary: '第 2 步：期望胜利结算，实际胜利' },
      { name: 'restart', passed: true, summary: '重新开始后再次完成相同试玩路径' },
    ] });
    await film.getByRole('button', { name: /^试玩测试 ·/ }).click();
    await expect(detail).toContainText('期望胜利结算，实际胜利');
    await expect(detail).toContainText('重新开始后再次完成相同试玩路径');
    expect(await film.locator('#film').evaluate(() => (window as Window & { samePlayer?: boolean }).samePlayer)).toBe(true);
    status = terminal; await emit(`job_${terminal}`, {});
    await expect(film.locator('#film')).toHaveAttribute('data-status', terminal);
    await expect(film.locator('[data-working="true"]')).toHaveCount(0);
    await expect(film.locator('#heading')).toHaveText({ succeeded: '草稿已交付', failed: '本轮创作未完成', canceled: '本轮创作已停止' }[terminal]);
    await expect(dialog.getByRole('button', { name: '播放', exact: true })).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(film.locator('#film')).toHaveAttribute('data-width', '620');
    await expect(slider).toBeEnabled();
    await expect(film.locator('#film')).toHaveAttribute('data-status', terminal);
    await dialog.getByRole('button', { name: '关闭', exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as FilmHost).crewStreams.size)).toBe(0);
    expect(errors).toEqual([]);
  });
}

test('毫秒级委托事件保留入场与连线动画，暂停和回看定位到相同画面', async ({ page }) => {
  const base = Date.now() - 15000;
  const inputs: Array<[number, SSEEvent['kind'], Record<string, unknown>]> = [
    [0, 'job_accepted', {}],
    [.5, 'crew_handoff', { from: 'creator', to: 'coordinator', artifact: '创作请求', detail: '做个星星跳跃游戏' }],
    [.51, 'agent_started', { role: 'coordinator' }],
    [3, 'agent_finished', { role: 'coordinator', status: 'succeeded' }],
    [3.004, 'crew_spawned', { id: 'agent-1', name: '跳跃设计', mission: '设计星星与跳跃', acceptance: '星星可达', capability: 'design', inputsFrom: [] }],
    [3.006, 'crew_handoff', { from: 'coordinator', to: 'agent-1', artifact: '任务委托', detail: '设计首跳' }],
    [3.008, 'stage_started', {}],
    [3.012, 'agent_started', { role: 'architect', agentId: 'agent-1' }],
    [12, 'job_succeeded', {}],
  ];
  const events: SSEEvent[] = inputs.map(([time, kind, payload], index) => ({ kind, payload, seq: index + 1, jobId,
    summary: '批次事件', createdAt: new Date(base + time * 1000).toISOString() }));
  const { dialog, film, slider } = await workspace(page, () => ({ jobId, gameId, versionId, status: 'succeeded', stage: 'finalizing' }), () => events);
  await slider.fill('3.2');
  await expect(film.locator('#heading')).toHaveText('跳跃设计正在工作');
  const snapshot = () => film.locator('#film').evaluate(element => ({
    opacity: Number(getComputedStyle(element.querySelector('#node-agent-1')!).opacity),
    world: element.querySelector('#world')!.getAttribute('transform'),
    packets: [...element.querySelectorAll('#packets circle')].map(packet => ({
      x: packet.getAttribute('cx'), y: packet.getAttribute('cy'), opacity: Number(getComputedStyle(packet).opacity),
    })),
  }));
  const first = await snapshot();
  expect(first.opacity).toBeGreaterThan(0);
  expect(first.opacity).toBeLessThan(1);
  expect(first.packets.some(packet => packet.opacity > 0)).toBe(true);
  await slider.fill('3.55');
  const later = await snapshot();
  expect(later.opacity).toBeGreaterThan(first.opacity);
  expect(later.world).not.toBe(first.world);
  expect(later.packets).not.toEqual(first.packets);
  await slider.fill('3.2');
  expect(await snapshot()).toEqual(first);
  await film.getByRole('button', { name: '跳跃设计 · 工作中' }).click();
  await expect(dialog.getByRole('complementary', { name: '成员详情' })).toContainText('设计星星与跳跃');
  expect(await snapshot()).toEqual(first);
  await page.waitForTimeout(250);
  expect(await snapshot()).toEqual(first);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(async () => (await snapshot()).opacity).toBe(1);
  expect((await snapshot()).packets.every(packet => packet.opacity === 0)).toBe(true);
});
