/**
 * Edits to one line of a note as the learner sees it: words with styles, no
 * marks. Each returns the line's new Markdown. The marks are rewritten only
 * around the words touched, and only when the plain edit would leave a stray
 * one, so everything else in the note stays exactly as it was typed.
 */
import { inlineSpans, type Span } from './noteSpans';

export const BOLD = 1;
export const ITALIC = 2;
export const STRIKE = 4;
const BIT: Partial<Record<Span['kind'], number>> = { bold: BOLD, italic: ITALIC, strike: STRIKE };
const BITS = [BOLD, ITALIC, STRIKE];

/** One thing on the line the caret moves over: a letter, or a whole link, picture or piece of code. */
type Unit = { raw: string; from: number; to: number; style: number; span?: Span };
export type Edited = { text: string; from: number; to: number };

const blank = (unit: Unit): boolean => /^\s+$/.test(unit.raw);

function unitsOf(line: string, from = 0, to = line.length): Unit[] {
  const spans = inlineSpans(line, from, to);
  const units: Unit[] = [];
  const ends = new Map<number, Span>();
  const count = [0, 0, 0];
  let next = 0;
  for (let i = from; i < to; ) {
    const closing = ends.get(i);
    if (closing) {
      count[BITS.indexOf(BIT[closing.kind]!)] -= 1;
      i = closing.to;
      continue;
    }
    while (next < spans.length && spans[next].from < i) next += 1;
    const span = spans[next]?.from === i ? spans[next] : undefined;
    if (span && BIT[span.kind]) {
      count[BITS.indexOf(BIT[span.kind]!)] += 1;
      ends.set(span.close, span);
      i = span.open;
      continue;
    }
    const end = span && span.kind !== 'math' ? span.to : i + (line.codePointAt(i)! > 0xffff ? 2 : 1);
    if (span?.kind === 'math') {
      // Maths shows its source, so its letters are letters; nothing inside it is a mark.
      const style = BITS.reduce((all, bit, k) => all | (count[k] ? bit : 0), 0);
      for (let j = i; j < span.to; j += 1) units.push({ raw: line[j], from: j, to: j + 1, style });
      i = span.to;
      continue;
    }
    units.push({ raw: line.slice(i, end), from: i, to: end, style: BITS.reduce((all, bit, k) => all | (count[k] ? bit : 0), 0), span });
    i = end;
  }
  return units;
}

/** Marks cannot stand next to a space inside them, so a style never starts or ends on one. */
function settled(units: readonly Unit[]): Unit[] {
  const out = units.map((unit) => ({ ...unit }));
  for (const bit of BITS) {
    for (let i = 0; i < out.length; ) {
      if (!(out[i].style & bit)) {
        i += 1;
        continue;
      }
      let end = i;
      while (end < out.length && out[end].style & bit) end += 1;
      let a = i;
      let b = end;
      while (a < b && blank(out[a])) out[a++].style &= ~bit;
      while (b > a && blank(out[b - 1])) out[--b].style &= ~bit;
      i = end;
    }
  }
  return out;
}

/** The same words in the same styles. The style of a space shows nothing. */
const same = (a: readonly Unit[], b: readonly Unit[]): boolean =>
  a.length === b.length && a.every((unit, i) => unit.raw === b[i].raw && (unit.style === b[i].style || blank(unit)));

/** The words written out with their marks, and where each one starts and ends. */
function written(units: readonly Unit[], marks: Record<number, string>): { text: string; starts: number[]; ends: number[] } {
  let text = '';
  const starts: number[] = [];
  const ends: number[] = [];
  const open: number[] = [];
  const reach = (from: number, bit: number) => {
    let end = from;
    while (end < units.length && units[end].style & bit) end += 1;
    return end;
  };
  units.forEach((unit, i) => {
    const keep = open.findIndex((bit) => !(unit.style & bit));
    if (keep !== -1) while (open.length > keep) text += marks[open.pop()!];
    // The style that goes on longest is the outer one. None can start on a space.
    for (const bit of BITS.filter((b) => unit.style & b && !open.includes(b) && !blank(unit)).sort((a, b) => reach(i, b) - reach(i, a))) {
      open.push(bit);
      text += marks[bit];
    }
    starts.push(text.length);
    text += unit.raw;
    ends.push(text.length);
  });
  while (open.length) text += marks[open.pop()!];
  return { text, starts, ends };
}

