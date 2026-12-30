#!/usr/bin/env node
/**
 * Draws the pixel scenes behind the app and writes them to src/client/scenes:
 * each one in the evening for the light theme, and at night (`night-…`) for the
 * dark one. Run `node scripts/scenes.mjs` after changing a colour or a
 * shape here, and commit the images it writes. The same code always draws the
 * same pictures.
 *
 * One pixel here is one square on screen (about 6px on a laptop). Colours are
 * middle tones on purpose: light paper is hard on the eyes on a white or a
 * black page, and easier on one in between.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const W = 240;
const H = 150;
const out = new URL('../src/client/scenes/', import.meta.url);

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
/** a with a share t of b in it. */
const mix = (a, b, t) => {
  const [x, y] = [rgb(a), rgb(b)];
  return `#${x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join('')}`;
};
const random = (n) => {
  const s = Math.sin(n * 127.1 + 11.7) * 43758.5453;
  return s - Math.floor(s);
};

/** A picture with a palette; whatever is not painted stays clear. */
function canvas(width, height) {
  const colours = ['clear'];
  const pixels = new Uint8Array(width * height);
  const rect = (x, y, w, h, colour) => {
    let c = colours.indexOf(colour);
    if (c < 0) c = colours.push(colour) - 1;
    const [x0, y0, x1, y1] = [x, y, x + w, y + h].map(Math.round);
    for (let j = Math.max(0, y0); j < Math.min(height, y1); j++) for (let i = Math.max(0, x0); i < Math.min(width, x1); i++) pixels[j * width + i] = c;
  };
  /** Rows of letters, one colour each; a dot is clear. */
  const sprite = (x, y, rows, palette) => rows.forEach((row, j) => [...row].forEach((ch, i) => ch !== '.' && rect(x + i, y + j, 1, 1, palette[ch])));
  /** Hills in steps: each wave is [height, frequency, phase]. */
  const ridge = (base, waves, colour) => {
    for (let x = 0; x < width; x += 2) {
      const y = Math.round((base + waves.reduce((sum, [a, f, p]) => sum + a * Math.sin(x * f + p), 0)) / 2) * 2;
      rect(x, y, 2, height - y, colour);
    }
  };
  return { rect, sprite, ridge, colours, pixels, width, height };
}

/* ── Night: the same places after dark ── */

const MOON = '#e9e4cc';
const STAR = '#8f9db4';
const FAINT_STAR = '#2f414b';
/** What gives light keeps its colour: the moon, the stars, the lighthouse's lamp and lit windows. */
const LIT = new Set([MOON, STAR, FAINT_STAR, '#ffe6ab', '#8fbcc2']);
let night = false;
/** A colour after dark: its own hue, a little stronger, sunk most of the way into navy. `keep` is how much is left. */
const afterDark = (hex, keep) => {
  if (LIT.has(hex)) return hex;
  const c = rgb(hex);
  const gray = (c[0] + c[1] + c[2]) / 3;
  const strong = `#${c.map((v) => Math.round(Math.min(255, Math.max(0, gray + (v - gray) * 1.5))).toString(16).padStart(2, '0')).join('')}`;
  return mix('#080d18', strong, keep);
};

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  let crc = 0xffffffff;
  for (const byte of body) crc = CRC[(crc ^ byte) & 255] ^ (crc >>> 8);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  const end = Buffer.alloc(4);
  end.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
  return Buffer.concat([size, body, end]);
}
function save(name, { colours: drawn, pixels, width, height }, keep) {
  const colours = keep ? drawn.map((c) => (c === 'clear' ? c : afterDark(c, keep))) : drawn;
  const bits = colours.length <= 16 ? 4 : 8;
  const perByte = 8 / bits;
  const stride = Math.ceil(width / perByte) + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) raw[y * stride + 1 + Math.floor(x / perByte)] |= pixels[y * width + x] << (bits * (perByte - 1 - (x % perByte)));
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([bits, 3, 0, 0, 0], 8);
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', head),
    chunk('PLTE', Buffer.from(colours.flatMap((c) => (c === 'clear' ? [0, 0, 0] : rgb(c))))),
    chunk('tRNS', Buffer.from([0])),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
  writeFileSync(new URL(`${name}.png`, out), png);
  console.log(`${name}.png ${png.length} bytes, ${colours.length - 1} colours`);
}

