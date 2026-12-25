// The BlankLearn film: one unbroken zoom. Every world sits inside something in
// the world before it, so the camera only ever goes in, until it comes all the
// way back out. frame(t) is a pure function of time; render.mjs steps it.
const W = 1920;
const H = 1080;
const C = {
  lime: '#c6f135', cobalt: '#2f6fff', violet: '#a45bff', mint: '#17d69e', amber: '#ffc81f',
  coral: '#ff6b4a', rose: '#ff5c8a', teal: '#2dd4bf', sky: '#4cc3ff', ink: '#0a0e0c', paper: '#ffffff'
};
const MODE_COLOURS = [C.lime, C.cobalt, C.violet, C.mint, C.amber, C.coral, C.rose, C.teal, C.sky];
export const DURATION = 27;
/** Everything the score needs to hit: [time, name, value]. */
export const cues = [];
const cue = (time, name, value = 0) => cues.push([+time.toFixed(4), name, value]);

await document.fonts.load('600 100px Geist');
const layer = new OffscreenCanvas(W, H);
const ctx = layer.getContext('2d', { alpha: false });
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
/** Progress of something that starts at `a` and takes `d` seconds. */
const at = (t, a, d) => clamp((t - a) / d);
const lerp = (a, b, p) => a + (b - a) * p;
const out = (x) => 1 - (1 - x) ** 4;
const inOut = (x) => (x < 0.5 ? 8 * x ** 4 : 1 - (-2 * x + 2) ** 4 / 2);
const spring = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : 1 - Math.exp(-6.5 * x) * Math.cos(9.5 * x));
const noise = (n) => { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };
const mix = (a, b, p) => {
  const c = [1, 3, 5].map((i) => Math.round(lerp(parseInt(a.slice(i, i + 2), 16), parseInt(b.slice(i, i + 2), 16), p)));
  return `rgb(${c})`;
};

function rect(x, y, w, h, fill) { ctx.fillStyle = fill; ctx.fillRect(x, y, w, h); }
/** A world's own colour, well past its edges: some doors are taller than a screen. */
const ground = (fill) => rect(-W, -H, W * 3, H * 3, fill);
function edge(x, y, w, h, width = 5, colour = C.ink) { ctx.strokeStyle = colour; ctx.lineWidth = width; ctx.strokeRect(x, y, w, h); }
function font(size, spacing = -0.05) { ctx.font = `600 ${size}px Geist`; ctx.letterSpacing = `${size * spacing}px`; }
function text(words, x, y, size, fill = C.ink, align = 'left', spacing = -0.05) {
  font(size, spacing);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = fill;
  // The last letter's spacing is not part of what the eye centres.
  const width = ctx.measureText(words).width - size * spacing;
  ctx.fillText(words, align === 'mid' ? x - width / 2 : align === 'right' ? x - width : x, y);
}
const widthOf = (words, size, spacing = -0.05) => { font(size, spacing); return ctx.measureText(words).width; };
/** Scale (and shift) what is drawn about a point. */
function about(x, y, scale, draw, dx = 0, dy = 0, turn = 0) {
  if (scale <= 0) return;
  ctx.save();
  ctx.translate(x + dx, y + dy);
  ctx.rotate(turn);
  ctx.scale(scale, scale);
  ctx.translate(-x, -y);
  draw();
  ctx.restore();
}
function tick(x, y, s, colour, width = s * 0.24) {
  ctx.strokeStyle = colour; ctx.lineWidth = width; ctx.lineCap = 'square'; ctx.lineJoin = 'miter';
  ctx.beginPath(); ctx.moveTo(x - s * 0.5, y + s * 0.02); ctx.lineTo(x - s * 0.12, y + s * 0.38); ctx.lineTo(x + s * 0.54, y - s * 0.4); ctx.stroke();
}
function cross(x, y, s, colour, width = s * 0.24) {
  ctx.strokeStyle = colour; ctx.lineWidth = width; ctx.lineCap = 'square';
  ctx.beginPath(); ctx.moveTo(x - s * 0.36, y - s * 0.36); ctx.lineTo(x + s * 0.36, y + s * 0.36); ctx.moveTo(x + s * 0.36, y - s * 0.36); ctx.lineTo(x - s * 0.36, y + s * 0.36); ctx.stroke();
}
/** A mode's name, huge along the bottom; its letters rise out of the floor one after another. */
function title(words, t, start, colour = C.ink, size = 268) {
  let x = 70;
  const y = 1000;
  ctx.save();
  ctx.beginPath(); ctx.rect(-W, y - size, W * 3, size * 1.24); ctx.clip();
  [...words].forEach((letter, i) => {
    const p = out(at(t, start + i * 0.022, 0.42));
    if (p > 0) text(letter, x, y + (1 - p) * size * 1.2, size, colour);
    x = 70 + widthOf(words.slice(0, i + 1), size);
  });
  ctx.restore();
}

// ---------------------------------------------------------------- the worlds
// `box`: what the camera flies into: centre, width, height, or a radius.
// `from`..`to`: the flight into it. `wipe`: when the next world fills it.

