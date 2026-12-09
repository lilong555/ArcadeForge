import { z } from 'zod';

const id = z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/);
const member = z.string().regex(/^(creator|coordinator|verifier|architect|builder|repairer|visual_critic|agent-[1-8])$/);
const color = z.string().regex(/^(#[a-fA-F0-9]{6}|none)$/);
export const filmDesignSchema = z.strictObject({
  background: z.string().regex(/^#[a-fA-F0-9]{6}$/),
  ink: z.string().regex(/^#[a-fA-F0-9]{6}$/),
  accent: z.string().regex(/^#[a-fA-F0-9]{6}$/),
  treatment: z.string().min(1).max(180),
});
export const filmProperties = ['x', 'y', 'scale', 'rotation', 'opacity', 'draw'] as const;
const pose = z.strictObject({ x: z.number().min(-2000).max(2000), y: z.number().min(-1400).max(1400),
  scale: z.number().min(.05).max(8), rotation: z.number().min(-720).max(720), opacity: z.number().min(0).max(1), draw: z.number().min(0).max(1) });
export const filmClipSchema = z.strictObject({
  title: z.string().min(1).max(80), duration: z.number().min(3).max(60),
  design: filmDesignSchema.optional(),
  // New objects only. Existing objects and their final poses are inherited across clips.
  elements: z.array(z.strictObject({
    id, parent: id.nullable(), member: member.nullable(), kind: z.enum(['group', 'rect', 'ellipse', 'path', 'text']),
    width: z.number().min(0).max(1000), height: z.number().min(0).max(700), radius: z.number().min(0).max(350),
    fill: color, stroke: color, strokeWidth: z.number().min(0).max(12),
    path: z.string().max(2400).regex(/^[MmLlHhVvCcSsQqTtAaZz0-9.,\s+-]*$/),
    text: z.string().max(100), fontSize: z.number().min(18).max(80), weight: z.enum(['400', '600', '700']),
    align: z.enum(['start', 'middle', 'end']), pose,
  })).max(48),
  tracks: z.array(z.strictObject({
    target: id, property: z.enum(filmProperties),
    keys: z.array(z.strictObject({ at: z.number().min(0).max(60), value: z.number().min(-2000).max(2000),
      ease: z.enum(['none', 'power1.inOut', 'power2.inOut', 'power3.out', 'power3.in', 'sine.inOut']) })).min(2).max(20),
  })).min(1).max(96),
  cues: z.array(z.strictObject({ at: z.number().min(0).max(60), seq: z.number().int().positive() })).min(1).max(80),
});
export type FilmClip = z.infer<typeof filmClipSchema>;
export type FilmElement = FilmClip['elements'][number];
export type FilmPose = FilmElement['pose'];
export interface FilmClipRecord { id: number; sourceSeq: number; start: number; clip: FilmClip }
export interface CrewFilmResponse { status: 'pending' | 'running' | 'ready' | 'failed'; clips: FilmClipRecord[]; errorCode: string | null }
export const cameraPose: FilmPose = { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1, draw: 1 };

export function filmTail(clips: FilmClip[]) {
  const elements = new Map<string, FilmElement>(), poses = new Map<string, FilmPose>([['camera', { ...cameraPose }]]);
  for (const clip of clips) {
    for (const element of clip.elements) { elements.set(element.id, element); poses.set(element.id, { ...element.pose }); }
    for (const track of clip.tracks) poses.get(track.target)![track.property] = track.keys.at(-1)!.value;
  }
  return { elements, poses };
}

// Checks the append contract without evaluating generated code.
export function validateFilmClip(value: unknown, previous: FilmClip[], sequences: number[], members: ReadonlySet<string>): FilmClip {
  const clip = filmClipSchema.parse(value), { elements, poses } = filmTail(previous);
  if (elements.size + clip.elements.length > 900) throw new Error('影片元素预算已用尽');
  for (const element of clip.elements) {
    if (element.id === 'camera' || elements.has(element.id)) throw new Error('元素 ID 必须全片唯一');
    if (element.parent && elements.get(element.parent)?.kind !== 'group') throw new Error('父元素须为已存在的 group');
    if (element.member && !members.has(element.member)) throw new Error('角色须来自实际事件');
    if ((!element.parent || !clip.elements.some(parent => parent.id === element.parent)) && element.pose.opacity !== 0) throw new Error('新画面元素须从透明开始并在时间轴中入场');
    elements.set(element.id, element); poses.set(element.id, { ...element.pose });
  }
  const properties = new Set<string>();
  if (previous.length && clip.tracks.some(track => track.target === 'camera' && track.property === 'opacity')) throw new Error('场景始终延续，镜头保持可见');
  let movement = false;
  for (const track of clip.tracks) {
    const initial = poses.get(track.target), key = `${track.target}.${track.property}`;
    if (!initial || properties.has(key)) throw new Error('每个元素属性使用一条有效轨道');
    properties.add(key);
    if (track.keys[0].at !== 0 || Math.abs(track.keys[0].value - initial[track.property]) > .0001) throw new Error('首关键帧须延续上一段末态');
    for (const [index, frame] of track.keys.entries()) {
      if (frame.at > clip.duration || (index && frame.at <= track.keys[index - 1].at)) throw new Error('关键帧须在片段内按时间递增');
      if (['opacity', 'draw'].includes(track.property) && (frame.value < 0 || frame.value > 1)) throw new Error('透明度与绘制进度范围为 0–1');
      if (track.property === 'scale' && (frame.value < .05 || frame.value > 8)) throw new Error('缩放范围为 .05–8');
      if (index && ['x', 'y', 'rotation', 'draw'].includes(track.property) && Math.abs(frame.value - track.keys[index - 1].value) > .1
        && frame.at - track.keys[index - 1].at >= .2) movement = true;
    }
  }
  if (!movement) throw new Error('影片须包含持续的动作、绘制或镜头运动');
  let seq = 0, at = -1;
  for (const cue of clip.cues) {
    if (!sequences.includes(cue.seq) || cue.seq <= seq || cue.at < at || cue.at >= clip.duration) throw new Error('叙事时间须对应顺序真实事件');
    seq = cue.seq; at = cue.at;
  }
  if (seq !== sequences.at(-1)) throw new Error('影片须呈现本批最新真实事件');
  return clip;
}

export function filmSequenceAt(clips: FilmClipRecord[], time: number) {
  let sequence = 0;
  for (const item of clips) {
    if (item.start > time) break;
    for (const cue of item.clip.cues) if (item.start + cue.at <= time) sequence = cue.seq;
  }
  return sequence;
}

// Legacy long clips retain their paths and end poses on the faster viewing clock.
export function paceFilmClips(records: FilmClipRecord[]): FilmClipRecord[] {
  let start = 0;
  return records.map(record => {
    const duration = record.clip.duration > 10 ? 8 : record.clip.duration;
    const ratio = duration / record.clip.duration;
    const result = { ...record, start, clip: { ...record.clip, duration,
      tracks: record.clip.tracks.map(track => ({ ...track, keys: track.keys.map(key => ({ ...key, at: key.at * ratio })) })),
      cues: record.clip.cues.map(cue => ({ ...cue, at: cue.at * ratio })),
    } };
    start += duration;
    return result;
  });
}
