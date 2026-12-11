/** Maths artifacts: explorable models, figures, matrices, probability and formulas. Pure. */

import { parseFormula, type Formula } from '../plotExpr';
import { bareTex } from './study';
import { bad, block, good, isRaw, list, num, object, raws, str, strs, type Raw } from './read';
import type { Checked } from '../specs';

// --- explore ---------------------------------------------------------------------------

export type Param = { name: string; label: string; min: number; max: number; step: number; value: number; unit: string };
export type Derived = { name: string; label: string; unit: string; fn: Formula; hidden: boolean };
export type ExploreSpec = {
  params: Param[];
  derived: Derived[];
  x: { name: string; min: Formula; max: Formula; label: string } | null;
  y: { range: [number, number] | null; label: string };
  curves: Array<{ label: string; fn: Formula }>;
  points: Array<{ label: string; x: Formula; y: Formula }>;
  goal: { ask: string; fn: Formula; target: number; tolerance: number } | null;
  ask: string;
};

const NAME = /^[A-Za-zͰ-Ͽ][\wͰ-Ͽ]{0,15}$/;

/** A step that gives about 100 stops, on a 1, 2 or 5. */
export function niceStep(span: number, stops = 100): number {
  const raw = Math.abs(span) / stops || 1;
  const power = 10 ** Math.floor(Math.log10(raw));
  const unit = raw / power;
  return (unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 5 ? 5 : 10) * power;
}

export function paramFrom(p: Record<string, unknown>, index = 0): Param | null {
  const name = str(p.name ?? p.symbol ?? p.id, 16) || `p${index + 1}`;
  if (!NAME.test(name)) return null;
  const value = num(p.value ?? p.default ?? p.start, Number.NaN);
  let min = num(p.min ?? (Array.isArray(p.range) ? p.range[0] : undefined), Number.isNaN(value) ? 0 : Math.min(0, value * 2));
  let max = num(p.max ?? (Array.isArray(p.range) ? p.range[1] : undefined), Number.isNaN(value) ? 10 : value > 0 ? value * 3 : 10);
  if (min > max) [min, max] = [max, min];
  if (min === max) max = min + 1;
  const start = Number.isNaN(value) ? (min + max) / 2 : value;
  min = Math.min(min, start);
  max = Math.max(max, start);
  const asked = num(p.step, 0, 0);
  const step = asked > 0 && asked < max - min ? asked : niceStep(max - min);
  return { name, label: str(p.label, 60) || name, min, max, step, value: start, unit: str(p.unit ?? p.units, 16) };
}