const NOTE = ['Gravity keeps', 'planets in orbit.'];
const NOTE_SIZE = 244;
const TERM = 'Gravity';
const NOTE_Y = [500, 776];
const TYPED = { start: 0.3, each: 0.046 };
const NOTE_X = 118;
const CARET = [NOTE_SIZE * 0.78, NOTE_SIZE * 0.97];
const TERM_BOX = { x: NOTE_X - 24, y: NOTE_Y[0] - NOTE_SIZE * 0.9, w: widthOf(TERM, NOTE_SIZE) + 30, h: NOTE_SIZE * 1.22 };
{
  let n = 0;
  for (const line of NOTE) for (const letter of line) { if (letter !== ' ') cue(TYPED.start + n * TYPED.each, 'key', n); n += 1; }
  cue(2, 'mark');
  cue(2.5, 'fall');
  [...TERM].forEach((_, i) => cue(3 + i * 0.0833, 'type', i));
  cue(3.62, 'right');
}
function notes(t) {
  ground(C.paper);
  const shown = Math.floor((t - TYPED.start) / TYPED.each) + 1;
  const x0 = NOTE_X;
  const swipe = out(at(t, 2, 0.26));
  const right = t >= 3.62;
  const hit = right ? 1 + 0.05 * Math.sin(Math.PI * at(t, 3.62, 0.22)) : 1;
  const b = TERM_BOX;
  about(b.x + b.w / 2, b.y + b.h / 2, hit, () => {
    if (swipe > 0) rect(b.x, b.y, b.w * swipe, b.h, right ? C.mint : C.lime);
    if (t < 2.5) {
      text(TERM.slice(0, clamp(shown, 0, TERM.length)), x0, NOTE_Y[0], NOTE_SIZE);
    } else {
      // The word drops out and leaves its ghost, which is then typed over.
      const ghost = at(t, 2.62, 0.2);
      const typed = clamp(Math.floor((t - 3) / 0.0833) + 1, 0, TERM.length);
      ctx.globalAlpha = 0.2 * ghost;
      text(TERM, x0, NOTE_Y[0], NOTE_SIZE);
      ctx.globalAlpha = 1;
      text(TERM.slice(0, typed), x0, NOTE_Y[0], NOTE_SIZE);
      if (typed < TERM.length && ghost > 0) rect(x0 + widthOf(TERM.slice(0, typed), NOTE_SIZE) + 2, NOTE_Y[0] - CARET[0], 13, CARET[1], C.ink);
    }
  });
  if (shown > TERM.length) text(NOTE[0].slice(TERM.length, clamp(shown, 0, NOTE[0].length)), x0 + widthOf(TERM, NOTE_SIZE), NOTE_Y[0], NOTE_SIZE);
  if (shown > NOTE[0].length) text(NOTE[1].slice(0, shown - NOTE[0].length), x0, NOTE_Y[1], NOTE_SIZE);
  if (t < 2) {
    const onSecond = shown > NOTE[0].length;
    const words = onSecond ? NOTE[1].slice(0, shown - NOTE[0].length) : NOTE[0].slice(0, Math.max(0, shown));
    const blink = shown < 31 || Math.floor(t * 4) % 2 === 0;
    if (blink) rect(x0 + widthOf(words, NOTE_SIZE) + 8, NOTE_Y[onSecond ? 1 : 0] - CARET[0], 13, CARET[1], C.ink);
  }
  if (t >= 2.5 && t < 3.6) {
    // Gravity, taken literally.
    [...TERM].forEach((letter, i) => {
      const s = t - 2.5 - i * 0.03;
      const lx = x0 + widthOf(TERM.slice(0, i), NOTE_SIZE);
      const g = 5200;
      const floor = H - 40 - NOTE_Y[0];
      const land = Math.sqrt((2 * floor) / g);
      let y = 0;
      let turn = 0;
      let dx = 0;
      if (s > 0) {
        const side = (noise(i + 3) - 0.5) * 2;
        if (s < land) y = 0.5 * g * s * s;
        else { const u = s - land; y = floor - (640 + 420 * noise(i)) * u + 0.5 * g * 0.62 * u * u; if (y > floor && u > 0.1) y = floor + (u - 0.1) * 1700; }
        turn = side * s * 1.5;
        dx = side * s * 210;
      }
      about(lx + 55, NOTE_Y[0] - 70, 1, () => text(letter, lx, NOTE_Y[0], NOTE_SIZE), dx, y, turn);
    });
  }
}