/** The part of the line an edit stays within: a link's words when it is inside one, else from `lead` on. */
function scopeOf(line: string, from: number, to: number, lead: number): { from: number; to: number } {
  const link = inlineSpans(line, lead).find((s) => s.kind === 'link' && s.open <= from && to <= s.close);
  return link ? { from: link.open, to: link.close } : { from: lead, to: line.length };
}

/**
 * The line with `wanted` in place of the words in `scope`, or null when no
 * way of writing the marks gives exactly that. Words outside the change keep
 * the marks they have.
 */
function rewrite(
  line: string,
  scope: { from: number; to: number },
  before: readonly Unit[],
  wanted: readonly Unit[]
): { text: string; starts: number[]; ends: number[] } | null {
  const target = settled(wanted);
  let head = 0;
  while (head < before.length && head < target.length && before[head].raw === target[head].raw && before[head].style === target[head].style) head += 1;
  let tail = 0;
  while (tail < before.length - head && tail < target.length - head && before[before.length - 1 - tail].raw === target[target.length - 1 - tail].raw && before[before.length - 1 - tail].style === target[target.length - 1 - tail].style) tail += 1;
  // Only cut between words that share no style, so no pair of marks is split.
  const free = (units: readonly Unit[], cut: number) => cut <= 0 || cut >= units.length || !(units[cut - 1].style & units[cut].style);
  while (head > 0 && !(free(before, head) && free(target, head) && !before[head - 1].style)) head -= 1;
  while (tail > 0 && !(free(before, before.length - tail) && free(target, target.length - tail) && !before[before.length - tail].style)) tail -= 1;
  const from = head ? before[head - 1].to : scope.from;
  const to = tail ? before[before.length - tail].from : scope.to;
  const old = line.slice(from, to);
  const italics = /(^|[^_])_(?!_)/.test(old) && !old.includes('*') ? ['_', '*'] : ['*', '_'];
  const bolds = old.includes('__') && !old.includes('**') ? ['__', '**'] : ['**', '__'];
  for (const bold of bolds) {
    for (const italic of italics) {
      const middle = written(target.slice(head, target.length - tail), { [BOLD]: bold, [ITALIC]: italic, [STRIKE]: '~~' });
      const text = line.slice(0, from) + middle.text + line.slice(to);
      const now = unitsOf(text, scope.from, scope.to + text.length - line.length);
      if (!same(now, target)) continue;
      const shift = text.length - line.length;
      return {
        text,
        starts: [...before.slice(0, head).map((u) => u.from), ...middle.starts.map((n) => n + from), ...before.slice(before.length - tail).map((u) => u.from + shift)],
        ends: [...before.slice(0, head).map((u) => u.to), ...middle.ends.map((n) => n + from), ...before.slice(before.length - tail).map((u) => u.to + shift)]
      };
    }
  }
  return null;
}

/** What is left of a unit when part of it is deleted, or null when nothing is. */
function trimmed(line: string, unit: Unit, from: number, to: number): Unit | null {
  if (unit.to <= from || unit.from >= to) return unit;
  const { span } = unit;
  if (!span || span.kind === 'image' || span.kind === 'escape') return null;
  const a = Math.max(from, span.open);
  const b = Math.min(to, span.close);
  if (a >= b) return unit;
  if (a === span.open && b === span.close) return null;
  const inner = span.kind === 'link' ? deleteRange(line.slice(span.open, span.close), a - span.open, b - span.open).text : line.slice(span.open, a) + line.slice(b, span.close);
  if (!inner.trim()) return null;
  return { ...unit, raw: line.slice(span.from, span.open) + inner + line.slice(span.close, span.to) };
}

