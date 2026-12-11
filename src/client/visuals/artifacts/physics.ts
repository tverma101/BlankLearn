/** Physics artifacts: force diagrams, circuits and the ready-made simulations. Pure: every scene is a function of its sliders and the time. */

import { niceStep, type Param } from './math';
import { bad, fmt, good, isRaw, list, num, object, raws, seeded, str } from './read';
import type { Checked } from '../specs';

// --- forces ----------------------------------------------------------------------------

export type Force = { label: string; size: number; angle: number; max: number };
export type ForcesSpec = { object: string; mass: number | null; unit: string; forces: Force[] };

const DIRECTIONS: Record<string, number> = { right: 0, east: 0, up: 90, north: 90, left: 180, west: 180, down: 270, south: 270 };

export function parseForces(source: string): Checked<ForcesSpec> {
  const raw = object(source);
  if (!raw.ok) return raw;
  const forces = raws(raw.value.forces ?? raw.value.vectors, 6).flatMap((f): Force[] => {
    const size = num(f.size ?? f.magnitude ?? f.value ?? f.length, Number.NaN, 0, 1e9);
    const way = str(f.angle ?? f.direction).toLowerCase();
    const angle = Object.hasOwn(DIRECTIONS, way) ? (DIRECTIONS[way] as number) : num(f.angle ?? f.direction, Number.NaN, -720, 720);
    if (Number.isNaN(size) || Number.isNaN(angle)) return [];
    return [{ label: str(f.label ?? f.name, 40) || 'Force', size, angle: ((angle % 360) + 360) % 360, max: size > 0 ? size * 2 : 10 }];
  });
  if (!forces.length) return bad('Each force needs a "size" and an "angle" in degrees');
  const mass = num(raw.value.mass, 0, 0);
  return good({ object: str(raw.value.object, 30), mass: mass > 0 ? mass : null, unit: str(raw.value.unit, 12) || 'N', forces });
}

export function netForce(forces: readonly Pick<Force, 'size' | 'angle'>[]): { x: number; y: number; size: number; angle: number } {
  const x = forces.reduce((sum, f) => sum + f.size * Math.cos((f.angle * Math.PI) / 180), 0);
  const y = forces.reduce((sum, f) => sum + f.size * Math.sin((f.angle * Math.PI) / 180), 0);
  const size = Math.hypot(x, y);
  return { x, y, size, angle: size < 1e-9 ? 0 : ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360 };
}

// --- circuit ---------------------------------------------------------------------------

export type Part = { kind: 'part'; id: number; label: string; ohms: number };
export type CircuitNode = Part | { kind: 'series' | 'parallel'; of: CircuitNode[] };
export type CircuitSpec = { volts: number; lamps: boolean; parts: Part[]; root: CircuitNode };

export function parseCircuit(source: string): Checked<CircuitSpec> {
  const raw = object(source);
  if (!raw.ok) return raw;
  const lamps = raw.value.lamps === true || raw.value.type === 'lamps';
  const parts: Part[] = [];
  let problem = '';
  const build = (v: unknown, kind: 'series' | 'parallel', depth: number): CircuitNode | null => {
    if (Array.isArray(v)) {
      if (depth > 5) problem ||= 'The circuit is nested too deeply';
      const of = depth > 5 ? [] : v.flatMap((x) => build(x, kind === 'series' ? 'parallel' : 'series', depth + 1) ?? []);
      return of.length === 1 ? (of[0] as CircuitNode) : of.length ? { kind, of } : null;
    }
    const ohms = num(isRaw(v) ? v.ohms ?? v.R ?? v.r ?? v.resistance : v, Number.NaN, 0, 1e9);
    if (Number.isNaN(ohms) || ohms <= 0) {
      problem ||= 'Each part should be a resistance in ohms, like 100';
      return null;
    }
    const part: Part = { kind: 'part', id: parts.length, label: (isRaw(v) && str(v.label ?? v.name, 12)) || `${lamps ? 'Lamp ' : 'R'}${parts.length + 1}`, ohms };
    parts.push(part);
    return part;
  };
  // The outer list is in series, so its members read as if one level in from a parallel group.
  const given = list(raw.value.parts ?? raw.value.circuit, 8);
  const of = given.flatMap((x) => build(x, 'parallel', 1) ?? []);
  if (problem) return bad(problem);
  if (!parts.length) return bad('Give it at least one part in ohms');
  if (parts.length > 8) return bad('Draw at most 8 parts in one circuit');
  return good({ volts: num(raw.value.volts ?? raw.value.voltage ?? raw.value.battery, 9, 0.1, 1e5), lamps, parts, root: of.length === 1 ? (of[0] as CircuitNode) : { kind: 'series', of } });
}