/* ── Things that stand in more than one scene ── */

const CLOUD = ['......aaaaa.........', '....aaaaaaaaa..aa...', '..aaaaaaaaaaaaaaaaa.', 'aaaaaaaaaaaaaaaaaaaa', '.aaaaaaaaaaaaaaaaaa.'];
const sun = (p, x, y, colour) => [[3, 0, 6, 1], [1, 1, 10, 2], [0, 3, 12, 6], [1, 9, 10, 2], [3, 11, 6, 1]].forEach(([dx, dy, w, h]) => p.rect(x + dx, y + dy, w, h, colour));
const pine = (p, x, y, size, colour) => {
  for (let k = 0; k < size; k++) {
    const w = 2 * Math.floor(k * 0.55 + (k % 4)) + 1;
    p.rect(x - (w - 1) / 2, y - size + k, w, 1, colour);
  }
  p.rect(x, y, 1, 3, colour);
};

/** The moon in the sun's place, a bite taken out of it, and stars over the first two bands of sky. */
const moon = (p, x, y, sky) => {
  sun(p, x, y, MOON);
  [[5, 0, 5, 1], [4, 1, 7, 2], [4, 3, 8, 5], [5, 8, 6, 1]].forEach(([dx, dy, w, h]) => p.rect(x + dx, y + dy, w, h, sky(y + dy)));
};
const stars = (p, height) => {
  for (let i = 0; i < 54; i++) {
    const x = random(i + 300) * W;
    // On a page, words stand on the middle of the sky: only faint stars there.
    p.rect(x, random(i + 400) * Math.min(height, 74), 1, 1, height < H && x > 24 && x < W - 24 ? FAINT_STAR : STAR);
  }
};

/** Three bands of sky, a low sun and clouds. Returns the picture and ground(0 far to 1 near). */
function place(colours, sunAt, cloudsAt, height = H) {
  const p = canvas(W, height);
  // The glow over the horizon goes with the sun: sunk into navy, its pinks turn brown.
  const [high, mid] = colours.sky;
  const sky = night ? [mix(high, '#101a3a', 0.3), high, mix(high, mid, 0.6)] : colours.sky;
  sky.forEach((c, i) => p.rect(0, i * 22, W, height, c));
  if (night) {
    stars(p, height);
    moon(p, sunAt[0], sunAt[1], (y) => sky[Math.min(2, Math.floor(y / 22))]);
  } else sun(p, sunAt[0], sunAt[1], colours.sun);
  cloudsAt.forEach(([x, y]) => p.sprite(x, y, CLOUD, { a: colours.cloud }));
  return { ...p, ground: (t) => mix(colours.ground[0], colours.ground[1], t) };
}

/* ── One place for each mode, in the family of its colour ── */

