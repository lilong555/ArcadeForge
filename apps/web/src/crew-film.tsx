import { useEffect, useMemo, useRef, useState } from 'react';
import type { CrewMember, SSEEvent } from '@arcadeforge/contracts';
import type { HyperframesPlayer } from '@hyperframes/player';
import filmRuntime from './crew-film-runtime.js?raw';
import gsapUrl from 'gsap/dist/gsap.min.js?url';
import runtimeUrl from '../node_modules/@hyperframes/player/dist/hyperframe.runtime.iife.js?url';
import { agentActivity, frameAt, isWorking } from './crew-state.js';
import type { CrewTimeline } from './crew-state.js';
import { crewText, roleOf } from './crew-map.js';

const stamp = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
// Buffer the normal 500 ms SSE polling interval so an arriving handoff starts on screen.
const liveDelay = 1;

// The marked, local runtime stays recognizable after Vite hashes its filename.
export function crewComposition(narrow: boolean) {
  const width = narrow ? 620 : 1000, height = narrow ? 740 : 640;
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
    *{box-sizing:border-box}body{margin:0;background:#0b0c16;color:#f6f3ff;font-family:system-ui,'Microsoft YaHei',sans-serif}
    #film{width:${width}px;height:${height}px;position:relative;overflow:hidden;background:radial-gradient(ellipse at 40% 35%,#49326f69,transparent 60%),#0b0c16}
    #film:before{content:'';position:absolute;inset:0;pointer-events:none;background-image:radial-gradient(#bda1ee28 1px,transparent 1px);background-size:24px 24px}
    .brand{position:absolute;top:28px;left:32px;font-size:15px;letter-spacing:3px;color:#b6a4df}.brand b{color:#b4f1df}
    .canvas{position:absolute;inset:0;width:100%;height:100%}.route{fill:none;stroke:#807196;stroke-width:1.5;pointer-events:none}
    .node{cursor:pointer;outline:none}.hit{fill:transparent}.face{fill:#201d33;stroke:#a68bc7;stroke-width:1.4}.halo{fill:none;stroke:#ac95da44;stroke-width:1}
    .node:hover .halo,.node:focus-visible .halo,.node[data-selected="true"] .halo{stroke:#baffdf;stroke-width:3}
    .node path{fill:none;stroke:#d4c1ff;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round;pointer-events:none}
    .node text{font-size:${narrow ? 19 : 16}px;fill:#e7dff5;paint-order:stroke;stroke:#10101b;stroke-width:6;stroke-linejoin:round;pointer-events:none}
    .node .node-state{font-size:13px;fill:#a5efd7}.node[data-working="true"] .face{fill:#19463d;stroke:#a7f6d9}
    #packets{filter:drop-shadow(0 0 7px #8affd9);pointer-events:none}
    .caption{position:absolute;left:32px;right:${narrow ? 32 : 292}px;bottom:34px;pointer-events:none}
    #route{font-size:${narrow ? 18 : 16}px;color:#a6f0d9;line-height:1.5}
    h1{font-size:${narrow ? 32 : 36}px;font-weight:650;line-height:1.2;margin:10px 0;letter-spacing:-.7px}
    p{font-size:${narrow ? 20 : 18}px;line-height:1.55;color:#c4bbd8;margin:0;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
    #proof{position:absolute;right:32px;bottom:${narrow ? 204 : 40}px;width:${narrow ? 180 : 230}px;display:flex;gap:8px;pointer-events:none}
    #proof figure{margin:0;flex:1;min-width:0}#proof img{display:block;width:100%;border:1px solid #514165;border-radius:6px}#proof figcaption{font-size:12px;color:#b9f2dc;margin-top:4px}
  </style></head><body><div id="film" data-composition-id="crew-film" data-duration="1" data-width="${width}" data-height="${height}">
    <div class="clip" data-start="0" data-duration="1" data-track-index="0">
      <div class="brand"><b>✦</b> ARCADEFORGE / 创作现场</div>
      <svg class="canvas" viewBox="0 0 ${width} ${height}" aria-label="协作直播画面"><g id="world"></g></svg>
      <div id="proof"></div><div class="caption"><div id="route"></div><h1 id="heading"></h1><p id="detail"></p></div>
    </div></div><script src="${new URL(gsapUrl, location.href).href}"></script>
    <script>window.__timelines={'crew-film':gsap.timeline({paused:true}).to({},{duration:1})};</script>
    <script data-hyperframes-preview-runtime src="${new URL(runtimeUrl, location.href).href}"></script><script>${filmRuntime}</script></body></html>`;
}

export function CrewFilm({ jobId, events, timeline, connection }: {
  jobId: string; events: SSEEvent[]; timeline: CrewTimeline; connection: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const player = useRef<HyperframesPlayer>(null);
  const [narrow, setNarrow] = useState(() => matchMedia('(max-width: 650px)').matches);
  const [reducedMotion, setReducedMotion] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [ready, setReady] = useState(false), [error, setError] = useState('');
  const [selected, setSelected] = useState<CrewMember>();
  const end = timeline.frames.at(-1)!;
  const active = isWorking(end.current.status);
  const initialEdge = active ? Math.max(0, (Date.now() - timeline.start) / 1000 - liveDelay) : end.at;
  const transport = useRef({ time: initialEdge, edge: initialEdge, following: true, playing: active, speed: 1 });
  const [view, setView] = useState({ ...transport.current });
  const latest = useRef({ timeline, active, connection, selected });
  latest.current = { timeline, active, connection, selected };
  const revision = useRef(0);
  const payload = useRef({ jobId, frames: timeline.frames, selected, reducedMotion, revision: 0, duration: Math.max(1, end.at + 1, active ? 660 : 0) });
  payload.current = { ...payload.current, jobId, frames: timeline.frames, selected, reducedMotion, duration: Math.max(1, end.at + 1, active ? 660 : 0) };
  const html = useMemo(() => crewComposition(narrow), [narrow]);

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
  function goLive() { move(transport.current.edge, latest.current.active, true); }

  useEffect(() => {
    const media = matchMedia('(max-width: 650px)'), motion = matchMedia('(prefers-reduced-motion: reduce)');
    const resize = () => setNarrow(media.matches), reduce = () => setReducedMotion(motion.matches);
    media.addEventListener('change', resize); motion.addEventListener('change', reduce);
    return () => { media.removeEventListener('change', resize); motion.removeEventListener('change', reduce); };
  }, []);

  useEffect(() => {
    let disposed = false;
    let element: HyperframesPlayer | undefined;
    setReady(false); setError('');
    const inspect = (event: MessageEvent) => {
      if (disposed || !element || event.source !== element.iframeElement.contentWindow || event.data?.source !== 'arcadeforge-film' || event.data.jobId !== jobId) return;
      if (event.data.type === 'inspect') {
        const member = roleOf(event.data.member);
        const frame = frameAt(latest.current.timeline.frames, transport.current.time);
        if (member && frame.crew[member] && frame.current.seq === event.data.seq) setSelected(member);
      }
      if (event.data.type === 'dismiss') setSelected(undefined);
    };
    window.addEventListener('message', inspect);
    void import('@hyperframes/player').then(() => {
      if (disposed || !host.current) return;
      element = document.createElement('hyperframes-player') as HyperframesPlayer;
      player.current = element;
      element.setAttribute('width', narrow ? '620' : '1000'); element.setAttribute('height', narrow ? '740' : '640');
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
  }, [html, narrow, jobId]);

  useEffect(() => { publish(); }, [timeline, selected, reducedMotion]);
  useEffect(() => {
    let previous = performance.now();
    let paint = previous, ui = previous, animation = 0;
    const tick = () => {
      const now = performance.now(), delta = Math.max(0, now - previous) / 1000;
      previous = now;
      const { timeline, active, connection } = latest.current, current = transport.current;
      const end = timeline.frames.at(-1)!;
      current.edge = active ? connection ? current.edge : Math.max(0, (Date.now() - timeline.start) / 1000 - liveDelay) : end.at;
      if (current.following) { current.time = current.edge; current.playing = active; }
      else if (current.playing) {
        current.time = Math.min(current.edge, current.time + delta * current.speed);
        if (current.time >= current.edge - .03) { current.time = current.edge; current.following = true; current.playing = active; }
      }
      if (now - paint >= 1000 / 30) { seek(); paint = now; }
      if (now - ui >= 100) { setView({ ...current }); ui = now; }
      animation = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(animation);
  }, []);

  const frame = frameAt(timeline.frames, view.time);
  const member = selected && frame.crew[selected];
  const history = selected ? events.filter(event => event.seq <= frame.current.seq).flatMap(event => {
    const activity = agentActivity(event, selected, frame.crew);
    return activity ? [{ ...activity, seq: event.seq, time: Math.max(0, (Date.parse(event.createdAt) - timeline.start) / 1000) }] : [];
  }).reverse() : [];
  const state = selected ? frame.current.states[selected] ?? '待命' : '';
  const lag = Math.max(0, view.edge - view.time);
  const position = view.following ? active ? '直播' : '已结束' : view.playing ? `距最新 ${stamp(lag)}` : `已暂停 · ${stamp(view.time)}`;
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
        <div className="crew-film-host" ref={host} style={{ aspectRatio: narrow ? '620 / 740' : '1000 / 640' }} />
        {(!ready || error) && <p className="crew-film-loading" role="status">{error || '正在连接创作现场…'}</p>}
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
    <div className="crew-film-controls">
      <button type="button" className="button crew-transport" disabled={!ready || Boolean(error)} aria-label={view.playing ? '暂停' : '播放'} onClick={() => {
        if (view.playing) move(view.time, false, false);
        else if (view.time >= view.edge - .05) { if (active) goLive(); else move(0, true, false); }
        else move(view.time, true, false);
      }}><svg viewBox="0 0 24 24" aria-hidden="true">{view.playing ? <path d="M7 5v14M17 5v14" /> : <path d="m8 5 11 7-11 7z" />}</svg></button>
      <span className="crew-film-time">{stamp(view.time)}</span>
      <input type="range" aria-label="直播时间轴" aria-valuetext={`${stamp(view.time)}，${position}`} min="0" max={Number(view.edge.toFixed(3))} step="0.001" value={Number(Math.min(view.time, view.edge).toFixed(3))} disabled={!ready}
        onChange={event => {
          const time = Number(event.target.value), atEdge = time >= transport.current.edge - .15;
          move(time, atEdge ? active : transport.current.playing, atEdge);
        }} />
      <button type="button" className="button crew-live-jump" data-live={view.following ? '' : undefined} aria-label={active ? '回到直播' : '跳到最新'} onClick={goLive} disabled={!ready}>
        <span />{active ? '直播' : '最新'}</button>
      <select aria-label="播放速度" value={view.speed} onChange={event => { transport.current.speed = Number(event.target.value); setView({ ...transport.current }); }}>
        <option value="0.5">0.5×</option><option value="1">1×</option><option value="1.5">1.5×</option><option value="2">2×</option>
      </select>
    </div>
  </section>;
}