export type PartState = { volts: number; amps: number; watts: number };

/** Current, voltage and power at every part. A part in `broken` lets nothing through. */
export function solveCircuit(root: CircuitNode, volts: number, ohmsOf: (p: Part) => number, broken: ReadonlySet<number>): { ohms: number; amps: number; parts: Map<number, PartState> } {
  const ohms = (n: CircuitNode): number => {
    if (n.kind === 'part') return broken.has(n.id) ? Infinity : ohmsOf(n);
    if (n.kind === 'series') return n.of.reduce((sum, c) => sum + ohms(c), 0);
    const flow = n.of.reduce((sum, c) => sum + 1 / ohms(c), 0);
    return flow > 0 ? 1 / flow : Infinity;
  };
  const parts = new Map<number, PartState>();
  const share = (n: CircuitNode, v: number): void => {
    if (n.kind === 'part') {
      const amps = v / ohms(n);
      parts.set(n.id, { volts: v, amps, watts: v * amps });
    } else if (n.kind === 'parallel') n.of.forEach((c) => share(c, v));
    else {
      const total = ohms(n);
      // A break in a chain takes the whole voltage; nothing flows through the rest.
      const gap = n.of.find((c) => ohms(c) === Infinity);
      for (const c of n.of) share(c, total === Infinity ? (c === gap ? v : 0) : (v * ohms(c)) / total);
    }
  };
  share(root, volts);
  const total = ohms(root);
  return { ohms: total, amps: volts / total, parts };
}

// --- simulations -----------------------------------------------------------------------

export type Values = Readonly<Record<string, number>>;
export type Readout = { label: string; value: string };
export type SimDef = {
  label: string;
  params: Param[];
  /** Seconds of simulated time one run lasts; 0 when nothing moves. */
  duration: (p: Values) => number;
  /** Simulated seconds per real second. */
  rate?: (p: Values) => number;
  readouts: (p: Values, t: number) => Readout[];
  ask: string;
};

const P = (name: string, label: string, min: number, max: number, value: number, unit = '', step = niceStep(max - min)): Param => ({ name, label, min, max, step, value, unit });
const out = (label: string, n: number, unit = ''): Readout => ({ label, value: `${fmt(n, 3)}${unit ? `${/^[°%×]$/.test(unit) ? '' : ' '}${unit}` : ''}` });
const rad = (deg: number) => (deg * Math.PI) / 180;

/** How far through its flight a thrown ball is. */
export function projectile(p: Values, t: number): { x: number; y: number; vx: number; vy: number; end: number; range: number; top: number } {
  const g = p.gravity ?? 9.8;
  const vx = (p.speed ?? 0) * Math.cos(rad(p.angle ?? 0));
  const vy0 = (p.speed ?? 0) * Math.sin(rad(p.angle ?? 0));
  const h = p.height ?? 0;
  const end = (vy0 + Math.sqrt(vy0 * vy0 + 2 * g * h)) / g;
  const s = Math.min(t, end);
  return { x: vx * s, y: Math.max(0, h + vy0 * s - 0.5 * g * s * s), vx, vy: vy0 - g * s, end, range: vx * end, top: h + (vy0 > 0 ? (vy0 * vy0) / (2 * g) : 0) };
}

