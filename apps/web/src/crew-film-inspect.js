/* global getComputedStyle, Node, DOMPoint */
// Measurements of the actual SVG at its current timeline time. No model code runs.
window.inspectCrewFilm = () => {
  const root = document.getElementById('film');
  const opacity = node => {
    let value = 1;
    for (let item = node; item && item !== root; item = item.parentElement) value *= Number(getComputedStyle(item).opacity);
    return value;
  };
  const rgb = value => {
    if (value.startsWith('#')) return [1, 3, 5].map(at => parseInt(value.slice(at, at + 2), 16) / 255);
    return (value.match(/[\d.]+/g) ?? ['0', '0', '0']).slice(0, 3).map(Number).map(n => n / 255);
  };
  const luminance = color => color.map(n => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4)
    .reduce((sum, n, i) => sum + n * [.2126, .7152, .0722][i], 0);
  const background = rgb(getComputedStyle(root).backgroundColor);
  const shapes = [...root.querySelectorAll('rect,ellipse,path')].filter(node => opacity(node) > .92);
  const texts = [...root.querySelectorAll('text')].filter(node => opacity(node) > .92 && node.textContent.trim());
  const bounds = node => {
    const b = node.getBoundingClientRect();
    return { x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) };
  };
  const issues = [], labels = texts.map(node => ({ id: node.parentElement.id, bounds: bounds(node) }));
  for (const node of texts) {
    const id = node.parentElement.id, b = bounds(node);
    if (b.x < 30 || b.y < 25 || b.x + b.width > 970 || b.y + b.height > 675) issues.push({ code: 'text_outside', ids: [id], detail: b });
    let contrast = Infinity, covered = 0, samples = 0;
    const chars = node.getNumberOfChars(), matrix = node.getScreenCTM();
    for (let i = 0; i < chars; i += Math.max(1, Math.floor(chars / 9))) {
      const box = node.getExtentOfChar(i), point = new DOMPoint(box.x + box.width / 2, box.y + box.height / 2).matrixTransform(matrix);
      if (point.x < 0 || point.x >= 1000 || point.y < 0 || point.y >= 700) continue;
      const layers = document.elementsFromPoint(point.x, point.y).filter(item => shapes.includes(item));
      const above = layers.filter(item => node.compareDocumentPosition(item) & Node.DOCUMENT_POSITION_FOLLOWING);
      if (above.some(item => getComputedStyle(item).fill !== 'none')) covered++;
      let surface = [...background];
      for (const item of layers.reverse()) {
        if (!(item.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
        const fill = getComputedStyle(item).fill;
        if (fill === 'none') continue;
        const color = rgb(fill), alpha = opacity(item);
        surface = surface.map((n, index) => color[index] * alpha + n * (1 - alpha));
      }
      const a = luminance(rgb(getComputedStyle(node).fill)), c = luminance(surface);
      contrast = Math.min(contrast, (Math.max(a, c) + .05) / (Math.min(a, c) + .05)); samples++;
    }
    if (samples && contrast < 4.5) issues.push({ code: 'text_contrast', ids: [id], detail: { ratio: Math.round(contrast * 100) / 100, required: 4.5 } });
    if (samples && covered / samples >= .35) issues.push({ code: 'text_obscured', ids: [id], detail: b });
  }
  for (let i = 0; i < labels.length; i++) for (let j = i + 1; j < labels.length; j++) {
    const a = labels[i], b = labels[j], x = Math.min(a.bounds.x + a.bounds.width, b.bounds.x + b.bounds.width) - Math.max(a.bounds.x, b.bounds.x),
      y = Math.min(a.bounds.y + a.bounds.height, b.bounds.y + b.bounds.height) - Math.max(a.bounds.y, b.bounds.y);
    if (x > 5 && y > 5 && x * y > .12 * Math.min(a.bounds.width * a.bounds.height, b.bounds.width * b.bounds.height))
      issues.push({ code: 'text_overlap', ids: [a.id, b.id], detail: { first: a.bounds, second: b.bounds } });
  }
  const subjects = shapes.map(bounds).filter(b => b.width * b.height < 1000 * 700 * .85 && b.width > 60 && b.height > 60);
  const participants = [...root.querySelectorAll('[data-member]:not([data-member=""])')].filter(node => opacity(node) > .92).map(node => {
    const content = texts.filter(text => node.contains(text));
    const art = shapes.filter(shape => node.contains(shape));
    return { id: node.dataset.member, text: content.map(text => text.textContent).join(''), bounds: bounds(node),
      hasArtwork: art.some(shape => { const b = bounds(shape); return b.width >= 36 && b.height >= 36; }) };
  }).filter(member => member.bounds.x >= 30 && member.bounds.y >= 25 && member.bounds.x + member.bounds.width <= 970
    && member.bounds.y + member.bounds.height <= 675 && member.hasArtwork);
  const span = participants.length ? Math.max(...participants.map(p => p.bounds.x + p.bounds.width)) - Math.min(...participants.map(p => p.bounds.x)) : 0;
  return { issues, labels, participants, subjectLargeEnough: subjects.some(b => b.width >= 400 || b.height >= 280)
    || (participants.length >= 2 && span >= 400) };
};