const SCENES = {
  /* The sea, an island and a boat. */
  flashcards() {
    const p = place({ sky: ['#5f8fb8', '#78a3c4', '#93b7cd'], ground: ['#477fa6', '#1f4d70'], sun: '#ffe2a8', cloud: '#a9c6d6' }, [220, 20], [[14, 26], [40, 46], [190, 48]]);
    p.rect(0, 92, W, H, p.ground(0.07));
    p.rect(0, 106, W, H, p.ground(0.23));
    p.rect(0, 124, W, H, p.ground(0.43));
    for (let i = 0; i < 70; i++) p.rect(random(i) * W, 95 + random(i + 90) * 53, 3 + random(i + 7) * 7, 1, '#7fa9c4');
    [[10, 98, 34], [6, 100, 42], [3, 102, 48]].forEach(([x, y, w]) => p.rect(x, y, w, 2, '#c4c4b1'));
    for (let k = 0; k < 20; k++) p.rect(24 + Math.floor(k / 6), 98 - k, 2, 1, '#ab9f8c');
    p.sprite(17, 73, ['..aaaa.aaaa....', '.aaaaaaaaaaaa..', 'aa..aaaaaa..aa.', 'a..aa.aa.aa..a.', '..aa..a...aa...', '..a.......a....'], { a: '#5d9e84' });
    p.sprite(202, 82, ['.......m........', '......sm........', '.....ssmt.......', '....sssmtt......', '...ssssmttt.....', '..sssssmtttt....', '.ssssssmttttt...', '.......m........', 'hhhhhhhhhhhhhhhh', '.hhhhhhhhhhhhhh.', '..hhhhhhhhhhhh..'], { m: '#ab9f8c', s: '#f3f4ef', t: '#9aaada', h: '#b09484' });
    return p;
  },
  /* A canyon with cactuses. */
  recall() {
    const p = place({ sky: ['#7f6ca3', '#a17da9', '#c492a6'], ground: ['#8d6596', '#46315f'], sun: '#ffd0a0', cloud: '#b99ab8' }, [8, 20], [[216, 26], [2, 52]]);
    const mesa = (x, y, w, t) => {
      [[0, 0], [3, 14], [7, 26]].forEach(([out, down]) => p.rect(x - out, y + down, w + out * 2, H, p.ground(t)));
      p.rect(x, y + 4, w, 2, p.ground(t + 0.22));
      p.rect(x - 3, y + 18, w + 6, 2, p.ground(t + 0.22));
    };
    [[6, 78, 26, 0.13], [64, 88, 18, 0], [150, 90, 24, 0], [212, 70, 30, 0.13], [36, 98, 14, 0.33], [186, 100, 12, 0.33]].forEach((m) => mesa(...m));
    p.ridge(124, [[3, 0.06, 1], [2, 0.13, 0]], p.ground(0.53));
    p.ridge(137, [[2, 0.07, 3]], p.ground(0.77));
    const cactus = ['...aa...', '...aa...', 'a..aa..a', 'a..aa..a', 'aa.aa.aa', '.aaaaaa.', '...aa...', '...aa...', '...aa...', '...aa...', '...aa...', '...aa...'];
    [[12, 117], [24, 126], [214, 127], [222, 116]].forEach(([x, y]) => p.sprite(x, y, cactus, { a: '#66987f' }));
    return p;
  },
  /* A pine forest. */
  blanks() {
    const p = place({ sky: ['#5b9a97', '#78ae9f', '#99c2a6'], ground: ['#5a9b80', '#184638'], sun: '#ffeaa8', cloud: '#a3c9b8' }, [222, 20], [[10, 26], [186, 46]]);
    p.ridge(98, [[8, 0.04, 1], [3, 0.1, 0]], p.ground(0));
    for (let i = 0; i < 40; i++) {
      const x = i * 6 + random(i) * 4;
      if (x < 66 || x > 170) pine(p, Math.round(x), 112 + random(i + 3) * 5, Math.round(13 + random(i + 20) * 9), p.ground(0.47));
    }
    p.ridge(118, [[4, 0.05, 2], [2, 0.12, 1]], p.ground(0.3));
    [3, 13, 24, 36, 47, 57, 182, 192, 201, 210, 219, 228, 236, 66].forEach((x, i) => pine(p, x, 130 + (i % 3) * 3, 20 + (i % 4) * 3, p.ground(0.9)));
    p.ridge(136, [[2, 0.07, 0]], p.ground(0.6));
    return p;
  },
  /* Pyramids at the end of the day. */
  match() {
    const p = place({ sky: ['#6272ab', '#8a86b5', '#b99cb0'], ground: ['#a98ba0', '#4c4478'], sun: '#ffd98c', cloud: '#a49fc4' }, [20, 24], [[196, 24], [38, 44]]);
    const pyramid = (x, y, n, t) => {
      for (let k = 0; k < n; k++) {
        p.rect(x - k * 2, y + k * 2, k * 4 + 2, 2, p.ground(t));
        p.rect(x, y + k * 2, k * 2 + 2, 2, p.ground(t + 0.33));
      }
    };
    [[24, 74, 22, 0.23], [218, 66, 26, 0.23], [190, 88, 14, 0.13], [120, 92, 12, 0.07]].forEach((a) => pyramid(...a));
    p.ridge(114, [[5, 0.035, 0], [2, 0.09, 2]], p.ground(0.47));
    p.ridge(126, [[5, 0.04, 2.5], [1.5, 0.1, 0]], p.ground(0.77));
    p.ridge(138, [[3, 0.05, 5]], p.ground(1));
    return p;
  },
  /* Snowy mountains over a lake. */
  learn() {
    const p = place({ sky: ['#6b68ab', '#867fba', '#a698c6'], ground: ['#7d73b0', '#352e68'], sun: '#ffdfb0', cloud: '#a8a0cd' }, [214, 18], [[16, 24], [178, 46]]);
    const mountain = (x, y, n, t) => {
      for (let k = 0; k < n; k++) {
        const jag = k % 3 === 1 ? 1 : 0;
        p.rect(x - k - jag, y + k, k * 2 + 2 + jag, 1, p.ground(t));
        p.rect(x + 1, y + k, k + 1, 1, p.ground(t + 0.18));
        if (k < n * 0.3) p.rect(x - k + (k > n * 0.2 ? k % 3 : 0), y + k, Math.max(1, k + 1 - (k > n * 0.2 ? k % 4 : 0)), 1, '#dcd8ec');
      }
    };
    [[60, 78, 44, 0], [178, 74, 46, 0], [22, 58, 62, 0.2], [222, 62, 60, 0.2], [120, 90, 30, 0.05]].forEach((a) => mountain(...a));
    p.rect(0, 116, W, H, p.ground(0.35));
    p.rect(0, 130, W, H, p.ground(0.5));
    for (let i = 0; i < 44; i++) p.rect(random(i + 4) * W, 118 + random(i + 60) * 26, 4 + random(i + 9) * 9, 1, p.ground(0.12));
    p.ridge(143, [[3, 0.03, 1], [1, 0.12, 2]], p.ground(0.85));
    [6, 15, 25, 34, 206, 215, 224, 234].forEach((x, i) => pine(p, x, 144, 14 + (i % 3) * 4, p.ground(1)));
    return p;
  },
  /* A lighthouse on the coast. */
  test() {
    const p = place({ sky: ['#4f9896', '#6cb0a4', '#90c4b1'], ground: ['#4a9a92', '#124a48'], sun: '#ffe6ab', cloud: '#a0cdbd' }, [22, 18], [[194, 22], [44, 44]]);
    p.rect(0, 98, W, H, p.ground(0.15));
    p.rect(0, 112, W, H, p.ground(0.32));
    p.rect(0, 130, W, H, p.ground(0.5));
    for (let i = 0; i < 60; i++) p.rect(random(i + 2) * W, 101 + random(i + 70) * 47, 3 + random(i + 5) * 7, 1, '#79b8ab');
    [[196, 104, 44], [188, 110, 52], [180, 118, 60], [170, 128, 70]].forEach(([x, y, w], i) => p.rect(x, y, w, H, p.ground(0.7 + i * 0.1)));
    for (let k = 0; k < 40; k++) p.rect(214 - Math.floor(k / 14), 66 + k, 9 + Math.floor(k / 14) * 2, 1, k % 14 < 7 ? '#e6e8df' : '#c98272');
    p.rect(212, 63, 13, 3, p.ground(1));
    p.rect(215, 56, 7, 7, '#ffe6ab');
    p.rect(213, 54, 11, 2, p.ground(1));
    p.rect(216, 52, 5, 2, p.ground(1));
    [[0, 122, 26], [0, 130, 38], [0, 138, 52]].forEach(([x, y, w], i) => p.rect(x, y, w, H, p.ground(0.75 + i * 0.1)));
    return p;
  },
  /* Trees in blossom. */
  truefalse() {
    const p = place({ sky: ['#94668f', '#b17d9b', '#c999a5'], ground: ['#a86f94', '#55294f'], sun: '#ffdcae', cloud: '#c9a0b4' }, [216, 20], [[12, 24], [184, 46]]);
    p.ridge(104, [[7, 0.035, 2], [3, 0.09, 0]], p.ground(0.1));
    p.ridge(116, [[5, 0.045, 0], [2, 0.12, 1]], p.ground(0.35));
    const tree = (x, y, s) => {
      p.rect(x, y - s, 3, s, p.ground(1));
      p.rect(x - 4, y - s + 2, 5, 2, p.ground(1));
      [[-13, -10, 22, 12], [-6, -17, 20, 14], [2, -9, 17, 11], [-9, -4, 22, 7]].forEach(([dx, dy, w, h]) => {
        p.rect(x + dx + 1, y - s + dy, w - 2, h, '#dd9fb4');
        p.rect(x + dx, y - s + dy + 1, w, h - 2, '#dd9fb4');
      });
      for (let i = 0; i < 26; i++) p.rect(x - 12 + random(i + x) * 28, y - s - 15 + random(i + x + 40) * 17, 2, 1, i % 2 ? '#efbfca' : '#c5839f');
    };
    tree(24, 128, 26);
    tree(214, 126, 30);
    p.ridge(129, [[3, 0.05, 3], [1, 0.14, 0]], p.ground(0.62));
    p.ridge(141, [[2, 0.06, 1]], p.ground(0.85));
    for (let i = 0; i < 40; i++) p.rect(random(i + 11) * W, 84 + random(i + 33) * 64, 1, 1, '#efbfca');
    return p;
  },
  /* A town with its lights on. */
  /* The lit windows are blue: yellow is for the squares being typed in. */
  crossword() {
    const p = place({ sky: ['#4c8494', '#679ba4', '#89b3b1'], ground: ['#4f8792', '#173c48'], sun: '#ffe2a8', cloud: '#9dc0c1' }, [20, 18], [[190, 24], [44, 42]]);
    const house = (x, y, w, t, roof) => {
      p.rect(x, y, w, H, p.ground(t));
      if (roof) for (let k = 0; k < Math.ceil(w / 2); k += 2) p.rect(x + k, y - k / 2 - 1, w - k * 2, 1, p.ground(t + 0.15));
      for (let j = y + 5; j < H - 6; j += 9) for (let i = x + 3; i < x + w - 3; i += 6) if (random(i * 3 + j) > 0.45) p.rect(i, j, 2, 3, random(i + j * 5) > 0.4 ? '#8fbcc2' : p.ground(t + 0.3));
    };
    for (let i = 0; i < 13; i++) house(i * 19 - 4, 88 + random(i + 2) * 16, 17, 0.05, i % 3 === 0);
    for (let i = 0; i < 11; i++) house(i * 23 - 8, 104 + random(i + 30) * 14, 20, 0.4, i % 2 === 0);
    for (let i = 0; i < 9; i++) house(i * 29 - 10, 126 + random(i + 50) * 8, 26, 0.8, i % 2 === 1);
    return p;
  },
  /* Islands that float, waiting to be put together. */
  assemble() {
    const p = place({ sky: ['#46769f', '#5a8ab0', '#729fc0'], ground: ['#5a8ab0', '#1f4a72'], sun: '#ffe6b0', cloud: '#92b7d0' }, [216, 18], [[14, 22], [182, 44], [52, 50], [104, 106], [6, 134], [196, 136]]);
    const island = (x, y, w, tree) => {
      p.rect(x, y, w, 3, '#64a386');
      p.rect(x + 1, y + 3, w - 2, 2, '#4c8a72');
      for (let k = 0; k < w / 2.4; k++) p.rect(x + 2 + k * 1.1, y + 5 + k, w - 4 - k * 2.2, 1, k % 5 === 3 ? '#54779a' : '#476a8d');
      if (tree) pine(p, x + Math.round(w * 0.35), y - 3, 15, '#2f6b5c');
    };
    [[4, 92, 48, true], [190, 84, 46, true], [62, 124, 30, false], [156, 128, 26, false], [214, 122, 24, true]].forEach((a) => island(...a));
    p.rect(216, 75, 10, 9, '#e2dccb');
    p.rect(214, 72, 14, 3, '#b9796c');
    p.rect(219, 79, 3, 5, '#6d5a63');
    return p;
  },
  /* Fields in rows, with a barn. */
  sort() {
    const p = place({ sky: ['#6879b5', '#8593c3', '#a4afd0'], ground: ['#7f94bd', '#2f3a72'], sun: '#ffe2ae', cloud: '#b0bad8' }, [24, 20], [[196, 24], [40, 46]]);
    p.ridge(98, [[6, 0.03, 0], [2, 0.09, 1]], p.ground(0.1));
    const rows = [['#6fa392', 104], ['#5c9182', 110], ['#7b8fc0', 116], ['#6a7db1', 122], ['#4f8277', 128], ['#42726a', 134], ['#51609a', 140], ['#424f88', 146]];
    rows.forEach(([c, y], i) => p.ridge(y, [[3, 0.025, 1 + i * 0.1]], c));
    for (let i = 0; i < 46; i++) p.rect(i * 5.3 + 2, 131 + 3 * Math.sin(i * 5.3 * 0.025 + 1.4), 2, 2, '#a3c79f');
    p.rect(196, 88, 26, 18, '#a5665f');
    for (let k = 0; k < 7; k++) p.rect(194 + k * 2, 87 - k, 30 - k * 4, 1, '#54406b');
    p.rect(205, 95, 8, 11, '#e2dccb');
    p.rect(226, 80, 8, 26, '#98a6c8');
    p.rect(227, 77, 6, 3, '#6d7bab');
    [12, 22, 33].forEach((x, i) => pine(p, x, 108 + i, 16 + i * 2, '#35615f'));
    return p;
  }
};

