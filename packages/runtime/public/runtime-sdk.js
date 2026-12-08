const config = JSON.parse(document.querySelector('meta[name="arcadeforge"]').content);
const { gameId, versionId, viewport, assets } = config;
const parameters = new URLSearchParams(location.hash.slice(1));
const loadId = parameters.get('loadId');
const host = parameters.get('host');
const autoStart = parameters.get('autostart') === '1';
const canvas = document.getElementById('game');
const sound = document.getElementById('sound');
const ctx = canvas.getContext('2d');
const keysDown = new Set();
const keysPressed = new Set();
const pointer = { x: 0, y: 0, down: false, clicked: false };
const hints = ['title', 'body', 'score', 'hint'];
const labels = Object.fromEntries(hints.map(key => [key, document.getElementById(`hud-${key}`)]));
const notes = { jump: [330, 510], coin: [660, 880], hit: [130, 72], win: [440, 660, 880], lose: [280, 170, 100] };
let frame = 0;
let lastFrame = 0;
let lastScore = -Infinity;
let game;
let audio;
let audioVolume;
let muted = false;
let musicEnabled = false;
let musicTimer;
let musicIndex = 0;
let ended = false;
let failed = false;
let disposed = false;
let restartRequested = false;

let pixelDensity;
const canvasResize = new window.ResizeObserver(refreshCanvas);

function fitViewport(rect) {
  return Math.min(rect.width / viewport.width, rect.height / viewport.height);
}

function syncCanvas() {
  const scale = Math.min(3840 / viewport.width, 2160 / viewport.height,
    fitViewport(canvas.getBoundingClientRect()) * window.devicePixelRatio);
  if (scale <= 0) return false;
  const width = Math.max(1, Math.round(viewport.width * scale));
  const height = Math.max(1, Math.round(viewport.height * scale));
  if (width === canvas.width && height === canvas.height) return false;
  canvas.width = width;
  canvas.height = height;
  ctx.setTransform(width / viewport.width, 0, 0, height / viewport.height, 0, 0);
  return true;
}

function refreshCanvas() {
  if (disposed || !syncCanvas() || !ended) return;
  try { game.render(); } catch (error) { fail('runtime_error', error); }
}

function trackPixelDensity() {
  pixelDensity = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
  pixelDensity.addEventListener('change', onPixelDensityChange, { once: true });
}

function onPixelDensityChange() {
  if (disposed) return;
  trackPixelDensity();
  refreshCanvas();
}

canvas.width = viewport.width;
canvas.height = viewport.height;
syncCanvas();

function emit(type, payload) {
  parent.postMessage({ protocol: 'arcadeforge-runtime', schemaVersion: 1, gameId, versionId, loadId, type, payload }, host);
}

function setHud(value) {
  for (const hint of hints) {
    if (!(hint in value)) continue;
    const text = String(value[hint] ?? '').slice(0, 180);
    if (labels[hint].textContent !== text) labels[hint].textContent = text;
    labels[hint].hidden = text === '';
  }
}

function stopMusic() {
  clearInterval(musicTimer);
  musicTimer = undefined;
}

function dispose() {
  if (disposed) return;
  disposed = true;
  cancelAnimationFrame(frame);
  canvasResize.disconnect();
  pixelDensity?.removeEventListener('change', onPixelDensityChange);
  stopMusic();
  game?.dispose?.();
}

function fail(code, error) {
  if (failed) return;
  failed = true;
  ended = true;
  try { dispose(); } catch { /* Keep the original error visible. */ }
  const message = String(error?.message ?? error).slice(0, 300);
  setHud({ title: '游戏加载失败', body: message, score: '', hint: '' });
  ctx.resetTransform();
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  emit('ERROR', { code, message });
}

function tone(frequency, start, duration, volume) {
  if (muted || !audio || audio.state !== 'running') return;
  const oscillator = audio.createOscillator();
  const envelope = audio.createGain();
  oscillator.type = 'triangle';
  oscillator.frequency.value = frequency;
  envelope.gain.setValueAtTime(0.001, start);
  envelope.gain.exponentialRampToValueAtTime(volume, start + 0.015);
  envelope.gain.exponentialRampToValueAtTime(0.001, start + duration);
  oscillator.connect(envelope).connect(audioVolume);
  oscillator.onended = () => { oscillator.disconnect(); envelope.disconnect(); };
  oscillator.start(start);
  oscillator.stop(start + duration);
}

function music() {
  stopMusic();
  if (!musicEnabled || muted || ended || document.hidden || !audio) return;
  const frequencies = [110, 165, 220, 196, 123, 185, 246, 185];
  musicTimer = setInterval(() => {
    tone(frequencies[musicIndex++ % frequencies.length], audio.currentTime, 0.35, 0.055);
  }, 420);
}