/** Pendulum angle in radians after t seconds, let go from rest (Runge–Kutta on the full equation, so big swings are right too). */
export function pendulumAngle(p: Values, t: number): number {
  const k = (p.gravity ?? 9.8) / (p.length ?? 1);
  let a = rad(p.angle ?? 20);
  let w = 0;
  // The motion repeats, so only the last part-swing needs working out.
  const period = pendulumPeriod(p);
  const left = Number.isFinite(period) ? t % period : t;
  const steps = Math.max(1, Math.ceil(left / 0.01));
  const h = left / steps;
  for (let i = 0; i < steps; i += 1) {
    const a1 = -k * Math.sin(a);
    const w2 = w + (a1 * h) / 2;
    const a2 = -k * Math.sin(a + (w * h) / 2);
    const w3 = w + (a2 * h) / 2;
    const a3 = -k * Math.sin(a + (w2 * h) / 2);
    const w4 = w + a3 * h;
    const a4 = -k * Math.sin(a + w3 * h);
    a += (h / 6) * (w + 2 * w2 + 2 * w3 + w4);
    w += (h / 6) * (a1 + 2 * a2 + 2 * a3 + a4);
  }
  return a;
}

/** Exact period for any swing (arithmetic–geometric mean). */
export function pendulumPeriod(p: Values): number {
  let x = 1;
  let y = Math.cos(rad(p.angle ?? 20) / 2);
  for (let i = 0; i < 20; i += 1) [x, y] = [(x + y) / 2, Math.sqrt(x * y)];
  return (2 * Math.PI * Math.sqrt((p.length ?? 1) / (p.gravity ?? 9.8))) / x;
}

/** Where a mass on a spring is, t seconds after being let go at its amplitude. */
export function springAt(p: Values, t: number): number {
  const m = p.mass ?? 1;
  const A = p.amplitude ?? 1;
  const g = (p.damping ?? 0) / (2 * m);
  const w2 = (p.k ?? 10) / m - g * g;
  if (w2 > 1e-9) {
    const w = Math.sqrt(w2);
    return A * Math.exp(-g * t) * (Math.cos(w * t) + (g / w) * Math.sin(w * t));
  }
  if (w2 > -1e-9) return A * Math.exp(-g * t) * (1 + g * t);
  const s = Math.sqrt(-w2);
  // Overdamped, in a form that doesn't overflow.
  return (A / 2) * ((1 + g / s) * Math.exp((s - g) * t) + (1 - g / s) * Math.exp(-(s + g) * t));
}

/** Heights of wave 1, wave 2 and their sum at x (speed 1, so wavelength = 1/frequency). */
export function waveAt(p: Values, x: number, t: number): [number, number, number] {
  const a = (p.amp1 ?? 1) * Math.sin(2 * Math.PI * (p.freq1 ?? 1) * (x - t));
  const b = (p.amp2 ?? 1) * Math.sin(2 * Math.PI * (p.freq2 ?? 1) * (x + (p.standing ? t : -t)) + rad(p.phase ?? 0));
  return [a, b, a + b];
}

/** A planet around its star (at the origin): years, AU. */
export function orbitAt(p: Values, t: number): { x: number; y: number; r: number; period: number; speed: number } {
  const a = p.distance ?? 1;
  const e = p.eccentricity ?? 0;
  const period = a ** 1.5;
  const M = 2 * Math.PI * ((t / period) % 1);
  let E = e > 0.6 ? Math.PI : M;
  for (let i = 0; i < 30; i += 1) E -= (E - e * Math.sin(E) - M) / (1 - e * Math.cos(E));
  const r = a * (1 - e * Math.cos(E));
  return { x: a * (Math.cos(E) - e), y: a * Math.sqrt(1 - e * e) * Math.sin(E), r, period, speed: 29.78 * Math.sqrt(2 / r - 1 / a) };
}

export function gasPressure(p: Values): number {
  return ((p.particles ?? 100) * 0.01 * 8.314 * (p.temperature ?? 300)) / (p.volume ?? 25);
}

/** Where each gas particle is, as fractions of the box. Straight lines folded at the walls, so any time is worked out directly. */
export function gasParticles(p: Values, t: number): Array<[number, number]> {
  const rand = seeded(7);
  const width = Math.sqrt(p.volume ?? 25) / 7;
  const pace = Math.sqrt((p.temperature ?? 300) / 300) * 0.22;
  const fold = (v: number) => {
    const m = ((v % 2) + 2) % 2;
    return m > 1 ? 2 - m : m;
  };
  return Array.from({ length: Math.round(p.particles ?? 100) }, () => {
    const [x, y, way, quick] = [rand(), rand(), rand() * 2 * Math.PI, 0.4 + rand() * 1.2];
    return [fold(x + (Math.cos(way) * quick * pace * t) / width), fold(y + (Math.sin(way) * quick * pace * t) / width)];
  });
}