/** Take out what is seen between two places. `lead` is where the line's words start. */
export function deleteRange(line: string, from: number, to: number, lead = 0): Edited {
  const plain = { text: line.slice(0, from) + line.slice(to), from, to: from };
  if (from < lead) {
    const rest = to > lead ? deleteRange(line, lead, to, lead).text.slice(lead) : line.slice(to);
    return { ...plain, text: line.slice(0, from) + rest };
  }
  const scope = scopeOf(line, from, to, lead);
  if (scope.from !== lead && from === scope.from && to === scope.to) return deleteLink(line, from, to, lead);
  const before = unitsOf(line, scope.from, scope.to);
  const kept = before.map((unit) => trimmed(line, unit, from, to));
  const wanted = kept.filter((unit): unit is Unit => unit !== null);
  const target = settled(wanted);
  if (same(unitsOf(plain.text, scope.from, scope.to - (to - from)), target)) return plain;
  const done = rewrite(line, scope, before, wanted);
  if (!done) return plain;
  // The caret goes after the last thing left before the gap, or before the first one after it.
  const gap = kept.findIndex((unit, i) => unit !== before[i]);
  const partly = gap !== -1 && kept[gap] && before[gap].from < from ? 1 : 0;
  const index = kept.slice(0, Math.max(gap, 0)).filter(Boolean).length + partly;
  let at = index ? done.ends[index - 1] : done.starts[0] ?? scope.from;
  if (partly) {
    const { span } = before[gap];
    at = done.starts[index - 1] + Math.min(from, span!.close) - before[gap].from;
  }
  return { text: done.text, from: at, to: at };
}

/** A link with none of its words left goes altogether. */
function deleteLink(line: string, from: number, to: number, lead: number): Edited {
  const link = inlineSpans(line, lead).find((s) => s.kind === 'link' && s.open === from && s.close === to)!;
  return deleteRange(line, link.from, link.to, lead);
}

/** What is seen between two places, with the marks it needs to stand alone. */
export function sliceRange(line: string, from: number, to: number, lead = 0): string {
  if (from < lead) return deleteRange(line, to, line.length, lead).text.slice(from);
  const head = deleteRange(line, to, line.length, lead).text;
  return deleteRange(head, lead, Math.min(from, head.length), lead).text.slice(lead);
}

/** What is seen between two places, without any marks. */
export function wordsOf(line: string, from: number, to: number, lead = 0): string {
  const scope = scopeOf(line, from, to, lead);
  return unitsOf(line, scope.from, scope.to)
    .filter((u) => u.to > from && u.from < to)
    .map((u) => (u.span && u.span.kind !== 'image' ? line.slice(u.span.open, u.span.close) : u.raw))
    .join('');
}

/** The styles typing would take on at a place. */
export function styleAt(line: string, at: number, lead = 0): number {
  return inlineSpans(line, lead).reduce((all, s) => (s.open <= at && at <= s.close ? all | (BIT[s.kind] ?? 0) : all), 0);
}

/** The styles every letter between two places has. */
export function styleOf(line: string, from: number, to: number, lead = 0): number | null {
  const scope = scopeOf(line, from, to, lead);
  const units = unitsOf(line, scope.from, scope.to).filter((u) => u.to > from && u.from < to && !blank(u));
  return units.length ? units.reduce((all, u) => all & u.style, BOLD | ITALIC | STRIKE) : null;
}

/** Turn styles on or off for the words between two places. Null when it cannot be written in Markdown. */
export function setStyle(line: string, from: number, to: number, bit: number, on: boolean, lead = 0): Edited | null {
  const scope = scopeOf(line, from, to, lead);
  const before = unitsOf(line, scope.from, scope.to);
  const picked = before.map((u) => u.to > from && u.from < to && !(u.span && (from >= u.span.close || to <= u.span.open)));
  const first = picked.indexOf(true);
  const last = picked.lastIndexOf(true);
  if (first === -1) return null;
  const done = rewrite(line, scope, before, before.map((u, i) => (picked[i] ? { ...u, style: on ? u.style | bit : u.style & ~bit } : u)));
  return done && { text: done.text, from: done.starts[first], to: done.ends[last] };
}

