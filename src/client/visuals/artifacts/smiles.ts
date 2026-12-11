/** SMILES to a drawn structure: reading it, filling in hydrogens and double bonds, laying it out flat and naming its functional groups. Pure. */

import { molarMass } from './chemistry';
import { element } from './elements';
import { bad, good, object, str } from './read';
import type { Checked } from '../specs';

export type Atom = { el: string; aromatic: boolean; charge: number; h: number; fixedH: boolean; x: number; y: number };
export type Bond = { a: number; b: number; order: number; aromatic: boolean };
export type Group = { name: string; atoms: number[] };
export type Molecule = { atoms: Atom[]; bonds: Bond[]; rings: number[][]; formula: string; mass: number; groups: Group[]; stereo: boolean };
export type MoleculeSpec = { name: string; smiles: string; molecule: Molecule };

const MAX_ATOMS = 80;
const VALENCE: Record<string, number[]> = { B: [3], C: [4], N: [3, 5], O: [2], P: [3, 5], S: [2, 4, 6], F: [1], Cl: [1], Br: [1], I: [1] };
const BOND: Record<string, number> = { '-': 1, '=': 2, '#': 3, '$': 4, ':': 1.5, '/': 1, '\\': 1 };

export function parseMolecule(source: string): Checked<MoleculeSpec> {
  const text = source.trim();
  const raw = text.startsWith('{') ? object(text) : good<Record<string, unknown>>({ smiles: text });
  if (!raw.ok) return raw;
  const smiles = str(raw.value.smiles ?? raw.value.SMILES, 400).split(' ')[0] ?? '';
  if (!smiles) return bad('It needs a "smiles" string');
  const molecule = readSmiles(smiles);
  return molecule.ok ? good({ name: str(raw.value.name ?? raw.value.title, 80), smiles, molecule: molecule.value }) : molecule;
}

