/**
 * The three places a quiz's result page can be set in, painted by code: a
 * landscape under a dark sky, hills at dusk, and a big sky in pixels. Each has
 * a plain dark area for the answers, and one thing on its horizon that belongs
 * to the subject. The same scene and topic always give the same picture.
 */
import type { SceneTopic } from '../core/scene-topic';

export const SCENES = ['land', 'dusk', 'sky'] as const;
export type Scene = (typeof SCENES)[number];

/** The scene a quiz keeps, whatever is added to it: from its id. */
export function sceneFor(quizId: string): Scene {
  let sum = 0;
  for (const letter of quizId) sum = (Math.imul(sum, 31) + letter.charCodeAt(0)) >>> 0;
  // Ids look alike, so the sum is stirred before it is shared out.
  return SCENES[(Math.imul(sum ^ (sum >>> 15), 0x9e3779b1) >>> 16) % SCENES.length]!;
}

type Point = readonly [number, number];
type Shade = { /** The thing itself. */ body: string; /** Its side away from the light. */ dark: string; /** Its lighter parts. */ soft: string; /** What glows. */ lit: string; /** Faint smoke, its far and near side. Left out where it would only be a few pixels. */ smoke?: readonly [string, string] };
/** How a thing is painted: from its foot in the middle, up being minus, in a 1280 × 800 picture. */
type Brush = { shape: (points: readonly Point[], colour: string) => void; disc: (x: number, y: number, r: number, colour: string) => void; box: (x: number, y: number, w: number, h: number, colour: string) => void };

const TAU = Math.PI * 2;
/** Not chance: the same number always gives the same one from 0 to 1. */
const random = (n: number) => {
  const v = Math.sin(n * 127.1 + 11.7) * 43758.5453;
  return v - Math.floor(v);
};
const noise = (v: number, seed = 0) => {
  const i = Math.floor(v);
  const f = v - i;
  const u = f * f * (3 - 2 * f);
  return random(i + seed * 57) * (1 - u) + random(i + 1 + seed * 57) * u;
};

/** A mountain with hollow sides, as wide as `top` at its flat top. */
const mountain = (height: number, top: number, spread: number): Point[] => {
  const side = Array.from({ length: 13 }, (_, i): Point => {
    const t = i / 12;
    return [top + t * height * spread * (0.55 + 0.45 * t), -height * (1 - t)];
  });
  return [...side.map(([x, y]): Point => [-x, y]).reverse(), ...side];
};
const ring = (x: number, y: number, rx: number, ry: number, tilt: number, from = 0, to = TAU): Point[] =>
  Array.from({ length: 41 }, (_, i): Point => {
    const a = from + ((to - from) * i) / 40;
    return [x + Math.cos(a) * rx * Math.cos(tilt) - Math.sin(a) * ry * Math.sin(tilt), y + Math.cos(a) * rx * Math.sin(tilt) + Math.sin(a) * ry * Math.cos(tilt)];
  });