const FLIP = 0.34;
cue(4.05, 'title'); cue(4.5, 'flip'); cue(5, 'deal'); cue(5.5, 'flip', 1);
const SATURN = { x: 960, y: 372, r: 118 };
function card(t, x, y, w, h, turned, front, back) {
  // A real turn: the card is drawn in thin upright strips, each at its own depth.
  const angle = turned * Math.PI;
  const face = Math.cos(angle) >= 0;
  const squeeze = Math.abs(Math.cos(angle));
  const lift = Math.sin(angle);
  if (lift < 0.002) { rect(x - w / 2, y - h / 2, w, h, C.paper); edge(x - w / 2, y - h / 2, w, h, 7); (face ? front : back)(); return; }
  const slices = 90;
  for (let i = 0; i < slices; i += 1) {
    const a = i / slices - 0.5;
    const b = (i + 1) / slices - 0.5;
    const z = ((a + b) / 2) * 2 * lift * (face ? 1 : -1);
    const depth = 1 / (1 + z * 0.24);
    ctx.save();
    ctx.translate(x, y - lift * 34);
    ctx.scale(squeeze * depth, depth);
    ctx.beginPath(); ctx.rect(a * w - 0.8 / Math.max(squeeze, 0.05), -h / 2 - 6, (b - a) * w + 1.6 / Math.max(squeeze, 0.05), h + 12); ctx.clip();
    ctx.translate(-x, -y);
    rect(x - w / 2, y - h / 2, w, h, C.paper); edge(x - w / 2, y - h / 2, w, h, 7);
    (face ? front : back)();
    ctx.restore();
  }
}
function flashcards(t) {
  ground(C.cobalt);
  title('Flashcards', t, 4.05);
  const { x, y } = SATURN;
  const w = 900;
  const h = 540;
  const enter = spring(at(t, 4.0, 0.55));
  about(x, y, 1, () => {
    rect(x - w / 2 + 40, y - h / 2 + 40, w, h, C.paper); edge(x - w / 2 + 40, y - h / 2 + 40, w, h, 7);
    card(t, x, y, w, h, inOut(at(t, 5.5, FLIP)),
      () => text('Saturn', x, y + 70, 214, C.ink, 'mid'),
      () => saturn(t));
    if (t < 5.4) {
      const away = at(t, 5, 0.34) ** 2;
      about(x, y, 1, () => card(t, x, y, w, h, inOut(at(t, 4.5, FLIP)),
        () => text('Eclipse', x, y + 70, 214, C.ink, 'mid'),
        () => eclipse(t)), away * 1900, away * -260, away * 0.7);
    }
  }, 0, (1 - enter) * -900);
}
function eclipse(t) {
  const { x, y } = SATURN;
  const p = out(at(t, 4.62, 0.5));
  ctx.save();
  ctx.beginPath(); ctx.rect(x - 446, y - 266, 892, 532); ctx.clip();
  for (let i = 0; i < 16; i += 1) {
    const a = (i / 16) * Math.PI * 2 + t * 0.5;
    const r = 176 + (i % 2) * 40;
    ctx.save(); ctx.translate(x + Math.cos(a) * r, y + Math.sin(a) * r); ctx.rotate(a); rect(-20, -9, 40 * p, 18, C.amber); ctx.restore();
  }
  ctx.fillStyle = C.amber; ctx.beginPath(); ctx.arc(x, y, 142, 0, 7); ctx.fill();
  ctx.fillStyle = C.ink; ctx.beginPath(); ctx.arc(x + (1 - p) * -330, y, 128, 0, 7); ctx.fill();
  ctx.restore();
}
function saturn(t) {
  const { x, y, r } = SATURN;
  const ring = (from, to) => {
    for (const [size, colour, width] of [[2.32, C.ink, 26], [1.78, C.coral, 30]]) {
      ctx.strokeStyle = colour; ctx.lineWidth = width; ctx.lineCap = 'butt';
      ctx.beginPath(); ctx.ellipse(x, y, r * size, r * size * 0.27, -0.3, from, to); ctx.stroke();
    }
  };
  ring(Math.PI, Math.PI * 2);
  ctx.fillStyle = C.amber; ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fill();
}
const saturnFront = (t, u) => {
  const { x, y, r } = SATURN;
  for (const [size, colour, width] of [[2.32, C.ink, 26], [1.78, C.coral, 30]]) {
    ctx.strokeStyle = colour; ctx.lineWidth = width; ctx.lineCap = 'butt';
    const wide = r * size * (1 + 1.6 * u * u);
    ctx.beginPath(); ctx.ellipse(x, y, wide, wide * 0.27 * (1 + 3 * u * u), -0.3, 0, Math.PI); ctx.stroke();
  }
};

const TILE = { w: 430, h: 320, gap: 16 };
const TILES = [
  ['Mars', 0], ['Orbits Earth', 1], ['Comet', 2], ['The red planet', 0],
  ['Ice with a tail', 2], ['The Sun', 3], ['Moon', 1], ['The nearest star', 3]
];
const PAIR_AT = [7, 7.5, 8, 8.5];
const LAST_TILE = 5;
const tileAt = (i) => ({ x: 76 + (i % 4) * (TILE.w + TILE.gap), y: 56 + Math.floor(i / 4) * (TILE.h + TILE.gap) });
cue(6.55, 'title', 1);
PAIR_AT.forEach((time, i) => { cue(time - 0.18, 'pick', i); cue(time, 'pair', i); });
function match(t) {
  ground(C.amber);
  title('Match', t, 6.5);
  TILES.forEach(([words, pair], i) => {
    const { x, y } = tileAt(i);
    const first = TILES.findIndex(([, p]) => p === pair) === i;
    const picked = t >= PAIR_AT[pair] - (first ? 0.18 : 0);
    const stays = i === LAST_TILE;
    const gone = stays ? 0 : at(t, PAIR_AT[pair] + 0.16, 0.2);
    const enter = spring(at(t, 6.42 + (i % 4) * 0.05 + Math.floor(i / 4) * 0.07, 0.5));
    const punch = picked ? 1 - 0.07 * Math.sin(Math.PI * at(t, PAIR_AT[pair] - (first ? 0.18 : 0), 0.16)) : 1;
    about(x + TILE.w / 2, y + TILE.h / 2, enter * punch * (1 - gone ** 2), () => {
      rect(x, y, TILE.w, TILE.h, picked ? C.ink : C.paper);
      const lines = words.split(' ').length > 2 ? [words.split(' ').slice(0, -1).join(' '), words.split(' ').at(-1)] : words.length > 9 ? words.split(' ') : [words];
      const size = Math.min(lines.length > 1 ? 82 : 112, ...lines.map((line) => (TILE.w - 64) / widthOf(line, 1000) * 1000));
      lines.forEach((line, k) => text(line, x + TILE.w / 2, y + TILE.h / 2 + size * 0.35 + (k - (lines.length - 1) / 2) * size, size, picked ? C.paper : C.ink, 'mid'));
    }, 0, 0, gone * 0.5 * (i % 2 ? 1 : -1));
  });
}