export function readSmiles(smiles: string): Checked<Molecule> {
  const atoms: Atom[] = [];
  const bonds: Bond[] = [];
  const stack: number[] = [];
  const open = new Map<string, { atom: number; order: number | null }>();
  let last = -1;
  let next: number | null = null;
  let i = 0;
  const join = (a: number, b: number, order: number | null) => {
    const aromatic = order === 1.5 || (order === null && Boolean(atoms[a]?.aromatic && atoms[b]?.aromatic));
    bonds.push({ a, b, order: aromatic ? 1 : (order ?? 1), aromatic });
  };
  const add = (atom: Omit<Atom, 'x' | 'y'>) => {
    atoms.push({ ...atom, x: 0, y: 0 });
    if (last >= 0) join(last, atoms.length - 1, next);
    last = atoms.length - 1;
    next = null;
  };
  while (i < smiles.length) {
    const rest = smiles.slice(i);
    const bracket = /^\[(\d*)([A-Z][a-z]?|[bcnops]|se|as)(@{0,2}(?:TH\d|AL\d)?)(?:H(\d*))?(\+{1,4}\d?|-{1,4}\d?)?(?::\d+)?\]/.exec(rest);
    const plain = /^(?:Cl|Br|[BCNOPSFI]|[bcnops])/.exec(rest);
    const ring = /^(?:%(\d\d)|(\d))/.exec(rest);
    if (bracket) {
      const sym = bracket[2] as string;
      const el = `${sym[0]?.toUpperCase()}${sym.slice(1)}`;
      if (!element(el)) return bad(`“${sym}” isn’t an element`);
      const sign = bracket[5] ?? '';
      const size = /\d/.test(sign) ? Number(sign.slice(1)) : sign.length;
      const hasH = /H\d*(?:[+-]|:|\])/.test(bracket[0].slice(1 + (bracket[1] as string).length + sym.length + (bracket[3] as string).length)) && sym !== 'H';
      add({ el, aromatic: sym[0] !== sym[0]?.toUpperCase(), charge: sign ? (sign[0] === '+' ? size : -size) : 0, h: hasH ? Number(bracket[4] || 1) : 0, fixedH: true });
      i += bracket[0].length;
    } else if (plain) {
      const sym = plain[0];
      add({ el: sym.length === 1 ? sym.toUpperCase() : sym, aromatic: /^[a-z]/.test(sym), charge: 0, h: 0, fixedH: false });
      i += sym.length;
    } else if (ring) {
      const key = String(Number(ring[1] ?? ring[2]));
      const from = open.get(key);
      if (last < 0) return bad('A ring number needs an atom before it');
      if (from) {
        if (from.atom === last) return bad('A ring can’t close on its own atom');
        join(from.atom, last, next ?? from.order);
        open.delete(key);
      } else open.set(key, { atom: last, order: next });
      next = null;
      i += ring[0].length;
    } else if (rest[0] === '(') {
      stack.push(last);
      i += 1;
    } else if (rest[0] === ')') {
      const back = stack.pop();
      if (back === undefined) return bad('There is a “)” too many in the SMILES');
      last = back;
      i += 1;
    } else if (rest[0] === '.') {
      last = -1;
      next = null;
      i += 1;
    } else if (Object.hasOwn(BOND, rest[0] as string)) {
      next = BOND[rest[0] as string] as number;
      i += 1;
    } else return bad(`Couldn’t read “${rest.slice(0, 8)}” in the SMILES`);
    if (atoms.length > MAX_ATOMS) return bad(`This molecule is too big to draw (over ${MAX_ATOMS} atoms)`);
  }
  if (!atoms.length) return bad('The SMILES has no atoms');
  if (stack.length) return bad('A “(” in the SMILES is never closed');
  if (open.size) return bad('A ring in the SMILES is never closed');
  if (!kekulize(atoms, bonds)) return bad('The ring’s double bonds don’t work out: check the SMILES');

  for (const [n, atom] of atoms.entries()) {
    if (atom.fixedH) continue;
    const used = bonds.reduce((sum, b) => sum + (b.a === n || b.b === n ? b.order : 0), 0);
    const room = VALENCE[atom.el]?.find((v) => v >= used);
    if (room === undefined) return bad(`One ${element(atom.el)?.name.toLowerCase() ?? atom.el} has too many bonds`);
    atom.h = room - used;
  }
  const rings = findRings(atoms.length, bonds);
  layout(atoms, bonds, rings);
  const count: Record<string, number> = {};
  for (const a of atoms) {
    count[a.el] = (count[a.el] ?? 0) + 1;
    if (a.h) count.H = (count.H ?? 0) + a.h;
  }
  const charge = atoms.reduce((sum, a) => sum + a.charge, 0);
  return good({ atoms, bonds, rings, formula: hill(count, charge), mass: molarMass(count), groups: functionalGroups(atoms, bonds, rings), stereo: /[@/\\]/.test(smiles) });
}

const sub = (n: number) => (n > 1 ? [...String(n)].map((d) => '₀₁₂₃₄₅₆₇₈₉'[Number(d)]).join('') : '');

/** Carbon, hydrogen, then the rest by alphabet. */
function hill(count: Record<string, number>, charge: number): string {
  const first = count.C ? ['C', 'H'] : [];
  const keys = [...first.filter((k) => count[k]), ...Object.keys(count).filter((k) => !first.includes(k)).sort()];
  const size = Math.abs(charge);
  return `${keys.map((k) => `${k}${sub(count[k] as number)}`).join('')}${charge ? `${size > 1 ? [...String(size)].map((d) => '⁰¹²³⁴⁵⁶⁷⁸⁹'[Number(d)]).join('') : ''}${charge > 0 ? '⁺' : '⁻'}` : ''}`;
}

type Link = { to: number; bond: Bond };
const linksOf = (n: number, bonds: readonly Bond[]): Link[][] => {
  const out: Link[][] = Array.from({ length: n }, () => []);
  for (const bond of bonds) {
    out[bond.a]?.push({ to: bond.b, bond });
    out[bond.b]?.push({ to: bond.a, bond });
  }
  return out;
};