export function lensImage(p: Values): { di: number; m: number; real: boolean; none: boolean } {
  const f = p.focal ?? 10;
  const d = p.distance ?? 30;
  const inv = 1 / f - 1 / d;
  const none = Math.abs(inv) < 1e-9;
  const di = none ? Infinity : 1 / inv;
  return { di, m: -di / d, real: di > 0, none };
}

export function collide(p: Values): { u1: number; u2: number; before: number; after: number; e0: number; e1: number } {
  const [m1, v1, m2, v2, e] = [p.m1 ?? 1, p.v1 ?? 1, p.m2 ?? 1, p.v2 ?? 0, p.elasticity ?? 1];
  const hit = v1 > v2;
  const total = m1 * v1 + m2 * v2;
  const u1 = hit ? (total + m2 * e * (v2 - v1)) / (m1 + m2) : v1;
  const u2 = hit ? (total + m1 * e * (v1 - v2)) / (m1 + m2) : v2;
  return { u1, u2, before: total, after: m1 * u1 + m2 * u2, e0: 0.5 * (m1 * v1 * v1 + m2 * v2 * v2), e1: 0.5 * (m1 * u1 * u1 + m2 * u2 * u2) };
}

export const DECAY_NUCLEI = 400;
const decayTimes = (() => {
  const rand = seeded(11);
  // In half-lives.
  return Array.from({ length: DECAY_NUCLEI }, () => -Math.log2(1 - rand()));
})();
/** Which nuclei are still there after t. */
export const undecayed = (p: Values, t: number): boolean[] => decayTimes.map((life) => life * (p.halfLife ?? 5) > t);

export type Sir = { s: number[]; i: number[]; r: number[]; peak: number; peakDay: number; total: number };
/** An epidemic as shares of everyone, one entry a day (SIR). */
export function epidemic(p: Values, days = 180): Sir {
  const gamma = 1 / (p.days ?? 7);
  const beta = (p.r0 ?? 3) * gamma;
  const immune = (p.vaccinated ?? 0) / 100;
  let i = 0.001;
  let s = Math.max(0, 1 - immune - i);
  let r = immune;
  const out: Sir = { s: [s], i: [i], r: [0], peak: i, peakDay: 0, total: i };
  const steps = 20;
  for (let d = 1; d <= days; d += 1) {
    for (let k = 0; k < steps; k += 1) {
      const caught = (beta * s * i) / steps;
      const better = (gamma * i) / steps;
      s -= caught;
      i += caught - better;
      r += better;
      out.total += caught;
    }
    out.s.push(s);
    out.i.push(i);
    out.r.push(r - immune);
    if (i > out.peak) Object.assign(out, { peak: i, peakDay: d });
  }
  return out;
}

/** Prey and predators over time (Lotka–Volterra), 10 steps a unit. */
export function predatorPrey(p: Values, until = 50): Array<[number, number]> {
  const [a, b, c, d] = [p.birth ?? 1, 0.1, 0.075, p.death ?? 1.5];
  let x = p.prey ?? 10;
  let y = p.predators ?? 5;
  const pts: Array<[number, number]> = [[x, y]];
  const f = (u: number, v: number): [number, number] => [a * u - b * u * v, c * u * v - d * v];
  const h = 0.02;
  for (let n = 1; n <= until * 10; n += 1) {
    for (let k = 0; k < 5; k += 1) {
      const [k1, l1] = f(x, y);
      const [k2, l2] = f(x + (h * k1) / 2, y + (h * l1) / 2);
      const [k3, l3] = f(x + (h * k2) / 2, y + (h * l2) / 2);
      const [k4, l4] = f(x + h * k3, y + h * l3);
      x = Math.max(1e-6, x + (h * (k1 + 2 * k2 + 2 * k3 + k4)) / 6);
      y = Math.max(1e-6, y + (h * (l1 + 2 * l2 + 2 * l3 + l4)) / 6);
    }
    pts.push([x, y]);
  }
  return pts;
}