export function parseExplore(source: string): Checked<ExploreSpec> {
  const raw = object(source);
  if (!raw.ok) return raw;
  const v = raw.value;
  const params: Param[] = [];
  for (const [i, p] of raws(v.params ?? v.sliders ?? v.variables, 6).entries()) {
    const param = paramFrom(p, i);
    if (!param) return bad(`“${str(p.name, 20)}” can’t be a slider’s name. Use a short name like a or v0`);
    if (!params.some((q) => q.name === param.name)) params.push(param);
  }
  if (!params.length) return bad('Give it at least one slider in "params"');

  const vars = params.map((p) => p.name);
  let problem = '';
  const read = (text: unknown, names: readonly string[]): Formula => {
    if (typeof text === 'number') return () => text;
    const parsed = parseFormula(typeof text === 'string' ? text.slice(0, 201) : '', names);
    if (parsed.ok) return parsed.fn;
    problem ||= `“${str(text, 60)}”: ${parsed.error}`;
    return () => Number.NaN;
  };

  const derived: Derived[] = [];
  for (const [i, d] of raws(v.derived ?? v.outputs ?? v.readouts, 8).entries()) {
    const name = str(d.name, 16);
    const usable = NAME.test(name) && !vars.includes(name) ? name : `_out${i}`;
    derived.push({ name: usable, label: str(d.label, 60) || name || `Result ${i + 1}`, unit: str(d.unit ?? d.units, 16), fn: read(d.fn ?? d.expr ?? d.value, vars), hidden: d.hidden === true });
    vars.push(usable);
  }

  const curves0 = list(v.curves ?? v.fns ?? v.functions, 4);
  const xr: Raw = isRaw(v.x) ? v.x : Array.isArray(v.x) ? { min: v.x[0], max: v.x[1] } : {};
  const pair = Array.isArray(xr.range) ? xr.range : [];
  const xName = NAME.test(str(xr.var ?? xr.name, 16)) ? str(xr.var ?? xr.name, 16) : 'x';
  const withX = [...vars.filter((n) => n !== xName), xName];
  const curves = curves0.map((c) => {
    const text = isRaw(c) ? c.fn ?? c.expr ?? c.y : c;
    return { label: (isRaw(c) && str(c.label, 40)) || str(text, 40), fn: read(text, withX) };
  });
  const points = raws(v.points, 6).map((p) => ({ label: str(p.label, 40), x: read(p.x, vars), y: read(p.y, vars) }));
  const x = curves.length ? { name: xName, min: read(xr.min ?? pair[0] ?? 0, vars), max: read(xr.max ?? pair[1] ?? 10, vars), label: str(xr.label, 40) } : null;
  const yr: Raw = isRaw(v.y) ? v.y : Array.isArray(v.y) ? { min: v.y[0], max: v.y[1] } : {};
  const lo = num(yr.min, Number.NaN);
  const hi = num(yr.max, Number.NaN);
  const goal = isRaw(v.goal) && (v.goal.fn ?? v.goal.value ?? v.goal.expr) !== undefined ? v.goal : null;
  const spec: ExploreSpec = {
    params,
    derived,
    x,
    y: { range: lo < hi ? [lo, hi] : null, label: str(yr.label, 40) },
    curves,
    points,
    goal: goal
      ? {
          ask: str(goal.ask ?? goal.text, 200),
          fn: read(goal.fn ?? goal.value ?? goal.expr, vars),
          target: num(goal.target, 0),
          tolerance: num(goal.tolerance, Math.max(1e-9, Math.abs(num(goal.target, 0)) * 0.02), 0)
        }
      : null,
    ask: str(v.ask ?? v.tip ?? v.notice, 300)
  };
  if (problem) return bad(problem);
  if (!curves.length && !derived.length) return bad('Give it a curve to draw in "curves", or a result to work out in "derived"');
  return good(spec);
}

/** Every named value: the sliders, then each result in turn. */
export function exploreEnv(spec: ExploreSpec, values: Readonly<Record<string, number>>): Record<string, number> {
  const env: Record<string, number> = {};
  for (const p of spec.params) env[p.name] = values[p.name] ?? p.value;
  for (const d of spec.derived) env[d.name] = d.fn(env);
  return env;
}

// --- geometry --------------------------------------------------------------------------

export type Pt = [number, number];
export type Shape =
  | { kind: 'polygon' | 'segment' | 'line' | 'vector' | 'angle'; points: string[] }
  | { kind: 'circle'; points: string[]; r: number | null };
export type Measure = { kind: 'length' | 'angle' | 'area' | 'perimeter' | 'radius'; points: string[]; r?: number };
export type GeometrySpec = { points: Record<string, Pt>; order: string[]; fixed: string[]; shapes: Shape[]; measures: Measure[] };