function unlockSound() {
  if (muted) return;
  try {
    if (!audio) {
      audio = new AudioContext();
      audioVolume = audio.createGain();
      audioVolume.gain.value = 0.27;
      audioVolume.connect(audio.destination);
    }
    if (audio.state !== 'running') audio.resume().then(music).catch(() => undefined);
  } catch { /* Allow games to run on systems without audio. */ }
}

function setPointer(event) {
  const rect = canvas.getBoundingClientRect();
  const scale = fitViewport(rect) || 1;
  const left = rect.left + (rect.width - viewport.width * scale) / 2;
  const top = rect.top + (rect.height - viewport.height * scale) / 2;
  pointer.x = Math.max(0, Math.min(viewport.width, (event.clientX - left) / scale));
  pointer.y = Math.max(0, Math.min(viewport.height, (event.clientY - top) / scale));
}

function requestRestart() {
  if (!ended || failed || disposed || restartRequested) return false;
  restartRequested = true;
  emit('RESTART', {});
  return true;
}

canvas.addEventListener('pointerdown', event => {
  if (!event.isPrimary) return;
  canvas.focus();
  if (event.button === 0 && requestRestart()) return;
  setPointer(event);
  canvas.setPointerCapture(event.pointerId);
  pointer.down = true;
  pointer.clicked = true;
  unlockSound();
});
canvas.addEventListener('pointermove', event => { if (event.isPrimary) setPointer(event); });
for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  canvas.addEventListener(event, eventData => { if (eventData.isPrimary) pointer.down = false; });
}
canvas.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.repeat && requestRestart()) {
    event.preventDefault();
    return;
  }
  if ([' ', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) event.preventDefault();
  unlockSound();
  if (!keysDown.has(event.key)) keysPressed.add(event.key);
  keysDown.add(event.key);
});
canvas.addEventListener('keyup', event => keysDown.delete(event.key));
canvas.addEventListener('blur', () => { keysDown.clear(); keysPressed.clear(); pointer.down = false; });
sound.addEventListener('click', () => {
  muted = !muted;
  if (audioVolume) audioVolume.gain.value = muted ? 0 : 0.27;
  sound.setAttribute('aria-pressed', String(muted));
  sound.title = muted ? '恢复声音' : '静音';
  if (!muted) unlockSound();
  music();
});
document.addEventListener('visibilitychange', () => { lastFrame = 0; music(); });
addEventListener('pagehide', () => { try { dispose(); } finally { audio?.close().catch(() => undefined); } }, { once: true });
addEventListener('error', event => fail('runtime_error', event.error ?? event.message));
addEventListener('unhandledrejection', event => fail('runtime_rejection', event.reason));

function tick(now) {
  if (ended) return;
  const delta = lastFrame ? Math.min((now - lastFrame) / 1000, 0.05) : 0;
  lastFrame = now;
  try {
    game.update(delta, { keysDown, keysPressed, pointer: { ...pointer } });
    keysPressed.clear();
    pointer.clicked = false;
    game.render();
    if (!ended) frame = requestAnimationFrame(tick);
  } catch (error) {
    fail('runtime_error', error);
  }
}

try {
  if (!host || new URL(host).origin !== host || !/^https?:\/\//.test(host) || !loadId) throw new Error('舞台参数缺失');
  const images = Object.create(null);
  await Promise.all(assets.map(async asset => {
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.src = new URL(asset.path, location.href).href;
    await image.decode();
    images[asset.id] = image;
  }));
  const module = await import('./game.js');
  game = await module.createGame({ canvas, ctx, ...viewport, images: Object.freeze(images), hud: { set: setHud },
    sfx: {
      play(name) { notes[name]?.forEach((frequency, index) => { if (audio) tone(frequency, audio.currentTime + index * 0.08, 0.13, 0.2); }); },
      setMusic(value) { musicEnabled = Boolean(value); music(); },
    },
    score(value) {
      const now = performance.now();
      if (Number.isFinite(value) && now - lastScore >= 160) {
        lastScore = now;
        emit('SCORE', { score: value });
      }
    },
    gameOver({ outcome, score }) {
      if (ended || (outcome !== 'win' && outcome !== 'lose')) return;
      ended = true;
      stopMusic();
      emit('GAME_OVER', Number.isFinite(score) ? { outcome, score } : { outcome });
    },
  });
  if (typeof game?.update !== 'function' || typeof game?.render !== 'function') throw new Error('createGame 必须返回 update 和 render');
  game.render();
  canvasResize.observe(canvas);
  trackPixelDensity();
  emit('READY', {});
  if (autoStart && !ended) {
    canvas.focus();
    keysPressed.add('Enter');
  }
  if (!ended) frame = requestAnimationFrame(tick);
} catch (error) {
  if (host && loadId) fail('initialization_failed', error);
  else setHud({ title: '游戏加载失败', body: '舞台参数缺失' });
}
