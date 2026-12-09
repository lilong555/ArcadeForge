import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import type { CrewFilmResponse, SSEEvent } from '@arcadeforge/contracts';
import { fixtureFilm } from '../fixtures/film';

const jobId = '6af89b9a-21b0-4c2c-a5b5-4308ace99910', gameId = '9cc82124-e29a-4fbc-85ab-1e5c9b589fc9';
const versionId = 'd8fd8719-4c2e-46f3-9a49-1cd67a73aa4c';
const base = Date.now() - 30000;
const events: SSEEvent[] = [
  { seq: 1, kind: 'job_accepted', payload: {} },
  { seq: 2, kind: 'crew_handoff', payload: { from: 'creator', to: 'coordinator', artifact: '创作请求', detail: '<img src=x onerror=alert(1)>作为文字' } },
  { seq: 3, kind: 'agent_started', payload: { role: 'coordinator' } },
  { seq: 4, kind: 'job_succeeded', payload: {} },
].map((event, i) => ({ ...event, jobId, summary: '合成测试记录', createdAt: new Date(base + i * 1000).toISOString() })) as SSEEvent[];

async function workspace(page: Page, result: () => CrewFilmResponse) {
  const job = { jobId, gameId, versionId, status: 'succeeded', stage: 'finalizing' };
  await page.route('https://**/*', route => route.abort());
  await page.route('**/api/auth/session', route => route.fulfill({ json: { user: { id: 'film-test', displayName: '创作者', email: 'film@example.test' } } }));
  await page.route('**/api/config', route => route.fulfill({ json: { createEnabled: true } }));
  await page.route('**/api/jobs*', route => route.fulfill({ json: { jobs: [job] } }));
  await page.route(`**/api/jobs/${jobId}/events?afterSeq=0`, route => route.fulfill({ json: { events } }));
  await page.route(`**/api/jobs/${jobId}/film*`, route => {
    if (route.request().method() === 'POST') return route.fulfill({ status: 202, json: { jobId } });
    const after = Number(new URL(route.request().url()).searchParams.get('afterId'));
    const value = result(); return route.fulfill({ json: { ...value, clips: value.clips.filter(clip => clip.id > after) } });
  });
  await page.route(`**/api/games/${gameId}`, route => route.fulfill({ json: { id: gameId, title: '影片测试', tags: [], status: 'draft', revision: 0 } }));
  await page.route(`**/api/games/${gameId}/chat*`, route => route.fulfill({ json: { messages: [] } }));
  await page.route(`**/api/games/${gameId}/versions`, route => route.fulfill({ json: { versions: [] } }));
  await page.goto(`/create/${gameId}?job=${jobId}`);
  await page.getByRole('button', { name: '创作现场', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '创作现场' });
  return { dialog, cinema: dialog.getByRole('region', { name: '协作直播' }),
    film: dialog.locator('hyperframes-player').locator('iframe').contentFrame(), slider: dialog.getByRole('slider', { name: '直播时间轴' }) };
}
const records = () => fixtureFilm().map((clip, i) => ({ id: i + 1, sourceSeq: (i + 1) * 2, start: i * 6, clip }));

test('连续动作跨片段接续、原播放器追加、暂停冻结与逐帧回看', async ({ page }) => {
  const all = records(); let response: CrewFilmResponse = { status: 'running', clips: [all[0]], errorCode: null };
  // The click lands in the empty space between the member's artwork and label.
  all[0].clip.elements.find(element => element.id === 'actor-name')!.pose.y = 190;
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const { dialog, film, slider } = await workspace(page, () => response);
  await expect(slider).toBeEnabled();
  expect(await film.locator('#world').locator('..').evaluate(node => node.getBoundingClientRect().width)).toBe(1000);
  await dialog.getByRole('button', { name: '暂停', exact: true }).click();
  await slider.fill('3');
  await expect(film.locator('#actor')).toHaveAttribute('transform', 'translate(270 220) rotate(0) scale(1)');
  await film.getByRole('button', { name: '主创 · 待命' }).click();
  await expect(dialog.getByRole('complementary', { name: '成员详情' })).toContainText('主创');
  await dialog.getByRole('button', { name: '收起详情' }).click();
  await film.locator('#film').evaluate(() => { (window as Window & { filmIdentity?: number }).filmIdentity = 42; });
  await film.getByRole('button', { name: '主创 · 待命' }).focus(); await page.keyboard.press('Enter');
  const detail = dialog.getByRole('complementary', { name: '成员详情' });
  await expect(detail).toContainText('<img src=x onerror=alert(1)>'); await expect(detail.locator('img')).toHaveCount(0);
  await expect(detail).not.toContainText('开始工作');
  response = { status: 'ready', clips: all, errorCode: null };
  await expect(slider).toHaveAttribute('max', '12');
  await expect(slider).toHaveValue('3');
  await expect(film.locator('#actor')).toHaveAttribute('transform', 'translate(270 220) rotate(0) scale(1)');
  expect(await film.locator('#film').evaluate(() => (window as Window & { filmIdentity?: number }).filmIdentity)).toBe(42);
  await slider.fill('5.999');
  const before = await film.locator('#actor').getAttribute('transform');
  await slider.fill('6'); await expect(film.locator('#actor')).toHaveAttribute('transform', 'translate(420 220) rotate(0) scale(1)');
  expect(before).toContain('419.95');
  await slider.fill('8'); await expect(film.locator('#actor')).toHaveAttribute('transform', 'translate(520 220) rotate(0) scale(1)');
  await expect(detail).toContainText('开始工作');
  await slider.fill('3'); await expect(film.locator('#actor')).toHaveAttribute('transform', 'translate(270 220) rotate(0) scale(1)');
  await expect(detail).not.toContainText('开始工作');
  await dialog.getByRole('combobox', { name: '播放速度' }).selectOption('2');
  await dialog.getByRole('button', { name: '播放', exact: true }).click();
  await expect.poll(() => slider.inputValue().then(Number)).toBeGreaterThan(3.5);
  await dialog.getByRole('button', { name: '暂停', exact: true }).click();
  await expect.poll(async () => Math.abs(Number(await film.locator('#film').getAttribute('data-time')) - Number(await slider.inputValue()))).toBeLessThan(.001);
  const paused = await film.locator('#actor').getAttribute('transform');
  await page.waitForTimeout(250); await expect(film.locator('#actor')).toHaveAttribute('transform', paused!);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await expect(film.locator('#film')).toHaveAttribute('data-width', '1000');
  await dialog.getByRole('button', { name: '收起详情' }).click();
  await page.keyboard.press('Escape'); await expect(dialog).toBeHidden();
  expect(errors).toEqual([]);
});

