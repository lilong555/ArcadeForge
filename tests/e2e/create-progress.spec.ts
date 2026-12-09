import { expect, test } from '@playwright/test';
import type { CreateJobResponse, SSEEvent } from '@arcadeforge/contracts';
import { fixtureFilm } from '../fixtures/film';

const gameId = 'e89decc9-3624-42c3-9274-a52876e40566';
const jobId = '4505ac56-cd59-40cc-abfa-472b65babf4b';
const versionId = '7c38f8ca-b05d-401c-b515-34e88a596aae';
const oldJobId = 'ed3298d6-d9f6-4384-9d6f-6e72a11216f9';
const oldVersionId = 'cbc855f6-b7ef-4343-9971-c37e746fa051';

test('创作进度合并后台复验，完成后显示结果和试玩入口', async ({ page }) => {
  let status: CreateJobResponse['status'] = 'running';
  let serverStage = 'planning';
  await page.route('**/api/jobs', route => route.fulfill({ json: { jobs: [{ jobId, gameId, versionId, status }] } }));
  await page.addInitScript(() => {
    const host = window as Window & { progressStreams: Map<string, EventTarget> };
    host.progressStreams = new Map();
    class ProgressStream extends EventTarget {
      readonly url: string;
      constructor(url: string) { super(); this.url = url; host.progressStreams.set(url, this); }
      close() { host.progressStreams.delete(this.url); }
    }
    Object.defineProperty(window, 'EventSource', { value: ProgressStream });
  });
  const emit = (seq: number, kind: SSEEvent['kind'], stage: SSEEvent['stage'], payload?: SSEEvent['payload']) =>
    page.evaluate(event => {
      const host = window as Window & { progressStreams: Map<string, EventTarget> };
      for (const stream of host.progressStreams.values()) {
        stream.dispatchEvent(new MessageEvent('agent_event', { data: JSON.stringify(event) }));
      }
    }, { seq, jobId, kind, stage, payload, summary: '内部修复日志', createdAt: new Date().toISOString() });
  await page.route(`**/api/jobs/${jobId}/film*`, route => route.fulfill({ json: route.request().method() === 'POST' ? { jobId } : {
    status: 'ready', errorCode: null, clips: [{ id: 1, sourceSeq: 2, start: 0, clip: fixtureFilm()[0] }],
  } }));
  await page.route(`**/api/jobs/${jobId}/events?afterSeq=0`, route => route.fulfill({ json: { events: [
    { seq: 1, jobId, kind: 'crew_handoff', payload: { from: 'coordinator', to: 'architect', artifact: '设计委托', detail: '用方向键拾取光点。' } },
    { seq: 2, jobId, kind: 'crew_handoff', payload: { from: 'architect', to: 'builder', artifact: '玩法蓝图', detail: '拾取光点后获胜。' } },
  ] } }));
  await page.route('**/api/auth/session', route => route.fulfill({ json: { user: { id: 'test', displayName: '创作者', email: 'test@example.test' } } }));
  await page.route('**/api/config', route => route.fulfill({ json: { createEnabled: true } }));
  await page.route(`**/api/jobs?gameId=${gameId}`, route => route.fulfill({ json: { jobs: [
    { jobId, gameId, versionId, status, stage: serverStage, cancelRequested: false, versionNo: 3, gameTitle: '测试草稿', requestExcerpt: '做一个太空游戏' },
    { jobId: oldJobId, gameId, versionId: oldVersionId, status: 'succeeded', versionNo: 1, gameTitle: '测试草稿', requestExcerpt: '添加种晶', createdAt: '2026-12-07T12:00:00.000Z' },
  ] } }));
  await page.route(`**/api/games/${gameId}`, route => route.fulfill({ json: { id: gameId, title: '测试草稿', tags: [], status: 'draft', revision: 0 } }));
  await page.route(`**/api/games/${gameId}/chat*`, route => route.fulfill({ json: { messages: [
    { id: 'request', jobId, versionId, role: 'user', text: '做一个太空游戏', attachments: [] },
    ...(status === 'succeeded' ? [{ id: 'result', jobId, versionId, role: 'assistant', text: '已制作好太空游戏。\n修复 1：旧任务的内部诊断', attachments: [] }] : []),
  ] } }));
  await page.route(`**/api/games/${gameId}/versions`, route => route.fulfill({ json: { versions: status === 'succeeded'
    ? [{ id: versionId, versionNo: 3, status: 'ready' }, { id: oldVersionId, versionNo: 1, status: 'ready' }] : [] } }));
  const preview = page.waitForRequest(`**/api/games/${gameId}/versions/${versionId}/preview-token`);
  await page.route(`**/api/games/${gameId}/versions/${versionId}/preview-token`, route => route.fulfill({ status: 404, json: { error: { message: '测试预览' } } }));

  await page.route(`**/api/games/${gameId}/versions/${oldVersionId}/preview-token`, route => route.fulfill({ status: 404, json: { error: { message: '测试旧版本预览' } } }));

  await page.goto('/create');
  await expect(page).toHaveURL(new RegExp(`/create/${gameId}\\?job=${jobId}$`));
  const progress = page.getByRole('status').filter({ hasText: '正在' });
  await expect(progress).toHaveText('正在构思玩法');
  await page.waitForFunction(() => (window as Window & { progressStreams: Map<string, EventTarget> }).progressStreams.size === 1);
  await emit(1, 'stage_started', 'building');
  await expect(progress).toHaveText('正在制作游戏');
  const navigation = page.getByRole('navigation', { name: '主导航' });
  const composer = page.getByRole('textbox', { name: '玩法说明' });
  await composer.fill('下一轮想加一个关卡');
  await navigation.getByRole('link', { name: '游戏大厅' }).click();
  serverStage = 'building';
  await navigation.getByRole('link', { name: '创作台' }).click();
  await expect(progress).toHaveText('正在制作游戏');
  await expect(composer).toHaveValue('下一轮想加一个关卡');
  await page.waitForFunction(() => (window as Window & { progressStreams: Map<string, EventTarget> }).progressStreams.size === 1);
  await emit(2, 'stage_started', 'browser_check');
  await expect(progress).toHaveText('正在准备试玩');
  await emit(3, 'verification_failed', 'browser_check', { errors: [{ message: '内部错误' }] });
  await emit(4, 'stage_started', 'repairing');
  await emit(5, 'stage_started', 'static_check');
  await emit(4, 'stage_started', 'planning');
  await expect(progress).toHaveText('正在准备试玩');
  await expect(page.getByText(/修复|内部错误|模型请求/)).toHaveCount(0);

  await page.getByRole('button', { name: '创作现场' }).click();
  const crew = page.getByRole('dialog', { name: '创作现场' });
  const graph = crew.locator('hyperframes-player').locator('iframe').contentFrame();
  await expect(crew.getByRole('slider', { name: '直播时间轴' })).toBeEnabled({ timeout: 20000 });
  await page.waitForFunction(() => (window as Window & { progressStreams: Map<string, EventTarget> }).progressStreams.size === 2);
  await crew.getByRole('button', { name: '暂停', exact: true }).click();
  await crew.getByRole('slider', { name: '直播时间轴' }).fill('3');
  await graph.getByRole('button', { name: /^主创 ·/ }).click();
  const detail = crew.getByRole('complementary', { name: '成员详情' });
  await expect(detail).toContainText('用方向键拾取光点。');
  await emit(6, 'agent_started', 'building', { role: 'builder' });
  await emit(7, 'crew_handoff', 'static_check', { from: 'builder', to: 'verifier', artifact: '游戏候选', detail: '检查游戏并试操作。' });
  await page.setViewportSize({ width: 320, height: 700 });
  await expect(graph.locator('#film')).toHaveAttribute('data-width', '1000');
  await expect(crew.getByRole('slider', { name: '直播时间轴' })).toHaveValue('3');
  await crew.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(crew).toBeHidden();

  await page.setViewportSize({ width: 1280, height: 720 });
  status = 'succeeded';
  await emit(10, 'job_succeeded', 'finalizing', { versionId });
  await expect(page.getByText('已制作好太空游戏。')).toBeVisible();
  await expect(page.getByText(/修复|内部诊断/)).toHaveCount(0);
  await expect(page.getByRole('button', { name: '停止', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '试玩此版本' }).click();
  await expect(page.getByRole('region', { name: '草稿舞台' })).toBeFocused();
  expect((await preview).method()).toBe('POST');
  await page.getByRole('button', { name: '创作现场' }).click();
  await expect(crew.getByRole('slider', { name: '直播时间轴' })).toBeEnabled();
  await crew.getByRole('button', { name: '暂停', exact: true }).click();
  await crew.getByRole('slider', { name: '直播时间轴' }).fill('3');
  await page.setViewportSize({ width: 320, height: 700 });
  await expect(graph.locator('#film')).toHaveAttribute('data-width', '1000');
  expect(await crew.evaluate(dialog => dialog.scrollWidth <= dialog.clientWidth)).toBe(true);
  await graph.getByRole('button', { name: /^主创 ·/ }).click();
  await expect(detail).toContainText('整理创意，安排团队并交付草稿');
  await expect(detail).toContainText('用方向键拾取光点。');
  await crew.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(crew).toBeHidden();
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.getByText('任务历史', { exact: true }).click();
  await expect(page.getByRole('link', { name: /v3.*测试草稿.*草稿可试玩/ })).toHaveAttribute('aria-current', 'page');
  const previous = page.getByRole('link', { name: /v1.*测试草稿.*添加种晶/ });
  await expect(previous.locator('time')).toHaveAttribute('datetime', '2026-12-07T12:00:00.000Z');
  await previous.click();
  const versionPicker = page.getByRole('combobox', { name: '版本', exact: true });
  await expect(versionPicker).toHaveValue(oldVersionId);
  await versionPicker.selectOption(versionId);
  await navigation.getByRole('link', { name: '游戏大厅' }).click();
  await navigation.getByRole('link', { name: '创作台' }).click();
  await expect(page).toHaveURL(new RegExp(`job=${oldJobId}$`));
  await expect(versionPicker).toHaveValue(versionId);
  await expect(composer).toHaveValue('下一轮想加一个关卡');
  await page.getByRole('link', { name: '新建游戏' }).click();
  await expect(page).toHaveURL(/\/create\?new=1$/);
  await expect(composer).toHaveValue('');
});