const THINGS: Record<SceneTopic, (brush: Brush, shade: Shade) => void> = {
  geography({ shape, disc }, { body, lit, smoke = [] }) {
    for (const [i, colour] of smoke.entries()) {
      const [size, up] = i ? [0.7, 4] : [1, 0];
      for (const [x, y, r] of [[2, -12, 11], [8, -30, 15], [24, -50, 20], [48, -66, 24], [80, -76, 20], [108, -80, 13]] as const) disc(x - up, -230 + y - up, r * size, colour);
    }
    shape(mountain(270, 18, 1.15).map(([x, y]): Point => [x, y + 40]), body);
    shape([[-16, -230], [16, -230], [15, -190], [9, -178], [8, -194], [7, -122], [3, -113], [0, -124], [-2, -180], [-7, -160], [-12, -156], [-13, -182]], lit);
  },
  space({ shape, disc }, { body, dark, soft, lit }) {
    const at: Point = [0, -135];
    const band = (rx: number, ry: number, colour: string, from: number, to: number) => shape([...ring(...at, rx, ry, -0.28, from, to), ...ring(...at, rx - 20, ry - 9, -0.28, from, to).reverse()], colour);
    band(176, 46, dark, Math.PI, TAU);
    disc(...at, 92, dark);
    disc(-7, -142, 82, body);
    shape(ring(-8, -168, 70, 9, -0.28), soft);
    shape(ring(-4, -122, 78, 7, -0.28), soft);
    band(176, 46, lit, 0, Math.PI);
    disc(150, -262, 17, soft);
  },
  history({ shape, box }, { body, dark, soft, lit }) {
    shape(mountain(110, 150, 1.6).map(([x, y]): Point => [x, y + 40]), dark);
    for (const [w, y] of [[300, -82], [276, -94]] as const) box(-w / 2, y, w, 13, soft);
    box(-118, -196, 236, 102, dark);
    box(-20, -160, 40, 66, lit);
    for (let i = 0; i < 6; i++) box(-126 + i * 46.4, -196, 20, 102, body);
    box(-138, -212, 276, 17, soft);
    shape([[-146, -212], [0, -270], [146, -212]], body);
    shape([[-92, -219], [0, -256], [92, -219]], dark);
  },
  biology({ shape, disc, box }, { body, dark, soft, lit }) {
    box(-5, -170, 10, 210, dark);
    for (const side of [-1, 1]) {
      shape(ring(side * 44, side < 0 ? -62 : -84, 46, 15, side * -0.5), dark);
      shape(ring(side * 42, side < 0 ? -66 : -88, 40, 8, side * -0.5), body);
    }
    const petals = (turn: number, far: number, long: number, wide: number, colour: string) => {
      for (let i = 0; i < 8; i++) {
        const a = turn + (i / 8) * TAU;
        shape(ring(Math.cos(a) * far, -190 + Math.sin(a) * far, long, wide, a), colour);
      }
    };
    petals(TAU / 16, 52, 40, 19, body);
    petals(0, 44, 38, 16, soft);
    disc(0, -190, 24, lit);
  },
  chemistry({ shape, disc, box }, { body, dark, soft, lit }) {
    shape([[-26, -236], [26, -236], [26, -150], [104, -8], [92, 40], [-92, 40], [-104, -8], [-26, -150]], dark);
    shape([[-16, -226], [16, -226], [16, -146], [90, -8], [80, 40], [-80, 40], [-90, -8], [-16, -146]], body);
    shape([[-55, -76], [55, -76], [90, -8], [80, 40], [-80, 40], [-90, -8]], lit);
    box(-36, -248, 72, 14, soft);
    for (const [x, y, r] of [[-26, -44, 9], [18, -56, 7], [38, -26, 11], [2, -104, 8], [-6, -138, 6], [5, -176, 5]] as const) disc(x, y, r, soft);
  },
  maths({ shape }, { body, dark, soft, lit }) {
    const y = -130;
    const out = Array.from({ length: 6 }, (_, i): Point => [Math.cos((i / 6) * TAU - Math.PI / 2) * 118, y + Math.sin((i / 6) * TAU - Math.PI / 2) * 118]);
    const near = [0, 1, 2].map((i): Point => [Math.cos((i / 3) * TAU - Math.PI / 2) * 66, y + Math.sin((i / 3) * TAU - Math.PI / 2) * 66]) as [Point, Point, Point];
    // A solid with twenty faces, seen face on: ten show.
    shape(out, body);
    const face = (a: Point, b: Point, c: Point, colour: string) => shape([a, b, c], colour);
    near.forEach((corner, i) => {
      const [before, own, after] = [out[(i * 2 + 5) % 6]!, out[i * 2]!, out[i * 2 + 1]!];
      face(before, own, corner, [soft, body, soft][i]!);
      face(own, after, corner, [body, dark, body][i]!);
      face(corner, after, near[(i + 1) % 3]!, [body, dark, soft][i]!);
    });
    face(...near, lit);
  },
  books({ shape, box }, { body, dark, soft, lit }) {
    const book = (x: number, y: number, w: number, h: number, cover: string) => {
      box(x, y, w, h, cover);
      box(x + 16, y + 9, w - 16, h - 18, soft);
      box(x + 16, y + h / 2 - 1.5, w - 16, 3, dark);
    };
    book(-128, -46, 256, 86, dark);
    book(-104, -98, 220, 52, body);
    book(-118, -142, 200, 44, dark);
    // One left open on top, with its ribbon.
    shape([[-112, -196], [-60, -212], [0, -192], [60, -212], [112, -196], [112, -150], [60, -164], [0, -142], [-60, -164], [-112, -150]], body);
    shape([[-100, -200], [-58, -212], [-3, -192], [-3, -152], [-58, -172], [-100, -160]], soft);
    shape([[100, -200], [58, -212], [3, -192], [3, -152], [58, -172], [100, -160]], soft);
    shape([[30, -202], [44, -207], [44, -128], [37, -136], [30, -126]], lit);
  },
  computing({ disc, box }, { body, dark, soft, lit }) {
    box(-3, -268, 6, 36, soft);
    disc(0, -270, 9, lit);
    for (const side of [-1, 1]) for (let i = 0; i < 6; i++) box(side < 0 ? -112 : 92, -212 + i * 40, 20, 14, soft);
    box(-94, -234, 188, 274, dark);
    box(-84, -234, 168, 274, body);
    box(-64, -214, 128, 84, dark);
    for (const x of [-34, 16]) box(x, -192, 18, 22, lit);
    box(-22, -156, 44, 8, lit);
    for (let row = 0; row < 4; row++) for (let i = 0; i < 5; i++) box(-60 + i * 26, -112 + row * 30, 14, 14, random(row * 5 + i) > 0.6 ? lit : random(row * 5 + i + 60) > 0.5 ? soft : dark);
  }
};