/** Turn aromatic bonds into alternating single and double ones. False when they can't be. */
function kekulize(atoms: Atom[], bonds: Bond[]): boolean {
  const links = linksOf(atoms.length, bonds);
  const needs = atoms.map((a, n) => {
    if (!a.aromatic) return false;
    const mine = links[n] as Link[];
    if (mine.some((l) => l.bond.order === 2)) return false;
    const degree = mine.length + (a.fixedH ? a.h : 0);
    if (a.el === 'C') return a.charge === 0;
    if (a.el === 'N' || a.el === 'P') return a.charge > 0 ? true : a.charge < 0 ? false : degree <= 2;
    return a.charge > 0;
  });
  const mate = new Array<number>(atoms.length).fill(-1);
  // Try every pairing: rings here are small, and the budget stops a pathological one.
  let budget = 200_000;
  const pick = (): boolean => {
    const n = needs.findIndex((need, i) => need && mate[i] === -1);
    if (n < 0) return true;
    for (const { to, bond } of links[n] as Link[]) {
      if (!bond.aromatic || !needs[to] || mate[to] !== -1) continue;
      if ((budget -= 1) < 0) return false;
      mate[n] = to;
      mate[to] = n;
      if (pick()) return true;
      mate[n] = -1;
      mate[to] = -1;
    }
    return false;
  };
  if (!pick()) return false;
  for (const b of bonds) if (b.aromatic && mate[b.a] === b.b) b.order = 2;
  return true;
}

/** The smallest set of rings, as atoms in order round each. */
export function findRings(n: number, bonds: readonly Bond[]): number[][] {
  const links = linksOf(n, bonds);
  const found: Array<{ atoms: number[]; key: bigint }> = [];
  bonds.forEach((skip) => {
    const from = new Map<number, number>([[skip.a, -1]]);
    const queue = [skip.a];
    while (queue.length && !from.has(skip.b)) {
      const at = queue.shift() as number;
      for (const { to, bond } of links[at] as Link[]) {
        if (bond === skip || from.has(to)) continue;
        from.set(to, at);
        queue.push(to);
      }
    }
    if (!from.has(skip.b)) return;
    const ring: number[] = [];
    for (let at = skip.b; at !== -1; at = from.get(at) as number) ring.push(at);
    let key = 0n;
    ring.forEach((a, i) => {
      const b = ring[(i + 1) % ring.length];
      key |= 1n << BigInt(bonds.findIndex((x) => (x.a === a && x.b === b) || (x.a === b && x.b === a)));
    });
    if (!found.some((f) => f.key === key)) found.push({ atoms: ring, key });
  });
  found.sort((a, b) => a.atoms.length - b.atoms.length);
  const basis: bigint[] = [];
  return found.flatMap(({ atoms, key }) => {
    let left = key;
    for (const b of basis) if ((left ^ b) < left) left ^= b;
    if (left === 0n) return [];
    basis.push(left);
    basis.sort((a, b) => (a > b ? -1 : 1));
    return [atoms];
  });
}

const TAU = Math.PI * 2;
const DEG = Math.PI / 180;