const VERDICT = 10;
cue(8.95, 'title', 2); cue(VERDICT, 'stamp');
const TRUE_BUTTON = { x: 1398, y: 640, w: 904, h: 220 };
function truefalse(t) {
  ground(C.rose);
  title('True or false', t, 9);
  const drop = spring(at(t, 8.95, 0.5));
  about(960, 280, 1, () => {
    rect(56, 56, 1808, 456, C.paper);
    text('Venus is hotter', 960, 262, 190, C.ink, 'mid');
    text('than Mercury.', 960, 442, 190, C.ink, 'mid');
  }, 0, (1 - drop) * -620);
  const pressed = t >= VERDICT;
  const b = TRUE_BUTTON;
  const rise = [spring(at(t, 9.1, 0.5)), spring(at(t, 9.18, 0.5))];
  about(508, b.y, 1, () => {
    rect(56, 530, b.w - 0, b.h, C.ink);
    cross(330, 640, 78, C.paper); text('False', 410, 690, 140, C.paper);
  }, (1 - rise[0]) * -1100);
  const hit = pressed ? 1 + 0.1 * Math.sin(Math.PI * at(t, VERDICT, 0.24)) : 1;
  about(b.x + 14, b.y, hit, () => {
    rect(976, 530, 888, b.h, pressed ? C.teal : C.ink);
    tick(1262, 640, 84, pressed ? C.ink : C.paper); text('True', 1346, 690, 140, pressed ? C.ink : C.paper);
  }, (1 - rise[1]) * 1100);
}

const CELL = 124;
const GRID = { x: 1116, y: 40 };
const WORDS = [
  { word: 'ORBIT', col: 0, row: 0, down: false, at: 11.5, clue: ['A path', 'around a', 'planet'] },
  { word: 'ROCKET', col: 1, row: 0, down: true, at: 12, clue: ['It beats', 'gravity'] },
  { word: 'COMET', col: 1, row: 2, down: false, at: 12.5, clue: ['A dirty', 'snowball'] },
  { word: 'TITAN', col: 5, row: 2, down: true, at: 13, clue: ['Saturn’s', 'biggest', 'moon'] }
];
const LETTER = 0.075;
cue(10.95, 'title', 3);
WORDS.forEach(({ word, at: start }, w) => { [...word].forEach((_, i) => cue(start + i * LETTER, 'tick', w * 2 + i)); cue(start + word.length * LETTER, 'solved', w); });
const cellAt = (col, row) => ({ x: GRID.x + col * CELL, y: GRID.y + row * CELL });
const LAST_CELL = cellAt(5, 6);
function crossword(t) {
  ground(C.teal);
  title('Crossword', t, 11, C.ink, 262);
  const cells = new Map();
  for (const { word, col, row, down, at: start } of WORDS) {
    [...word].forEach((letter, i) => {
      const c = col + (down ? 0 : i);
      const r = row + (down ? i : 0);
      const time = start + i * LETTER;
      const seen = cells.get(`${c},${r}`);
      cells.set(`${c},${r}`, { c, r, letter, time: seen ? Math.min(seen.time, time) : time, solved: seen ? [...seen.solved, start + word.length * LETTER] : [start + word.length * LETTER] });
    });
  }
  for (const { c, r, letter, time, solved } of cells.values()) {
    const { x, y } = cellAt(c, r);
    const last = c === 5 && r === 6;
    const enter = spring(at(t, 10.95 + (c + r) * 0.03, 0.45));
    const bounce = solved.reduce((sum, when) => sum + Math.sin(Math.PI * at(t, when + (c + r) * 0.012, 0.2)), 0);
    about(x + CELL / 2, y + CELL / 2, enter * (1 + bounce * 0.09), () => {
      const flash = solved.some((when) => t >= when && t < when + 0.2);
      rect(x, y, CELL, CELL, last && t >= time ? C.sky : flash ? C.amber : C.paper);
      edge(x, y, CELL, CELL, 6);
      if (t >= time) text(letter, x + CELL / 2, y + 93, 92, C.ink, 'mid', 0);
    });
  }
  const current = WORDS.findLast(({ at: start }) => t >= start - 0.14) ?? WORDS[0];
  const p = out(at(t, current.at - (current === WORDS[0] ? 0.34 : 0.14), 0.24));
  ctx.save();
  ctx.beginPath(); ctx.rect(0, 0, 1080, 800); ctx.clip();
  current.clue.forEach((line, i) => text(line, 70 + (1 - p) * -900, 222 + i * 176, 184));
  ctx.restore();
  gnome(t);
}
/** One of the app's crossword gnomes. He hops each time a word is solved. */
function gnome(t) {
  const up = spring(at(t, 11.15, 0.5));
  const hop = WORDS.reduce((sum, { word, at: start }) => sum + Math.sin(Math.PI * at(t, start + word.length * LETTER, 0.3)), 0);
  const size = 5.3;
  ctx.save();
  ctx.translate(1412, 1080 - 284 * up - hop * 84);
  ctx.scale(size, size);
  ctx.lineWidth = 1.3; ctx.strokeStyle = C.ink; ctx.lineJoin = 'round';
  const shape = (path, fill) => { const p = new Path2D(path); ctx.fillStyle = fill; ctx.fill(p); ctx.stroke(p); };
  const disc = (x, y, r, fill, line = true) => { ctx.fillStyle = fill; ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fill(); if (line) ctx.stroke(); };
  ctx.beginPath(); ctx.roundRect(13, 47, 7, 5, 2.5); ctx.roundRect(24, 47, 7, 5, 2.5); ctx.fillStyle = C.ink; ctx.fill(); ctx.stroke();
  ctx.beginPath(); ctx.roundRect(12, 34, 20, 17, 7); ctx.fillStyle = C.violet; ctx.fill(); ctx.stroke();
  disc(22, 27, 9.5, '#f1c7a1');
  shape('M12 29c2 9 18 9 20 0c-2 4-6 6-10 6s-8-2-10-6z', '#ffffff');
  shape('M10.5 24.5C12 14 18 5 27 2c-2 5-1 10 3.5 15.5c1.6 2 2.3 4.6 2.5 7z', C.coral);
  disc(22, 29, 2.4, '#e0825c', false);
  for (const x of [18.6, 25.4]) { disc(x, 25, 2.7, '#fff', false); disc(x - 0.9, 24.2, 1.4, C.ink, false); }
  ctx.restore();
}

