import { z } from 'zod';
import { filmClipSchema, filmDesignSchema, filmTail, filmProperties, validateFilmClip } from './crew-film.js';
import type { FilmClip, FilmElement } from './crew-film.js';

const element = filmClipSchema.shape.elements.element;
const base = { id: element.shape.id, parent: element.shape.parent, x: element.shape.pose.shape.x, y: element.shape.pose.shape.y };
const color = element.shape.fill;
// Compact authoring format. Generic defaults remove repeated wire fields; positions,
// geometry, paths and every motion still come from the model.
export const filmDraftSchema = z.strictObject({
  title: z.string().min(1).max(80), duration: z.number().min(3).max(10),
  design: filmDesignSchema.nullable(),
  elements: z.array(z.union([
    z.strictObject({ ...base, kind: z.literal('group'), member: element.shape.member }),
    z.strictObject({ ...base, kind: z.enum(['rect', 'ellipse']), width: element.shape.width, height: element.shape.height,
      radius: element.shape.radius, fill: color, stroke: color, strokeWidth: element.shape.strokeWidth }),
    z.strictObject({ ...base, kind: z.literal('path'), path: element.shape.path, fill: color, stroke: color, strokeWidth: element.shape.strokeWidth }),
    z.strictObject({ ...base, kind: z.literal('text'), text: element.shape.text, width: element.shape.width,
      fontSize: element.shape.fontSize, fill: color, weight: element.shape.weight }),
  ])).max(24),
  tracks: z.array(z.strictObject({ target: element.shape.id, property: z.enum(filmProperties),
    ease: filmClipSchema.shape.tracks.element.shape.keys.element.shape.ease,
    keys: z.array(z.array(z.number().min(-2000).max(2000)).length(2)).min(1).max(6),
  })).min(1).max(32),
  cues: z.array(z.strictObject({ at: z.number().min(0).max(10), seq: z.number().int().positive() })).min(1).max(12),
});
export type FilmDraft = z.infer<typeof filmDraftSchema>;

export function expandFilmDraft(value: unknown, previous: FilmClip[], sequences: number[], members: ReadonlySet<string>) {
  const draft = filmDraftSchema.parse(value), { poses } = filmTail(previous);
  if (!previous.length && !draft.design) throw new Error('首段须定义主题视觉与背景色');
  if (previous.length && draft.design) throw new Error('续段沿用首段视觉设定，design 填 null');
  const added = new Set(draft.elements.map(item => item.id));
  const elements: FilmElement[] = draft.elements.map(item => {
    const result: FilmElement = { id: item.id, parent: item.parent, kind: item.kind, member: null,
      width: 0, height: 0, radius: 0, fill: 'none', stroke: 'none', strokeWidth: 2,
      path: '', text: '', fontSize: 36, weight: '600', align: 'start',
      pose: { x: item.x, y: item.y, scale: 1, rotation: 0, opacity: item.parent && added.has(item.parent) ? 1 : 0, draw: 1 } };
    if (item.kind === 'group') result.member = item.member;
    if (item.kind === 'rect' || item.kind === 'ellipse') Object.assign(result, { width: item.width, height: item.height, radius: item.radius,
      fill: item.fill, stroke: item.stroke, strokeWidth: item.strokeWidth });
    if (item.kind === 'path') Object.assign(result, { path: item.path, fill: item.fill, stroke: item.stroke, strokeWidth: item.strokeWidth });
    if (item.kind === 'text') Object.assign(result, { text: item.text, width: item.width, fontSize: item.fontSize, fill: item.fill, weight: item.weight });
    poses.set(item.id, result.pose);
    return result;
  });
  const tracks = draft.tracks.map(track => {
    const initial = poses.get(track.target);
    if (!initial) throw new Error('动画目标须为已有或新增元素');
    return { target: track.target, property: track.property, keys: [
      { at: 0, value: initial[track.property], ease: track.ease },
      ...track.keys.map(([at, value]) => ({ at, value, ease: track.ease })),
    ] };
  });
  return validateFilmClip({ title: draft.title, duration: draft.duration, ...(draft.design ? { design: draft.design } : {}),
    elements, tracks, cues: draft.cues }, previous, sequences, members);
}