/** Flat positions with bonds about 1 long: rings as polygons, chains zigzagging, each piece put where there's most room. */
function layout(atoms: Atom[], bonds: readonly Bond[], rings: readonly number[][]): void {
  const links = linksOf(atoms.length, bonds);
  const done = new Set<number>();
  const at = (n: number) => atoms[n] as Atom;
  const put = (n: number, x: number, y: number) => {
    at(n).x = x;
    at(n).y = y;
    done.add(n);
  };
  const inRing = (n: number) => rings.filter((r) => r.includes(n));
  const gap = (x: number, y: number) => {
    let best = 9;
    for (const n of done) best = Math.min(best, Math.hypot(at(n).x - x, at(n).y - y));
    return best;
  };
  const round = (ring: readonly number[], start: number, cx: number, cy: number, angle: number, way: 1 | -1) => {
    const R = 1 / (2 * Math.sin(Math.PI / ring.length));
    const s = ring.indexOf(start);
    ring.forEach((_, k) => {
      const n = ring[(s + k) % ring.length] as number;
      const t = angle + (way * k * TAU) / ring.length;
      if (!done.has(n)) put(n, cx + R * Math.cos(t), cy + R * Math.sin(t));
    });
  };
  /** Every ring joined to one already placed. */
  const growRings = (first: readonly number[]) => {
    const placed = new Set<readonly number[]>([first]);
    for (;;) {
      const ring = rings.find((r) => !placed.has(r) && r.some((n) => [...placed].some((p) => p.includes(n))));
      if (!ring) return;
      placed.add(ring);
      const shared = ring.filter((n) => done.has(n));
      const R = 1 / (2 * Math.sin(Math.PI / ring.length));
      if (shared.length >= 2) {
        // Two shared atoms next to each other: fold the new ring out on the empty side.
        const k = ring.findIndex((n, j) => done.has(n) && done.has(ring[(j + 1) % ring.length] as number));
        if (k < 0) continue;
        const [a, b] = [ring[k] as number, ring[(k + 1) % ring.length] as number];
        const [mx, my] = [(at(a).x + at(b).x) / 2, (at(a).y + at(b).y) / 2];
        const size = Math.hypot(at(b).x - at(a).x, at(b).y - at(a).y) || 1;
        const reach = R * Math.cos(Math.PI / ring.length);
        const [nx, ny] = [-(at(b).y - at(a).y) / size, (at(b).x - at(a).x) / size];
        const side = gap(mx + nx * reach, my + ny * reach) >= gap(mx - nx * reach, my - ny * reach) ? 1 : -1;
        const [cx, cy] = [mx + side * nx * reach, my + side * ny * reach];
        round(ring, a, cx, cy, Math.atan2(at(a).y - cy, at(a).x - cx), side === 1 ? 1 : -1);
      } else {
        const a = shared[0] as number;
        const out = outward(a);
        const [cx, cy] = [at(a).x + R * Math.cos(out), at(a).y + R * Math.sin(out)];
        round(ring, a, cx, cy, out + Math.PI, 1);
      }
    }
  };
  /** Away from the neighbours already placed. */
  const outward = (n: number): number => {
    let [x, y] = [0, 0];
    for (const { to } of links[n] as Link[]) {
      if (!done.has(to)) continue;
      const d = Math.hypot(at(to).x - at(n).x, at(to).y - at(n).y) || 1;
      x -= (at(to).x - at(n).x) / d;
      y -= (at(to).y - at(n).y) / d;
    }
    return Math.hypot(x, y) < 1e-6 ? 0 : Math.atan2(y, x);
  };
  const grow = (seed: number) => {
    const queue = [seed];
    const turn = new Map<number, number>();
    while (queue.length) {
      const n = queue.shift() as number;
      const mine = links[n] as Link[];
      const rest = mine.filter((l) => !done.has(l.to));
      const placed = mine.length - rest.length;
      for (const l of mine) if (done.has(l.to) && !queue.includes(l.to) && (links[l.to] as Link[]).some((m) => !done.has(m.to))) queue.push(l.to);
      if (!rest.length) continue;
      const straight = mine.some((l) => l.bond.order === 3) || mine.filter((l) => l.bond.order === 2).length === 2;
      const out = outward(n);
      const k = rest.length;
      let ways: number[][];
      if (placed === 0) ways = [k === 4 ? [0, 90, 180, 270] : k === 3 ? [90, 210, 330] : k === 2 ? (straight ? [0, 180] : [30, 150]) : [30]].map((w) => w.map((d) => d * DEG));
      else if (inRing(n).length || placed > 1) ways = k === 1 ? [[out]] : [Array.from({ length: k }, (_, j) => out + (j - (k - 1) / 2) * 60 * DEG)];
      else if (k === 1) ways = straight ? [[out]] : (turn.get(n) ?? 1) > 0 ? [[out + 60 * DEG], [out - 60 * DEG]] : [[out - 60 * DEG], [out + 60 * DEG]];
      else if (k === 2) ways = [[out + 60 * DEG, out - 60 * DEG]];
      else ways = [Array.from({ length: k }, (_, j) => out + (j - (k - 1) / 2) * 90 * DEG)];
      // The main chain keeps zigzagging unless that way is taken.
      let best = ways[0] as number[];
      const roomOf = (w: number[]) => Math.min(...w.map((t) => gap(at(n).x + 1.6 * Math.cos(t), at(n).y + 1.6 * Math.sin(t))));
      for (const w of ways.slice(1)) if (roomOf(best) < 0.8 && roomOf(w) > roomOf(best) + 0.1) best = w;
      const order = [...rest].sort((a, b) => size(b.to, n) - size(a.to, n));
      // With two ways on, the bigger branch carries the zigzag.
      const t0 = turn.get(n) ?? 1;
      const angles = k === 2 && placed === 1 ? (t0 > 0 ? best : [...best].reverse()) : best;
      order.forEach(({ to }, j) => {
        if (done.has(to)) return;
        const t = angles[j] as number;
        const [x, y] = [at(n).x + Math.cos(t), at(n).y + Math.sin(t)];
        put(to, x, y);
        const delta = Math.sin(t - out);
        turn.set(to, delta > 1e-6 ? -1 : delta < -1e-6 ? 1 : 1);
        const mineRings = inRing(to);
        if (mineRings.length) {
          const ring = mineRings[0] as number[];
          const R = 1 / (2 * Math.sin(Math.PI / ring.length));
          round(ring, to, x + R * Math.cos(t), y + R * Math.sin(t), t + Math.PI, 1);
          growRings(ring);
          for (const r of rings) for (const m of r) if (done.has(m)) queue.push(m);
        } else queue.push(to);
      });
    }
  };
  const size = (n: number, from: number): number => {
    const seen = new Set([n, from]);
    const queue = [n];
    while (queue.length) for (const { to } of links[queue.pop() as number] as Link[]) if (!seen.has(to)) (seen.add(to), queue.push(to));
    return seen.size;
  };

  let shift = 0;
  for (let n = 0; n < atoms.length; n += 1) {
    if (done.has(n)) continue;
    // One piece at a time: from its biggest ring cluster, or the end of a chain.
    const before = new Set(done);
    const piece = new Set([n]);
    for (const m of piece) for (const { to } of links[m] as Link[]) piece.add(to);
    const ring = rings.filter((r) => piece.has(r[0] as number)).sort((a, b) => inClusters(b, rings) - inClusters(a, rings) || b.length - a.length)[0];
    if (ring) {
      round(ring, ring[0] as number, 0, 0, (ring.length % 2 ? 90 : 90 + 180 / ring.length) * DEG, 1);
      growRings(ring);
      for (const m of [...piece]) if (done.has(m)) grow(m);
    } else {
      const end = [...piece].find((m) => (links[m] as Link[]).length <= 1) ?? n;
      put(end, 0, 0);
      grow(end);
    }
    const mine = [...piece];
    for (const m of mine) if (!done.has(m)) put(m, 0, 0);
    untangle(mine, atoms, links);
    const left = Math.min(...mine.map((m) => at(m).x));
    const right = Math.max(...mine.map((m) => at(m).x));
    const mid = (Math.min(...mine.map((m) => at(m).y)) + Math.max(...mine.map((m) => at(m).y))) / 2;
    for (const m of mine) {
      at(m).x += shift - left;
      at(m).y -= mid;
    }
    shift += right - left + 1.6;
    for (const m of before) done.add(m);
  }
}