const POINT = /^[A-Za-z][0-9′']?$/;

/** The points a word like "ABC" or "A1B" names. */
function pointsIn(text: string, known: Record<string, Pt>): string[] | null {
  const names = text.match(/[A-Za-z][0-9′']?/g) ?? [];
  return names.length && names.every((n) => Object.hasOwn(known, n)) ? names : null;
}

const SIZES: Record<string, [number, number]> = { polygon: [3, 12], segment: [2, 2], line: [2, 2], vector: [2, 2], angle: [3, 3], circle: [1, 2] };
const SHAPE_NAMES: Record<string, Shape['kind']> = { polygon: 'polygon', triangle: 'polygon', quadrilateral: 'polygon', square: 'polygon', rectangle: 'polygon', segment: 'segment', side: 'segment', line: 'line', vector: 'vector', ray: 'vector', angle: 'angle', circle: 'circle' };

function shapeFrom(entry: unknown, points: Record<string, Pt>): Shape | null {
  let name = '';
  let who: string[] | null = null;
  let r: number | null = null;
  if (typeof entry === 'string') {
    const m = /^\s*([a-z]+)\s+([A-Za-z0-9′']+)(?:\s+(?:r\s*=\s*)?([\d.]+))?\s*$/i.exec(entry);
    if (!m) return null;
    name = (m[1] as string).toLowerCase();
    who = pointsIn(m[2] as string, points);
    r = m[3] === undefined ? null : Number(m[3]);
  } else if (isRaw(entry)) {
    const hit = Object.keys(entry).find((k) => Object.hasOwn(SHAPE_NAMES, k));
    name = hit ?? str(entry.type ?? entry.kind).toLowerCase();
    const given = hit ? entry[hit] : entry.points;
    who = pointsIn(Array.isArray(given) ? given.map(String).join('') : str(given), points);
    r = entry.r ?? entry.radius ? num(entry.r ?? entry.radius, 0) : null;
  }
  const kind = Object.hasOwn(SHAPE_NAMES, name) ? (SHAPE_NAMES[name] as Shape['kind']) : null;
  if (!kind || !who) return null;
  const [fewest, most] = SIZES[kind] as [number, number];
  if (who.length < fewest || who.length > most) return null;
  if (kind === 'circle') return who.length === 2 || (r !== null && r > 0) ? { kind, points: who, r: who.length === 2 ? null : r } : null;
  return { kind, points: who };
}

function measureFrom(text: string, points: Record<string, Pt>): Measure | null {
  const m = /^(?:(angle|∠|area|perimeter|length|radius)\s*)?([A-Za-z0-9′']+)$/i.exec(text.trim());
  const who = m ? pointsIn(m[2] as string, points) : null;
  if (!m || !who) return null;
  const word = (m[1] ?? 'length').toLowerCase();
  const kind = (word === '∠' ? 'angle' : word) as Measure['kind'];
  const need = { angle: 3, length: 2, radius: 2, area: 3, perimeter: 3 }[kind];
  return who.length >= need ? { kind, points: who } : null;
}

export function parseGeometry(source: string): Checked<GeometrySpec> {
  const raw = object(source);
  if (!raw.ok) return raw;
  const points: Record<string, Pt> = {};
  const order: string[] = [];
  for (const [name, at] of isRaw(raw.value.points) ? Object.entries(raw.value.points).slice(0, 16) : []) {
    const pair = Array.isArray(at) ? at : isRaw(at) ? [at.x, at.y] : [];
    const x = num(pair[0], Number.NaN, -1e4, 1e4);
    const y = num(pair[1], Number.NaN, -1e4, 1e4);
    if (!POINT.test(name) || Number.isNaN(x) || Number.isNaN(y)) return bad(`Point “${name.slice(0, 12)}” should be a letter with two coordinates, like "A": [0, 0]`);
    points[name] = [x, y];
    order.push(name);
  }
  if (order.length < 2) return bad('A figure needs at least two points');
  const shapes = list(raw.value.shapes, 24).flatMap((s) => shapeFrom(s, points) ?? []);
  if (!shapes.length) return bad('Name at least one shape, like "polygon ABC"');
  let measures = strs(raw.value.measure ?? raw.value.measures, 8).flatMap((m) => measureFrom(m, points) ?? []);
  if (!measures.length) {
    // Nothing asked for: the sides and area of the first polygon, or the length of each segment.
    const poly = shapes.find((s) => s.kind === 'polygon');
    measures = poly
      ? [...poly.points.map((p, i): Measure => ({ kind: 'length', points: [p, poly.points[(i + 1) % poly.points.length] as string] })).slice(0, 5), { kind: 'area', points: poly.points }]
      : shapes.filter((s) => s.kind === 'segment' || s.kind === 'vector').slice(0, 6).map((s) => ({ kind: 'length', points: s.points }));
  }
  const fixed = strs(Array.isArray(raw.value.fixed) ? raw.value.fixed : str(raw.value.fixed).match(/[A-Za-z][0-9′']?/g) ?? []);
  return good({ points, order, fixed, shapes, measures });
}

export const distance = (a: Pt, b: Pt): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** The angle at the middle point, in degrees (0–180). */
export function angleAt(a: Pt, b: Pt, c: Pt): number {
  const u = [a[0] - b[0], a[1] - b[1]] as const;
  const w = [c[0] - b[0], c[1] - b[1]] as const;
  const size = Math.hypot(...u) * Math.hypot(...w);
  return size ? (Math.acos(Math.min(1, Math.max(-1, (u[0] * w[0] + u[1] * w[1]) / size))) * 180) / Math.PI : 0;
}

export const areaOf = (pts: readonly Pt[]): number =>
  Math.abs(pts.reduce((sum, [x, y], i) => {
    const [x2, y2] = pts[(i + 1) % pts.length] as Pt;
    return sum + x * y2 - x2 * y;
  }, 0)) / 2;

export function measureValue(m: Measure, at: Readonly<Record<string, Pt>>): number {
  const pts = m.points.map((p) => at[p] as Pt);
  switch (m.kind) {
    case 'angle':
      return angleAt(pts[0] as Pt, pts[1] as Pt, pts[2] as Pt);
    case 'area':
      return areaOf(pts);
    case 'perimeter':
      return pts.reduce((sum, p, i) => sum + distance(p, pts[(i + 1) % pts.length] as Pt), 0);
    default:
      return distance(pts[0] as Pt, pts[1] as Pt);
  }
}

// --- matrix ----------------------------------------------------------------------------

export type Mat = [number, number, number, number];
export type MatrixSpec = { m: Mat; vector: Pt | null };

export function parseMatrix(source: string): Checked<MatrixSpec> {
  const raw = object(source);
  if (!raw.ok) return raw;
  const flat = list(raw.value.matrix ?? raw.value.m).flat().map((c) => num(c, Number.NaN, -20, 20));
  if (flat.length !== 4 || flat.some(Number.isNaN)) return bad('The matrix should be two rows of two numbers, like [[2, 0], [0, 1]]');
  const v = list(raw.value.vector).map((c) => num(c, Number.NaN, -20, 20));
  return good({ m: flat as Mat, vector: v.length === 2 && !v.some(Number.isNaN) ? (v as Pt) : null });
}

export const apply = ([a, b, c, d]: Mat, [x, y]: Pt): Pt => [a * x + b * y, c * x + d * y];

export type Eigen = { values: number[]; vectors: Pt[]; complex: boolean; every: boolean };

/** Real eigenvalues and a direction for each. `every` when all directions are eigenvectors. */
export function eigen([a, b, c, d]: Mat): Eigen {
  const half = (a + d) / 2;
  const disc = half * half - (a * d - b * c);
  if (disc < -1e-9) return { values: [], vectors: [], complex: true, every: false };
  const root = Math.sqrt(Math.max(0, disc));
  const values = root < 1e-6 ? [half] : [half + root, half - root];
  if (Math.abs(b) < 1e-9 && Math.abs(c) < 1e-9 && Math.abs(a - d) < 1e-9) return { values: [a], vectors: [], complex: false, every: true };
  // (A − kI)v = 0: v is square to whichever row says more.
  const vectors = values.map((k): Pt => {
    const [p, q] = Math.hypot(a - k, b) >= Math.hypot(c, d - k) ? [a - k, b] : [c, d - k];
    const size = Math.hypot(p, q) || 1;
    return q < 0 || (q === 0 && p < 0) ? [-q / size, p / size] : [q / size, -p / size];
  });
  return { values, vectors, complex: false, every: false };
}

/** What the matrix does, in words. */
export function matrixWords(m: Mat): string {
  const [a, b, c, d] = m;
  const det = a * d - b * c;
  const near = (x: number, y: number) => Math.abs(x - y) < 1e-6;
  if (near(a, 1) && near(d, 1) && near(b, 0) && near(c, 0)) return 'Leaves everything where it is (the identity).';
  if (near(det, 0)) return 'Squashes the plane flat: the grid lands on a line, so it can’t be undone.';
  if (near(a, d) && near(b, -c) && !near(b, 0)) {
    const turn = (Math.atan2(c, a) * 180) / Math.PI;
    const scale = Math.hypot(a, c);
    return `Turns the plane ${Math.abs(Math.round(turn * 10) / 10)}° ${turn > 0 ? 'anticlockwise' : 'clockwise'}${near(scale, 1) ? '' : ` and scales it by ${Number(scale.toFixed(2))}`}.`;
  }
  if (near(a, 1) && near(d, 1) && (near(b, 0) || near(c, 0))) return `Shears the plane ${near(c, 0) ? 'sideways' : 'up and down'}: areas stay the same.`;
  const size = Math.abs(det);
  const areas = near(size, 1) ? 'keeps areas the same' : `makes areas ${Number(size.toFixed(2))} times as big`;
  return `${det < 0 ? 'Flips the plane over and ' : 'It '}${areas}.`;
}

// --- distribution ----------------------------------------------------------------------

export type DistKind = 'normal' | 't' | 'uniform' | 'exponential' | 'binomial' | 'poisson';
export type DistSpec = { kind: DistKind; params: Param[]; from: number | null; to: number | null; label: string };

const DISTS: Record<DistKind, Array<Omit<Param, 'value'> & { value: number; keys: string[] }>> = {
  normal: [
    { name: 'mean', label: 'Mean μ', min: -10, max: 10, step: 0.1, value: 0, unit: '', keys: ['mean', 'mu', 'μ'] },
    { name: 'sd', label: 'Standard deviation σ', min: 0.1, max: 5, step: 0.1, value: 1, unit: '', keys: ['sd', 'sigma', 'σ', 'stdev'] }
  ],
  t: [{ name: 'df', label: 'Degrees of freedom', min: 1, max: 60, step: 1, value: 5, unit: '', keys: ['df', 'n'] }],
  uniform: [
    { name: 'a', label: 'Lowest', min: -10, max: 10, step: 0.1, value: 0, unit: '', keys: ['a', 'min', 'low'] },
    { name: 'b', label: 'Highest', min: -10, max: 20, step: 0.1, value: 1, unit: '', keys: ['b', 'max', 'high'] }
  ],
  exponential: [{ name: 'rate', label: 'Rate λ', min: 0.05, max: 5, step: 0.05, value: 1, unit: '', keys: ['rate', 'lambda', 'λ'] }],
  binomial: [
    { name: 'n', label: 'Trials n', min: 1, max: 60, step: 1, value: 10, unit: '', keys: ['n', 'trials'] },
    { name: 'p', label: 'Chance of success p', min: 0.01, max: 0.99, step: 0.01, value: 0.5, unit: '', keys: ['p', 'prob'] }
  ],
  poisson: [{ name: 'rate', label: 'Average λ', min: 0.1, max: 30, step: 0.1, value: 4, unit: '', keys: ['rate', 'lambda', 'λ', 'mean'] }]
};

export const isDiscrete = (kind: DistKind): boolean => kind === 'binomial' || kind === 'poisson';

export function parseDistribution(source: string): Checked<DistSpec> {
  const raw = object(source);
  if (!raw.ok) return raw;
  const v = raw.value;
  const named = str(v.type ?? v.dist ?? v.distribution ?? v.kind).toLowerCase();
  const kind = (named === 'gaussian' || named === 'z' ? 'normal' : named.startsWith('t-') || named === 'student' ? 't' : named) as DistKind;
  if (!Object.hasOwn(DISTS, kind)) return bad(`The type should be ${Object.keys(DISTS).join(', ')}`);
  const bag: Record<string, unknown> = { ...(isRaw(v.params) ? v.params : {}), ...v };
  const params = DISTS[kind].map(({ keys, ...p }): Param => {
    const key = keys.find((k) => bag[k] !== undefined);
    let value = key ? num(bag[key], p.value, -1e6, 1e6) : p.value;
    if (p.name !== 'mean' && p.name !== 'a' && p.name !== 'b') value = Math.max(p.min, value);
    if (p.name === 'p') value = Math.min(p.max, value);
    if (p.name === 'n' || p.name === 'df') value = Math.min(200, Math.round(value));
    return { ...p, value, min: Math.min(p.min, value), max: Math.max(p.max, value) };
  });
  const get = (name: string) => params.find((p) => p.name === name)?.value ?? 0;
  if (kind === 'normal') {
    // Sliders that suit the numbers given: two standard deviations each way.
    const [mean, sd] = params as [Param, Param];
    const s = sd.value;
    Object.assign(mean, { min: mean.value - 3 * s, max: mean.value + 3 * s, step: niceStep(6 * s) });
    Object.assign(sd, { min: s / 4, max: s * 3, step: niceStep(s * 2.75) });
  }
  if (kind === 'uniform' && get('a') >= get('b')) return bad('The lowest value must be under the highest');
  const shade = list(v.shade);
  const edge = (a: unknown) => (a === undefined || a === null ? null : num(a, Number.NaN));
  const from = edge(v.from ?? v.above ?? shade[0]);
  const to = edge(v.to ?? v.below ?? shade[1]);
  return good({ kind, params, from: Number.isNaN(from) ? null : from, to: Number.isNaN(to) ? null : to, label: str(v.x ?? v.label ?? v.variable, 60) });
}

/** log Γ(x) (Lanczos), for x > 0. */
export function logGamma(x: number): number {
  const g = [676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - logGamma(1 - x);
  const z = x - 1;
  const a = g.reduce((sum, c, i) => sum + c / (z + i + 1), 0.99999999999980993);
  const t = z + 7.5;
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(a);
}

/** The height of the curve (or the bar) at x. */
export function density(kind: DistKind, p: Readonly<Record<string, number>>, x: number): number {
  const get = (k: string) => p[k] ?? 0;
  switch (kind) {
    case 'normal':
      return Math.exp(-0.5 * ((x - get('mean')) / get('sd')) ** 2) / (get('sd') * Math.sqrt(2 * Math.PI));
    case 't': {
      const df = get('df');
      return Math.exp(logGamma((df + 1) / 2) - logGamma(df / 2)) / Math.sqrt(df * Math.PI) / (1 + (x * x) / df) ** ((df + 1) / 2);
    }
    case 'uniform':
      return x >= get('a') && x <= get('b') ? 1 / (get('b') - get('a')) : 0;
    case 'exponential':
      return x < 0 ? 0 : get('rate') * Math.exp(-get('rate') * x);
    case 'binomial': {
      const n = get('n');
      const q = get('p');
      return x < 0 || x > n || !Number.isInteger(x) ? 0 : Math.exp(logGamma(n + 1) - logGamma(x + 1) - logGamma(n - x + 1) + x * Math.log(q) + (n - x) * Math.log(1 - q));
    }
    case 'poisson':
      return x < 0 || !Number.isInteger(x) ? 0 : Math.exp(x * Math.log(get('rate')) - get('rate') - logGamma(x + 1));
  }
}

export function moments(kind: DistKind, p: Readonly<Record<string, number>>): { mean: number; sd: number } {
  const get = (k: string) => p[k] ?? 0;
  switch (kind) {
    case 'normal':
      return { mean: get('mean'), sd: get('sd') };
    case 't':
      return { mean: 0, sd: get('df') > 2 ? Math.sqrt(get('df') / (get('df') - 2)) : Number.POSITIVE_INFINITY };
    case 'uniform':
      return { mean: (get('a') + get('b')) / 2, sd: (get('b') - get('a')) / Math.sqrt(12) };
    case 'exponential':
      return { mean: 1 / get('rate'), sd: 1 / get('rate') };
    case 'binomial':
      return { mean: get('n') * get('p'), sd: Math.sqrt(get('n') * get('p') * (1 - get('p'))) };
    case 'poisson':
      return { mean: get('rate'), sd: Math.sqrt(get('rate')) };
  }
}

/** The stretch of x worth drawing. */
export function support(kind: DistKind, p: Readonly<Record<string, number>>): [number, number] {
  const { mean, sd } = moments(kind, p);
  switch (kind) {
    case 'normal':
      return [mean - 4 * sd, mean + 4 * sd];
    case 't':
      return [-5, 5];
    case 'uniform': {
      const pad = ((p.b ?? 1) - (p.a ?? 0)) * 0.25;
      return [(p.a ?? 0) - pad, (p.b ?? 1) + pad];
    }
    case 'exponential':
      return [0, 6 * mean];
    case 'binomial':
      return [0, p.n ?? 1];
    case 'poisson':
      return [0, Math.max(8, Math.ceil(mean + 4 * sd))];
  }
}

/** P(from ≤ X ≤ to). A missing edge is open-ended. */
export function probability(kind: DistKind, p: Readonly<Record<string, number>>, from: number | null, to: number | null): number {
  if (from !== null && to !== null && from > to) return 0;
  const { mean, sd } = moments(kind, p);
  if (isDiscrete(kind)) {
    const lo = Math.max(0, Math.ceil(from ?? 0));
    const hi = kind === 'binomial' ? Math.min(p.n ?? 0, Math.floor(to ?? p.n ?? 0)) : to === null ? Math.max(lo, Math.ceil(mean + 40 + 12 * sd)) : Math.floor(to);
    let sum = 0;
    for (let k = lo; k <= hi; k += 1) sum += density(kind, p, k);
    return Math.min(1, sum);
  }
  if (kind === 'uniform' || kind === 'exponential') {
    const cdf = (x: number) => (kind === 'uniform' ? Math.min(1, Math.max(0, (x - (p.a ?? 0)) / ((p.b ?? 1) - (p.a ?? 0)))) : x <= 0 ? 0 : 1 - Math.exp(-(p.rate ?? 1) * x));
    return (to === null ? 1 : cdf(to)) - (from === null ? 0 : cdf(from));
  }
  // Symmetric about the mean: integrate outward from it (Simpson), so an open end is exactly a half.
  const side = (x: number) => {
    const limit = kind === 'normal' ? 9 * sd : 400;
    const reach = Math.max(-limit, Math.min(limit, x - mean));
    const steps = kind === 't' ? 4000 : 400;
    const h = reach / steps;
    let sum = density(kind, p, mean) + density(kind, p, mean + reach);
    for (let i = 1; i < steps; i += 1) sum += density(kind, p, mean + h * i) * (i % 2 ? 4 : 2);
    return (sum * h) / 3;
  };
  const total = (to === null ? 0.5 : side(to)) - (from === null ? -0.5 : side(from));
  return Math.min(1, Math.max(0, total));
}

// --- formula ---------------------------------------------------------------------------

export type Term = { tex: string; name: string; unit: string; note: string };
export type FormulaSpec = { tex: string; terms: Term[]; says: string };

/** HTML commands could name classes of their own; the app adds its own instead. */
const safeTex = (tex: string) => tex.replace(/\\(?:html(?:Class|Id|Style|Data)|includegraphics|href|url)\b/g, '');

export function parseFormulaBlock(source: string): Checked<FormulaSpec> {
  const raw = object(source);
  if (!raw.ok) return raw;
  const tex = safeTex(bareTex(block(raw.value.tex ?? raw.value.formula ?? raw.value.latex ?? raw.value.equation, 600)));
  if (!tex) return bad('It needs a formula in "tex"');
  const terms = raws(raw.value.terms ?? raw.value.symbols ?? raw.value.variables, 10).flatMap((t): Term[] => {
    const symbol = safeTex(bareTex(str(t.tex ?? t.symbol ?? t.name, 60)));
    const name = str(t.name ?? t.means ?? t.label ?? t.meaning, 120);
    return symbol && name ? [{ tex: symbol, name, unit: str(t.unit ?? t.units, 30), note: str(t.note ?? t.why, 300) }] : [];
  });
  return terms.length ? good({ tex, terms, says: str(raw.value.says ?? raw.value.words ?? raw.value.meaning, 400) }) : bad('Say what at least one symbol means in "terms"');
}

const TEX_TOKEN = /\\(?:text|mathrm|operatorname|mathbf|textbf)\s*\{[^{}]*\}|\\[A-Za-z]+|\\.|[\s\S]/g;

/**
 * The formula with each term wrapped so the app can colour it. Matching goes
 * token by token, so `r` never matches inside `\frac`, and `v` never matches
 * the start of `v_0`.
 */
export function markTerms(tex: string, terms: readonly string[]): string {
  const tokens = (t: string) => t.match(TEX_TOKEN)?.filter((x) => x.trim()) ?? [];
  const source = tex.match(TEX_TOKEN) ?? [];
  const wanted = terms.map((t, i) => ({ i, t: tokens(t) })).sort((a, b) => b.t.length - a.t.length);
  let out = '';
  for (let at = 0; at < source.length; ) {
    const hit = wanted.find(({ t }) => {
      let j = at;
      for (const want of t) {
        while (j > at && source[j] !== undefined && !(source[j] as string).trim()) j += 1;
        if (source[j] !== want) return false;
        j += 1;
      }
      return t.length > 0 && !(source[j] === '_' && !t.includes('_'));
    });
    if (!hit) {
      out += source[at] as string;
      at += 1;
      continue;
    }
    let end = at;
    for (let left = hit.t.length; left > 0; end += 1) if ((source[end] as string).trim()) left -= 1;
    // The outer braces keep it one argument: `e^x` must not become `e^\htmlClass…`.
    out += `{\\htmlClass{art-term art-term-${hit.i}}{${source.slice(at, end).join('')}}}`;
    at = end;
  }
  return out;
}
