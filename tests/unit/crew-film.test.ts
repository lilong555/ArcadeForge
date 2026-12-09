import assert from 'node:assert/strict';
import test from 'node:test';
import { filmSequenceAt, filmTail, validateFilmClip, paceFilmClips } from '../../packages/contracts/src/crew-film.ts';
import { expandFilmDraft } from '@arcadeforge/contracts';
import { filmEvents } from '../../apps/worker/src/film-events.ts';
import type { SSEEvent } from '@arcadeforge/contracts';
import { fixtureFilm } from '../fixtures/film.ts';

test('连续影片继承末态并把叙事时间绑定到真实事件', () => {
  const [a, b] = fixtureFilm(), members = new Set(['coordinator']);
  validateFilmClip(a, [], [1, 2], members);
  validateFilmClip(b, [a], [3, 4], members);
  assert.equal(filmTail([a, b]).poses.get('actor')?.x, 720);
  const clips = [{ id: 1, sourceSeq: 2, start: 0, clip: a }, { id: 2, sourceSeq: 4, start: 6, clip: b }];
  assert.equal(filmSequenceAt(clips, 5.99), 2);
  assert.equal(filmSequenceAt(clips, 6), 3);
  assert.equal(filmSequenceAt(clips, 10), 4);
  const bad = structuredClone(b); bad.tracks[0].keys[0].value = 0;
  assert.throws(() => validateFilmClip(bad, [a], [3, 4], members), /末态/);
});

test('拒绝跳变、编造事件、重复轨道、脚本与超出时间轴的动作', () => {
  const [a, b] = fixtureFilm(), members = new Set(['coordinator']);
  const check = (edit: (clip: typeof a) => void, previous: typeof a[] = []) => {
    const value = structuredClone(previous.length ? b : a); edit(value);
    assert.throws(() => validateFilmClip(value, previous, previous.length ? [3, 4] : [1, 2], members));
  };
  check(clip => { clip.elements[0].pose.opacity = 1; });
  check(clip => { clip.elements[0].member = 'agent-8'; });
  check(clip => { clip.cues[1].seq = 500; });
  check(clip => { clip.elements[1].path = '<script>alert(1)</script>'; });
  check(clip => { clip.tracks.push(clip.tracks[0]); });
  check(clip => { clip.tracks[1].keys[1].at = 7; });
  check(clip => { clip.tracks[1].keys[1].value = 120; });
  check(clip => { clip.elements = a.elements; }, [a]);
});


test('紧凑编排自动继承原姿态，快速动作维持可定位的连续轨道', () => {
  const [a] = fixtureFilm();
  const draft = { title: '快速接续', duration: 4, design: null, elements: [],
    tracks: [{ target: 'actor', property: 'x', ease: 'power3.out', keys: [[.4, 500], [2, 700]] }], cues: [{ at: .1, seq: 3 }] };
  const clip = expandFilmDraft(draft, [a], [3], new Set(['coordinator']));
  assert.equal(clip.tracks[0].keys[0].value, 420);
  assert.equal(clip.tracks[0].keys[0].at, 0);
  assert.equal(clip.duration, 4);
  assert.throws(() => expandFilmDraft({ ...draft, tracks: [{ ...draft.tracks[0], keys: [[0, 200]] }] }, [a], [3], new Set(['coordinator'])));
  assert.throws(() => expandFilmDraft({ ...draft, tracks: [{ ...draft.tracks[0], target: 'imaginary' }] }, [a], [3], new Set(['coordinator'])));
});

test('旧长片段压缩为8秒，保留接缝末态、事件顺序与稳定追加', () => {
  const [a, b] = fixtureFilm();
  const longer = (clip: typeof a) => ({ ...clip, duration: 48,
    tracks: clip.tracks.map(track => ({ ...track, keys: track.keys.map(key => ({ ...key, at: key.at * 8 })) })),
    cues: clip.cues.map(cue => ({ ...cue, at: cue.at * 8 })),
  });
  const records = [{ id: 1, sourceSeq: 2, start: 0, clip: longer(a) }, { id: 2, sourceSeq: 4, start: 48, clip: longer(b) }];
  const fast = paceFilmClips(records);
  assert.deepEqual(fast.map(item => [item.start, item.clip.duration]), [[0, 8], [8, 8]]);
  assert.deepEqual(paceFilmClips(records.slice(0, 1))[0], fast[0]);
  assert.deepEqual(filmTail(fast.map(item => item.clip)).poses, filmTail(records.map(item => item.clip)).poses);
  assert.equal(filmSequenceAt(fast, 8), 3);
  assert.equal(records[0].clip.duration, 48);
});

test('压缩重复成功操作，保留交接、失败和最新源游标', () => {
  const events = Array.from({ length: 100 }, (_, index) => ({ seq: index + 1, jobId: 'example', kind: 'tool_completed',
    summary: '读取', createdAt: '', payload: { agentId: 'agent-1', name: 'read_file', code: 'ok' } })) as SSEEvent[];
  events[50] = { ...events[50], kind: 'crew_handoff', payload: { from: 'agent-1', to: 'coordinator', artifact: '代码' } };
  events[80].payload = { ...events[80].payload, code: 'invalid_file' };
  events[99].kind = 'job_succeeded';
  const batch = filmEvents(events);
  assert.ok(batch.length < 10);
  assert.deepEqual(batch.map(event => event.seq), [50, 51, 80, 81, 99, 100]);
  assert.equal(batch.at(-1)?.kind, 'job_succeeded');
});

test('协作素材保留真实职责、交接与成员出现顺序，动态专家身份优先', async () => {
  const { filmTeam } = await import('../../apps/worker/src/film-team.ts');
  const events = [
    { seq: 1, kind: 'crew_handoff', payload: { from: 'creator', to: 'coordinator', artifact: '创作请求', detail: '改善手感' } },
    { seq: 2, kind: 'crew_spawned', payload: { id: 'agent-1', name: '跳跃优化', mission: '改善落地响应', inputsFrom: [] } },
    { seq: 3, kind: 'crew_handoff', payload: { from: 'coordinator', to: 'agent-1', artifact: '任务委托', detail: '改善落地响应' } },
    { seq: 4, kind: 'agent_started', payload: { role: 'builder', agentId: 'agent-1' } },
    { seq: 5, kind: 'crew_handoff', payload: { from: 'agent-1', to: 'verifier', artifact: '游戏候选', detail: '检查实际操作' } },
  ] as unknown as SSEEvent[];
  const team = filmTeam(events, 2);
  assert.equal(team.members.find(member => member.id === 'agent-1')?.mission, '改善落地响应');
  assert.equal(team.members.find(member => member.id === 'agent-1')?.status, '工作中');
  assert.ok(!team.members.some(member => member.id === 'builder'));
  assert.deepEqual(team.requiredMembers.map(member => member.id), ['coordinator', 'agent-1', 'verifier']);
  assert.equal(team.requiredMembers.find(member => member.id === 'verifier')?.bornSeq, 5);
  assert.deepEqual(team.handoffs.map(handoff => handoff.seq), [3, 5]);
  assert.deepEqual(filmTeam(events.slice(0, 1), 0).requiredMembers.map(member => member.id), ['creator', 'coordinator']);
});
