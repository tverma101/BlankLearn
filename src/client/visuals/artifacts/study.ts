/** Study artifacts: worked steps, a quick check, ordering, sorting, comparing, close reading and timelines. Pure. */

import { bad, block, good, isRaw, list, object, raws, str, strs } from './read';
import type { Checked } from '../specs';

/** Rich text limit: a sentence or two of Markdown and math. */
const PROSE = 800;

// --- steps ---------------------------------------------------------------------------

export type Step = { say: string; math: string; why: string; ask: string };
export type StepsSpec = { problem: string; steps: Step[]; answer: string };

/** LaTeX without the delimiters a model may have added. */
export const bareTex = (s: string): string =>
  s
    .trim()
    .replace(/^\$\$?([\s\S]*?)\$?\$$/, '$1')
    .replace(/^\\\[([\s\S]*)\\\]$/, '$1')
    .replace(/^\\\(([\s\S]*)\\\)$/, '$1')
    .trim();

export function parseSteps(source: string): Checked<StepsSpec> {
  const raw = object(source);
  if (!raw.ok) return raw;
  const steps = list(raw.value.steps, 20).flatMap((s): Step[] => {
    if (typeof s === 'string') return str(s, PROSE) ? [{ say: str(s, PROSE), math: '', why: '', ask: '' }] : [];
    if (!isRaw(s)) return [];
    const say = str(s.do ?? s.say ?? s.step ?? s.title ?? s.text, PROSE);
    const math = bareTex(block(s.math ?? s.tex ?? s.latex, PROSE));
    return say || math ? [{ say, math, why: str(s.why ?? s.because ?? s.reason ?? s.note, PROSE), ask: str(s.ask ?? s.predict ?? s.question, PROSE) }] : [];
  });
  if (!steps.length) return bad('Give it at least one step');
  return good({ problem: block(raw.value.problem ?? raw.value.question, PROSE), steps, answer: block(raw.value.answer ?? raw.value.result, PROSE) });
}

// --- check ---------------------------------------------------------------------------

export type CheckChoice = { text: string; right: boolean; why: string };
export type CheckSpec = { question: string; choices: CheckChoice[]; hint: string; why: string };

export function parseCheck(source: string): Checked<CheckSpec> {
  const raw = object(source);
  if (!raw.ok) return raw;
  const v = raw.value;
  const question = block(v.question ?? v.prompt ?? v.ask, 2_000);
  if (!question) return bad('It needs a question');
  const choices = list(v.choices ?? v.options, 6).flatMap((c): CheckChoice[] => {
    const text = block(isRaw(c) ? c.text ?? c.choice ?? c.label : c, 400) || str(c, 400);
    return text ? [{ text, right: isRaw(c) && (c.right === true || c.correct === true), why: isRaw(c) ? str(c.why ?? c.feedback ?? c.explanation, PROSE) : '' }] : [];
  });
  if (choices.length < 2) return bad('It needs at least two choices');
  const answer = v.answer ?? v.correct;
  if (!choices.some((c) => c.right) && answer !== undefined) {
    const text = str(answer, 400);
    const byText = choices.findIndex((c) => c.text === text);
    const at = byText >= 0 ? byText : typeof answer === 'number' ? answer : /^[a-f]$/i.test(text) ? text.toUpperCase().charCodeAt(0) - 65 : -1;
    const hit = choices[at];
    if (hit) hit.right = true;
  }
  if (choices.filter((c) => c.right).length !== 1) return bad('Mark exactly one choice as right');
  return good({ question, choices, hint: str(v.hint, PROSE), why: str(v.why ?? v.explanation, PROSE) });
}

// --- order and sort --------------------------------------------------------------------

export type OrderSpec = { items: string[]; why: string };

export function parseOrder(source: string): Checked<OrderSpec> {
  const raw = object(source);
  if (!raw.ok) return raw;
  const items = [...new Set(strs(raw.value.items ?? raw.value.steps ?? raw.value.order, 10))];
  return items.length >= 2 ? good({ items, why: str(raw.value.why ?? raw.value.explanation, PROSE) }) : bad('List at least two different items, in the right order');
}

export type SortSpec = { groups: string[]; items: Array<{ text: string; group: number }>; why: string };