/* ── Behind the pages: a sky at the top of the page, hills at its foot ── */

const EVENING = { sky: ['#7fb0a8', '#90beae', '#a3cbb5'], ground: ['#5a9b80', '#184638'], sun: '#ffeaa8', cloud: '#b4d5c3' };

function pageSky() {
  return place(EVENING, [221, 14], [[14, 18], [48, 34], [190, 38], [112, 12]], 52);
}
function pageHills() {
  const p = canvas(W, 44);
  const ground = (t) => mix(EVENING.ground[0], EVENING.ground[1], t);
  p.ridge(10, [[5, 0.035, 0.4], [3, 0.09, 1]], mix(EVENING.sky[2], EVENING.ground[0], 0.55));
  p.ridge(20, [[5, 0.045, 2.2], [2, 0.11, 0]], ground(0.25));
  [[14, 30, 13], [24, 33, 17], [34, 35, 12], [206, 35, 15], [217, 32, 18], [229, 33, 13]].forEach(([x, y, s]) => pine(p, x, y, s, ground(1)));
  p.ridge(32, [[4, 0.05, 4], [2, 0.16, 1]], ground(0.62));
  return p;
}

mkdirSync(out, { recursive: true });
for (const [name, draw] of Object.entries({ ...SCENES, 'page-sky': pageSky, 'page-hills': pageHills })) {
  night = false;
  save(name, draw());
  night = true;
  // Words stand on the page's sky, so it is darker than the places behind a game.
  save(`night-${name}`, draw(), name.startsWith('page') ? 0.155 : 0.26);
}