export const ACID_ML = 25;
export const BASE_M = 0.1;
/** pH of 25 mL of acid after adding `ml` of 0.1 M strong base (from the charge balance). */
export function titrationPh(p: Values, ml: number): number {
  const ka = 10 ** -(p.pKa ?? 4.76);
  const total = ACID_ML + ml;
  const acid = ((p.concentration ?? 0.1) * ACID_ML) / total;
  const sodium = (BASE_M * ml) / total;
  let lo = -1;
  let hi = 15;
  for (let i = 0; i < 60; i += 1) {
    const ph = (lo + hi) / 2;
    const h = 10 ** -ph;
    if (h + sodium > 1e-14 / h + (acid * ka) / (ka + h)) lo = ph;
    else hi = ph;
  }
  return (lo + hi) / 2;
}
export const equivalence = (p: Values): number => ((p.concentration ?? 0.1) * ACID_ML) / BASE_M;

export const SIMS = {
  projectile: {
    label: 'Projectile',
    params: [P('speed', 'Launch speed', 1, 50, 20, 'm/s', 0.5), P('angle', 'Launch angle', 0, 90, 45, '°', 1), P('height', 'Launch height', 0, 50, 0, 'm', 0.5), P('gravity', 'Gravity', 1.6, 25, 9.8, 'm/s²', 0.1)],
    duration: (p) => projectile(p, 0).end,
    readouts: (p, t) => {
      const s = projectile(p, t);
      return [out('Lands after', s.end, 's'), out('Range', s.range, 'm'), out('Highest point', s.top, 'm'), out('Speed now', Math.hypot(s.vx, s.vy), 'm/s')];
    },
    ask: 'Which launch angle goes furthest? Does that change when you launch from higher up?'
  },
  pendulum: {
    label: 'Pendulum',
    params: [P('length', 'Length', 0.1, 5, 1, 'm', 0.1), P('angle', 'Starting angle', 1, 170, 20, '°', 1), P('gravity', 'Gravity', 1.6, 25, 9.8, 'm/s²', 0.1)],
    duration: () => 60,
    readouts: (p, t) => [out('Period', pendulumPeriod(p), 's'), out('Small-swing rule 2π√(L/g)', 2 * Math.PI * Math.sqrt((p.length as number) / (p.gravity as number)), 's'), out('Angle now', (pendulumAngle(p, t) * 180) / Math.PI, '°')],
    ask: 'What changes the time of one swing: the length, the starting angle or gravity?'
  },
  spring: {
    label: 'Mass on a spring',
    params: [P('mass', 'Mass', 0.1, 5, 1, 'kg', 0.1), P('k', 'Spring stiffness k', 1, 100, 20, 'N/m', 1), P('amplitude', 'Pulled out by', 0.1, 1, 0.5, 'm', 0.05), P('damping', 'Friction', 0, 20, 0, 'kg/s', 0.1)],
    duration: () => 30,
    readouts: (p, t) => {
      const w2 = (p.k as number) / (p.mass as number) - ((p.damping as number) / (2 * (p.mass as number))) ** 2;
      return [w2 > 1e-9 ? out('Period', (2 * Math.PI) / Math.sqrt(w2), 's') : { label: 'Period', value: 'none (no swinging)' }, out('Position now', springAt(p, t), 'm'), out('Friction that stops it swinging', 2 * Math.sqrt((p.k as number) * (p.mass as number)), 'kg/s')];
    },
    ask: 'Does pulling it out further change how long one bounce takes?'
  },
  waves: {
    label: 'Adding waves',
    params: [P('amp1', 'Wave 1 height', 0, 2, 1, '', 0.1), P('freq1', 'Wave 1 frequency', 0.25, 3, 1, 'Hz', 0.05), P('amp2', 'Wave 2 height', 0, 2, 1, '', 0.1), P('freq2', 'Wave 2 frequency', 0.25, 3, 1, 'Hz', 0.05), P('phase', 'Wave 2 shift', 0, 360, 0, '°', 5), P('standing', 'Wave 2 travels back', 0, 1, 0, '', 1)],
    duration: () => 60,
    readouts: (p) => [out('Wavelength 1', 1 / (p.freq1 as number)), out('Wavelength 2', 1 / (p.freq2 as number)), p.freq1 === p.freq2 ? { label: 'Beats', value: 'none' } : out('Beats', Math.abs((p.freq1 as number) - (p.freq2 as number)), 'per second')],
    ask: 'Make the two waves cancel out. Then send wave 2 back the other way: which points never move?'
  },
  orbit: {
    label: 'Orbit',
    params: [P('distance', 'Average distance', 0.3, 5, 1, 'AU', 0.1), P('eccentricity', 'Stretch (eccentricity)', 0, 0.9, 0.5, '', 0.01)],
    duration: (p) => 4 * (p.distance ?? 1) ** 1.5,
    rate: (p) => (p.distance ?? 1) ** 1.5 / 6,
    readouts: (p, t) => {
      const o = orbitAt(p, t);
      return [out('One orbit takes', o.period, o.period === 1 ? 'year' : 'years'), out('Distance now', o.r, 'AU'), out('Speed now', o.speed, 'km/s')];
    },
    ask: 'Where is the planet fastest? The shaded slices each take the same time: are their areas equal?'
  },
  gas: {
    label: 'Gas in a box',
    params: [P('particles', 'Amount of gas', 10, 200, 100, '× 0.01 mol', 1), P('temperature', 'Temperature', 50, 900, 300, 'K', 10), P('volume', 'Volume', 8, 49, 25, 'L', 0.5)],
    duration: () => 120,
    readouts: (p) => [out('Pressure', gasPressure(p), 'kPa'), out('PV', gasPressure(p) * (p.volume as number), 'J'), out('Average speed, against 300 K', Math.sqrt((p.temperature as number) / 300), '×')],
    ask: 'Halve the volume, then double the temperature. What happens to the pressure each time, and why?'
  },
  lens: {
    label: 'Lens',
    params: [P('focal', 'Focal length (minus = spreading lens)', -30, 30, 10, 'cm', 1), P('distance', 'Object distance', 2, 60, 30, 'cm', 0.5), P('height', 'Object height', 1, 8, 4, 'cm', 0.5)],
    duration: () => 0,
    readouts: (p) => {
      const i = lensImage(p);
      if (i.none) return [{ label: 'Image', value: 'none: the rays leave parallel' }];
      return [out('Image distance', Math.abs(i.di), `cm, ${i.real ? 'far side' : 'same side as the object'}`), out('Magnification', Math.abs(i.m), '×'), { label: 'Image', value: `${i.real ? 'real' : 'virtual'}, ${i.m > 0 ? 'upright' : 'upside down'}` }];
    },
    ask: 'Slide the object through the focal point. When does the image flip, and when can’t you catch it on a screen?'
  },
  collision: {
    label: 'Collision',
    params: [P('m1', 'Mass 1', 0.5, 10, 2, 'kg', 0.5), P('v1', 'Velocity 1', -5, 5, 3, 'm/s', 0.5), P('m2', 'Mass 2', 0.5, 10, 2, 'kg', 0.5), P('v2', 'Velocity 2', -5, 5, 0, 'm/s', 0.5), P('elasticity', 'Bounciness', 0, 1, 1, '', 0.05)],
    duration: () => 6,
    readouts: (p) => {
      const c = collide(p);
      return [out('Velocity 1 after', c.u1, 'm/s'), out('Velocity 2 after', c.u2, 'm/s'), { label: 'Momentum', value: `${fmt(c.before, 3)} → ${fmt(c.after, 3)} kg·m/s` }, { label: 'Kinetic energy', value: `${fmt(c.e0, 3)} → ${fmt(c.e1, 3)} J` }];
    },
    ask: 'Turn the bounciness down to 0. Which is still conserved: momentum, kinetic energy or both?'
  },
  decay: {
    label: 'Radioactive decay',
    params: [P('halfLife', 'Half-life', 1, 20, 5, 's', 0.5)],
    duration: (p) => 5 * (p.halfLife ?? 5),
    rate: (p) => (p.halfLife ?? 5) / 3,
    readouts: (p, t) => [{ label: 'Left', value: `${undecayed(p, t).filter(Boolean).length} of ${DECAY_NUCLEI}` }, out('Predicted', DECAY_NUCLEI * 2 ** (-t / (p.halfLife as number))), out('Half-lives passed', t / (p.halfLife as number))],
    ask: 'After two half-lives, is it all gone? Can you tell which dot goes next?'
  },
  epidemic: {
    label: 'Epidemic',
    params: [P('r0', 'People each case infects (R₀)', 0.5, 10, 3, '', 0.1), P('days', 'Days infectious', 1, 21, 7, 'days', 1), P('vaccinated', 'Already immune', 0, 95, 0, '%', 1)],
    duration: () => 0,
    readouts: (p) => {
      const e = epidemic(p);
      const need = 1 - 1 / (p.r0 as number);
      return [out('Most ill at once', e.peak * 100, '%'), { label: 'Peak', value: `day ${e.peakDay}` }, out('Infected in the end', e.total * 100, '%'), { label: 'Immune needed to stop it', value: need > 0 ? `${Math.round(need * 100)}%` : 'none' }];
    },
    ask: 'How many people must be immune before the outbreak never takes off?'
  },
  predator: {
    label: 'Predators and prey',
    params: [P('prey', 'Starting prey', 1, 60, 10, '', 1), P('predators', 'Starting predators', 1, 40, 5, '', 1), P('birth', 'Prey birth rate', 0.2, 2, 1, '', 0.05), P('death', 'Predator death rate', 0.5, 3, 1.5, '', 0.05)],
    duration: () => 0,
    readouts: (p) => {
      const pts = predatorPrey(p);
      return [out('Most prey', Math.max(...pts.map((q) => q[0]))), out('Most predators', Math.max(...pts.map((q) => q[1]))), { label: 'Steady at', value: `${fmt((p.death as number) / 0.075, 3)} prey, ${fmt((p.birth as number) / 0.1, 3)} predators` }];
    },
    ask: 'Which peaks first, prey or predators? Can you make both populations hold still?'
  },
  titration: {
    label: 'Titration',
    params: [P('ml', 'Base added (0.1 M NaOH)', 0, 60, 0, 'mL', 0.5), P('pKa', 'Acid strength pKa (low = strong)', -3, 11, 4.76, '', 0.01), P('concentration', 'Acid concentration', 0.02, 0.2, 0.1, 'M', 0.01)],
    duration: () => 0,
    readouts: (p) => [out('pH', titrationPh(p, p.ml ?? 0)), out('Neutralised at', equivalence(p), 'mL'), out('pH there', titrationPh(p, equivalence(p))), out('pH halfway there', titrationPh(p, equivalence(p) / 2))],
    ask: 'Where is the pH equal to the pKa? Is the neutral point always pH 7?'
  }
} satisfies Record<string, SimDef>;