export function parseSort(source: string): Checked<SortSpec> {
  const raw = object(source);
  if (!raw.ok) return raw;
  const given = raw.value.groups ?? raw.value.categories;
  const pairs: Array<[string, unknown]> = isRaw(given)
    ? Object.entries(given)
    : raws(given).map((g) => [str(g.name ?? g.label ?? g.title), g.items]);
  const groups: string[] = [];
  const items: SortSpec['items'] = [];
  for (const [name, members] of pairs.slice(0, 4)) {
    const label = str(name, 60);
    const texts = strs(members, 12);
    if (!label || !texts.length) continue;
    groups.push(label);
    for (const text of texts) if (!items.some((i) => i.text === text)) items.push({ text, group: groups.length - 1 });
  }
  return groups.length >= 2 ? good({ groups, items, why: str(raw.value.why, PROSE) }) : bad('Give it two to four groups with something in each');
}

// --- compare ---------------------------------------------------------------------------

export type CompareSpec = { items: string[]; rows: Array<{ label: string; cells: string[]; same: boolean }> };

export function parseCompare(source: string): Checked<CompareSpec> {
  const raw = object(source);
  if (!raw.ok) return raw;
  const items = strs(raw.value.items ?? raw.value.columns, 4, 80);
  if (items.length < 2) return bad('Name at least two things to compare');
  const given = raw.value.rows ?? raw.value.features;
  const lines: unknown[][] = isRaw(given)
    ? Object.entries(given).map(([label, cells]) => [label, ...list(cells)])
    : list(given, 14).map((r) => (Array.isArray(r) ? r : isRaw(r) ? [r.label ?? r.feature ?? r.name, ...list(r.values ?? r.cells)] : []));
  const rows = lines
    .map((line) => line.map((c) => str(c, 300)))
    .filter((line) => line[0] && line.length > 1)
    .map(([label = '', ...cells]) => {
      const full = items.map((_, i) => cells[i] ?? '');
      return { label, cells: full, same: full.every((c) => c.toLowerCase() === full[0]?.toLowerCase()) };
    });
  return rows.length ? good({ items, rows }) : bad('Give it at least one row: a label, then a cell for each thing');
}

// --- annotate --------------------------------------------------------------------------

export type Note = { label: string; note: string; tone: number };
export type AnnotateSpec = { parts: Array<{ text: string; note: number | null }>; notes: Note[]; labels: string[]; mono: boolean };

export function parseAnnotate(source: string): Checked<AnnotateSpec> {
  const raw = object(source);
  if (!raw.ok) return raw;
  const text = block(raw.value.text ?? raw.value.passage, 3_000);
  if (!text) return bad('It needs some text to read');
  const labels: string[] = [];
  const found: Array<{ at: number; end: number; label: string; note: string; tone: number }> = [];
  for (const n of raws(raw.value.notes ?? raw.value.marks ?? raw.value.annotations, 24)) {
    const find = typeof (n.find ?? n.text) === 'string' ? String(n.find ?? n.text).trim() : '';
    const note = str(n.note ?? n.means, PROSE);
    if (!find || !note) continue;
    // The first place it appears that no earlier note already covers.
    for (let at = text.indexOf(find); at >= 0; at = text.indexOf(find, at + 1)) {
      const end = at + find.length;
      if (found.some((f) => at < f.end && end > f.at)) continue;
      const label = str(n.label ?? n.type, 40);
      if (label && !labels.includes(label)) labels.push(label);
      found.push({ at, end, label, note, tone: label ? labels.indexOf(label) : 0 });
      break;
    }
  }
  if (!found.length) return bad('None of the notes match words in the text');
  found.sort((a, b) => a.at - b.at);
  const parts: AnnotateSpec['parts'] = [];
  let at = 0;
  found.forEach((f, i) => {
    if (f.at > at) parts.push({ text: text.slice(at, f.at), note: null });
    parts.push({ text: text.slice(f.at, f.end), note: i });
    at = f.end;
  });
  if (at < text.length) parts.push({ text: text.slice(at), note: null });
  return good({ parts, notes: found.map(({ label, note, tone }) => ({ label, note, tone })), labels, mono: raw.value.mono === true || raw.value.code === true });
}