test('制作缓冲保留时间位置，后续内容到达自动连续播放，失败保留影片', async ({ page }) => {
  let response: CrewFilmResponse = { status: 'running', clips: [], errorCode: null };
  const { dialog, slider, film } = await workspace(page, () => response);
  await expect(dialog).toContainText('正在制作创作影片');
  await expect(slider).toBeDisabled();
  response = { status: 'running', clips: [records()[0]], errorCode: null };
  await expect(slider).toBeEnabled();
  await expect.poll(() => slider.inputValue().then(Number)).toBeGreaterThan(.3);
  await slider.fill('5.8');
  await expect(slider).toHaveValue('6');
  await expect(dialog).toContainText('正在续接影片');
  await expect(film.locator('#actor')).toHaveAttribute('transform', 'translate(420 220) rotate(0) scale(1)');
  response = { status: 'failed', clips: records(), errorCode: 'film_budget_exhausted' };
  await expect.poll(() => slider.inputValue().then(Number)).toBeGreaterThan(6.2);
  await expect(dialog).toContainText('已完成内容可继续回看');
  await dialog.getByRole('button', { name: '暂停', exact: true }).click();
  await slider.fill('2');
  await expect(film.locator('#actor')).toHaveAttribute('transform', 'translate(220 220) rotate(0) scale(1)');
});

test('减少动态效果使用当前片段稳定末态，保留键盘操作', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const { dialog, slider, film } = await workspace(page, () => ({ status: 'ready', clips: records(), errorCode: null }));
  await expect(slider).toBeEnabled();
  await dialog.getByRole('button', { name: '暂停', exact: true }).click();
  await slider.fill('3');
  await expect(film.locator('#actor')).toHaveAttribute('transform', 'translate(420 220) rotate(0) scale(1)');
  await film.getByRole('button', { name: '主创 · 待命' }).click();
  await expect(dialog.getByRole('complementary', { name: '成员详情' })).toBeVisible();
});


test('旧长影片默认快速播放，压缩关键帧后仍可暂停和跨段回看', async ({ page }) => {
  const all = records().map(item => ({ ...item, start: item.start * 8, clip: { ...item.clip, duration: item.clip.duration * 8,
    tracks: item.clip.tracks.map(track => ({ ...track, keys: track.keys.map(key => ({ ...key, at: key.at * 8 })) })),
    cues: item.clip.cues.map(cue => ({ ...cue, at: cue.at * 8 })),
  } }));
  const { dialog, film, slider } = await workspace(page, () => ({ status: 'ready', clips: all, errorCode: null }));
  await expect(slider).toBeEnabled();
  await expect(slider).toHaveAttribute('max', '16');
  await expect(dialog.getByRole('combobox', { name: '播放速度' })).toHaveValue('1.5');
  await dialog.getByRole('button', { name: '暂停', exact: true }).click();
  await slider.fill('4'); await expect(film.locator('#actor')).toHaveAttribute('transform', 'translate(270 220) rotate(0) scale(1)');
  await slider.fill('8'); await expect(film.locator('#actor')).toHaveAttribute('transform', 'translate(420 220) rotate(0) scale(1)');
  await slider.fill('4'); await expect(film.locator('#actor')).toHaveAttribute('transform', 'translate(270 220) rotate(0) scale(1)');
  await dialog.getByRole('combobox', { name: '播放速度' }).selectOption('4');
  await dialog.getByRole('button', { name: '播放', exact: true }).click();
  await expect.poll(() => slider.inputValue().then(Number)).toBeGreaterThan(6);
});
