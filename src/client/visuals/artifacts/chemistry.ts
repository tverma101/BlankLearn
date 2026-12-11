/** Chemistry artifacts: formulas, balanced equations, molecular shapes, the periodic table and energy profiles. Pure. */

import { element, findElement } from './elements';
import { bad, good, isRaw, list, num, object, str, strs } from './read';
import type { Checked } from '../specs';

// --- formulas ---------------------------------------------------------------------------

export type Formula = { text: string; atoms: Record<string, number>; charge: number };

const SUBS = '₀₁₂₃₄₅₆₇₈₉';
const SUPS = '⁰¹²³⁴⁵⁶⁷⁸⁹';
const plainDigits = (t: string) =>
  t.replace(/[₀-₉]/g, (c) => String(SUBS.indexOf(c))).replace(/[⁰¹²³⁴-⁹]+(?=[⁺⁻])/g, (c) => `^${[...c].map((d) => SUPS.indexOf(d)).join('')}`).replace(/⁺/g, '+').replace(/⁻/g, '-').replace(/[−–]/g, '-');

/** "Ca(OH)2", "SO4^2-", "Fe3+", "CuSO4·5H2O", "e-": what it is made of, or null. */
export function readFormula(given: string): Formula | null {
  let t = plainDigits(given).replace(/\\ce|[{}_$\\]/g, '').replace(/\((?:s|l|g|aq)\)\s*$/i, '').trim();
  if (/^e\^?-$/.test(t)) return { text: 'e⁻', atoms: {}, charge: -1 };
  let charge = 0;
  const sign = /^(.*?)(?:\^\s*(\d*)\s*([+-])|\s+(\d*)([+-])|\[?(\d*)([+-]))$/.exec(t);
  if (sign) {
    let base = sign[1] as string;
    const s = (sign[3] ?? sign[5] ?? sign[7]) === '+' ? 1 : -1;
    if (sign[7]) {
      // No caret: "Fe3+" is charge 3, "NH4+" is four hydrogens, "SO42-" is SO₄²⁻ (and I3- is triiodide).
      const digits = sign[6] ?? '';
      const single = /^[A-Z][a-z]?$/.test(base) && base !== 'I';
      const charged = single ? digits : digits.length > 1 ? digits.slice(-1) : '';
      base += single ? '' : digits.slice(0, digits.length - charged.length);
      charge = s * Number(charged || 1);
    } else charge = s * Number(sign[2] || sign[4] || 1);
    t = base.trim();
  }
  t = t.replace(/\s+/g, '').replace(/\[/g, '(').replace(/\]/g, ')');
  const atoms: Record<string, number> = {};
  for (const piece of t.split(/[·•.*]/)) {
    const lead = /^(\d+)(?=[A-Z(])/.exec(piece);
    const part = group(piece.slice(lead?.[0].length ?? 0));
    if (!part) return null;
    for (const [el, n] of Object.entries(part)) atoms[el] = (atoms[el] ?? 0) + n * Number(lead?.[1] ?? 1);
  }
  return Object.keys(atoms).length ? { text: t, atoms, charge } : null;
}

function group(t: string): Record<string, number> | null {
  const stack: Array<Record<string, number>> = [{}];
  const re = /([A-Z][a-z]?)(\d*)|(\()|\)(\d*)/y;
  while (re.lastIndex < t.length) {
    const m = re.exec(t);
    if (!m) return null;
    const top = stack[stack.length - 1] as Record<string, number>;
    if (m[1]) {
      if (!element(m[1])) return null;
      top[m[1]] = (top[m[1]] ?? 0) + Number(m[2] || 1);
    } else if (m[3]) stack.push({});
    else {
      const inner = stack.pop() as Record<string, number>;
      const out = stack[stack.length - 1];
      if (!out) return null;
      for (const [el, n] of Object.entries(inner)) out[el] = (out[el] ?? 0) + n * Number(m[4] || 1);
    }
  }
  return stack.length === 1 && t ? (stack[0] as Record<string, number>) : null;
}

export const molarMass = (atoms: Readonly<Record<string, number>>): number => Object.entries(atoms).reduce((sum, [el, n]) => sum + (element(el)?.mass ?? 0) * n, 0);

/** "SO₄²⁻" for showing. */
export function prettyFormula(f: Formula): string {
  if (f.text === 'e⁻') return f.text;
  // A number that starts a hydrate's water (·5H₂O) is a count, not a subscript.
  const body = f.text.replace(/(^|[·•.*])(\d+)|(\d+)/g, (_, dot: string | undefined, lead: string | undefined, sub: string | undefined) => (sub ? [...sub].map((d) => SUBS[Number(d)]).join('') : `${dot ?? ''}${lead ?? ''}`));
  const size = Math.abs(f.charge);
  return f.charge ? `${body}${size > 1 ? [...String(size)].map((d) => SUPS[Number(d)]).join('') : ''}${f.charge > 0 ? '⁺' : '⁻'}` : body;
}

// --- reactions --------------------------------------------------------------------------

export type Species = Formula & { mass: number };
export type ReactionSpec = { left: Species[]; right: Species[]; answer: number[]; reversible: boolean };

const ARROW = /\s*(?:<=>|<->|⇌|⇄|↔|-+>|=+>|→|⟶|⇒|=)\s*/;

/** Whole-number coefficients that balance it, smallest first; null when there are none or more than one way. */
export function balance(left: readonly Formula[], right: readonly Formula[]): number[] | null {
  const all = [...left, ...right];
  const signs = all.map((_, i) => (i < left.length ? 1n : -1n));
  const keys = [...new Set(all.flatMap((f) => Object.keys(f.atoms)))];
  const rows = keys.map((k) => all.map((f, i) => signs[i]! * BigInt(f.atoms[k] ?? 0)));
  if (all.some((f) => f.charge)) rows.push(all.map((f, i) => signs[i]! * BigInt(f.charge)));
  // Whole-number elimination: no rounding to go wrong.
  const n = all.length;
  const pivots: number[] = [];
  let r = 0;
  for (let c = 0; c < n && r < rows.length; c += 1) {
    const p = rows.findIndex((row, i) => i >= r && row[c] !== 0n);
    if (p < 0) continue;
    [rows[r], rows[p]] = [rows[p]!, rows[r]!];
    const pivot = rows[r]!;
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i]!;
      if (i === r || row[c] === 0n) continue;
      const [a, b] = [pivot[c]!, row[c]!];
      rows[i] = shrink(row.map((v, j) => v * a - pivot[j]! * b));
    }
    pivots.push(c);
    r += 1;
  }
  const free = [...Array(n).keys()].filter((c) => !pivots.includes(c));
  if (free.length !== 1) return null;
  const f = free[0] as number;
  let scale = 1n;
  for (let i = 0; i < pivots.length; i += 1) scale = lcm(scale, abs(rows[i]![pivots[i]!]!));
  const out: bigint[] = Array.from({ length: n }, () => 0n);
  out[f] = scale;
  pivots.forEach((c, i) => {
    out[c] = (-rows[i]![f]! * scale) / rows[i]![c]!;
  });
  const flip = out.some((v) => v < 0n) ? -1n : 1n;
  const whole = shrink(out.map((v) => v * flip)).map(Number);
  return whole.every((v) => v > 0 && v <= 999) ? whole : null;
}

