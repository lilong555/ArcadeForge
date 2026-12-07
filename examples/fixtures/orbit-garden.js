export function createGame(sdk) {
  const { ctx, width, height } = sdk;
  const cols = 5;
  const rows = 4;
  const radius = 48;
  const gapX = 122;
  const gapY = 110;
  const left = (width - (cols - 1) * gapX) / 2;
  const top = 128;
  const seed = [1, 3, 7, 11, 14, 17];
  const blooms = Array(cols * rows).fill(false);
  let selected = 0;
  let moves = 0;
  let elapsed = 0;
  let phase = 'start';
  let wave = null;

  function bloom(index) {
    const x = index % cols;
    const y = Math.floor(index / cols);
    for (const [dx, dy] of [[0, 0], [-1, 0], [1, 0], [0, -1], [0, 1]]) {
      const nextX = x + dx;
      const nextY = y + dy;
      if (nextX >= 0 && nextX < cols && nextY >= 0 && nextY < rows) {
        const cell = nextY * cols + nextX;
        blooms[cell] = !blooms[cell];
      }
    }
  }
  for (const index of seed) bloom(index);

  function label(text, x, y, size, color, style = '600') {
    ctx.fillStyle = color;
    ctx.font = `${style} ${size}px system-ui`;
    ctx.textAlign = 'center';
    ctx.fillText(text, x, y);
  }

  function position(index) {
    return [left + (index % cols) * gapX, top + Math.floor(index / cols) * gapY];
  }

  function update(dt, input) {
    elapsed += dt;
    if (phase === 'start') {
      if (input.keysPressed.has('Enter') || input.pointer.clicked) {
        phase = 'play';
        sdk.sfx.play('jump');
        sdk.hud.set({ title: '星轨花园', body: '点亮相邻花朵，最终熄灭全部灯光', hint: '方向键 + 空格 / 点击' });
      }
      return;
    }
    if (phase !== 'play') return;
    const keys = input.keysPressed;
    if (keys.has('ArrowLeft') && selected % cols > 0) selected--;
    if (keys.has('ArrowRight') && selected % cols < cols - 1) selected++;
    if (keys.has('ArrowUp') && selected >= cols) selected -= cols;
    if (keys.has('ArrowDown') && selected < cols * (rows - 1)) selected += cols;
    let clicked = false;
    if (input.pointer.clicked) {
      for (let index = 0; index < blooms.length; index++) {
        const [x, y] = position(index);
        if (Math.hypot(x - input.pointer.x, y - input.pointer.y) < radius) { selected = index; clicked = true; break; }
      }
    }
    if (!clicked && !keys.has(' ') && !keys.has('Enter')) return;
    bloom(selected);
    wave = { index: selected, start: elapsed };
    moves++;
    const remaining = blooms.filter(Boolean).length;
    sdk.score(20 - remaining);
    if (!remaining || moves >= 16) {
      phase = remaining ? 'lose' : 'win';
      sdk.sfx.play(remaining ? 'lose' : 'win');
      sdk.gameOver({ outcome: phase, score: 20 - remaining });
    } else {
      sdk.sfx.play('coin');
    }
  }

  function render() {
    const gradient = ctx.createRadialGradient(width / 2, height / 2, 0, width / 2, height / 2, width * 0.62);
    gradient.addColorStop(0, '#263723');
    gradient.addColorStop(0.55, '#0a1919');
    gradient.addColorStop(1, '#051011');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, width, height);
    for (let dot = 0; dot < 100; dot++) {
      const x = (dot * 151 + 19) % width;
      const y = (dot * 127 + 53) % height;
      ctx.fillStyle = dot % 7 === 0 ? '#b7c68780' : '#8ac6a140';
      ctx.fillRect(x, y, dot % 11 === 0 ? 3 : 1, dot % 11 === 0 ? 3 : 1);
    }
    label(phase === 'play' ? `余下 ${16 - moves} 步` : 'ORBIT GARDEN', width / 2, 49, 25, '#d8f2ac');
    for (let index = 0; index < blooms.length; index++) {
      const [x, y] = position(index);
      const lit = blooms[index];
      const pulse = lit ? 1 + Math.sin(elapsed * 2 + index) * 0.04 : 1;
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(pulse, pulse);
      ctx.lineWidth = selected === index && phase === 'play' ? 3 : 1;
      ctx.strokeStyle = selected === index && phase === 'play' ? '#ecf6c6' : '#a6bb8170';
      ctx.beginPath();
      ctx.arc(0, 0, radius, 0, Math.PI * 2);
      ctx.stroke();
      for (let petal = 0; petal < 7; petal++) {
        ctx.rotate(Math.PI * 2 / 7);
        ctx.fillStyle = lit ? '#d4ef8c' : '#3f6250';
        ctx.shadowBlur = lit ? 19 : 0;
        ctx.shadowColor = '#9edb4f';
        ctx.beginPath();
        ctx.ellipse(0, -21, 9, 16, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = lit ? '#fff4ba' : '#7d8e56';
      ctx.beginPath();
      ctx.arc(0, 0, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    if (wave && elapsed - wave.start < 0.55) {
      const [x, y] = position(wave.index);
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#eafbaac0';
      ctx.globalAlpha = 1 - (elapsed - wave.start) / 0.55;
      ctx.beginPath();
      ctx.arc(x, y, 50 + 160 * (elapsed - wave.start), 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    if (phase !== 'play') {
      ctx.fillStyle = '#061414ee';
      ctx.fillRect(width / 2 - 302, 174, 604, 238);
      ctx.strokeStyle = '#90a875';
      ctx.strokeRect(width / 2 - 302, 174, 604, 238);
      label(phase === 'start' ? '星轨花园' : phase === 'win' ? '进入花园的夜晚' : '步数用尽', width / 2, 258, 46, '#edffc7', '750');
      label('翻转一朵花及其四邻，在 16 步内熄灭花园灯光', width / 2, 309, 20, '#c9decb');
      label(phase === 'start' ? '点击或按 Enter 开始' : '选择重新开始，再解一次', width / 2, 365, 19, '#c4dd83');
    }
  }
  return { update, render };
}
