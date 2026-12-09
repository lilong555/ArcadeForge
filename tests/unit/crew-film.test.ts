import assert from 'node:assert/strict';
import test from 'node:test';
import { filmSequenceAt, filmTail, validateFilmClip } from '../../packages/contracts/src/crew-film.ts';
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