const abs = (n: bigint) => (n < 0n ? -n : n);
const gcd = (a: bigint, b: bigint): bigint => (b === 0n ? abs(a) : gcd(b, a % b));
const lcm = (a: bigint, b: bigint): bigint => (a * b) / (gcd(a, b) || 1n);
function shrink(row: bigint[]): bigint[] {
  const g = row.reduce((x, y) => gcd(x, y), 0n);
  return g > 1n ? row.map((v) => v / g) : row;
}

export function parseReaction(source: string): Checked<ReactionSpec> {
  const text = source.trim();
  const raw = text.startsWith('{') ? object(text) : good<Record<string, unknown>>({ equation: text });
  if (!raw.ok) return raw;
  const equation = plainDigits(str(raw.value.equation ?? raw.value.reaction, 400)).replace(/\\(?:rightarrow|to|longrightarrow)\b/g, '->').replace(/\\rightleftharpoons\b/g, '<=>').replace(/\\ce\b/g, '');
  const sides = equation.split(ARROW);
  if (sides.length !== 2) return bad('Write it as reactants -> products, like "H2 + O2 -> H2O"');
  const seen = new Set<string>();
  const side = (t: string): Species[] | string => {
    const out: Species[] = [];
    // A plus sign with space around it: the one in "Na+" is a charge.
    for (const piece of t.split(/\s+\+\s+|(?<=[A-Za-z0-9)])\+(?=\d*[A-Z(])/)) {
      const bare = piece.trim().replace(/^\d+\s*(?=[A-Z([e])/, '');
      if (!bare) continue;
      const f = readFormula(bare);
      if (!f) return `“${piece.trim().slice(0, 30)}” isn’t a formula I know`;
      out.push({ ...f, mass: molarMass(f.atoms) });
    }
    return out;
  };
  const [left, right] = [side(sides[0] as string), side(sides[1] as string)];
  if (typeof left === 'string') return bad(left);
  if (typeof right === 'string') return bad(right);
  if (!left.length || !right.length) return bad('It needs something on both sides of the arrow');
  if (left.length + right.length > 8) return bad('Use at most eight substances');
  for (const s of [...left, ...right]) {
    const key = prettyFormula(s);
    if (seen.has(key)) return bad(`${key} appears twice`);
    seen.add(key);
  }
  const answer = balance(left, right);
  if (!answer) return bad('This can’t be balanced: check that each element is on both sides');
  return good({ left, right, answer, reversible: /<=>|<->|⇌|⇄|↔/.test(equation) });
}

/** Atoms of each element (and the charge) on each side, for a set of coefficients. */
export function atomCount(spec: ReactionSpec, coefficients: readonly number[]): Array<{ name: string; left: number; right: number }> {
  const all = [...spec.left, ...spec.right];
  const keys = [...new Set(all.flatMap((s) => Object.keys(s.atoms)))];
  const total = (of: (s: Species) => number, from: number, to: number) => all.slice(from, to).reduce((sum, s, i) => sum + of(s) * (coefficients[from + i] ?? 1), 0);
  const n = spec.left.length;
  const rows = keys.map((k) => ({ name: k, left: total((s) => s.atoms[k] ?? 0, 0, n), right: total((s) => s.atoms[k] ?? 0, n, all.length) }));
  if (all.some((s) => s.charge)) rows.push({ name: 'charge', left: total((s) => s.charge, 0, n), right: total((s) => s.charge, n, all.length) });
  return rows;
}

/** Moles of reaction each reactant allows, which runs out, and the mass of everything made. */
export function yieldOf(spec: ReactionSpec, grams: readonly number[]): { limiting: number; extent: number; made: number[]; left: number[] } {
  const runs = spec.left.map((s, i) => (grams[i] ?? 0) / s.mass / (spec.answer[i] as number));
  const extent = Math.max(0, Math.min(...runs));
  return {
    limiting: runs.indexOf(Math.min(...runs)),
    extent,
    made: spec.right.map((s, i) => extent * (spec.answer[spec.left.length + i] as number) * s.mass),
    left: spec.left.map((s, i) => Math.max(0, (grams[i] ?? 0) - extent * (spec.answer[i] as number) * s.mass))
  };
}

// --- shapes -----------------------------------------------------------------------------

export type Vec = [number, number, number];
export type ShapeSpec = { center: string; bonded: string[]; lone: number; charge: number; label: string; name: string; domains: string; angle: string; hybrid: string; polar: boolean | null; atoms: Vec[]; pairs: Vec[] };

const T = 1 / Math.sqrt(3);
const H3 = Math.sqrt(3) / 2;
/** Where the electron groups point, lone pairs taking the last places. */
const DOMAINS: Record<number, Vec[]> = {
  2: [[-1, 0, 0], [1, 0, 0]],
  3: [[-H3, -0.5, 0], [H3, -0.5, 0], [0, 1, 0]],
  4: [[T, -T, T], [-T, -T, -T], [T, T, -T], [-T, T, T]],
  5: [[0, 1, 0], [0, -1, 0], [1, 0, 0], [-0.5, 0, H3], [-0.5, 0, -H3]],
  6: [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, -1, 0]]
};
const SHAPE_OF: Record<string, [string, string]> = {
  '2,0': ['Linear', '180°'], '3,0': ['Trigonal planar', '120°'], '3,1': ['Bent', 'a little under 120°'], '3,2': ['Linear', '180°'],
  '4,0': ['Tetrahedral', '109.5°'], '4,1': ['Trigonal pyramidal', 'a little under 109.5° (about 107°)'], '4,2': ['Bent', 'under 109.5° (about 104.5°)'], '4,3': ['Linear', '180°'],
  '5,0': ['Trigonal bipyramidal', '90° and 120°'], '5,1': ['Seesaw', 'a little under 90° and 120°'], '5,2': ['T-shaped', 'a little under 90°'], '5,3': ['Linear', '180°'],
  '6,0': ['Octahedral', '90°'], '6,1': ['Square pyramidal', 'a little under 90°'], '6,2': ['Square planar', '90°']
};
const DOMAIN_NAME: Record<number, [string, string]> = { 2: ['linear', 'sp'], 3: ['trigonal planar', 'sp²'], 4: ['tetrahedral', 'sp³'], 5: ['trigonal bipyramidal', 'sp³d'], 6: ['octahedral', 'sp³d²'] };
/** Electrons a terminal atom takes from the centre. */
const NEEDS: Record<string, number> = { H: 1, F: 1, Cl: 1, Br: 1, I: 1, O: 2, S: 2, Se: 2, N: 3 };

export function parseShape(source: string): Checked<ShapeSpec> {
  const text = source.trim();
  const raw = text.startsWith('{') ? object(text) : good<Record<string, unknown>>({ formula: text });
  if (!raw.ok) return raw;
  const v = raw.value;
  let center = str(v.center ?? v.central, 3);
  let bonded = strs(v.bonded ?? v.atoms ?? v.ligands, 6, 3);
  let label = '';
  let charge = typeof v.charge === 'string' ? (/-/.test(v.charge) ? -1 : 1) * Number(/\d+/.exec(v.charge)?.[0] ?? (/[+-]/.test(v.charge) ? 1 : 0)) : Math.round(num(v.charge, 0, -4, 4));
  if (!center || !bonded.length) {
    const f = readFormula(str(v.formula ?? v.molecule, 30));
    if (!f) return bad('Give it a formula, like "NH3"');
    charge ||= f.charge;
    label = prettyFormula({ ...f, charge });
    const heavy = Object.keys(f.atoms).filter((el) => el !== 'H');
    const alone = heavy.filter((el) => f.atoms[el] === 1);
    const pool = alone.length ? alone : heavy.length === 1 ? heavy : [];
    center = pool.sort((a, b) => (element(a)?.en ?? 9) - (element(b)?.en ?? 9))[0] ?? '';
    if (!center) return bad('It needs one atom in the middle. For a bigger molecule, use a ```molecule block');
    if (f.atoms.H && f.atoms.O && center !== 'O' && !(center === 'C' && f.atoms.O === 1)) return bad('The hydrogens here sit on the oxygens. Show the ion instead, like "SO4^2-"');
    bonded = Object.entries(f.atoms).flatMap(([el, n]) => Array.from({ length: Math.min(8, el === center ? n - 1 : n) }, () => el));
  }
  const mid = element(center);
  if (!mid || bonded.some((b) => !element(b))) return bad('One of the atoms isn’t an element');
  const valence = mid.group === null ? null : mid.group <= 2 ? mid.group : mid.group >= 13 ? mid.group - 10 : null;
  const given = v.lonePairs ?? v.lone ?? v.lone_pairs;
  if (given === undefined && valence === null) return bad('This model works for main-group atoms, not transition metals');
  const spare = (valence ?? 0) - charge - bonded.reduce((sum, b) => sum + (NEEDS[b] ?? 1), 0);
  // An odd electron takes up room too.
  const lone = given === undefined ? Math.max(0, Math.ceil(spare / 2)) : Math.round(num(given, 0, 0, 3));
  const domains = bonded.length + lone;
  const named = SHAPE_OF[`${domains},${lone}`];
  if (bonded.length < 2 || !named) return bad(bonded.length < 2 ? 'Two atoms always make a straight line: try one with three or more' : 'That is more atoms than this model covers');
  const places = DOMAINS[domains] as Vec[];
  // With five groups, lone pairs take the roomier places round the middle (the last three).
  const atoms = places.slice(0, bonded.length);
  const pairs = places.slice(bonded.length);
  const pull = (b: string) => (element(b)?.en ?? 2.2) - (mid.en ?? 2.2);
  // Equal pulls cancel wherever the bonds are laid out evenly; a lone pair or an odd one out breaks the balance.
  const total = (weight: (b: string) => number) => Math.hypot(...[0, 1, 2].map((k) => atoms.reduce((s, p, i) => s + p[k]! * weight(bonded[i] as string), 0)));
  const lopsided = new Set(bonded).size === 1 ? total(() => 1) > 0.01 : total(pull) > 0.15;
  const ion = charge !== 0;
  label ||= prettyFormula({ text: `${center}${[...new Set(bonded)].map((b) => `${b}${bonded.filter((x) => x === b).length > 1 ? bonded.filter((x) => x === b).length : ''}`).join('')}`, atoms: {}, charge });
  return good({
    center, bonded, lone, charge, label, name: named[0], angle: named[1], domains: (DOMAIN_NAME[domains] as [string, string])[0], hybrid: (DOMAIN_NAME[domains] as [string, string])[1],
    polar: ion ? null : lopsided, atoms, pairs
  });
}

// --- the periodic table -----------------------------------------------------------------

export type Trend = 'electronegativity' | 'radius' | 'mass';
export type ElementsSpec = { highlight: string[]; trend: Trend | null; pick: string };

export function parseElements(source: string): Checked<ElementsSpec> {
  const raw = source.trim() ? object(source) : good<Record<string, unknown>>({});
  if (!raw.ok) return raw;
  const given = raw.value.highlight ?? raw.value.elements;
  const highlight = list(typeof given === 'string' ? given.split(/[\s,]+/) : given, 118).flatMap((h) => findElement(str(h, 20))?.symbol ?? []);
  const t = str(raw.value.trend).toLowerCase();
  return good({ highlight, trend: /electroneg/.test(t) ? 'electronegativity' : /radi|size/.test(t) ? 'radius' : /mass/.test(t) ? 'mass' : null, pick: findElement(str(raw.value.pick ?? raw.value.element ?? ''))?.symbol ?? highlight[0] ?? '' });
}

// --- energy profiles --------------------------------------------------------------------

export type EnergySpec = { reactants: number; peak: number; products: number; catalyst: number | null; unit: string; left: string; right: string };

export function parseEnergy(source: string): Checked<EnergySpec> {
  const raw = object(source);
  if (!raw.ok) return raw;
  const v = raw.value;
  const side = (x: unknown) => num(isRaw(x) ? x.energy ?? x.value : x, Number.NaN);
  const reactants = Number.isNaN(side(v.reactants)) ? 0 : side(v.reactants);
  const ea = num(v.activation ?? v.Ea, Number.NaN);
  const dh = num(v.deltaH ?? v.enthalpy, Number.NaN);
  const products = Number.isNaN(side(v.products)) ? reactants + dh : side(v.products);
  const peak = Number.isNaN(side(v.peak ?? v.transition)) ? reactants + ea : side(v.peak ?? v.transition);
  if (Number.isNaN(products) || Number.isNaN(peak)) return bad('It needs "reactants", "peak" and "products" energies');
  const floor = Math.max(reactants, products);
  if (peak <= floor) return bad('The peak must be above both the reactants and the products');
  const c = side(v.catalyst);
  const named = (x: unknown, fallback: string) => (isRaw(x) ? str(x.label ?? x.name, 30) : '') || fallback;
  return good({ reactants, peak, products, catalyst: c > floor && c < peak ? c : null, unit: str(v.unit, 12) || 'kJ/mol', left: named(v.reactants, 'Reactants'), right: named(v.products, 'Products') });
}

/** How many times faster the lower barrier is at temperature T (Arrhenius); null unless the energies are per mole. */
export function speedUp(spec: EnergySpec, kelvin = 298): number | null {
  const joules = /^kj/i.test(spec.unit) ? 1000 : /^j/i.test(spec.unit) ? 1 : /^kcal/i.test(spec.unit) ? 4184 : null;
  return spec.catalyst === null || joules === null ? null : Math.exp(((spec.peak - spec.catalyst) * joules) / (8.314 * kelvin));
}
