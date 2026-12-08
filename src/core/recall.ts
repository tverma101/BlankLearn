/**
 * Free recall ("brain dump"): the learner writes everything they remember,
 * then sees which of the set's terms their text mentions. Deterministic and
 * local: the text is never sent anywhere (SEC-1, Recall row).
 */
import type { StudyCard } from './facts.js';
import { editDistance, normalizeAnswer } from './normalize.js';

export type RecallResult = {
  /** Card ids whose term the text mentions, in card order. */
  recalled: string[];
  /** Card ids whose term it does not, in card order. */
  missed: string[];
};

/** Markdown emphasis, code ticks and math delimiters around a term are not part of it. */
const plain = (s: string) => s.replace(/\*\*|__|`|\\_|\$/g, '').replace(/[*_]/g, ' ');

/** Words of a normalized string, split on anything that is not a letter or digit. */
const words = (s: string): string[] => normalizeAnswer(plain(s)).split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** Singular-ish stem, so "enzymes" recalls "enzyme" and "mitochondria" stays itself. */
function stem(w: string): string {
  if (w.length > 4 && w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  if (w.length > 4 && /(?:ch|sh|x|ss|z)es$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

/** One word of the term against one written word: same stem, or one typo in a long word. */
function wordMatches(want: string, have: string): boolean {
  if (want === have) return true;
  const a = stem(want);
  const b = stem(have);
  if (a === b) return true;
  return a.length >= 8 && editDistance(a, b) <= 1;
}

/** The term's spellings: "A / B", "A or B" and a trailing "(abbr)" each count on their own. */
function variants(term: string): string[][] {
  const base = plain(term);
  const out = new Set<string>([base]);
  const paren = /^(.*?)\s*\(([^)]+)\)\s*$/.exec(base);
  if (paren) {
    out.add(paren[1] as string);
    out.add(paren[2] as string);
  }
  for (const v of [...out]) for (const part of v.split(/\s+\/\s+|\s+or\s+|;\s*/i)) out.add(part);
  return [...out].map(words).filter((w) => w.length > 0);
}

/** True when the words appear as a run anywhere in the text. */
function containsRun(text: readonly string[], run: readonly string[]): boolean {
  outer: for (let i = 0; i + run.length <= text.length; i += 1) {
    for (let j = 0; j < run.length; j += 1) if (!wordMatches(run[j] as string, text[i + j] as string)) continue outer;
    return true;
  }
  return false;
}

/** Which cards' terms the learner's free-recall text mentions. */
export function checkRecall(cards: readonly StudyCard[], text: string): RecallResult {
  const written = words(text);
  const recalled: string[] = [];
  const missed: string[] = [];
  for (const card of cards) {
    const hit = written.length > 0 && variants(card.term).some((run) => containsRun(written, run));
    (hit ? recalled : missed).push(card.id);
  }
  return { recalled, missed };
}

/** A part of the notes to recall on its own: a heading and what follows it. */
export type RecallSection = {
  /** The heading's text as written (inline Markdown and math). */
  title: string;
  /** 1-based lines in the notes, inclusive; cards whose line falls here belong to it. */
  startLine: number;
  endLine: number;
  /** The section's own Markdown, heading included, for a quick re-read. */
  markdown: string;
};

const FENCE = /^\s{0,3}(`{3,}|~{3,})/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/;

/**
 * The notes split at their headings, for recalling one part at a time. Uses
 * the highest heading level that appears at least twice, so a single "# Title"
 * over "## Parts" splits at the parts. Text before the first split heading is
 * its own section, titled by any heading above it. Fewer than two sections
 * means the notes are recalled whole.
 */
export function recallSections(markdown: string): RecallSection[] {
  const lines = markdown.split(/\r?\n/);
  const headings: Array<{ line: number; level: number; title: string }> = [];
  let fence: string | null = null;
  let i = 0;
  // Front matter at the very top is not notes.
  if (/^(---|\+\+\+)\s*$/.test(lines[0] ?? '')) {
    const close = lines.findIndex((l, n) => n > 0 && l.trim() === lines[0]?.trim());
    if (close > 0) i = close + 1;
  }
  const bodyStart = i + 1;
  for (; i < lines.length; i += 1) {
    const line = lines[i] as string;
    const f = FENCE.exec(line);
    if (f) {
      const mark = (f[1] as string)[0] as string;
      if (fence === null) fence = mark;
      else if (fence === mark) fence = null;
      continue;
    }
    if (fence !== null) continue;
    const h = HEADING.exec(line);
    if (h) headings.push({ line: i + 1, level: (h[1] as string).length, title: (h[2] as string).replace(/\s+/g, ' ').trim() });
  }
  let level = 0;
  for (let l = 1; l <= 6 && !level; l += 1) if (headings.filter((h) => h.level === l).length >= 2) level = l;
  if (!level) return [];
  const splits = headings.filter((h) => h.level === level);
  const out: RecallSection[] = [];
  const slice = (start: number, end: number) => lines.slice(start - 1, end).join('\n').trim();
  const first = splits[0] as { line: number };
  const lead = slice(bodyStart, first.line - 1);
  // Lead text counts as a section only when it says something beyond a title.
  const leadBody = lead.split('\n').filter((l) => l.trim() && !HEADING.test(l)).join('').trim();
  if (leadBody) {
    const above = headings.find((h) => h.line < first.line);
    out.push({ title: above?.title || 'Introduction', startLine: bodyStart, endLine: first.line - 1, markdown: lead });
  }
  splits.forEach((h, n) => {
    const end = n + 1 < splits.length ? (splits[n + 1] as { line: number }).line - 1 : lines.length;
    out.push({ title: h.title || `Part ${n + 1}`, startLine: h.line, endLine: end, markdown: slice(h.line, end) });
  });
  return out.length >= 2 ? out : [];
}

/** The cards from one section of the notes; cards the learner added (line 0) are only in the whole notes. */
export function cardsInSection<T extends { line: number }>(cards: readonly T[], section: RecallSection | null): T[] {
  return section ? cards.filter((c) => c.line >= section.startLine && c.line <= section.endLine) : [...cards];
}
