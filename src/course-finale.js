// The finale for the very last lesson. Progress is saved before this opens.
export const FINALE_COLORS = ['#f0283c', '#00b3a4', '#2f6bff', '#ff8a00', '#e5179a', '#7a3cff', '#1fae4b', '#f5b700', '#00a3e0', '#ff4f8b'];
const TITLE_COLORS = [['#ff79a8', '#9d1446'], ['#ffd23f', '#d9480f'], ['#d9f23a', '#1f7a35'], ['#7ef0ff', '#2f4fd8'], ['#ffa53a', '#a8320c'], ['#c9a6ff', '#4b2bb0'], ['#8ef5b0', '#0f6e44']];
const TITLE = 'Je bent er klaar voor!!';
// Adjectives and shared prefixes read as fragments on their own.
const FRAGMENTS = new Set(['Externe', 'Interne', 'Tensor', 'Rectus']);

const escape = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function finaleWords(cards) {
  const words = cards.map(card => String(card.name || '').split(/[\s·/&]+/)[0]).filter(word => word.length > 3 && !FRAGMENTS.has(word));
  return [...new Set([...words, 'Oorsprong', 'Aanhechting', 'Functie'])];
}

// Rows of two and three words, repeated until the wall can fill a tall phone.
export function finaleRows(words, count = 32) {
  if (!words.length) return [];
  const rows = [];
  let next = 0;
  for (let row = 0; row < count; row++) {
    const size = row % 3 === 1 ? 3 : 2;
    rows.push(Array.from({ length: size }, () => words[next++ % words.length]));
  }
  return rows;
}

const letters = text => Array.from(text, char => char === ' ' ? ' ' : '<i>' + escape(char) + '</i>').join('');

export function finaleMarkup(rows) {
  let color = 0;
  const wall = rows.map(row => '<div class="finale-row">' + row.map(word => '<b style="--tint:' + FINALE_COLORS[color++ % FINALE_COLORS.length] + '">' + letters(word) + '</b>').join('') + '</div>').join('');
  let tint = 0;
  const titleLetters = text => Array.from(text, char => {
    if (char === ' ') return '<span class="finale-space"></span>';
    const [fill, ink] = TITLE_COLORS[tint++ % TITLE_COLORS.length];
    return '<span style="--fill:' + fill + ';--ink:' + ink + ';--i:' + tint + '">' + escape(char) + '</span>';
  }).join('');
  return '<div class="finale-wall" aria-hidden="true">' + wall + '</div>'
    + '<div class="finale-center"><svg class="finale-burst" viewBox="-100 -100 200 200" aria-hidden="true"><defs><pattern id="finale-dots" width="9" height="9" patternUnits="userSpaceOnUse"><circle cx="4.5" cy="4.5" r="1.1" fill="#ffffff2e"/></pattern></defs><polygon points="' + burstPoints(14, 98, 70) + '" fill="#6e43ad"/><polygon points="' + burstPoints(14, 98, 70) + '" fill="url(#finale-dots)"/></svg>'
    + '<h2 id="finale-title" class="finale-title" tabindex="-1"><span class="visually-hidden">' + TITLE + '</span><span class="finale-line" aria-hidden="true">' + titleLetters('Je bent er') + '</span><span class="finale-line finale-pop" aria-hidden="true">' + Array.from('klaar voor!!', (char, index) => char === ' ' ? '<span class="finale-space"></span>' : '<span style="--i:' + (index + 9) + '">' + escape(char) + '</span>').join('') + '</span></h2>'
    + '<button class="finale-close" type="button" autofocus>Bekijk je resultaat</button></div>';
}

function burstPoints(spikes, outer, inner) {
  return Array.from({ length: spikes * 2 }, (_, index) => {
    const angle = Math.PI * index / spikes - Math.PI / 2;
    const radius = index % 2 ? inner : outer;
    return (radius * Math.cos(angle)).toFixed(1) + ',' + (radius * Math.sin(angle)).toFixed(1);
  }).join(' ');
}

// Each letter's weight rides a sine wave that travels across the wall, like the Allo hero.
export function waveWeight(x, row, time) {
  const phase = 2 * Math.PI * 0.55 * x - time * 1.5 + row * 0.9;
  return Math.round(120 + 880 * (0.5 + 0.5 * Math.sin(phase + 0.6 * Math.sin(phase))));
}

