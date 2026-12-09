import type { FilmClip, FilmElement } from '@arcadeforge/contracts';
// Synthetic animation for renderer regressions; production always uses model output.
export function fixtureElement(id: string, patch: Partial<FilmElement> = {}): FilmElement {
  return { id, parent: null, member: null, kind: 'group', width: 0, height: 0, radius: 0, fill: '#b6a4ff', stroke: 'none', strokeWidth: 0,
    path: '', text: '', fontSize: 28, weight: '600', align: 'start', pose: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 0, draw: 1 }, ...patch };
}
export function fixtureFilm(): FilmClip[] {
  return [
    { title: '合成测试：创意交接', duration: 6, elements: [
      fixtureElement('actor', { member: 'coordinator', pose: { x: 120, y: 220, scale: 1, rotation: 0, opacity: 0, draw: 1 } }),
      fixtureElement('actor-body', { parent: 'actor', kind: 'rect', width: 180, height: 100, radius: 20, pose: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1, draw: 1 } }),
      fixtureElement('actor-name', { parent: 'actor', kind: 'text', text: '主创', fill: '#101019', pose: { x: 50, y: 35, scale: 1, rotation: 0, opacity: 1, draw: 1 } }),
    ], tracks: [
      { target: 'actor', property: 'opacity', keys: [{ at: 0, value: 0, ease: 'none' }, { at: 1, value: 1, ease: 'none' }] },
      { target: 'actor', property: 'x', keys: [{ at: 0, value: 120, ease: 'none' }, { at: 6, value: 420, ease: 'none' }] },
    ], cues: [{ at: 0, seq: 1 }, { at: 2, seq: 2 }] },
    { title: '合成测试：持续处理', duration: 6, elements: [], tracks: [
      { target: 'actor', property: 'x', keys: [{ at: 0, value: 420, ease: 'none' }, { at: 6, value: 720, ease: 'none' }] },
    ], cues: [{ at: 0, seq: 3 }, { at: 4, seq: 4 }] },
  ];
}