/** What stands there when the subject is not clear: a mountain, asleep. */
const PLAIN = ({ shape }: Brush, { body }: Shade) => shape(mountain(250, 18, 1.15).map(([x, y]): Point => [x, y + 40]), body);

const SKY = { width: 320, height: 200 };
/** How large the canvas is for a scene. The pixel sky has a size of its own, and the page makes its pixels bigger. */
export const sceneSize = (scene: Scene, density: number) => (scene === 'sky' ? SKY : { width: 1280 * density, height: 800 * density });

/** The scene's size and its three ways of putting paint down, in whole pixels for the pixel sky. */
function penFor(x: CanvasRenderingContext2D, scene: Scene): Brush & { W: number; H: number; pixels: boolean } {
  const pixels = scene === 'sky';
  const [W, H] = pixels ? [SKY.width, SKY.height] : [1280, 800];
  const scale = x.canvas.width / W;
  x.setTransform(scale, 0, 0, scale, 0, 0);

  const box = (left: number, top: number, w: number, h: number, colour: string) => {
    x.fillStyle = colour;
    if (pixels) x.fillRect(Math.round(left), Math.round(top), Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
    else x.fillRect(left, top, w, h);
  };
  const shape = (points: readonly Point[], colour: string) => {
    x.fillStyle = colour;
    if (!pixels) {
      x.beginPath();
      points.forEach(([px, py]) => x.lineTo(px, py));
      x.fill();
      return;
    }
    // Row by row, so every pixel is wholly in or out.
    const ys = points.map(([, y]) => y);
    for (let y = Math.floor(Math.min(...ys)); y <= Math.max(...ys); y++) {
      const cuts: number[] = [];
      points.forEach(([ax, ay], i) => {
        const [bx, by] = points[(i + 1) % points.length]!;
        const mid = y + 0.5;
        if (ay <= mid !== by <= mid) cuts.push(ax + ((mid - ay) / (by - ay)) * (bx - ax));
      });
      cuts.sort((a, b) => a - b);
      for (let i = 0; i + 1 < cuts.length; i += 2) x.fillRect(Math.round(cuts[i]!), y, Math.round(cuts[i + 1]!) - Math.round(cuts[i]!), 1);
    }
  };
  const disc = (cx: number, cy: number, r: number, colour: string) => {
    x.fillStyle = colour;
    if (!pixels) {
      x.beginPath();
      x.arc(cx, cy, r, 0, TAU);
      x.fill();
      return;
    }
    for (let y = -r; y <= r; y++) {
      const w = Math.sqrt(r * r - y * y);
      x.fillRect(Math.round(cx - w), Math.round(cy + y), Math.round(w * 2), 1);
    }
  };
  return { W, H, pixels, box, shape, disc };
}

export function paintScene(x: CanvasRenderingContext2D, scene: Scene, topic: SceneTopic | null): void {
  const { W, H, pixels, box, shape, disc } = penFor(x, scene);
  /** Everything under a line, down to the bottom. */
  const land = (line: (at: number) => number, colour: string) => {
    if (pixels) for (let at = 0; at < W; at++) box(at, line(at), 1, H, colour);
    else shape([[0, H], ...Array.from({ length: W / 4 + 1 }, (_, i): Point => [i * 4, line(i * 4)]), [W, H]], colour);
  };
  const sky = (stops: ReadonlyArray<readonly [number, string]>, bands: number) => {
    const fade = x.createLinearGradient(0, 0, 0, H);
    stops.forEach(([at, colour]) => fade.addColorStop(at, colour));
    x.fillStyle = fade;
    x.fillRect(0, 0, W, H);
    if (!bands) return;
    // The sky in pixels goes down in even steps, each in the colour at its top.
    const column = x.getImageData(0, 0, 1, H).data;
    for (let i = 0; i < bands; i++) {
      const top = Math.round((i * H) / bands);
      box(0, top, W, Math.ceil(H / bands), `rgb(${column[top * 4]} ${column[top * 4 + 1]} ${column[top * 4 + 2]})`);
    }
  };
  const cloud = (cx: number, cy: number, w: number, h: number, colour: string) => {
    x.fillStyle = colour;
    for (const [dx, dy, part] of [[0, 0, 1], [-0.28, -1, 0.5], [0.22, -1, 0.42], [0.12, 1, 0.6], [-0.1, -2, 0.24]] as const) {
      const long = w * part;
      if (pixels) box(cx + dx * w - long / 2, cy + dy * h, long, h, colour);
      else {
        x.beginPath();
        x.roundRect(cx + dx * w - long / 2, cy + dy * h, long, h + 1, h / 2);
        x.fill();
      }
    }
  };
  const birds = (list: ReadonlyArray<readonly [number, number, number]>, colour: string) => {
    Object.assign(x, { strokeStyle: colour, lineWidth: 2.4, lineCap: 'round' });
    for (const [u, v, q] of list) {
      const [bx, by] = [W * u, H * v];
      x.beginPath();
      x.moveTo(bx - q, by - q * 0.35);
      x.quadraticCurveTo(bx - q * 0.4, by - q * 0.6, bx, by);
      x.quadraticCurveTo(bx + q * 0.4, by - q * 0.6, bx + q, by - q * 0.35);
      x.stroke();
    }
  };
  /** Stands the subject's own thing at a place, `size` times as large as it is drawn. */
  const stand = (at: number, foot: number, size: number, shade: Shade) => {
    const move = ([px, py]: Point): Point => [at + px * size, foot + py * size];
    const brush: Brush = {
      shape: (points, colour) => shape(points.map(move), colour),
      disc: (cx, cy, r, colour) => disc(...move([cx, cy]), r * size, colour),
      box: (left, top, w, h, colour) => box(...move([left, top]), w * size, h * size, colour)
    };
    (topic ? THINGS[topic] : PLAIN)(brush, shade);
  };

  /** A grown tree that belongs to the scene. */
  const tree = (at: number, foot: number, size: number, seed: number, leaves: Leaves) => {
    const move = ([px, py]: Point): Point => [at + px * size, foot + py * size];
    PLANTS[0]!(
      {
        shape: (points, colour) => shape(points.map(move), colour),
        disc: (cx, cy, r, colour) => disc(...move([cx, cy]), r * size, colour),
        box: (left, top, w, h, colour) => box(...move([left, top]), w * size, h * size, colour)
      },
      { up: 1, full: 1, side: at < leaves.sun * W ? 1 : -1, seed, leaves }
    );
  };

  if (scene === 'land') {
    box(0, 0, W, H, '#18332f');
    disc(W * 0.7, H * 0.27, W * 0.027, '#c39a78');
    for (const [u, v, w, h] of [[0.735, 0.32, 0.12, 7], [0.91, 0.21, 0.13, 7], [0.7, 0.56, 0.07, 6]] as const) cloud(W * u, H * v, W * w, h, '#28493f');
    birds([[0.685, 0.44, 11], [0.715, 0.41, 8], [0.733, 0.455, 7]], '#6c8a7c');
    for (const [u, height] of [[0.68, 190], [0.97, 230]] as const) shape(mountain(height, 5, 1.45).map(([px, py]): Point => [px + W * u, py + H * 0.95]), '#3c3d52');
    stand(W * 0.83, H * 0.86, 1, { body: '#5a3f63', dark: '#46334f', soft: '#83657f', lit: '#c07a5c', smoke: ['#3a4644', '#50575a'] });
    const rise = (left: number, right: number, rough: number, seed: number, wide: number) => (at: number) => {
      const t = at / W;
      return H * (left + (right - left) * t * t * (3 - 2 * t)) - H * rough * (noise(at / (W * wide), seed) - 0.5);
    };
    land(rise(0.94, 0.74, 0.05, 3, 0.09), '#7a4a6c');
    land(rise(0.96, 0.81, 0.05, 8, 0.12), '#a05c68');
    land(rise(0.98, 0.87, 0.04, 14, 0.1), '#8a4a55');
    land(rise(1, 0.93, 0.035, 21, 0.08), '#5b3547');
    const autumn: Leaves = { ...LEAVES.land, tones: ['#6f364a', '#8c4456', '#ad5f62', '#cf9277'] };
    [[0.6, 0.945, 0.5], [0.565, 0.955, 0.38], [0.875, 0.945, 0.56], [0.93, 0.93, 0.8], [0.975, 0.95, 1]].forEach(([u, v, size], i) => tree(W * u!, H * v!, size!, i * 17 + 3, autumn));
  } else if (scene === 'dusk') {
    sky([[0, '#2f2f55'], [0.35, '#5a4672'], [0.62, '#94607c'], [0.8, '#b67c78'], [1, '#b67c78']], 0);
    const glow = x.createRadialGradient(W * 0.79, H * 0.6, 10, W * 0.79, H * 0.6, W * 0.3);
    glow.addColorStop(0, 'rgb(222 165 125 / 0.55)');
    glow.addColorStop(1, 'rgb(222 165 125 / 0)');
    x.fillStyle = glow;
    x.fillRect(0, 0, W, H);
    disc(W * 0.71, H * 0.6, W * 0.032, '#d9a884');
    const ridge = (y: number, high: number, wide: number, turn: number) => (at: number) => H * y - H * high * (0.6 * Math.sin(at / (W * wide) + turn) + 0.5 * noise(at / (W * 0.03), turn));
    land(ridge(0.76, 0.03, 0.09, 1), '#8a5d7c');
    cloud(W * 0.9, H * 0.24, W * 0.15, 7, '#6f5479');
    cloud(W * 0.68, H * 0.33, W * 0.1, 6, '#7f5a7a');
    birds([[0.655, 0.43, 11], [0.685, 0.4, 8], [0.7, 0.445, 7]], '#4a3a5c');
    stand(W * 0.82, H * 0.85, 1.04, { body: '#6f4c70', dark: '#5a3f62', soft: '#93687e', lit: '#c98667', smoke: ['#7a5678', '#90657f'] });
    land(ridge(0.83, 0.03, 0.07, 3), '#573f64');
    land(ridge(0.89, 0.03, 0.1, 5), '#3c3052');
    const near = ridge(0.95, 0.025, 0.06, 2);
    land(near, '#262340');
    [0.02, 0.05, 0.09, 0.13, 0.3, 0.34, 0.6, 0.63, 0.66, 0.72, 0.88, 0.91, 0.94, 0.97].forEach((u, i) => {
      const [cx, high] = [W * u, H * (0.05 + 0.035 * random(i + 3))];
      const foot = near(cx) + 4;
      const side = Array.from({ length: 12 }, (_, k): Point => [(k / 11) * H * 0.016 * (k % 3 === 2 ? 1.3 : 0.85), foot - high + (k / 11) * high]);
      shape([...side.map(([w, y]): Point => [cx - w, y]).reverse(), ...side.map(([w, y]): Point => [cx + w, y])], '#262340');
    });
  } else {
    sky([[0, '#1d3d52'], [0.5, '#2f6470'], [0.8, '#5b8c88'], [1, '#7b9f8f']], 26);
    for (const [u, v, w] of [[0.7, 0.2, 0.13], [0.93, 0.27, 0.09]] as const) cloud(W * u, H * v, W * w, 2, '#3c7079');
    // Heaped clouds: round on top, flat below, lighter towards the upper left.
    for (const [cx, base, w, h, seed] of [[0.8, 0.6, 0.17, 0.3, 5], [0.98, 0.64, 0.12, 0.17, 70], [0.6, 0.68, 0.09, 0.09, 140]] as const) {
      const flat = H * base;
      const puffs = Array.from({ length: 26 }, (_, i): [number, number, number] => {
        const t = random(seed + i) * 2 - 1;
        return [W * cx + t * W * w * 0.8, flat - (1 - t * t) * H * h * (0.15 + 0.65 * random(seed + i + 80)), H * h * (0.2 + 0.26 * random(seed + i + 40)) * (1 - 0.45 * Math.abs(t))];
      });
      x.save();
      x.beginPath();
      x.rect(0, 0, W, Math.round(flat));
      x.clip();
      ([[0, 0, '#4d7d82'], [-1.5, -2, '#6f9a97'], [-3, -4.5, '#93b0a4']] as const).forEach(([dx, dy, colour], layer) => puffs.forEach(([px, py, r]) => disc(px + dx, py + dy, r * (1 - layer * 0.2), colour)));
      x.restore();
    }
    land((at) => H * 0.8 - 7 * noise(at / 22, 31) - 4 * noise(at / 9, 33), '#4f827f');
    stand(W * 0.71, H * 0.825, topic ? 0.2 : 0.15, { body: '#41706f', dark: '#315a5c', soft: '#739b95', lit: '#b98a63' });
    land((at) => H * 0.86 - 12 * Math.sin(at / 70 + 4.4) - 1.5 * noise(at / 2, 3), '#2f5f55');
    land((at) => H * 0.92 - 9 * Math.sin(at / 55 + 3.2) - 4 * noise(at * 0.9, 5), '#234b47');
    land((at) => H * 0.97 - 5 * Math.sin(at / 40) - 5 * noise(at * 1.1, 8), '#183638');
    tree(W * 0.9, H * 0.855, 0.33, 8, LEAVES.sky);
    [[0.57, 0.955], [0.62, 0.93], [0.665, 0.96], [0.73, 0.925], [0.78, 0.955], [0.85, 0.935], [0.95, 0.95], [0.08, 0.965], [0.2, 0.955], [0.33, 0.965], [0.45, 0.95]].forEach(([u, v], i) => box(W * u!, H * v!, 2, 2, ['#b98a63', '#a8707a', '#a9b08a'][i % 3]!));
  }
}

/* ── What grows on the hills after a perfect score ── */

/** Leaves from their shaded side to where the sun catches them, then wood and pale bark, and the air far trees fade into. */
type Leaves = { tones: readonly [string, string, string, string]; wood: string; bark: string; air: string; bloom: string; /** Where the sun is, across the picture. */ sun: number };
const LEAVES: Record<Scene, Leaves> = {
  land: { tones: ['#1f3f3b', '#2f5f50', '#4f8263', '#a3a878'], wood: '#33222f', bark: '#a58f86', air: '#7a4a6c', bloom: '#d9a28a', sun: 0.7 },
  dusk: { tones: ['#1c2b3a', '#2c4a4e', '#4f7265', '#a9a07e'], wood: '#1f1a30', bark: '#a08a90', air: '#6b4c70', bloom: '#d9a884', sun: 0.71 },
  sky: { tones: ['#17403c', '#28604c', '#478a5e', '#8fb878'], wood: '#1b3434', bark: '#93a795', air: '#3f7a70', bloom: '#d6a48c', sun: 0.35 }
};
const blend = (from: string, to: string, part: number): string => {
  const at = (hex: string, i: number) => parseInt(hex.slice(i, i + 2), 16);
  return `rgb(${[1, 3, 5].map((i) => Math.round(at(from, i) * (1 - part) + at(to, i) * part)).join(' ')})`;
};

/** How one plant is grown: `up` is its wood and `full` its leaves, both 0 to 1; `side` is where its light comes from, -1 or 1. */
type Growth = { up: number; full: number; side: number; seed: number; leaves: Leaves };

/** A stem or a branch along a curve, from `thick` at its start to `thin` at its end. */
const limb = (from: Point, bend: Point, to: Point, thick: number, thin: number): Point[] => {
  const sides: [Point[], Point[]] = [[], []];
  for (let i = 0; i <= 10; i++) {
    const t = i / 10;
    const at = (k: 0 | 1) => (1 - t) ** 2 * from[k] + 2 * t * (1 - t) * bend[k] + t * t * to[k];
    const go = (k: 0 | 1) => 2 * (1 - t) * (bend[k] - from[k]) + 2 * t * (to[k] - bend[k]);
    const long = Math.hypot(go(0), go(1)) || 1;
    const half = (thick + (thin - thick) * t) / 2;
    sides[0].push([at(0) - (go(1) / long) * half, at(1) + (go(0) / long) * half]);
    sides[1].unshift([at(0) + (go(1) / long) * half, at(1) - (go(0) / long) * half]);
  }
  return [...sides[0], ...sides[1]];
};

/** A bough of leaves: its middle, half its width and half its height. */
type Bough = readonly [number, number, number, number];

/** Boughs made of single leaves, each leaf light or dark by where it is on its bough and in the crown. `hang` turns the leaves down. */
function foliage({ shape }: Brush, boughs: readonly Bough[], { up, full, side, seed, leaves: { tones } }: Growth, hang = 0): void {
  if (!full) return;
  const top = Math.min(...boughs.map(([, y, , h]) => y - h));
  const foot = Math.max(...boughs.map(([, y, , h]) => y + h));
  const wide = Math.max(...boughs.map(([x, , w]) => Math.abs(x) + w));
  boughs.forEach(([x, y, w, h], b) => {
    // The shade inside the bough, uneven at its edge, for the leaves to lie on.
    shape(
      Array.from({ length: 18 }, (_, i): Point => {
        const turn = (i / 18) * TAU;
        const far = 0.7 + 0.24 * random(seed + b * 19 + i);
        return [(x + Math.cos(turn) * w * far) * full, y * up + Math.sin(turn) * h * far * full];
      }),
      tones[0]
    );
    const many = Math.round(w * h * 0.16) + 12;
    for (let i = 0; i < many; i++) {
      const key = seed + b * 101 + i * 1.7;
      // Even over the bough, the outer leaves first so that the ones nearer the eye lie over them.
      const out = Math.sqrt(1 - i / many) * 1.04;
      const turn = i * 2.39996 + random(key) * 0.9;
      const [u, v] = [Math.cos(turn) * out, Math.sin(turn) * out];
      const crown = (0.5 - (y + v * h - top) / (foot - top)) * 0.7 + ((x + u * w) / wide) * side * 0.4;
      const light = -v * 0.75 + u * side * 0.45 + crown + (random(key + 3) - 0.5) * 0.65;
      // The sun catches a leaf here and there, near the edge, and never a whole bough.
      const caught = light > 0.95 && out > 0.45 && random(key + 11) < 0.4;
      const tone = tones[caught ? 3 : light < -0.2 ? 0 : light < 0.5 ? 1 : 2]!;
      const [cx, cy] = [(x + u * w) * full, y * up + v * h * full];
      const lie = turn * (1 - hang) + (Math.PI / 2) * hang + (random(key + 5) - 0.5) * 1.4;
      const long = (3.4 + 2.4 * random(key + 7)) * full * (caught ? 0.7 : 1);
      const [dx, dy] = [Math.cos(lie) * long, Math.sin(lie) * long];
      shape([[cx - dx, cy - dy], [cx - dy * 0.46, cy + dx * 0.46], [cx + dx, cy + dy], [cx + dy * 0.46, cy - dx * 0.46]], tone);
    }
  });
}

const PLANTS: ReadonlyArray<(brush: Brush, growth: Growth) => void> = [
  // A broad old tree.
  (brush, growth) => {
    const { up, side, seed, leaves } = growth;
    const sway = (random(seed + 9) - 0.5) * 10;
    const wood = (from: Point, bend: Point, to: Point, thick: number, thin: number) => brush.shape(limb([from[0], from[1] * up], [bend[0], bend[1] * up], [to[0], to[1] * up], thick, thin), leaves.wood);
    brush.shape([[-13, 2], [-6, -4], [-4, -16 * up], [4, -16 * up], [6, -5], [14, 2]], leaves.wood);
    foliage(brush, [[sway - 12, -84, 26, 14], [sway + 20, -80, 24, 13]], growth);
    wood([0, 0], [-4, -30], [sway, -92], 10, 3);
    wood([-1, -30], [-10, -52], [-38, -66], 6, 1.6);
    wood([1, -38], [14, -54], [38, -72], 5.5, 1.6);
    wood([-1, -54], [-10, -68], [-20, -92], 4, 1.2);
    foliage(brush, [[sway, -116, 22, 13], [sway - 25, -102, 21, 12], [sway + 25, -100, 22, 12], [-42, -78, 20, 11], [43, -80, 20, 11], [sway + side * 6, -92, 20, 10], [-30, -64, 14, 7], [33, -66, 13, 7]], growth);
  },
  // A pine, with boughs that hang and end unevenly.
  ({ shape }, { up, full, side, seed, leaves: { tones, wood } }) => {
    shape([[-4, 1], [-1.5, -70 * up], [1.5, -70 * up], [4, 1]], wood);
    if (!full) return;
    for (let tier = 0; tier < 7; tier++) {
      const y = (-17 - tier * 16.5) * up;
      const wide = (35 - tier * 4.5) * full * (0.9 + 0.2 * random(seed + tier));
      const tip = y - (31 - tier * 1.4) * up;
      const under = (from: number, to: number): Point[] => Array.from({ length: 7 }, (_, i): Point => [from + ((to - from) * i) / 6, y + (i % 2 ? -5 : 3 + 3 * random(seed + tier * 7 + i)) * full]);
      shape([[0, tip], ...under(wide, -wide * 0.94)], tones[0]);
      shape([[side * wide * 0.06, tip + 2], ...under(side * wide * 0.96, -side * wide * 0.16).map(([px, py]): Point => [px, py - 3 * full])], tones[1]);
      shape([[side * wide * 0.2, tip + 9 * full], [side * wide * 0.9, y - 3 * full], [side * wide * 0.58, y - 7 * full], [side * wide * 0.4, y - 4 * full]], tones[2]);
      if (tier % 2 && full > 0.75) shape([[side * wide * 0.62, y - 10 * full], [side * wide * 0.92, y - 3 * full], [side * wide * 0.72, y - 5.5 * full]], tones[3]);
    }
  },
  // A birch: a pale stem that bends, thin branches, and leaves that hang low round it.
  (brush, growth) => {
    const { up, side, seed, leaves } = growth;
    const lean = (random(seed + 9) < 0.5 ? -1 : 1) * (7 + 6 * random(seed + 11));
    const stem = (y: number) => 2 * (y / 128) * (1 - y / 128) * -lean * 0.6 + (y / 128) ** 2 * lean;
    const branch = (y: number, x: number, end: number, thick: number) => brush.shape(limb([stem(y), -y * up], [stem(y) + x * 0.45, -(y + 14) * up], [stem(y) + x, -end * up], thick, 0.8), leaves.wood);
    foliage(brush, [[stem(100) - 7, -96, 15, 13], [stem(76) + 9, -74, 14, 12]], growth, 0.7);
    brush.shape(limb([0, 1], [-lean * 0.6, -64 * up], [lean, -126 * up], 6.4, 1.2), leaves.bark);
    // The side of the stem away from the sun, and the marks in its bark.
    brush.shape(limb([-side * 1.9, 1], [-lean * 0.6 - side * 1.5, -64 * up], [lean, -120 * up], 2.2, 0.4), blend(leaves.bark, leaves.wood, 0.45));
    for (let i = 0; i < 9; i++) {
      const y = 7 + i * 8 + 4 * random(seed + i);
      const long = 1.6 + 2.6 * random(seed + i + 20);
      brush.box(stem(y) + (random(seed + i + 40) < 0.5 ? -2.7 : 2.7 - long), -y * up, long, 1.2, leaves.wood);
    }
    branch(46, -17, 74, 2);
    branch(54, 18, 84, 2);
    branch(72, -14, 100, 1.7);
    branch(84, 13, 110, 1.5);
    foliage(brush, [[stem(124), -124, 9, 13], [stem(108) - 11, -108, 11, 12], [stem(106) + 11, -103, 12, 12], [stem(84) - 16, -84, 13, 12], [stem(82) + 17, -80, 13, 13], [stem(62) - 19, -62, 10, 11], [stem(60) + 20, -57, 9, 11], [stem(92), -90, 10, 9]], growth, 0.7);
  },
  // A bush in blossom.
  (brush, growth) => {
    foliage(brush, [[-7, -17, 16, 10], [13, -15, 15, 9], [-20, -8, 14, 8], [22, -8, 14, 8], [1, -8, 18, 8]], growth);
    if (growth.full > 0.7) for (let k = 0; k < 7; k++) brush.disc((random(growth.seed + k) - 0.5) * 50, -6 - 17 * random(growth.seed + k + 30), 2 * growth.full, growth.leaves.bloom);
  }
];
/** As many as the hills hold, and as the part of them a phone shows. A longer quiz gets this many. */
const MOST_PLANTS = [20, 12] as const;

/** Paints a plant for each of `count` right answers at `time`, from 0 (bare ground) to 1 (grown), between `left` (0 to 1) and the right edge. */
export function paintPlants(x: CanvasRenderingContext2D, scene: Scene, count: number, time: number, left = 0): void {
  const { W, H, box, shape, disc } = penFor(x, scene);
  x.clearRect(0, 0, W, H);
  const some = Math.min(count, MOST_PLANTS[left > 0.3 ? 1 : 0]);
  const leaves = LEAVES[scene];
  /** Where the ground is, for three rows, the last one nearest. */
  const ground = (at: number, row: number) => {
    if (scene === 'dusk') return [0.885, 0.925, 0.96][row]!;
    if (scene === 'sky') return 0.92 - 0.045 * Math.sin((at * 320) / 55 + 3.2) + row * 0.02;
    const slope = at * at * (3 - 2 * at);
    return [0.97 - 0.12 * slope, 0.985 - 0.09 * slope, 1 - 0.055 * slope][row]!;
  };
  // They stand in groves of up to four, with open ground between.
  const groves = Math.ceil(some / 4);
  const plants = Array.from({ length: some }, (_, i) => {
    const grove = i % groves;
    const within = Math.floor(i / groves);
    const middle = (grove + 0.5) / groves;
    const at = left + (1 - left) * Math.min(0.96, Math.max(0.05, middle + ([-0.02, 0.27, -0.3, 0.12][within]! + (random(i + 4) - 0.5) * 0.12) / groves));
    // The subject's own thing stands here, so only something low goes in front of it.
    const front = Math.abs(at - (scene === 'sky' ? 0.71 : 0.825)) < 0.08;
    const row = front ? 2 : [1, 0, 2, 0][within]!;
    const kind = front ? 3 : [0, 1, 2, 1][(within + grove) % 4]!;
    const size = [0.72, 1.12, 1.3][row]! * (some < 6 ? 1.2 : 1) * (0.86 + 0.28 * random(i + 31)) * (front ? 0.85 : 1) * (W / 1280);
    return { at, row, foot: ground(at, row) * H, size, kind, seed: i * 13 + 5, start: 0.55 * random(i + 77) };
  });
  const ease = (v: number) => 1 - (1 - v) ** 3;
  for (const { at, row, foot, size, kind, seed, start } of plants.sort((a, b) => a.foot - b.foot)) {
    const part = Math.min(1, Math.max(0, (time - start) / 0.45));
    if (!part) continue;
    const far = [0.38, 0.12, 0][row]!;
    const shown = (colour: string) => (far ? blend(colour, leaves.air, far) : colour);
    const move = ([px, py]: Point): Point => [at * W + px * size, foot + py * size];
    const brush: Brush = {
      shape: (points, colour) => shape(points.map(move), shown(colour)),
      disc: (cx, cy, radius, colour) => disc(...move([cx, cy]), radius * size, shown(colour)),
      box: (bx, by, w, h, colour) => box(...move([bx, by]), w * size, h * size, shown(colour))
    };
    PLANTS[kind]!(brush, { up: ease(part), full: ease(Math.max(0, (part - 0.25) / 0.75)), side: at < leaves.sun ? 1 : -1, seed, leaves });
    // Grass at its foot, so it stands in the ground and not on it.
    for (let k = 0; k < 9; k++) {
      const [gx, high] = [(random(seed + k) - 0.5) * 34, (3 + 7 * random(seed + k + 12)) * ease(part)];
      brush.shape([[gx - 1.1, 2], [gx + (random(seed + k + 3) - 0.5) * 9, -high], [gx + 1.1, 2]], leaves.tones[k % 3 === 1 ? 1 : 0]);
    }
  }
}