const PIECES = ['As', 'tro', 'naut'];
const PIECE = { w: 470, h: 330, gap: 24 };
const SNAP = [14, 14.5, 15];
cue(13.45, 'title', 4); SNAP.forEach((time, i) => cue(time, 'snap', i)); cue(15.25, 'join');
const slotX = (i) => 960 + (i - 1) * (PIECE.w + PIECE.gap) - PIECE.w / 2;
const WHOLE = { x: 960, y: 330 };
function assemble(t) {
  ground(C.sky);
  title('Assemble', t, 13.5);
  const joined = inOut(at(t, 15.12, 0.2));
  const y = WHOLE.y - PIECE.h / 2;
  const black = t >= 15.25;
  const tray = [1, 2, 0];
  ctx.setLineDash([26, 18]);
  PIECES.forEach((_, i) => { if (t < SNAP[i]) edge(slotX(i) + 4, y + 4, PIECE.w - 8, PIECE.h - 8, 8); });
  ctx.setLineDash([]);
  // Decoys, as in the game: they stay in the tray and drop away at the end.
  for (const [i, words] of [['cos', 0], ['ic', 1]].entries()) {
    const p = spring(at(t, 13.7 + i * 0.06, 0.45));
    const off = at(t, 14.95, 0.3) ** 2;
    const x = 1360 + i * 250;
    about(x + 115, 640, 0.92 * p, () => { rect(x, 556, 230, 170, C.paper); rect(x, 712, 230, 14, C.ink); text(words[0], x + 115, 672, 96, C.ink, 'mid'); }, off * 300, off * 800, off * 1.4);
  }
  PIECES.forEach((words, i) => {
    const p = inOut(at(t, SNAP[i] - 0.3, 0.3));
    const enter = spring(at(t, 13.55 + tray[i] * 0.07, 0.45));
    const fromX = 90 + tray[i] * 400;
    const w = lerp(370, PIECE.w, p);
    const h = lerp(170, PIECE.h, p);
    const gap = joined * (1 - i) * PIECE.gap;
    const x = lerp(fromX, slotX(i), p) + gap;
    const yy = lerp(556, y, p) - Math.sin(p * Math.PI) * 60;
    const hit = 1 + 0.07 * Math.sin(Math.PI * at(t, SNAP[i], 0.18));
    about(x + w / 2, yy + h / 2, enter * hit, () => {
      rect(x, yy, w + 1, h, black ? C.ink : C.paper);
      if (!black) rect(x, yy + h - lerp(14, 24, p), w + 1, lerp(14, 24, p), C.ink);
      if (!black) text(words, x + w / 2, yy + h / 2 + lerp(30, 72, p), lerp(110, 226, p), C.ink, 'mid');
    });
  });
  if (black) {
    const b = 1 + 0.05 * Math.sin(Math.PI * at(t, 15.25, 0.2));
    about(WHOLE.x, WHOLE.y, b, () => { rect(slotX(0) + PIECE.gap, y, PIECE.w * 3, PIECE.h, C.ink); text('Astronaut', WHOLE.x, WHOLE.y + 84, 262, C.paper, 'mid'); });
  }
}

const PLANET = { x: 1318, y: 500, r: 300 };
cue(15.95, 'space'); cue(18, 'line');
const ball = Array.from({ length: 560 }, (_, i) => {
  const y = 1 - (2 * (i + 0.5)) / 560;
  const a = i * Math.PI * (3 - Math.sqrt(5));
  const r = Math.sqrt(1 - y * y);
  return { p: [Math.cos(a) * r, y, Math.sin(a) * r], n: [Math.cos(a) * r, y, Math.sin(a) * r], size: 0.068, colour: MODE_COLOURS[Math.floor(noise(i) * 9)], i };
});
const rings = [[1.5, 60], [1.66, 66], [1.82, 72], [2.1, 84], [2.26, 90]].flatMap(([r, count], band) =>
  Array.from({ length: count }, (_, k) => {
    const a = (k / count) * Math.PI * 2;
    return { p: [Math.cos(a) * r, 0, Math.sin(a) * r], flat: a, size: 0.058, colour: band < 3 ? C.paper : C.lime, i: 600 + band * 100 + k };
  }));
