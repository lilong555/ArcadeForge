import assert from 'node:assert/strict';
import test from 'node:test';
import { reviewFilm } from '../../apps/verifier/dist/film.js';

// Synthetic scene isolates browser typography measurements; real model frames have separate evidence.
function scene() {
  const element = (id, kind, x, y, props = {}) => ({ id, kind, parent: 'scene', member: null, width: 0, height: 0, radius: 0,
    fill: '#ffffff', stroke: 'none', strokeWidth: 0, path: '', text: '', fontSize: 36, weight: '600', align: 'start',
    pose: { x, y, scale: 1, rotation: 0, opacity: 1, draw: 1 }, ...props });
  return { title: '浏览器审片测试', duration: 4, design: { background: '#101010', ink: '#ffffff', accent: '#4488ff', treatment: '合成测试' },
    elements: [element('scene', 'group', 0, 0, { parent: null, pose: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 0, draw: 1 } }),
      element('subject', 'rect', 400, 220, { width: 500, height: 300, fill: '#4488ff' }),
      element('title', 'text', 60, 60, { width: 600, text: '星跃跑酷\n优化跳跃手感', fontSize: 48 }),
      element('label', 'text', 60, 550, { width: 600, text: '主创' })],
    tracks: [{ target: 'scene', property: 'opacity', keys: [{ at: 0, value: 0, ease: 'none' }, { at: .1, value: 1, ease: 'none' }] }],
    cues: [{ at: 0, seq: 1 }] };
}
const sandbox = process.env.VERIFIER_CHROMIUM_SANDBOX !== 'false';
test('浏览器审片接受清晰的主题主体、换行排版与延续末态', async () => {
  const first = scene();
  const result = await reviewFilm([first], sandbox);
  assert.equal(result.passed, true, JSON.stringify(result));
  assert.equal(result.samples, 6);
  const next = { title: '接续', duration: 4, elements: [], cues: [{ at: 0, seq: 2 }],
    tracks: [{ target: 'subject', property: 'x', keys: [{ at: 0, value: 400, ease: 'none' }, { at: 4, value: 380, ease: 'power2.inOut' }] }] };
  assert.equal((await reviewFilm([first, next], sandbox)).passed, true);
});
test('浏览器审片发现低对比、持续重叠、遮挡和越界，后续审片可恢复', async () => {
  const bad = scene(); bad.elements[2].fill = '#18283d';
  bad.elements[3].pose.x = 60; bad.elements[3].pose.y = 60;
  const result = await reviewFilm([bad], sandbox);
  assert.ok(result.issues.some(issue => issue.code === 'text_contrast' && issue.ids.includes('title')));
  assert.ok(result.issues.some(issue => issue.code === 'text_overlap'));
  const clipped = scene(); clipped.elements[3].pose.x = 970;
  assert.ok((await reviewFilm([clipped], sandbox)).issues.some(issue => issue.code === 'text_outside'));
  const covered = scene(); covered.elements.push({ ...covered.elements[1], id: 'cover', pose: { ...covered.elements[1].pose, x: 30, y: 50 } });
  assert.ok((await reviewFilm([covered], sandbox)).issues.some(issue => issue.code === 'text_obscured'));
  assert.equal((await reviewFilm([scene()], sandbox)).passed, true);
});

test('分工审片要求真实成员形体与姓名可见，并遵守出现事件时刻', async () => {
  const film = scene(); film.elements[0].member = 'coordinator';
  const cast = [{ id: 'coordinator', name: '主创', bornSeq: 0 }];
  assert.equal((await reviewFilm([film], sandbox, undefined, cast)).passed, true);
  const missing = [...cast, { id: 'agent-1', name: '手感优化', bornSeq: 1 }];
  assert.ok((await reviewFilm([film], sandbox, undefined, missing)).issues.some(issue => issue.code === 'participant_missing' && issue.ids[0] === 'agent-1'));
  const hidden = scene(); hidden.elements[0].member = 'agent-1'; hidden.elements[3].text = '手感优化';
  assert.ok((await reviewFilm([hidden], sandbox, undefined, [{ id: 'agent-1', name: '手感优化', bornSeq: 2 }])).issues.some(issue => issue.code === 'participant_missing'));
  hidden.cues[0].seq = 2;
  assert.equal((await reviewFilm([hidden], sandbox, undefined, [{ id: 'agent-1', name: '手感优化', bornSeq: 2 }])).passed, true);
});
