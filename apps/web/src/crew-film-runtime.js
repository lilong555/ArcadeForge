/* global gsap */
// One scene is sought by event time for both live viewing and DVR playback.
const film = document.getElementById('film');
const world = document.getElementById('world');
const width = Number(film.dataset.width), height = Number(film.dataset.height);
const svgNS = 'http://www.w3.org/2000/svg';
const nodes = new Map(), routes = new Map();
const places = [[.18, .25], [.18, .68], [.82, .25], [.82, .68], [.34, .09], [.66, .09], [.34, .9], [.66, .9]];
let data, visible, currentTime = 0, requestedTime, sceneKey = '', scene = gsap.timeline({ paused: true });
const clock = { time: 0 };
window.__timelines['crew-film'].clear().to(clock, { time: 1, duration: 1, ease: 'none', onUpdate: () => renderAt(requestedTime ?? clock.time) });

function element(tag, attributes = {}, text, svg = false) {
  const node = svg ? document.createElementNS(svgNS, tag) : document.createElement(tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
  if (text !== undefined) node.textContent = text;
  return node;
}
function point(id, member) {
  const index = /^agent-([1-8])$/.exec(id);
  const fixed = { creator: [.5, .08], coordinator: [.5, .43], verifier: [.5, .83] };
  const p = index ? places[Number(index[1]) - 1] : fixed[id] ?? member.position;
  return { x: 75 + p[0] * (width - 150), y: 104 + p[1] * (height - (width < 700 ? 360 : 300)) };
}
function addNode(id, member) {
  const p = point(id, member);
  const node = element('g', { id: `node-${id}`, 'data-member': id, class: 'node', role: 'button', tabindex: -1, transform: `translate(${p.x} ${p.y})` }, undefined, true);
  const mark = element('svg', { x: -13, y: -13, width: 26, height: 26, viewBox: '0 0 24 24' }, undefined, true);
  mark.append(element('path', { d: member.icon }, undefined, true));
  node.append(element('circle', { class: 'hit', r: 43 }, undefined, true), element('circle', { class: 'halo', r: 36 }, undefined, true),
    element('circle', { class: 'face', r: 28 }, undefined, true), mark,
    element('text', { y: 51, 'text-anchor': 'middle' }, member.name.length > 10 ? `${member.name.slice(0, 9)}…` : member.name, true),
    element('text', { y: 72, class: 'node-state', 'text-anchor': 'middle' }, '', true));
  world.append(node); nodes.set(id, node);
}
function routeFor(handoff, crew) {
  const a = point(handoff.from, crew[handoff.from]), b = point(handoff.to, crew[handoff.to]);
  return element('path', { class: 'route', d: `M${a.x},${a.y} Q${(a.x + b.x) / 2 + (b.y - a.y) * .16},${(a.y + b.y) / 2 - (b.x - a.x) * .16} ${b.x},${b.y}` }, undefined, true);
}
const packet = element('circle', { id: 'packet', r: 5 }, undefined, true);
world.append(packet);
function camera(frame) {
  if (!['pending', 'running'].includes(frame.current.status)) return { x: 0, y: 0, scale: 1 };
  const last = frame.handoffs.at(-1);
  const ids = frame.current.working ? [frame.current.working, 'coordinator'] : last ? [last.from, last.to] : [];
  const points = ids.filter(id => frame.crew[id]).map(id => point(id, frame.crew[id]));
  if (!points.length) return { x: 0, y: 0, scale: 1 };
  const center = points.reduce((p, n) => ({ x: p.x + n.x / points.length, y: p.y + n.y / points.length }), { x: 0, y: 0 });
  const scale = width < 700 ? 1.02 : 1.06;
  return { x: width / 2 - center.x * scale, y: (height - (width < 700 ? 280 : 210)) / 2 - center.y * scale, scale };
}
function showEvidence(frame) {
  const evidence = frame.current.status === 'succeeded' || frame.crew[frame.current.working]?.capability === 'review'
    ? [...frame.handoffs].reverse().find(item => item.evidence?.length)?.evidence ?? [] : [];
  const host = document.getElementById('proof'), key = JSON.stringify(evidence);
  if (host.dataset.key === key) return;
  host.dataset.key = key; host.replaceChildren();
  for (const item of evidence) {
    if (!/^round-[0-2]-(first|after)\.png$/.test(item.id)) continue;
    const figure = element('figure');
    figure.append(element('img', { src: `/api/jobs/${encodeURIComponent(data.jobId)}/evidence/${item.id}`, alt: item.label }), element('figcaption', {}, item.label));
    host.append(figure);
  }
}
function compile(frame, previous) {
  scene.kill(); scene = gsap.timeline({ paused: true });
  const duration = data.reducedMotion ? 0 : .65;
  for (const [id, node] of nodes) {
    const member = frame.crew[id], shown = Boolean(member);
    node.style.pointerEvents = shown ? '' : 'none';
    node.dataset.visible = String(shown); node.setAttribute('tabindex', shown ? '0' : '-1');
    node.setAttribute('aria-hidden', String(!shown));
    node.dataset.working = String(id === frame.current.working);
    if (shown) {
      const state = frame.current.states[id] ?? '待命';
      node.querySelector('.node-state').textContent = state;
      node.setAttribute('aria-label', `${member.name} · ${state}`);
    }
    scene.fromTo(node, { opacity: shown && previous.crew[id] ? 1 : 0 }, { opacity: shown ? 1 : 0, duration, ease: 'power2.out' }, 0);
  }
  const latest = frame.handoffs.at(-1), previousHandoff = previous.handoffs.at(-1);
  const keys = new Set(frame.handoffs.map(item => `${item.from}-${item.to}`));
  for (const [key, path] of routes) gsap.set(path, { opacity: keys.has(key) ? .36 : 0, strokeDasharray: 'none', strokeDashoffset: 0, stroke: '#807196' });
  gsap.set(packet, { opacity: 0 });
  if (latest && latest.seq !== previousHandoff?.seq) {
    const path = routes.get(`${latest.from}-${latest.to}`), length = path.getTotalLength(), travel = { t: 0 };
    scene.fromTo(path, { strokeDasharray: length, strokeDashoffset: length, opacity: 1, stroke: '#a7f6d9' },
      { strokeDashoffset: 0, duration: data.reducedMotion ? 0 : .8, ease: 'power2.inOut' }, 0);
    scene.fromTo(travel, { t: 0 }, { t: 1, duration: data.reducedMotion ? 0 : .8, ease: 'power2.inOut', onUpdate: () => {
      const p = path.getPointAtLength(travel.t * length); packet.setAttribute('cx', p.x); packet.setAttribute('cy', p.y);
    } }, 0);
    scene.set(packet, { opacity: data.reducedMotion ? 0 : 1 }, 0).set(packet, { opacity: 0 }, .8);
  }
  scene.fromTo(world, { ...camera(previous), transformOrigin: '0 0' }, { ...camera(frame), duration, ease: 'power2.inOut' }, 0);
  document.getElementById('heading').textContent = frame.current.headline;
  document.getElementById('route').textContent = latest ? `${frame.crew[latest.from].name} → ${frame.crew[latest.to].name} · ${latest.artifact}` : '一段创意的旅程';
  document.getElementById('detail').textContent = frame.current.action || (frame.current.working ? frame.crew[frame.current.working]?.work.split('\n')[0] : '')
    || (frame.current.status === 'succeeded' ? '草稿已经准备好，回到创作台即可试玩。' : frame.current.status === 'failed' ? '本轮创作已结束，工作记录已保留。'
      : frame.current.status === 'canceled' ? '任务已停止，工作记录已保留。' : latest?.detail || '团队正在接手你的创意。');
  showEvidence(frame);
}
function renderAt(time) {
  currentTime = Math.max(0, time);
  if (!data) return;
  let lo = 0, hi = data.frames.length;
  while (lo < hi) { const mid = (lo + hi) >>> 1; if (data.frames[mid].at <= currentTime) lo = mid + 1; else hi = mid; }
  const index = Math.max(0, lo - 1), frame = data.frames[index], previous = data.frames[Math.max(0, index - 1)];
  const key = JSON.stringify([frame.current, frame.at, data.reducedMotion]);
  if (sceneKey !== key) { compile(frame, previous); sceneKey = key; }
  scene.totalTime(Math.min(scene.duration(), Math.max(0, currentTime - frame.at)), false);
  visible = frame;
  for (const [id, node] of nodes) node.dataset.selected = String(data.selected === id);
  film.dataset.sequence = String(frame.current.seq); film.dataset.status = frame.current.status;
}
window.__hyperframes.registerRuntimeDataHandler('arcadeforge-crew', next => {
  if (!next) return;
  data = next;
  const final = data.frames.at(-1);
  for (const [id, member] of Object.entries(final.crew)) if (!nodes.has(id)) addNode(id, member);
  for (const handoff of final.handoffs) {
    const key = `${handoff.from}-${handoff.to}`;
    if (!routes.has(key)) { const path = routeFor(handoff, final.crew); routes.set(key, path); world.prepend(path); }
  }
  // The host's live clock and its DVR cursor seek this same composition.
  film.dataset.duration = String(data.duration); film.querySelector('.clip').dataset.duration = String(data.duration);
  const time = currentTime, timeline = window.__timelines['crew-film'];
  timeline.pause().clear().fromTo(clock, { time: 0 }, { time: data.duration, duration: data.duration, ease: 'none', onUpdate: () => renderAt(requestedTime ?? clock.time) });
  sceneKey = ''; renderAt(time);
  film.dataset.revision = String(data.revision);
});
// Task events retain millisecond precision even when the video clock rounds to frames.
window.addEventListener('message', event => {
  const next = event.data;
  if (event.source !== parent || next?.source !== 'arcadeforge-clock' || next.jobId !== data?.jobId || !Number.isFinite(next.time)) return;
  requestedTime = Math.max(0, Math.min(data.duration, next.time)); renderAt(requestedTime);
});
function inspect(event) {
  if (event.type === 'keydown' && !['Enter', ' '].includes(event.key)) return;
  const node = event.target.closest?.('[data-member]');
  if (!node || !visible?.crew[node.dataset.member]) return;
  event.preventDefault(); event.stopPropagation();
  parent.postMessage({ source: 'arcadeforge-film', type: 'inspect', jobId: data.jobId, member: node.dataset.member, seq: visible.current.seq }, '*');
}
world.addEventListener('click', inspect); world.addEventListener('keydown', inspect);
window.addEventListener('keydown', event => {
  if (event.key === 'Escape' && data?.selected) { event.preventDefault(); parent.postMessage({ source: 'arcadeforge-film', type: 'dismiss', jobId: data.jobId }, '*'); }
});
window.addEventListener('pagehide', () => scene.kill());