const spin = ([x, y, z], a) => [x * Math.cos(a) + z * Math.sin(a), y, -x * Math.sin(a) + z * Math.cos(a)];
const tilt = ([x, y, z]) => { // lean back, then sideways
  const [c, s] = [Math.cos(0.36), Math.sin(0.36)];
  const [y1, z1] = [y * c - z * s, y * s + z * c];
  const [c2, s2] = [Math.cos(-0.26), Math.sin(-0.26)];
  return [x * c2 - y1 * s2, x * s2 + y1 * c2, z1];
};
const plus = (a, b, k) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const VIEW = 5.2;
const project = ([x, y, z]) => { const k = VIEW / (VIEW - z); return [PLANET.x + x * k * PLANET.r, PLANET.y + y * k * PLANET.r, k]; };
function space(t) {
  ground(C.ink);
  for (let i = 0; i < 90; i += 1) {
    const depth = 0.3 + noise(i + 7) * 0.7;
    const x = (((noise(i) * 2200 - (t - 15) * 34 * depth) % 2200) + 2200) % 2200 - 140;
    const s = 3 + depth * 5;
    const on = 0.35 + 0.65 * Math.abs(Math.sin(t * 1.4 + i));
    ctx.globalAlpha = on * depth * at(t, 15.6, 0.6);
    rect(x, noise(i + 50) * H, s, s, C.paper);
  }
  ctx.globalAlpha = 1;
  const turn = t * 0.62;
  const quads = [];
  for (const tile of [...ball, ...rings]) {
    const flat = tile.flat !== undefined;
    const home = tilt(spin(tile.p, turn * (flat ? 0.7 : 1)));
    // Which way the tile faces, and its two edges.
    const n = flat ? tilt([0, -1, 0]) : home;
    const e1 = flat ? tilt(spin([-Math.sin(tile.flat), 0, Math.cos(tile.flat)], turn * 0.7)) : tilt(spin((() => { const [x, , z] = tile.p; const l = Math.hypot(x, z) || 1; return [-z / l, 0, x / l]; })(), turn));
    const e2 = [n[1] * e1[2] - n[2] * e1[1], n[2] * e1[0] - n[0] * e1[2], n[0] * e1[1] - n[1] * e1[0]];
    // Tiles stream past the camera and find their place.
    const start = 15.7 + noise(tile.i + 20) * 1.25 + (flat ? 0.45 : 0);
    const p = out(at(t, start, 1.0));
    if (p <= 0) continue;
    const a = noise(tile.i + 90) * Math.PI * 2;
    const far = [Math.cos(a) * 4.6 * (0.5 + noise(tile.i)), Math.sin(a) * 3.2 * (0.5 + noise(tile.i + 1)), 3.6];
    const centre = [0, 1, 2].map((k) => lerp(far[k], home[k], p));
    if (centre[2] > VIEW - 0.5) continue;
    // Remembered tiles fade with every turn; coming round to the front lights them again.
    const facing = n[2];
    let colour = tile.colour;
    let size = tile.size;
    if (!flat) {
      const phase = ((Math.atan2(home[2], home[0]) + Math.PI * 4 - 2.2) % (Math.PI * 2)) / (Math.PI * 2);
      const lit = phase; // 1 as it comes round to the front, falling to 0 a turn later
      const memory = clamp(lit * 1.5 - 0.42);
      const pop = clamp(1 - (1 - lit) / 0.05);
      size *= 1 + pop * 0.5;
      colour = pop > 0.02 && lit > 0.5 ? mix(tile.colour, C.paper, pop) : mix('#27302b', tile.colour, clamp(memory + (1 - at(t, 16.8, 0.9))));
      if (facing < 0) colour = '#141a17';
    }
    const corner = (u, v) => project(plus(plus(centre, e1, u * size), e2, v * size));
    quads.push({ z: centre[2], colour, points: [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)] });
  }
  quads.sort((a, b) => a.z - b.z);
  for (const { colour, points } of quads) {
    ctx.fillStyle = colour;
    ctx.beginPath(); points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath(); ctx.fill();
  }
  ['Back', 'before', 'you forget.'].forEach((line, i) => {
    const p = out(at(t, 17 + i * 0.12, 0.5));
    if (p <= 0) return;
    ctx.save();
    ctx.beginPath(); ctx.rect(0, 420 + i * 166, 1400, 190); ctx.clip();
    text(line, 70, 580 + i * 166 + (1 - p) * 200, 178, C.paper);
    ctx.restore();
  });
}