const inClusters = (ring: readonly number[], rings: readonly number[][]) => rings.filter((r) => r !== ring && r.some((n) => ring.includes(n))).length;

/** When atoms landed on top of each other (bridged rings, crowded branches), ease the whole piece towards its natural distances. */
function untangle(piece: readonly number[], atoms: Atom[], links: readonly Link[][]): void {
  const close = () =>
    piece.some((a, i) => piece.slice(i + 1).some((b) => Math.hypot((atoms[a] as Atom).x - (atoms[b] as Atom).x, (atoms[a] as Atom).y - (atoms[b] as Atom).y) < 0.45)) ||
    piece.some((a) => (links[a] as Link[]).some(({ to }) => Math.abs(Math.hypot((atoms[a] as Atom).x - (atoms[to] as Atom).x, (atoms[a] as Atom).y - (atoms[to] as Atom).y) - 1) > 0.35));
  if (piece.length < 4 || !close()) return;
  const steps = new Map<number, Map<number, number>>();
  for (const a of piece) {
    const d = new Map([[a, 0]]);
    for (const [m, v] of d) for (const { to } of links[m] as Link[]) if (!d.has(to)) d.set(to, v + 1);
    steps.set(a, d);
  }
  // Bent chains: two bonds apart is 1.73, not 2.
  const ideal = (d: number) => (d <= 1 ? d : d === 2 ? 1.73 : 1.73 + (d - 2) * 0.9);
  piece.forEach((a, i) => {
    (atoms[a] as Atom).x += 0.03 * Math.cos(i * 2.4);
    (atoms[a] as Atom).y += 0.03 * Math.sin(i * 2.4);
  });
  for (let pass = 0; pass < 300; pass += 1) {
    for (const a of piece) {
      let [sx, sy, sw] = [0, 0, 0];
      const p = atoms[a] as Atom;
      for (const b of piece) {
        if (a === b) continue;
        const q = atoms[b] as Atom;
        const d = ideal(steps.get(a)?.get(b) ?? 1);
        const w = 1 / d ** 3;
        const far = Math.hypot(p.x - q.x, p.y - q.y) || 1e-3;
        sx += w * (q.x + (d * (p.x - q.x)) / far);
        sy += w * (q.y + (d * (p.y - q.y)) / far);
        sw += w;
      }
      p.x = sx / sw;
      p.y = sy / sw;
    }
  }
}

