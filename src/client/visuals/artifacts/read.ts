/** Small readers shared by the artifact parsers: bounded, tolerant, pure. */

import { parseLoose } from '../json';
import { numberOf } from '../plotExpr';
import type { Checked } from '../specs';

export type Raw = Record<string, unknown>;

export const bad = (error: string): { ok: false; error: string } => ({ ok: false, error });
export const good = <T>(value: T): { ok: true; value: T } => ({ ok: true, value });

export const isRaw = (v: unknown): v is Raw => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** One line of text, or '' when there is none. Numbers count as text. */
export const str = (v: unknown, max = 200): string =>
  typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : typeof v === 'number' && Number.isFinite(v) ? String(v) : '';

/** Text that keeps its line breaks (code, poems). */
export const block = (v: unknown, max = 4_000): string =>
  typeof v === 'string' ? v.replace(/\r\n?/g, '\n').slice(0, max).replace(/^\n+|\s+$/g, '') : '';

/** A finite number within bounds, or the fallback. Constant expressions ("pi/2") count. */
export function num(v: unknown, fallback: number, lo = -1e12, hi = 1e12): number {
  const n = numberOf(v);
  return n === null ? fallback : Math.min(hi, Math.max(lo, n));
}

export const list = (v: unknown, max = 40): unknown[] => (Array.isArray(v) ? v.slice(0, max) : v === undefined || v === null ? [] : [v]);

export const raws = (v: unknown, max = 40): Raw[] => list(v, max).filter(isRaw);

export const strs = (v: unknown, max = 40, chars = 200): string[] =>
  list(v, max)
    .map((x) => str(x, chars))
    .filter(Boolean);

/** A block's JSON object, or why it can't be read. */
export function object(source: string): Checked<Raw> {
  const value = parseLoose(source.trim());
  if (value === undefined) return bad('This isn’t valid JSON');
  return isRaw(value) ? good(value) : bad('Write it as one JSON object');
}

/** A small seeded shuffle and stream of numbers in [0, 1): the same seed always gives the same order. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashOf(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Positions 0…n−1 shuffled by seed, never left in their original order when n > 1. */
export function shuffled(n: number, seed: number): number[] {
  const rand = seeded(seed);
  const order = [...Array(n).keys()];
  for (let i = n - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [order[i], order[j]] = [order[j] as number, order[i] as number];
  }
  if (n > 1 && order.every((v, i) => v === i)) order.push(order.shift() as number);
  return order;
}

/** A number for people: 3–4 significant figures, ×10ⁿ when it's far from 1. */
export function fmt(n: number, digits = 4): string {
  if (!Number.isFinite(n)) return Number.isNaN(n) ? '–' : n > 0 ? '∞' : '−∞';
  const abs = Math.abs(n);
  if (abs < 1e-12) return '0';
  if (abs >= 1e6 || abs < 1e-3) {
    const [mantissa, exponent] = n.toExponential(2).split('e') as [string, string];
    return `${Number(mantissa)} × 10${[...String(Number(exponent))].map((c) => '⁰¹²³⁴⁵⁶⁷⁸⁹'[Number(c)] ?? '⁻').join('')}`.replace('-', '−');
  }
  const rounded = Number(n.toPrecision(Math.max(digits, Math.ceil(Math.log10(abs)))));
  return rounded.toLocaleString('en-US', { maximumFractionDigits: 6 }).replace('-', '−');
}
