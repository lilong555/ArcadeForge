/* global gsap */
// One scene is sought by event time for both live viewing and DVR playback.
const film = document.getElementById('film');
const world = document.getElementById('world');
const width = Number(film.dataset.width), height = Number(film.dataset.height);
const svgNS = 'http://www.w3.org/2000/svg';
const nodes = new Map(), routes = new Map(), transfers = new Map();
const places = [[.18, .25], [.18, .68], [.82, .25], [.82, .68], [.34, .09], [.66, .09], [.34, .9], [.66, .9]];
let data, visible, currentTime = 0, requestedTime, sceneKey = '';
let births = new Map(), cameraSteps = [];
const arrival = gsap.parseEase('power3.out'), movement = gsap.parseEase('power2.inOut');
const progress = (time, duration) => Math.max(0, Math.min(1, time / duration));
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
  const control = { x: (a.x + b.x) / 2 + (b.y - a.y) * .16, y: (a.y + b.y) / 2 - (b.x - a.x) * .16 };
  const path = element('path', { class: 'route', d: `M${a.x},${a.y} Q${control.x},${control.y} ${b.x},${b.y}` }, undefined, true);
  world.prepend(path);
  return { path, a, b, control, length: path.getTotalLength() };
}
const packets = element('g', { id: 'packets', fill: '#bcffe7', 'pointer-events': 'none' }, undefined, true);
world.append(packets);
function camera(frame) {
  if (!['pending', 'running'].includes(frame.current.status)) return { x: 0, y: 0, scale: 1 };
  const last = frame.handoffs.at(-1);
  const ids = frame.current.working ? [frame.current.working, 'coordinator'] : last ? [last.from, last.to] : [];
  const points = ids.filter(id => frame.crew[id]).map(id => point(id, frame.crew[id]));
  if (!points.length) return { x: 0, y: 0, scale: 1 };
  const center = points.reduce((p, n) => ({ x: p.x + n.x / points.length, y: p.y + n.y / points.length }), { x: 0, y: 0 });
  const occupied = Object.entries(frame.crew).map(([id, member]) => point(id, member));
  const minX = Math.min(...occupied.map(p => p.x)) - 100, maxX = Math.max(...occupied.map(p => p.x)) + 100;
  const minY = Math.min(...occupied.map(p => p.y)) - 43, maxY = Math.max(...occupied.map(p => p.y)) + 80;
  const top = 68, bottom = height - (width < 700 ? 250 : 168);
  const scale = Math.min(width < 700 ? 1.02 : 1.06, (width - 64) / (maxX - minX), (bottom - top) / (maxY - minY));
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  return { x: clamp(width / 2 - center.x * scale, 32 - minX * scale, width - 32 - maxX * scale),
    y: clamp((top + bottom) / 2 - center.y * scale, top - minY * scale, bottom - maxY * scale), scale };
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
function cameraAt(time) {
  let pose = { x: 0, y: 0, scale: 1 };
  for (const step of cameraSteps) {
    if (step.at > time) break;
    const fraction = data.reducedMotion ? 1 : movement(progress(time - step.at, .65));
    pose = Object.fromEntries(['x', 'y', 'scale'].map(key => [key, step.from[key] + (step.to[key] - step.from[key]) * fraction]));
  }
  return pose;
}
function compileMotion() {
  births = new Map(); cameraSteps = [];
  let previousCamera = { x: 0, y: 0, scale: 1 };
  for (const frame of data.frames) {
    for (const id of Object.keys(frame.crew)) if (!births.has(id)) births.set(id, frame.at);
    for (const handoff of frame.handoffs) {
      if (transfers.has(handoff.seq)) continue;
      const route = routes.get(`${handoff.from}-${handoff.to}`);
      const packet = element('circle', { r: 5, 'data-handoff': handoff.seq }, undefined, true);
      packets.append(packet);
      transfers.set(handoff.seq, { at: frame.at, route, packet });
    }
    const target = camera(frame);
    if (['x', 'y', 'scale'].some(key => target[key] !== previousCamera[key])) {
      // Continue from the pose actually reached, including closely spaced handoffs.
      cameraSteps.push({ at: frame.at, from: cameraAt(frame.at), to: target });
      previousCamera = target;
    }
  }
}
function updateFrame(frame) {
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
  }
  const latest = frame.handoffs.at(-1);
  document.getElementById('heading').textContent = frame.current.headline;
  document.getElementById('route').textContent = latest ? `${frame.crew[latest.from].name} → ${frame.crew[latest.to].name} · ${latest.artifact}` : '一段创意的旅程';
  document.getElementById('detail').textContent = frame.current.action || (frame.current.working ? frame.crew[frame.current.working]?.work.split('\n')[0] : '')
    || (frame.current.status === 'succeeded' ? '草稿已经准备好，回到创作台即可试玩。' : frame.current.status === 'failed' ? '本轮创作已结束，工作记录已保留。'
      : frame.current.status === 'canceled' ? '任务已停止，工作记录已保留。' : latest?.detail || '团队正在接手你的创意。');
  showEvidence(frame);
}
function renderMotion(frame, time) {
  for (const [id, node] of nodes) {
    const born = births.get(id) ?? Infinity;
    gsap.set(node, { opacity: !frame.crew[id] ? 0 : data.reducedMotion || born === 0 ? 1 : arrival(progress(time - born, .55)) });
  }
  for (const { path } of routes.values()) gsap.set(path, { opacity: 0 });
  const shown = new Set(frame.handoffs.map(handoff => handoff.seq));
  for (const [seq, transfer] of transfers) {
    const { at, route, packet } = transfer, age = time - at;
    const moving = shown.has(seq) && age >= 0 && age < .95 && !data.reducedMotion;
    gsap.set(packet, { opacity: moving ? 1 : 0 });
    if (!shown.has(seq)) continue;
    const fraction = data.reducedMotion ? 1 : movement(progress(age, .95));
    gsap.set(route.path, { opacity: moving ? 1 : .36, stroke: moving ? '#a7f6d9' : '#807196',
      strokeDasharray: route.length, strokeDashoffset: route.length * (1 - fraction) });
    const { a, b, control } = route, rest = 1 - fraction;
    packet.setAttribute('cx', rest * rest * a.x + 2 * rest * fraction * control.x + fraction * fraction * b.x);
    packet.setAttribute('cy', rest * rest * a.y + 2 * rest * fraction * control.y + fraction * fraction * b.y);
  }
  gsap.set(world, { ...cameraAt(time), transformOrigin: '0 0' });
}
function renderAt(time) {
  currentTime = Math.max(0, time);
  if (!data) return;
  let lo = 0, hi = data.frames.length;
  while (lo < hi) { const mid = (lo + hi) >>> 1; if (data.frames[mid].at <= currentTime) lo = mid + 1; else hi = mid; }
  const index = Math.max(0, lo - 1), frame = data.frames[index];
  const key = JSON.stringify([frame.current, frame.at, data.reducedMotion]);
  if (sceneKey !== key) { updateFrame(frame); sceneKey = key; }
  renderMotion(frame, currentTime);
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
    if (!routes.has(key)) routes.set(key, routeFor(handoff, final.crew));
  }
  compileMotion();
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