/** The named parts of a molecule, each with the atoms it covers. */
function functionalGroups(atoms: readonly Atom[], bonds: readonly Bond[], rings: readonly number[][]): Group[] {
  const links = linksOf(atoms.length, bonds);
  const found = new Map<string, number[][]>();
  const add = (name: string, list: number[]) => found.set(name, [...(found.get(name) ?? []), list]);
  const el = (n: number) => (atoms[n] as Atom).el;
  const near = (n: number, want: (l: Link) => boolean) => (links[n] as Link[]).filter(want).map((l) => l.to);
  const taken = new Set<number>();
  for (const [c, atom] of atoms.entries()) {
    if (atom.el === 'C') {
      const O = near(c, (l) => l.bond.order === 2 && el(l.to) === 'O')[0];
      if (O !== undefined) {
        const others = near(c, (l) => l.to !== O);
        const OR = others.find((n) => el(n) === 'O');
        const N = others.find((n) => el(n) === 'N');
        const X = others.find((n) => ['F', 'Cl', 'Br', 'I'].includes(el(n)));
        if (OR !== undefined) {
          const acid = (links[OR] as Link[]).length === 1;
          const anhydride = !acid && near(OR, (l) => l.to !== c && el(l.to) === 'C').some((n) => near(n, (m) => m.bond.order === 2 && el(m.to) === 'O').length > 0);
          add(acid ? ((atoms[OR] as Atom).charge < 0 ? 'Carboxylate' : 'Carboxylic acid') : anhydride ? 'Acid anhydride' : 'Ester', [c, O, OR]);
          taken.add(OR);
        } else if (N !== undefined) {
          add('Amide', [c, O, N]);
          taken.add(N);
        } else if (X !== undefined) {
          add('Acyl halide', [c, O, X]);
          taken.add(X);
        } else if (atom.aromatic) {
          // A ring carbonyl counts with its ring.
        } else add(atom.h > 0 ? 'Aldehyde' : others.every((n) => el(n) === 'C') && others.length === 2 ? 'Ketone' : 'Carbonyl', [c, O]);
        taken.add(O);
      }
    }
    if (atom.el === 'N') {
      const os = near(c, (l) => el(l.to) === 'O' && (links[l.to] as Link[]).length === 1);
      if (os.length === 2) {
        add('Nitro', [c, ...os]);
        [c, ...os].forEach((n) => taken.add(n));
      }
      const triple = near(c, (l) => l.bond.order === 3 && el(l.to) === 'C')[0];
      if (triple !== undefined) {
        add('Nitrile', [c, triple]);
        taken.add(c);
      }
    }
    if (atom.el === 'P' && near(c, (l) => el(l.to) === 'O').length >= 3) {
      const os = near(c, (l) => el(l.to) === 'O');
      add('Phosphate', [c, ...os]);
      os.forEach((n) => taken.add(n));
    }
    if (atom.el === 'S' && near(c, (l) => l.bond.order === 2 && el(l.to) === 'O').length === 2) {
      const os = near(c, (l) => el(l.to) === 'O');
      add(os.length >= 4 ? 'Sulfate' : near(c, (l) => el(l.to) === 'N').length ? 'Sulfonamide' : os.length === 3 ? 'Sulfonic acid' : 'Sulfone', [c, ...os]);
      os.forEach((n) => taken.add(n));
      near(c, (l) => el(l.to) === 'N').forEach((n) => taken.add(n));
    }
  }
  for (const [n, atom] of atoms.entries()) {
    const mine = links[n] as Link[];
    const carbons = mine.filter((l) => el(l.to) === 'C').map((l) => l.to);
    if (atom.el === 'O' && !taken.has(n) && !atom.aromatic) {
      if (atom.h === 1 && carbons.length === 1) add((atoms[carbons[0] as number] as Atom).aromatic ? 'Phenol' : 'Alcohol', [n, carbons[0] as number]);
      else if (carbons.length === 2) add('Ether', [n, ...carbons]);
    }
    if (atom.el === 'N' && !taken.has(n) && !atom.aromatic && carbons.length && mine.every((l) => l.bond.order === 1)) add('Amine', [n]);
    if (atom.el === 'N' && !taken.has(n) && !atom.aromatic && mine.some((l) => l.bond.order === 2 && el(l.to) === 'C')) add('Imine', [n, ...mine.filter((l) => l.bond.order === 2).map((l) => l.to)]);
    if (atom.el === 'S' && carbons.length && mine.length === carbons.length && !atom.aromatic) add(atom.h ? 'Thiol' : carbons.length === 2 ? 'Thioether' : 'Thiocarbonyl', [n]);
    if (['F', 'Cl', 'Br', 'I'].includes(atom.el) && carbons.length === 1 && !taken.has(n)) add(`${{ F: 'Fluoride', Cl: 'Chloride', Br: 'Bromide', I: 'Iodide' }[atom.el] ?? ''}`, [n]);
  }
  for (const b of bonds) {
    if (el(b.a) !== 'C' || el(b.b) !== 'C' || b.aromatic) continue;
    if (b.order === 2) add('Alkene', [b.a, b.b]);
    if (b.order === 3) add('Alkyne', [b.a, b.b]);
  }
  for (const ring of rings) if (ring.every((n) => (atoms[n] as Atom).aromatic)) add('Aromatic ring', ring);
  return [...found].map(([name, sets]) => ({ name: sets.length > 1 ? `${name} ×${sets.length}` : name, atoms: [...new Set(sets.flat())] }));
}