export type SimName = keyof typeof SIMS;
export const simDef = (name: SimName): SimDef => SIMS[name];
export type SimSpec = { name: SimName; params: Param[]; ask: string };

const SIM_ALIASES: Record<string, SimName> = { pendulums: 'pendulum', shm: 'spring', oscillator: 'spring', wave: 'waves', interference: 'waves', kepler: 'orbit', planet: 'orbit', idealgas: 'gas', optics: 'lens', halflife: 'decay', radioactivity: 'decay', sir: 'epidemic', predatorprey: 'predator', lotkavolterra: 'predator', ph: 'titration', momentum: 'collision' };

export function parseSim(source: string): Checked<SimSpec> {
  const raw = object(source);
  if (!raw.ok) return raw;
  const asked = str(raw.value.sim ?? raw.value.type ?? raw.value.name).toLowerCase().replace(/[^a-z]/g, '');
  const name = Object.hasOwn(SIMS, asked) ? (asked as SimName) : Object.hasOwn(SIM_ALIASES, asked) ? (SIM_ALIASES[asked] as SimName) : null;
  if (!name) return bad(`The simulation should be one of ${Object.keys(SIMS).join(', ')}`);
  const bag = Object.fromEntries(Object.entries({ ...(isRaw(raw.value.params) ? raw.value.params : {}), ...raw.value }).map(([k, v]) => [k.toLowerCase(), v === true ? 1 : v === false ? 0 : v]));
  const params = simDef(name).params.map((p) => {
    // Kept to what the simulation is drawn for, so a wild number can't break the picture.
    const value = num(bag[p.name.toLowerCase()], p.value, p.min, p.max);
    return { ...p, value };
  });
  return good({ name, params, ask: str(raw.value.ask ?? raw.value.question, 300) || simDef(name).ask });
}