/** The last world, and the outermost: the website's own opening. */
const END = 22;
const END_BLANK = { x: 1216, y: 495, w: 1040, h: 268 };
[...'quizzed'].forEach((_, i) => cue(END + 0.5 + i * 0.125, 'type', i));
cue(END + 1.5, 'right', 1);
const ART = [
  () => { rect(0, 24, 170, 40, mix(C.lime, C.paper, 0.6)); rect(0, 60, 170, 4, C.ink); text('orbi|', 10, 54, 32); text('is a path', 0, 106, 32); text('around it', 0, 146, 32); },
  () => { rect(36, 48, 180, 110, C.paper); edge(36, 48, 180, 110, 3); rect(10, 24, 180, 110, C.paper); edge(10, 24, 180, 110, 3); text('Mars', 100, 95, 54, C.ink, 'mid'); },
  () => ['Comet', 'Venus', 'Moon'].forEach((w, i) => { rect(0, 16 + i * 50, 220, 44, i === 1 ? C.ink : C.paper); text(w, 14, 48 + i * 50, 30, i === 1 ? C.paper : C.ink); }),
  () => { rect(6, 16, 190, 200, C.paper); [1, 3, 0].forEach((pick, r) => [0, 1, 2, 3].forEach((k) => { ctx.beginPath(); ctx.arc(36 + k * 43, 46 + r * 44, 15, 0, 7); ctx.fillStyle = k === pick ? C.ink : C.paper; ctx.fill(); ctx.strokeStyle = C.ink; ctx.lineWidth = 3; ctx.stroke(); })); },
  () => { rect(-10, 22, 240, 200, C.paper); text('Mars,', 14, 76, 46); text('Venu|', 14, 128, 46); },
  () => [[0, 0, 1], [1, 0, 0], [0, 1, 0], [1, 1, 1]].forEach(([c, r, on]) => rect(c * 98 - 2, 12 + r * 76, 92, 70, on ? C.ink : C.paper)),
  () => { rect(0, 16, 188, 70, C.paper); text('Hot?', 94, 66, 46, C.ink, 'mid'); rect(0, 94, 91, 56, C.ink); rect(97, 94, 91, 56, C.ink); cross(45, 122, 28, C.paper, 6); tick(142, 122, 30, C.paper, 6); },
  () => { [...'STAR'].forEach((l, i) => { rect(i * 47, 56, 47, 47, C.paper); edge(i * 47, 56, 47, 47, 3); text(l, i * 47 + 23, 91, 33, C.ink, 'mid', 0); }); rect(94, 103, 47, 47, C.amber); edge(94, 103, 47, 47, 3); rect(94, 9, 47, 47, C.paper); edge(94, 9, 47, 47, 3); text('S', 117, 44, 33, C.ink, 'mid', 0); },
  () => ['Sa', 'tu'].forEach((w, i) => { rect(i * 66, 40, 60, 80, C.paper); rect(i * 66, 113, 60, 7, C.ink); text(w, i * 66 + 30, 91, 34, C.ink, 'mid'); })
];
const MODE_NAMES = ['Fill in blanks', 'Flashcards', 'Learn', 'Test', 'Recall', 'Match', 'True or false', 'Crossword', 'Assemble'];
MODE_NAMES.forEach((_, i) => cue(END + 1.75 + i * 0.05, 'riseTile', i));
cue(END + 2.5, 'logo');
function finale(t) {
  ground(C.cobalt);
  rect(0, 0, W, 330, C.lime);
  text('Paste your notes.', 60, 232, 236);
  text('Get', 250, 572, 236);
  const b = END_BLANK;
  const done = t >= END + 1.5;
  const hit = done ? 1 + 0.06 * Math.sin(Math.PI * at(t, END + 1.5, 0.24)) : 1;
  about(b.x, b.y, hit, () => {
    rect(b.x - b.w / 2, b.y - b.h / 2, b.w, b.h, done ? C.mint : C.paper);
    if (t < END + 0.2) return;
    const x = b.x - b.w / 2 + 26;
    const typed = clamp(Math.floor((t - END - 0.5) / 0.125) + 1, 0, 7);
    ctx.globalAlpha = 0.2; text('quizzed', x, 572, 236); ctx.globalAlpha = 1;
    text('quizzed', x, 572, 236, 'transparent');
    text('quizzed'.slice(0, typed), x, 572, 236);
    if (!done && (typed > 0 || Math.floor(t * 4) % 2 === 0)) rect(x + widthOf('quizzed'.slice(0, typed), 236) + 2, 572 - 182, 13, 228, C.ink);
  });
  const w = W / 9;
  MODE_NAMES.forEach((name, i) => {
    const p = spring(at(t, END + 1.75 + i * 0.05, 0.5));
    if (p <= 0) return;
    ctx.save();
    ctx.translate(i * w, 660 + (1 - p) * 460);
    ctx.beginPath(); ctx.rect(0, 0, w + 1, 460); ctx.clip();
    rect(0, 0, w + 1, 460, MODE_COLOURS[[0, 1, 2, 3, 5, 4, 6, 7, 8][i]]);
    text(name, 16, 42, 30, C.ink, 'left', -0.03);
    ctx.translate(16, 50);
    ART[i]();
    ctx.restore();
  });
  const foot = out(at(t, END + 2.5, 0.45));
  if (foot > 0) {
    ctx.save();
    ctx.translate(0, (1 - foot) * 230);
    rect(0, 870, W, 210, C.ink);
    // The logo
    ctx.save(); ctx.translate(60, 921); ctx.scale(108 / 32, 108 / 32);
    rect(0, 0, 32, 32, '#546bf3');
    ctx.strokeStyle = C.paper; ctx.lineCap = 'round'; ctx.lineWidth = 2.6;
    ctx.beginPath(); ctx.moveTo(8.5, 10); ctx.lineTo(23.5, 10); ctx.moveTo(8.5, 22); ctx.lineTo(18.5, 22); ctx.moveTo(8.5, 16); ctx.lineTo(11, 16); ctx.stroke();
    ctx.lineWidth = 1.8; ctx.beginPath(); ctx.roundRect(14.5, 13, 9, 6, 1.5); ctx.stroke();
    ctx.restore();
    text('BlankLearn', 198, 1012, 112, C.paper);
    text('blanklearn.blanklearn.workers.dev', 1860, 1004, 60, C.lime, 'right', -0.03);
    ctx.restore();
  }
}