/**
 * Type `insert` over the words between two places, in the styles given.
 * Null when the marks need no help, so the plain edit is right as it is.
 * `held` says the styles ended before a space just typed: the next letter
 * takes them up again.
 */
export function typeOver(line: string, from: number, to: number, insert: string, style: number, lead = 0): (Edited & { held: boolean }) | null {
  const spans = inlineSpans(line, lead);
  if (spans.some((s) => (s.kind === 'code' || s.kind === 'math') && s.from < from && to < s.to)) return null;
  const cleared = from === to ? { text: line, from, to: from } : deleteRange(line, from, to, lead);
  const at = cleared.from;
  const scope = scopeOf(cleared.text, at, at, lead);
  const before = unitsOf(cleared.text, scope.from, scope.to);
  const index = before.filter((u) => u.from < at).length;
  const wanted = before.map((u) => ({ ...u }));
  // A space typed after bold words became plain; between two bold words it is bold again.
  if (style && insert.trim()) {
    let gap = index;
    while (gap > 0 && blank(wanted[gap - 1])) gap -= 1;
    if (gap > 0 && gap < index) for (let i = gap; i < index; i += 1) wanted[i].style |= style & wanted[gap - 1].style;
  }
  const typed = Array.from(insert, (raw): Unit => ({ raw, from: at, to: at, style }));
  wanted.splice(index, 0, ...typed);
  const target = settled(wanted);
  const held = style !== 0 && target[index + typed.length - 1].style !== style;
  const plain = cleared.text.slice(0, at) + insert + cleared.text.slice(at);
  if (same(unitsOf(plain, scope.from, scope.to + insert.length), target)) return from === to && !held ? null : { text: plain, from: at + insert.length, to: at + insert.length, held };
  const done = rewrite(cleared.text, scope, before, wanted);
  if (!done) return null;
  const end = done.ends[index + typed.length - 1];
  return { text: done.text, from: end, to: end, held };
}

/** The marks no one sees on a line, as ranges in order. */
export function hiddenRanges(spans: readonly Span[]): { from: number; to: number; ends: Span | null }[] {
  return spans
    .flatMap((s) => (s.kind === 'math' || s.kind === 'image' ? [] : [{ from: s.from, to: s.open, ends: null }, { from: s.close, to: s.to, ends: s }]))
    .filter((r) => r.to > r.from)
    .sort((a, b) => a.from - b.from);
}

/**
 * Where a caret put at `at` belongs. Several places look the same around a
 * hidden mark: typing carries on bold and italic words, but not a link or code.
 */
export function restingPlace(line: string, at: number, lead = 0): number {
  if (at <= lead) at = lead;
  const spans = inlineSpans(line, lead);
  const image = spans.find((s) => s.kind === 'image' && s.from < at && at < s.to);
  if (image) return image.to;
  const hidden = hiddenRanges(spans);
  let lo = at;
  let hi = at;
  for (const r of [...hidden].reverse()) if (r.from < lo && r.to >= lo) lo = r.from;
  for (const r of hidden) if (r.to > hi && r.from <= hi) hi = r.to;
  if (lo === hi) return at;
  if (lo === lead) return hi;
  for (const r of hidden) if (r.from === lo && r.ends && (r.ends.kind === 'code' || r.ends.kind === 'link')) lo = r.to;
  return lo;
}

/** The next place the caret stops going one way, by whole letters as seen. -1 at the line's end. */
export function step(line: string, at: number, forward: boolean, next: (text: string, at: number) => number, lead = 0): number {
  const spans = inlineSpans(line, lead);
  const jumps = [...hiddenRanges(spans), ...spans.filter((s) => s.kind === 'image')];
  let p = at;
  for (let moved = true; moved; ) {
    moved = false;
    for (const r of hiddenRanges(spans)) {
      if (forward ? r.from <= p && p < r.to : r.from < p && p <= r.to) {
        p = forward ? r.to : r.from;
        moved = true;
      }
    }
  }
  if (forward ? p >= line.length : p <= lead) return -1;
  const image = jumps.find((r) => 'kind' in r && (forward ? r.from === p : r.to === p));
  return image ? (forward ? image.to : image.from) : next(line, p);
}
