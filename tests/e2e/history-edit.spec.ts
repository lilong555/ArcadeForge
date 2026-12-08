import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import type { ChatMessage, CreateJobRequest } from '@arcadeforge/contracts';

// Mock data exercises browser state only. Model and database acceptance is recorded separately.
const gameId = 'b1000000-0000-4000-8000-000000000001';
const id = (kind: number, index: number) => `b${kind}000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
const assetId = id(5, 1);
const attachment = { assetId, usage: '玩法规则', kind: 'document' as const, originalName: 'rules.txt' };
const messages: ChatMessage[] = [1, 2, 3].flatMap(index => [
  { id: id(3, index), role: 'user' as const, text: ['最初要求：做一个躲陨石游戏', `旧要求：加入星星。${'星星散布在深蓝色天空，飞船接近时发出光芒，拾取后显示得分。'.repeat(4)}`, '后续要求：加入蓝色护盾'][index - 1], attachments: index === 2 ? [attachment] : [],
    jobId: id(1, index), versionId: id(2, index), baseVersionId: index > 1 ? id(2, index - 1) : null, versionNo: index,
    parentMessageId: index > 1 ? id(4, index - 1) : null, historyFrom: null, createdAt: '2026-12-08T01:00:00Z' },
  { id: id(4, index), role: 'assistant' as const, text: `已完成第 ${index} 版草稿。`, attachments: [], jobId: id(1, index), versionId: id(2, index),
    baseVersionId: index > 1 ? id(2, index - 1) : null, versionNo: index, parentMessageId: id(3, index), historyFrom: null, createdAt: '2026-12-08T01:01:00Z' },
]);

async function studio(page: Page, failFirst = false) {
  const branches = new Map([1, 2, 3].map(index => [id(1, index), messages.slice(0, index * 2)]));
  const jobs = [3, 2, 1].map(index => ({ jobId: id(1, index), gameId, versionId: id(2, index), versionNo: index,
    baseVersionId: index > 1 ? id(2, index - 1) : null, baseVersionNo: index > 1 ? index - 1 : null, status: 'succeeded',
    historyFrom: null as CreateJobRequest['historyFrom'] | null, gameTitle: '星际漫游', requestExcerpt: messages[(index - 1) * 2].text }));
  const versions = [3, 2, 1].map(index => ({ id: id(2, index), versionNo: index, status: 'ready', gameSpec: { title: '星际漫游' } }));
  const submissions: CreateJobRequest[] = [];
  const queries: string[] = [];
  await page.route('**/api/auth/session', route => route.fulfill({ json: { user: { id: 'history-user', displayName: '创作者' } } }));
  await page.route('**/api/config', route => route.fulfill({ json: { createEnabled: true } }));
  await page.route(`**/api/games/${gameId}`, route => route.fulfill({ json: { id: gameId, title: '星际漫游', status: 'draft', tags: [], revision: 0 } }));
  await page.route(`**/api/jobs?gameId=${gameId}`, route => route.fulfill({ json: { jobs } }));
  await page.route(`**/api/games/${gameId}/versions`, route => route.fulfill({ json: { versions } }));
  await page.route(`**/api/games/${gameId}/versions/*/preview-token`, route => route.fulfill({ status: 404, json: { error: { message: '回归预览占位' } } }));
  await page.route(`**/api/games/${gameId}/chat*`, route => {
    const query = new URL(route.request().url()).searchParams;
    const jobId = query.get('jobId') ?? id(1, 3);
    queries.push(jobId);
    const branch = branches.get(jobId) ?? [];
    const offset = Number(query.get('offset') ?? 0);
    return route.fulfill({ json: { messages: branch.slice(offset, offset + 2), nextOffset: offset + 2 < branch.length ? offset + 2 : null } });
  });
  await page.route('**/api/jobs', async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { jobs } });
    const body = route.request().postDataJSON() as CreateJobRequest;
    submissions.push(body);
    if (failFirst && submissions.length === 1) return route.fulfill({ status: 503, json: { error: { message: '暂时断线，请重试' } } });
    const index = jobs.length + 1;
    const source = messages.find(item => item.id === body.historyFrom?.messageId)!;
    const parentId = body.historyFrom?.mode === 'edit' ? source.parentMessageId : source.id;
    const baseVersionId = body.historyFrom?.mode === 'edit' ? source.baseVersionId : source.versionId;
    const ancestors = parentId ? messages.slice(0, messages.findIndex(item => item.id === parentId) + 1) : [];
    const result = { jobId: id(1, index), gameId, versionId: id(2, index), status: 'succeeded' };
    const user: ChatMessage = { ...messages[0], id: id(3, index), text: body.message, parentMessageId: parentId, baseVersionId,
      jobId: result.jobId, versionId: result.versionId, versionNo: index, historyFrom: body.historyFrom ?? null,
      attachments: body.assets.map(asset => ({ ...attachment, ...asset })) };
    branches.set(result.jobId, [...ancestors, user, { ...user, id: id(4, index), role: 'assistant', text: '新分支已完成。', parentMessageId: user.id, attachments: [], historyFrom: null }]);
    jobs.unshift({ ...result, versionNo: index, baseVersionId, baseVersionNo: versions.find(version => version.id === baseVersionId)?.versionNo ?? null,
      historyFrom: body.historyFrom ?? null, gameTitle: '星际漫游', requestExcerpt: body.message });
    versions.unshift({ id: result.versionId, versionNo: index, status: 'ready', gameSpec: { title: '星际漫游' } });
    return route.fulfill({ status: 202, json: result });
  });
  await page.goto(`/create/${gameId}?job=${id(1, 3)}`);
  await expect(page.getByRole('article', { name: '主创回复 · v3', exact: true })).toBeVisible();
  return { submissions, queries };
}

test('历史编辑恢复原文与附件，跨导航和刷新保留，取消还原未发送草稿', async ({ page }) => {
  const { queries, submissions } = await studio(page);
  const input = page.getByRole('textbox', { name: '玩法说明' });
  const picker = page.getByRole('combobox', { name: '版本', exact: true });
  const start = page.getByRole('region', { name: '历史创作起点' });
  await input.fill('尚未发送的创意');
  const old = page.getByRole('article', { name: '你的要求 · v2', exact: true });
  await old.getByRole('button', { name: '编辑', exact: true }).click();
  await expect(old).toHaveAttribute('data-history-selected', 'true');
  await expect(input).toHaveValue(messages[2].text);
  await expect(page.locator('.attachment-list')).toContainText('rules.txt');
  await expect(start).toContainText('基于 v1');
  await expect(picker).toHaveValue(id(2, 1));
  await expect(picker).toBeDisabled();
  await input.fill('把旧要求改成加入金色星星');
  await old.getByRole('button', { name: '编辑', exact: true }).click();
  await expect(input).toHaveValue('把旧要求改成加入金色星星');
  const nav = page.getByRole('navigation', { name: '主导航' });
  await nav.getByRole('link', { name: '游戏大厅' }).click();
  await nav.getByRole('link', { name: '创作台' }).click();
  await expect(input).toHaveValue('把旧要求改成加入金色星星');
  await expect(start).toContainText('基于 v1');
  await page.reload();
  await expect(input).toHaveValue('把旧要求改成加入金色星星');
  await expect(page.locator('.attachment-list')).toContainText('rules.txt');
  expect(await page.locator('.conversation').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.locator('.conversation').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(page.getByRole('button', { name: '保存并重新生成', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await expect(input).toHaveValue('尚未发送的创意');
  await expect(page.locator('.attachment-list')).toHaveCount(0);
  await expect(picker).toHaveValue(id(2, 3));
  await expect(old).toContainText('旧要求：加入星星');
  expect(submissions).toHaveLength(0);

  await page.getByRole('article', { name: '你的要求 · v1', exact: true }).getByRole('button', { name: '编辑', exact: true }).click();
  await expect(start).toContainText('从最初的创意开始');
  await expect(picker).toHaveValue('');
  await page.reload();
  await expect(picker).toHaveValue('');
  await expect(page.getByText('这次从最初的创意开始，生成后在这里试玩。')).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.locator('.conversation').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await expect(input).toHaveValue('尚未发送的创意');
  expect(submissions).toHaveLength(0);
  expect(queries.filter(value => value === id(1, 3)).length).toBeGreaterThanOrEqual(3);
});

test('编辑提交失败可重发，成功切换新分支，原分支可打开并从回复继续', async ({ page }) => {
  const { submissions } = await studio(page, true);
  const input = page.getByRole('textbox', { name: '玩法说明' });
  const old = page.getByRole('article', { name: '你的要求 · v2', exact: true });
  await old.getByRole('button', { name: '编辑', exact: true }).click();
  await input.fill('旧要求改成加入流星');
  const send = page.getByRole('button', { name: '保存并重新生成', exact: true });
  expect(submissions).toHaveLength(0);
  await send.click();
  await expect(page.getByRole('alert')).toContainText('暂时断线，请重试');
  await expect(input).toHaveValue('旧要求改成加入流星');
  await send.click();
  await expect(page).toHaveURL(new RegExp(`job=${id(1, 4)}$`));
  await expect(page.getByRole('article', { name: '你的要求 · v4', exact: true })).toContainText('旧要求改成加入流星');
  await expect(page.getByRole('article')).toHaveCount(4);
  await expect(page.locator('.chat-log').getByText('后续要求：加入蓝色护盾', { exact: true })).toHaveCount(0);
  await expect(input).toHaveValue('');
  expect(submissions[0].clientRequestId).toBe(submissions[1].clientRequestId);
  expect(submissions[1].historyFrom).toEqual({ messageId: id(3, 2), mode: 'edit' });
  expect(submissions[1].baseVersionId).toBeUndefined();
  expect(submissions[1].assets).toEqual([{ assetId, usage: '玩法规则' }]);
  await page.getByText('任务历史', { exact: true }).click();
  await expect(page.getByRole('link', { name: /v4.*改写分支 · 基于 v1/ })).toHaveAttribute('aria-current', 'page');
  await page.getByRole('link', { name: /v3.*后续要求：加入蓝色护盾/ }).click();
  await expect(page.getByRole('article')).toHaveCount(6);
  await expect(old).toContainText('旧要求：加入星星');
  await page.getByRole('article', { name: '主创回复 · v2', exact: true }).getByRole('button', { name: '从这里继续' }).click();
  await expect(page.getByRole('region', { name: '历史创作起点' })).toContainText('基于 v2');
  await expect(input).toHaveValue('');
  await input.fill('从第二版增加计时奖励');
  await page.getByRole('button', { name: '继续创作', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`job=${id(1, 5)}$`));
  await expect(page.getByRole('article', { name: '你的要求 · v5', exact: true })).toContainText('从第二版增加计时奖励');
  await expect(page.getByRole('article', { name: '主创回复 · v2', exact: true })).toBeVisible();
  await expect(page.locator('.chat-log').getByText('后续要求：加入蓝色护盾', { exact: true })).toHaveCount(0);
  expect(submissions.at(-1)?.historyFrom).toEqual({ messageId: id(4, 2), mode: 'continue' });
});