export function openCourseFinale({ words, onClose = () => {}, window: view = window, loadConfetti = () => import('canvas-confetti') } = {}) {
  const doc = view.document;
  const motion = view.matchMedia('(prefers-reduced-motion: reduce)');
  const dialog = doc.createElement('dialog');
  dialog.className = 'course-finale';
  dialog.setAttribute('aria-labelledby', 'finale-title');
  dialog.innerHTML = finaleMarkup(finaleRows(words));
  doc.body.append(dialog);
  const timers = new Set();
  let frame = null;
  let cannon = null;
  let canvas = null;
  let stopped = false;
  let glyphs = [];

  const fit = () => {
    const wall = dialog.querySelector('.finale-wall');
    const rows = [...wall.querySelectorAll('.finale-row')];
    const style = view.getComputedStyle(wall);
    const left = wall.getBoundingClientRect().left + parseFloat(style.paddingLeft);
    const width = wall.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const all = [...wall.querySelectorAll('i')];
    all.forEach(glyph => { glyph.style.width = ''; glyph.style.fontVariationSettings = '"wght" 700'; });
    rows.forEach(row => {
      row.hidden = false;
      row.style.fontSize = '100px';
      row.style.fontSize = Math.min(150, 100 * width / row.scrollWidth).toFixed(2) + 'px';
    });
    // Drop rows from the end until the wall fits the screen whole.
    for (let last = rows.length - 1; last > 0 && wall.scrollHeight > wall.clientHeight; last--) rows[last].hidden = true;
    // Fixed letter widths keep the wall still while the weights move.
    glyphs = all.filter(glyph => !glyph.closest('.finale-row').hidden).map(glyph => ({ glyph, box: glyph.getBoundingClientRect() }))
      .map(({ glyph, box }) => { glyph.style.width = box.width.toFixed(2) + 'px'; return { glyph, x: (box.left - left + box.width / 2) / width, row: rows.indexOf(glyph.closest('.finale-row')), set: '' }; });
    paint(0);
  };
  const paint = time => {
    for (const item of glyphs) {
      const value = '"wght" ' + waveWeight(item.x, item.row, time);
      if (value !== item.set) item.glyph.style.fontVariationSettings = item.set = value;
    }
  };
  const started = view.performance.now();
  const tick = now => {
    if (stopped) return;
    paint((now - started) / 1000);
    frame = view.requestAnimationFrame(tick);
  };
  const schedule = (callback, delay) => {
    const timer = view.setTimeout(() => { timers.delete(timer); if (!stopped) callback(); }, delay);
    timers.add(timer);
  };
  const stopMotion = () => {
    if (frame !== null) view.cancelAnimationFrame(frame);
    frame = null;
    timers.forEach(timer => view.clearTimeout(timer));
    timers.clear();
    cannon?.reset();
    canvas?.remove();
    cannon = canvas = null;
    dialog.classList.remove('finale-playing');
  };
  const stop = () => {
    if (stopped) return;
    stopped = true;
    onClose();
    stopMotion();
    view.removeEventListener('resize', fit);
    view.removeEventListener('pagehide', stop);
    motion.removeEventListener?.('change', onMotion);
    if (dialog.open) dialog.close();
    dialog.remove();
  };
  const onMotion = () => { if (motion.matches) stopMotion(); };

  dialog.querySelector('.finale-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', stop);
  view.addEventListener('resize', fit);
  view.addEventListener('pagehide', stop, { once: true });
  motion.addEventListener?.('change', onMotion);
  dialog.showModal();
  fit();
  doc.fonts?.ready.then(() => { if (!stopped) fit(); });
  if (motion.matches) return stop;

  dialog.classList.add('finale-playing');
  frame = view.requestAnimationFrame(tick);
  loadConfetti().then(({ default: confetti }) => {
    if (stopped || motion.matches) return;
    canvas = doc.createElement('canvas');
    canvas.className = 'finale-confetti';
    canvas.setAttribute('aria-hidden', 'true');
    dialog.append(canvas);
    cannon = confetti.create(canvas, { resize: true, useWorker: true, disableForReducedMotion: true });
    const small = view.innerWidth < 620;
    const scale = small ? 0.6 : 1;
    const fire = (count, options) => cannon?.({ particleCount: Math.round(count * scale), colors: FINALE_COLORS, ticks: 260, disableForReducedMotion: true, ...options });
    const flex = confetti.shapeFromText?.({ text: '💪', scalar: 2.4 });
    fire(220, { spread: 160, startVelocity: small ? 42 : 60, origin: { x: 0.5, y: 0.55 }, scalar: 1.2 });
    // Side cannons keep firing for a few seconds, then two last waves from the top.
    for (let shot = 1; shot <= 14; shot++) {
      schedule(() => {
        fire(40, { angle: 60, spread: 70, startVelocity: small ? 48 : 70, origin: { x: 0, y: 0.75 } });
        fire(40, { angle: 120, spread: 70, startVelocity: small ? 48 : 70, origin: { x: 1, y: 0.75 } });
      }, shot * 260);
    }
    schedule(() => fire(120, { shapes: ['star'], spread: 360, startVelocity: 38, scalar: 1.5, origin: { x: 0.5, y: 0.4 } }), 1400);
    if (flex) schedule(() => fire(30, { shapes: [flex], spread: 120, startVelocity: 45, scalar: 2.4, flat: true, origin: { x: 0.5, y: 0.6 } }), 2200);
    schedule(() => fire(260, { spread: 180, angle: 270, startVelocity: 20, gravity: 0.7, ticks: 400, origin: { x: 0.5, y: -0.1 } }), 4200);
    schedule(() => fire(200, { spread: 180, angle: 270, startVelocity: 20, gravity: 0.7, ticks: 400, origin: { x: 0.5, y: -0.1 } }), 5600);
  }).catch(() => {}); // Decoration must never block the saved result.
  return stop;
}
