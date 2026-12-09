/* global gsap */
// Trusted SVG/GSAP renderer. The model supplies geometry and finite keyframes only.
const film = document.getElementById('film'), world = document.getElementById('world');
const nodes = new Map(), poses = new Map(), parents = new Map(), segments = [];
const camera = { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1, draw: 1 };
poses.set('camera', camera);
let data, currentTime = 0, visible, compiled = 0, requestedTime;

const clock = { time: 0 };
window.__timelines['crew-film'] = gsap.timeline({ paused: true }).to(clock, { time: 1, duration: 1, ease: 'none', onUpdate: () => renderAt(requestedTime ?? clock.time) });
function create(tag, attributes, text) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
  if (text !== undefined) node.textContent = text;
  return node;
}
function append(item) {
  for (const element of item.clip.elements) {
    const node = create('g', { id: element.id, 'data-born': item.start, 'data-member': element.member ?? '' });
    const attrs = { fill: element.fill, stroke: element.stroke, 'stroke-width': element.strokeWidth };
    let shape;
    if (element.kind === 'rect') shape = create('rect', { ...attrs, width: element.width, height: element.height, rx: element.radius });
    if (element.kind === 'ellipse') shape = create('ellipse', { ...attrs, cx: element.width / 2, cy: element.height / 2, rx: element.width / 2, ry: element.height / 2 });
    if (element.kind === 'path') shape = create('path', { ...attrs, d: element.path, pathLength: 1, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
    if (element.kind === 'text') shape = create('text', { ...attrs, 'font-size': element.fontSize, 'font-weight': element.weight, 'text-anchor': element.align, 'dominant-baseline': 'hanging' }, element.text);
    if (shape && element.kind === 'text' && element.width > 0) {
      shape.textContent = '';
      let left = element.pose.x, scale = element.pose.scale, ancestor = element.parent;
      while (ancestor) {
        const pose = poses.get(ancestor);
        left = pose.x + left * pose.scale; scale *= pose.scale; ancestor = parents.get(ancestor);
      }
      const camera = poses.get('camera');
      const lineWidth = Math.min(element.width, Math.max(element.fontSize, (950 - camera.x - left * camera.scale) / (scale * camera.scale)));
      let line = '', row = 0, units = 0;
      for (const character of element.text) {
        if (character === '\n') {
          shape.append(create('tspan', { x: 0, y: row * element.fontSize * 1.35 }, line)); row++; line = ''; units = 0; continue;
        }
        const size = /[\u2e80-\uffff]/.test(character) ? 1 : .58;
        if ((units + size) * element.fontSize > lineWidth && line) {
          shape.append(create('tspan', { x: 0, y: row * element.fontSize * 1.35 }, line)); row++; line = ''; units = 0;
        }
        line += character; units += size;
      }
      if (line) shape.append(create('tspan', { x: 0, y: row * element.fontSize * 1.35 }, line));
    }
    if (shape) node.append(shape);
    if (element.member) { node.setAttribute('role', 'button'); node.classList.add('member'); }
    (nodes.get(element.parent) ?? world).append(node);
    nodes.set(element.id, node); poses.set(element.id, { ...element.pose }); parents.set(element.id, element.parent);
  }
  const base = new Map([...poses].map(([id, pose]) => [id, { ...pose }]));
  segments.push({ ...item, base, tracks: item.clip.tracks.map(track => ({ ...track, keys: track.keys.map(key => ({ ...key, easing: gsap.parseEase(key.ease) })) })) });
  for (const track of item.clip.tracks) poses.get(track.target)[track.property] = track.keys.at(-1).value;

}
function renderAt(time) {
  currentTime = time;
  if (!data) return;
  let sequence = 0, reducedTime = time;
  for (const item of data.clips) {
    if (item.start > time) break;
    for (const cue of item.clip.cues) if (item.start + cue.at <= time) sequence = cue.seq;
    if (data.reducedMotion) reducedTime = item.start + item.clip.duration;
  }
  const segment = [...segments].reverse().find(item => item.start <= time);
  const sampled = segment ? new Map([...segment.base].map(([id, pose]) => [id, { ...pose }])) : new Map();
  if (segment) for (const track of segment.tracks) {
    const local = Math.min(segment.clip.duration, reducedTime - segment.start);
    let value = track.keys[0].value;
    for (let i = 1; i < track.keys.length; i++) {
      const a = track.keys[i - 1], b = track.keys[i];
      if (local >= b.at) { value = b.value; continue; }
      value = a.value + (b.value - a.value) * b.easing(Math.max(0, (local - a.at) / (b.at - a.at))); break;
    }
    sampled.get(track.target)[track.property] = value;
  }
  visible = data.frames[0];
  for (const frame of data.frames) if (frame.current.seq <= sequence) visible = frame;
  for (const [id, node] of nodes) {
    const pose = sampled.get(id) ?? { x: 0, y: 0, scale: 1, rotation: 0, opacity: 0, draw: 0 }, born = Number(node.dataset.born), member = node.dataset.member;
    const shown = time >= born && pose.opacity > .001 && (!member || visible.crew[member]);
    node.setAttribute('transform', `translate(${pose.x} ${pose.y}) rotate(${pose.rotation}) scale(${pose.scale})`);
    node.setAttribute('opacity', shown ? pose.opacity : 0);
    node.style.pointerEvents = shown ? '' : 'none';
    const path = node.querySelector(':scope > path');
    if (path) { path.setAttribute('stroke-dasharray', '1'); path.setAttribute('stroke-dashoffset', String(1 - pose.draw)); }
    if (member) {
      node.setAttribute('aria-hidden', String(!shown)); node.setAttribute('tabindex', shown ? '0' : '-1');
      node.dataset.selected = String(data.selected === member);
      if (visible.crew[member]) node.setAttribute('aria-label', `${visible.crew[member].name} · ${visible.current.states[member] ?? '待命'}`);
    }
  }
  const camera = sampled.get('camera') ?? { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 };
  world.setAttribute('transform', `translate(${camera.x} ${camera.y}) rotate(${camera.rotation}) scale(${camera.scale})`);
  world.setAttribute('opacity', camera.opacity);
  film.dataset.sequence = String(sequence); film.dataset.time = String(time); film.dataset.status = visible.current.status;
}
window.__hyperframes.registerRuntimeDataHandler('arcadeforge-crew', next => {
  data = next;
  film.style.background = data.clips[0]?.clip.design?.background ?? '#0b0c16';
  for (const item of data.clips.slice(compiled)) append(item);
  compiled = data.clips.length;
  const duration = Math.max(1, data.clips.at(-1)?.start + data.clips.at(-1)?.clip.duration || 1);
  film.dataset.duration = String(duration); film.querySelector('.clip').dataset.duration = String(duration);
  window.__timelines['crew-film'].clear().fromTo(clock, { time: 0 }, { time: duration, duration, ease: 'none', onUpdate: () => renderAt(requestedTime ?? clock.time) });
  renderAt(currentTime); film.dataset.revision = String(data.revision);
});
window.addEventListener('message', event => {
  const next = event.data;
  if (event.source !== parent || next?.source !== 'arcadeforge-clock' || next.jobId !== data?.jobId || !Number.isFinite(next.time)) return;
  requestedTime = Math.max(0, next.time); renderAt(requestedTime);
});
function inspect(event) {
  if (event.type === 'keydown' && !['Enter', ' '].includes(event.key)) return;
  const node = event.target.closest?.('[data-member]:not([data-member=""])');
  if (!node || !visible?.crew[node.dataset.member] || node.getAttribute('aria-hidden') === 'true') return;
  event.preventDefault(); event.stopPropagation();
  parent.postMessage({ source: 'arcadeforge-film', type: 'inspect', jobId: data.jobId, member: node.dataset.member, seq: visible.current.seq }, '*');
}
world.addEventListener('click', inspect); world.addEventListener('keydown', inspect);
window.addEventListener('keydown', event => {
  if (event.key === 'Escape' && data?.selected) { event.preventDefault(); parent.postMessage({ source: 'arcadeforge-film', type: 'dismiss', jobId: data.jobId }, '*'); }
});
