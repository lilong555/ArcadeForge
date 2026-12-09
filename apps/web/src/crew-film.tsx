import { useEffect, useMemo, useRef, useState } from 'react';
import { filmSequenceAt, paceFilmClips } from '@arcadeforge/contracts';
import type { CrewMember, SSEEvent, CrewFilmResponse, FilmClipRecord } from '@arcadeforge/contracts';
import { api } from './api.js';
import type { HyperframesPlayer } from '@hyperframes/player';
import filmRuntime from './crew-film-runtime.js?raw';
import gsapUrl from 'gsap/dist/gsap.min.js?url';
import runtimeUrl from '../node_modules/@hyperframes/player/dist/hyperframe.runtime.iife.js?url';
import { agentActivity, isWorking } from './crew-state.js';
import type { CrewTimeline } from './crew-state.js';
import { crewText, roleOf } from './crew-map.js';

const stamp = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
// The renderer contains no role positions or choreography; model keyframes author the film.
export function crewComposition() {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
    *{box-sizing:border-box}body{margin:0;background:#0b0c16;color:#f6f3ff;font-family:system-ui,'Microsoft YaHei',sans-serif}
    #film{width:1000px;height:700px;position:relative;overflow:hidden;background:#0b0c16}
    #film>.clip{position:absolute;inset:0;width:1000px!important;height:700px!important}svg{display:block;width:100%;height:100%}.member{cursor:pointer;outline:none;pointer-events:bounding-box}.member:focus-visible{filter:drop-shadow(0 0 5px #baffdf)}
  </style></head><body><div id="film" data-composition-id="crew-film" data-duration="1" data-width="1000" data-height="700">
    <div class="clip" data-start="0" data-duration="1" data-track-index="0"><svg viewBox="0 0 1000 700" aria-label="创作影片"><g id="world"></g></svg></div></div>
    <script src="${new URL(gsapUrl, location.href).href}"></script>
    <script>window.__timelines={'crew-film':gsap.timeline({paused:true}).to({},{duration:1})};</script>
    <script data-hyperframes-preview-runtime src="${new URL(runtimeUrl, location.href).href}"></script><script>${filmRuntime}</script></body></html>`;
}

function frameForFilm(timeline: CrewTimeline, clips: FilmClipRecord[], time: number) {
  const sequence = filmSequenceAt(clips, time);
  return [...timeline.frames].reverse().find(frame => frame.current.seq <= sequence) ?? timeline.frames[0];
}

export function CrewFilm({ jobId, events, timeline, connection }: {
  jobId: string; events: SSEEvent[]; timeline: CrewTimeline; connection: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const player = useRef<HyperframesPlayer>(null);
  const [reducedMotion, setReducedMotion] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [ready, setReady] = useState(false), [error, setError] = useState('');
  const [selected, setSelected] = useState<CrewMember>();
  const end = timeline.frames.at(-1)!;
  const active = isWorking(end.current.status);
  const [film, setFilm] = useState<CrewFilmResponse>({ status: 'pending', clips: [], errorCode: null });
  const [filmError, setFilmError] = useState('');
  const [retry, setRetry] = useState(0);
  const initialEdge = 0;
  const transport = useRef({ time: initialEdge, edge: initialEdge, following: true, playing: true, speed: 1.5 });
  const [view, setView] = useState({ ...transport.current });
  const latest = useRef({ timeline, active, connection, selected, film });
  latest.current = { timeline, active, connection, selected, film };
  const revision = useRef(0);
  const payload = useRef({ jobId, frames: timeline.frames, selected, reducedMotion, revision: 0, clips: film.clips });
  payload.current = { ...payload.current, jobId, frames: timeline.frames, selected, reducedMotion, clips: film.clips };
  const html = useMemo(() => crewComposition(), []);

  function seek() {
    const element = player.current;
    if (!element?.ready) return;
    element.seek(transport.current.time);
    element.iframeElement.contentWindow?.postMessage({ source: 'arcadeforge-clock', jobId, time: transport.current.time }, location.origin);
  }
  function publish() {
    if (!player.current?.ready) return;
    player.current.setRuntimeData('arcadeforge-crew', { ...payload.current, revision: ++revision.current });
  }
  function move(time: number, playing: boolean, following: boolean) {
    Object.assign(transport.current, { time: Math.max(0, Math.min(time, transport.current.edge)), playing, following });
    seek(); setView({ ...transport.current });
  }
  function goLive() { move(Math.max(0, transport.current.edge - 3), true, true); }

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined, cursor = 0;
    const originals: FilmClipRecord[] = [];
    setFilmError('');
    async function poll() {
      try {
        const result = await api<CrewFilmResponse>(`/jobs/${jobId}/film?afterId=${cursor}`, { signal: controller.signal });
        if (controller.signal.aborted) return;
        cursor = result.clips.at(-1)?.id ?? cursor;
        originals.push(...result.clips.filter(item => !originals.some(old => old.id === item.id)));
        setFilm(previous => ({ ...result, clips: result.clips.length ? paceFilmClips(originals) : previous.clips }));
        setFilmError('');
        if (result.status === 'ready' || result.status === 'failed') return;
      } catch {
        if (controller.signal.aborted) return;
        setFilmError('影片连接恢复中…');
      }
      timer = setTimeout(() => void poll(), 400);
    }
    void api(`/jobs/${jobId}/film`, { method: 'POST', signal: controller.signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ retry: retry > 0 }) })
      .then(poll).catch(() => { if (!controller.signal.aborted) setFilmError('影片暂时无法制作，请重试。'); });
    return () => { controller.abort(); clearTimeout(timer); };
  }, [jobId, retry]);

  useEffect(() => {
    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    const reduce = () => setReducedMotion(motion.matches);
    motion.addEventListener('change', reduce);
    return () => motion.removeEventListener('change', reduce);
  }, []);

  useEffect(() => {
    let disposed = false;
    let element: HyperframesPlayer | undefined;
    setReady(false); setError('');
    const inspect = (event: MessageEvent) => {
      if (disposed || !element || event.source !== element.iframeElement.contentWindow || event.data?.source !== 'arcadeforge-film' || event.data.jobId !== jobId) return;
      if (event.data.type === 'inspect') {
        const member = roleOf(event.data.member);
        const frame = frameForFilm(latest.current.timeline, latest.current.film.clips, transport.current.time);
        if (member && frame.crew[member] && frame.current.seq === event.data.seq) setSelected(member);
      }
      if (event.data.type === 'dismiss') setSelected(undefined);
    };
    window.addEventListener('message', inspect);
    void import('@hyperframes/player').then(() => {
      if (disposed || !host.current) return;
      element = document.createElement('hyperframes-player') as HyperframesPlayer;
      player.current = element;
      element.setAttribute('width', '1000'); element.setAttribute('height', '700');
      element.setAttribute('muted', ''); element.setAttribute('disable-click-to-play', '');
      element.setAttribute('interactive', '');
      element.addEventListener('ready', publish);
      element.addEventListener('runtimedataapplied', () => {
        if (disposed || element!.iframeElement.contentDocument?.getElementById('film')?.dataset.revision !== String(revision.current)) return;
        seek(); setReady(true); setError('');
      });
      element.addEventListener('runtimedataerror', () => { if (!disposed) setError('协作画面更新失败，请重新打开。'); });
      element.addEventListener('error', () => { if (!disposed) setError('直播画面加载失败，请重新打开。'); });
      element.setAttribute('srcdoc', html); host.current.appendChild(element);
    }).catch(() => { if (!disposed) setError('播放器加载失败，请重新打开。'); });
    return () => {
      disposed = true; window.removeEventListener('message', inspect);
      element?.pause(); element?.remove(); player.current = null;
    };
  }, [html, jobId]);

  useEffect(() => { publish(); }, [timeline, selected, reducedMotion, film.clips]);
  useEffect(() => {
    let previous = performance.now();
    let paint = previous, ui = previous, animation = 0;
    const tick = () => {
      const now = performance.now(), delta = Math.max(0, now - previous) / 1000;
      previous = now;
      const { film } = latest.current, current = transport.current;
      const last = film.clips.at(-1);
      current.edge = last ? last.start + last.clip.duration : 0;
      if (current.playing) {
        current.time = Math.min(current.edge, current.time + delta * current.speed);
        if (current.time >= current.edge - .03) {
          current.time = current.edge; current.following = true;
          if (film.status === 'ready' || film.status === 'failed') current.playing = false;
        }
      }
      if (now - paint >= 1000 / 30) { seek(); paint = now; }
      if (now - ui >= 100) { setView({ ...current }); ui = now; }
      animation = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(animation);
  }, []);

  const frame = frameForFilm(timeline, film.clips, view.time);
  const member = selected && frame.crew[selected];
  const history = selected ? events.filter(event => event.seq <= frame.current.seq).flatMap(event => {
    const activity = agentActivity(event, selected, frame.crew);
    return activity ? [{ ...activity, seq: event.seq, time: Math.max(0, (Date.parse(event.createdAt) - timeline.start) / 1000) }] : [];
  }).reverse() : [];
  const state = selected ? frame.current.states[selected] ?? '待命' : '';
  const lag = Math.max(0, view.edge - view.time);
  const buffering = view.playing && view.time >= view.edge - .03 && ['pending', 'running'].includes(film.status);
  const position = buffering ? '正在续接影片' : view.playing ? view.following ? '直播' : `距最新 ${stamp(lag)}` : `已暂停 · ${stamp(view.time)}`;
  const assigned = events.find(event => event.kind === 'crew_spawned' && event.payload?.id === selected)?.payload;
  const inputs = Array.isArray(assigned?.inputsFrom) ? assigned.inputsFrom.filter((id): id is string => typeof id === 'string') : [];

  return <section className="crew-cinema" aria-label="协作直播" data-following={view.following ? 'true' : 'false'}>
    <div className="crew-live-bar">
      <span className="crew-live-label" data-live={view.following && active && !connection ? '' : undefined}>{connection ? '连接恢复中' : position}</span>
      <span className="crew-film-current">{connection || frame.current.headline}</span>
      <span className="crew-interaction-hint">点击角色，进入工作现场</span>
    </div>
    <div className="crew-broadcast" data-inspecting={member ? '' : undefined}>
      <div className="crew-film-stage">
        <div className="crew-film-host" ref={host} style={{ aspectRatio: '1000 / 700' }} />
        {(!ready || error || !film.clips.length) && <p className="crew-film-loading" role="status">{error || filmError || (film.status === 'failed' ? '影片制作暂时中断，创作进度已保存。' : '正在制作创作影片…')}</p>}
      </div>
      {member && selected && <aside className="crew-agent-detail" aria-label="成员详情" onKeyDown={event => {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setSelected(undefined); }
      }}>
        <header><div><span className="crew-agent-kicker">{view.following ? '工作现场' : `${stamp(view.time)} 的现场`}</span><h3>{member.name}</h3></div>
          <button type="button" className="button text-button" aria-label="收起详情" onClick={() => setSelected(undefined)}>×</button></header>
        <p className="crew-agent-status"><span className="crew-indicator" data-live={selected === frame.current.working ? '' : undefined} />{state}</p>
        <p className="crew-agent-mission">{crewText(typeof assigned?.mission === 'string' ? assigned.mission : member.work)}</p>
        {typeof assigned?.acceptance === 'string' && <div className="crew-agent-goal"><span>交付目标</span><p>{crewText(assigned.acceptance)}</p></div>}
        {inputs.length > 0 && <p className="crew-agent-inputs">接续 {inputs.map(id => frame.crew[id]?.name ?? id).join('、')} 的成果</p>}
        <h4>工作足迹 <span>{history.length}</span></h4>
        <ol className="crew-agent-activity">{history.map(item => <li key={item.seq}><time>{stamp(item.time)}</time><div><strong>{item.title}</strong>{item.detail && <p>{crewText(item.detail)}</p>}</div></li>)}</ol>
        {!history.length && <p className="crew-empty">正在等待第一条活动记录</p>}
      </aside>}
    </div>
    {(film.status === 'failed' || filmError) && <p className="crew-empty" role="status">{filmError || '影片制作暂时中断，已完成内容可继续回看。'} <button className="button text-button" onClick={() => setRetry(value => value + 1)}>重试影片</button></p>}
    <div className="crew-film-controls">
      <button type="button" className="button crew-transport" disabled={!ready || !film.clips.length || Boolean(error)} aria-label={view.playing ? '暂停' : '播放'} onClick={() => {
        if (view.playing) move(transport.current.time, false, false);
        else if (view.time >= view.edge - .05) { if (['pending', 'running'].includes(film.status)) goLive(); else move(0, true, false); }
        else move(view.time, true, false);
      }}><svg viewBox="0 0 24 24" aria-hidden="true">{view.playing ? <path d="M7 5v14M17 5v14" /> : <path d="m8 5 11 7-11 7z" />}</svg></button>
      <span className="crew-film-time">{stamp(view.time)}</span>
      <input type="range" aria-label="直播时间轴" aria-valuetext={`${stamp(view.time)}，${position}`} min="0" max={Number(view.edge.toFixed(3))} step="0.001" value={Number(Math.min(view.time, view.edge).toFixed(3))} disabled={!ready || !film.clips.length}
        onChange={event => {
          const time = Number(event.target.value), atEdge = time >= transport.current.edge - .15;
          move(time, atEdge && film.status === 'ready' ? false : transport.current.playing, atEdge);
        }} />
      <button type="button" className="button crew-live-jump" data-live={view.following ? '' : undefined} aria-label={active ? '回到直播' : '跳到最新'} onClick={goLive} disabled={!ready || !film.clips.length}>
        <span />{active ? '直播' : '最新'}</button>
      <select aria-label="播放速度" value={view.speed} onChange={event => { transport.current.speed = Number(event.target.value); setView({ ...transport.current }); }}>
        <option value="0.5">0.5×</option><option value="1">1×</option><option value="1.5">1.5×</option><option value="2">2×</option>
        <option value="3">3×</option><option value="4">4×</option>
      </select>
    </div>
  </section>;
}