// --- timeline --------------------------------------------------------------------------

export type TimelineEvent = { at: number; to: number | null; when: string; label: string; detail: string };
export type TimelineSpec = { events: TimelineEvent[]; from: number; until: number };

const MONTH = /^(-?\d{1,6})-(\d{1,2})(?:-(\d{1,2}))?$/;

/** A year (with the part of it, for dates): 1914, "1914-06-28", "500 BCE", "c. 1200", "66 million years ago". */
export function yearOf(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  const text = v.trim();
  const date = MONTH.exec(text);
  if (date) return Number(date[1]) + (Math.min(12, Math.max(1, Number(date[2]))) - 1) / 12 + (Number(date[3] ?? 1) - 1) / 365;
  const ago = /^([\d.,]+)\s*(billion|million|thousand|bn|m|k)?\s*(?:years?|yrs?)?\s*ago$/i.exec(text) ?? /^([\d.,]+)\s*(bya|mya|kya)$/i.exec(text);
  if (ago) {
    const scale = { b: 1e9, m: 1e6, t: 1e3, k: 1e3 }[(ago[2] ?? '').toLowerCase()[0] ?? ''] ?? 1;
    return -Number((ago[1] as string).replace(/,/g, '')) * scale;
  }
  const year = /-?\d[\d,]*(?:\.\d+)?/.exec(text);
  if (!year) return null;
  const n = Number(year[0].replace(/,/g, ''));
  return /\b(?:bce?|b\.c\.)/i.test(text) ? -Math.abs(n) : n;
}

export function yearLabel(n: number): string {
  const abs = Math.abs(Math.trunc(n));
  if (n < -999_999) return `${Number((-n / (n <= -1e9 ? 1e9 : 1e6)).toPrecision(3))} ${n <= -1e9 ? 'billion' : 'million'} years ago`;
  const text = abs >= 10_000 ? abs.toLocaleString('en-US') : String(abs);
  return n < 0 ? `${text} BCE` : text;
}

export function parseTimeline(source: string): Checked<TimelineSpec> {
  const raw = object(source);
  if (!raw.ok) return raw;
  const events = raws(raw.value.events ?? raw.value.items, 24)
    .flatMap((e): TimelineEvent[] => {
      const given = e.at ?? e.from ?? e.date ?? e.year ?? e.start;
      const at = yearOf(given);
      const label = str(e.label ?? e.title ?? e.name ?? e.event, 120);
      if (at === null || !label) return [];
      const end = yearOf(e.to ?? e.end);
      const to = end !== null && end > at ? end : null;
      const start = typeof given === 'string' ? str(given, 40) : yearLabel(at);
      const when = to === null ? start : `${start}–${typeof (e.to ?? e.end) === 'string' ? str(e.to ?? e.end, 40) : yearLabel(to)}`;
      return [{ at, to, when, label, detail: str(e.detail ?? e.note ?? e.text ?? e.why, PROSE) }];
    })
    .sort((a, b) => a.at - b.at || (b.to ?? b.at) - (a.to ?? a.at));
  if (events.length < 2) return bad('A timeline needs at least two dated events');
  return good({ events, from: (events[0] as TimelineEvent).at, until: Math.max(...events.map((e) => e.to ?? e.at)) });
}

/** "35 years", "8 months": the wait between two dates. */
export function gapLabel(years: number): string {
  const say = (n: number, unit: string) => `${n.toLocaleString('en-US')} ${unit}${n === 1 ? '' : 's'}`;
  if (years >= 1e9) return `${Number((years / 1e9).toPrecision(2))} billion years`;
  if (years >= 1e6) return `${Number((years / 1e6).toPrecision(2))} million years`;
  if (years >= 1) return say(Math.round(years), 'year');
  if (years >= 1 / 12) return say(Math.max(1, Math.round(years * 12)), 'month');
  return years <= 0 ? '' : say(Math.max(1, Math.round(years * 365)), 'day');
}

// --- scores ----------------------------------------------------------------------------

/** How many positions hold the item that belongs there. */
export const inPlace = (given: readonly number[]): number => given.filter((item, i) => item === i).length;