// ---------------------------------------------------------------- the camera
const WORLDS = [
  { draw: finale, box: END_BLANK, from: -1, to: -1, wipe: -1 },
  { draw: notes, box: { x: TERM_BOX.x + TERM_BOX.w / 2, y: TERM_BOX.y + TERM_BOX.h / 2, w: TERM_BOX.w, h: TERM_BOX.h }, from: 3.72, to: 4.42, wipe: 3.7 },
  { draw: flashcards, over: saturnFront, box: { x: SATURN.x, y: SATURN.y, w: SATURN.r * 2, r: SATURN.r }, from: 6, to: 6.8, wipe: 5.95 },
  { draw: match, box: (() => { const p = tileAt(LAST_TILE); return { x: p.x + TILE.w / 2, y: p.y + TILE.h / 2, w: TILE.w, h: TILE.h }; })(), from: 8.62, to: 9.3, wipe: 8.62 },
  { draw: truefalse, box: { x: 1420, y: 640, w: 888, h: 220 }, from: 10.6, to: 11.25, wipe: 10.55 },
  { draw: crossword, box: { x: LAST_CELL.x + CELL / 2, y: LAST_CELL.y + CELL / 2, w: CELL, h: CELL }, from: 13.1, to: 13.95, wipe: 13.34 },
  { draw: assemble, box: { x: WHOLE.x, y: WHOLE.y, w: PIECE.w * 3, h: PIECE.h }, from: 15.4, to: 16.1, wipe: 15.42 },
  { draw: space }
];
for (const world of WORLDS) if (world.box) world.zoom = Math.log(W / world.box.w);
const OUT = { from: 20, to: END };
cue(OUT.from, 'pullOut'); cue(END, 'impact');
WORLDS.slice(1, -1).forEach(({ from, to }, i) => cue(from, 'dive', to - from));

/** How far in the camera is: whole numbers are worlds, the rest is the flight between two. */
function depth(t) {
  if (t >= OUT.from) {
    // Even speed through every world, however big its door is.
    const total = WORLDS.reduce((sum, { zoom = 0 }) => sum + zoom, 0);
    const p = at(t, OUT.from, OUT.to - OUT.from);
    const eased = p < 0.62 ? 0.62 * (p / 0.62) ** 2.4 : 1 - 0.38 * (1 - (p - 0.62) / 0.38) ** 2.4;
    let left = total * (1 - eased);
    for (let k = 0; k < WORLDS.length - 1; k += 1) {
      if (left <= WORLDS[k].zoom) return k + left / WORLDS[k].zoom;
      left -= WORLDS[k].zoom;
    }
    return WORLDS.length - 1;
  }
  let k = 1;
  while (k < WORLDS.length - 1 && t >= WORLDS[k].to) k += 1;
  const { from, to, zoom } = WORLDS[k];
  if (!zoom) return k;
  // It never quite stands still: a slow drift in, then the flight.
  const since = k === 1 ? 0 : WORLDS[k - 1].to;
  const drift = 0.05 / zoom;
  return k + drift * at(t, since, from - since) + (1 - drift) * inOut(at(t, from, to - from));
}

function world(k, t, u) {
  const { draw, over, box, from, to, wipe } = WORLDS[k];
  const own = k === 0 ? t : Math.min(t, to ?? OUT.to);
  draw(own);
  if (!box) return;
  let open = k === 0 ? 1 - at(t, END, 0.18) : out(at(t, wipe, 0.24));
  if (t < wipe) open = 0;
  const { x, y, w, h, r } = box;
  if (open > 0 && ctx.getTransform().a * w > 1.5) {
    ctx.save();
    ctx.beginPath();
    // A blank is wide and a screen is not, so the door opens as the camera nears it.
    const near = u ** 1.6;
    if (r) ctx.arc(x, y, r * lerp(open, 1.2, near), 0, 7);
    else {
      const tall = lerp(h, Math.max(h, (w * H) / W), near);
      ctx.rect(x - w / 2, y + tall / 2 - tall * open, w, tall * open);
    }
    ctx.clip();
    ctx.translate(x - w / 2, y - (w * H) / W / 2);
    ctx.scale(w / W, w / W);
    world(k + 1, t, 0);
    ctx.restore();
  }
  if (over && own >= 5.5 + FLIP) over(own, u);
}

function view(t) {
  const d = depth(t);
  const k = Math.min(Math.floor(d), WORLDS.length - 1);
  const u = d - k;
  const { box } = WORLDS[k];
  ctx.save();
  if (box && u > 0) {
    const S = W / box.w;
    const fx = ((box.x - box.w / 2) * S) / (S - 1);
    const fy = ((box.y - (box.w * H) / W / 2) * S) / (S - 1);
    const s = S ** u;
    ctx.translate(fx, fy); ctx.scale(s, s); ctx.translate(-fx, -fy);
  }
  world(k, t, u);
  ctx.restore();
}

const canvas = document.querySelector('canvas');
const screen = canvas.getContext('2d', { alpha: false });
const SHUTTER = 0.5 / 60;
export function frame(t, samples = 20) {
  // Motion blur: average several moments of one frame, only while the camera flies.
  const moving = Math.abs(depth(t + SHUTTER) - depth(t)) > 0.004;
  const count = moving ? samples : 1;
  for (let i = 0; i < count; i += 1) {
    view(t + (i / count) * SHUTTER);
    screen.globalAlpha = 1 / (i + 1);
    screen.drawImage(layer, 0, 0);
  }
  screen.globalAlpha = 1;
}
cues.sort((a, b) => a[0] - b[0]);
Object.assign(window, { film: { frame, cues, DURATION, W, H } });
