/**
 * Free recall ("brain dump"): the learner writes everything they remember,
 * then sees which of the set's terms their text mentions. Deterministic and
 * local: the text is never sent anywhere (SEC-1, Recall row).
 */
import { definitionAnswer, recallsDefinition, stripEmphasis, termAlternativeParts } from './card-text.js';
import type { StudyCard } from './facts.js';
import { isSingleEditOrSwap, normalizeAnswer } from './normalize.js';

export type RecallResult = {
  /** Card ids whose term the text mentions, in card order. */
  recalled: string[];
  /** Card ids whose term it does not, in card order. */
  missed: string[];
};

/** Markdown emphasis, code ticks and math delimiters around a term are not part of it. */
const plain = (s: string) => s.replace(/\*\*|__|`|\\_|\$/g, '').replace(/[*_]/g, ' ');

/**
 * Words of a normalized string, split on anything that is not a letter or
 * digit. A possessive clings to its word ("cell's" is "cell", not "cell s"),
 * so writing "cells" or "cell" recalls it either way.
 */
const words = (s: string): string[] =>
  normalizeAnswer(
    plain(s)
      .replace(/['’]s(?=[\s.,;:!?)]|$)/gi, '')
      .replace(/(?<=\p{L})['’](?=(?:t|d|m|re|ve|ll)(?!\p{L}))|(?<=(?<!\p{L})o)['’](?=\p{L})/giu, '')
  )
    // Recall is remembered from memory, often on a keyboard with no accent
    // keys: "cafe" recalls "café".
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .normalize('NFC')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/** Singular-ish stem, so "enzymes" recalls "enzyme" and "mitochondria" stays itself. */
function stem(w: string): string {
  if (w.length > 4 && w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  if (w.length > 4 && /(?:ch|sh|x|ss|z)es$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

/**
 * Every singular a word could stem to. One stem cannot do both jobs:
 * "gasses" stems to "gass" but means "gas", while "classes" stems to
 * "class"; "analyses" means "analysis", not the "ies" stem. A shared
 * variant is enough to count the word as mentioned.
 */
function stems(w: string): Set<string> {
  const out = new Set([w, stem(w)]);
  if (w.length > 4 && w.endsWith('sses')) out.add(w.slice(0, -3));
  if (w.length > 4 && w.endsWith('ses')) out.add(w.slice(0, -2));
  if (w.length > 4 && w.endsWith('yses')) out.add(`${w.slice(0, -4)}ysis`);
  return out;
}

/** One word of the term against one written word: a shared stem, or one typo in a long word. */
function wordMatches(want: string, have: string): boolean {
  if (want === have) return true;
  const wantStems = stems(want);
  for (const s of stems(have)) if (wantStems.has(s)) return true;
  const a = stem(want);
  const b = stem(have);
  return a.length >= 8 && isSingleEditOrSwap(a, b);
}

/** The term's spellings: "A / B", "A or B" and a trailing "(abbr)" each count on their own. */
function variants(term: string): string[] {
  const base = plain(term);
  const out = new Set<string>([base]);
  const paren = /^(.*?)\s*\(([^)]+)\)\s*$/.exec(base);
  if (paren) {
    out.add(paren[1] as string);
    out.add(paren[2] as string);
  }
  // Classify the original term before dropping math/code delimiters: $x / y$
  // is one expression, not two aliases. Parenthetical aliases use the same rule.
  for (const v of [stripEmphasis(term), ...[...out].filter((v) => v !== base)]) {
    for (const part of termAlternativeParts(v)) out.add(plain(part));
  }
  return [...out].filter(Boolean);
}

/** True when the words appear as a run anywhere in the text. */
function containsRun(text: readonly string[], run: readonly string[]): boolean {
  outer: for (let i = 0; i + run.length <= text.length; i += 1) {
    for (let j = 0; j < run.length; j += 1) if (!wordMatches(run[j] as string, text[i + j] as string)) continue outer;
    return true;
  }
  return false;
}

// A slash expression needs its actual separator, not merely neighboring words
// or numbers. "1 2" and "11/2" are not mentions of "1/2".
function containsQuotient(text: string, term: string): boolean {
  for (let at = text.indexOf(term); at >= 0; at = text.indexOf(term, at + 1)) {
    const before = text.slice(0, at).match(/(?:[\p{L}\p{N}_/+-]|\p{N}[.,])$/u);
    // A decimal point/comma touching a digit extends the expression; a
    // sentence-ending stop after the term still counts as a mention.
    const after = text.slice(at + term.length).match(/^(?:[\p{L}\p{N}_/]|[.,+-]\p{N})/u);
    if (!before && !after) return true;
  }
  return false;
}

/** Which cards the learner's free-recall text mentions, matching the side each card asks for: a question's answer, an image-occlusion card's label, otherwise its term. */
export function checkRecall(cards: readonly StudyCard[], text: string): RecallResult {
  const written = words(text);
  const writtenNotation = normalizeAnswer(plain(text), { stripTrailingPunctuation: false });
  const recalled: string[] = [];
  const missed: string[] = [];
  for (const card of cards) {
    const askedFor = recallsDefinition(card) ? definitionAnswer(card) : card.term;
    const hit = written.length > 0 && variants(askedFor).some((variant) => {
      const notation = normalizeAnswer(variant, { stripTrailingPunctuation: false });
      if (notation.includes('/')) return containsQuotient(writtenNotation, notation);
      const run = words(variant);
      return run.length > 0 && containsRun(written, run);
    });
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
      // A shorter fence line inside a longer fence is code, not the close:
      // only a run at least as long as the opener (and of its mark) closes it.
      const run = f[1] as string;
      if (fence === null) fence = run;
      else if (run[0] === fence[0] && run.length >= fence.length) fence = null;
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

// --- typing it out ------------------------------------------------------------------

const TYPOGRAPHY: ReadonlyArray<[RegExp, string]> = [
  [/[‘’‛′]/g, "'"],
  [/[“”‟″]/g, '"'],
  [/[‐-―−]/g, '-'],
  [/…/g, '...'],
  [/[  -   　]/g, ' ']
];

/** TeX commands typed as the symbol they print; a symbol no keyboard has takes any key (typedMatches). */
const TEX_SYMBOLS: Readonly<Record<string, string>> = {
  to: '→', rightarrow: '→', leftarrow: '←', leftrightarrow: '↔', rightleftharpoons: '⇌', Rightarrow: '⇒',
  times: '×', cdot: '·', div: '÷', pm: '±', leq: '≤', le: '≤', geq: '≥', ge: '≥', neq: '≠', approx: '≈', infty: '∞', circ: '°', degree: '°',
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', Delta: 'Δ', theta: 'θ', lambda: 'λ', mu: 'μ', pi: 'π', sigma: 'σ', Sigma: 'Σ', omega: 'ω', Omega: 'Ω',
  ldots: '...', dots: '...', cdots: '...', left: '', right: '', quad: ' ', qquad: ' '
};

/** Math as it reads: \text{ATP} is ATP, NAD^+ is NAD+, \frac{a}{b} is a/b, \to is →. */
function mathPlain(tex: string): string {
  let s = tex.replace(/\\(?:text|textbf|textit|mathrm|mathbf|mathit|mathsf|operatorname)\{([^{}]*)\}/g, '$1');
  for (let k = 0; k < 3; k += 1) s = s.replace(/\\[dt]?frac\{([^{}]*)\}\{([^{}]*)\}/g, '$1/$2');
  return s
    .replace(/\\sqrt\{([^{}]*)\}/g, '√$1')
    .replace(/\\[,;:! ]/g, ' ')
    // TeX eats the space after a command; keep it only after an operator (a \\to b).
    .replace(/\\([A-Za-z]+)( ?)/g, (_, name: string, space: string) => {
      const sym = TEX_SYMBOLS[name] ?? name;
      return /^\p{L}$/u.test(sym) ? sym : sym + space;
    })
    // A charge reads as written (NAD+, Fe3+); an exponent keeps its caret (mc^2, x^(n+1)); subscripts sit inline (H2O).
    .replace(/\^\{?(\d*[+-])\}?(?!\w)/g, '$1')
    .replace(/\^\{([^{}]{2,})\}/g, '^($1)')
    .replace(/[_{}]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** One line of Markdown as the words a learner would type: no markers, links as their text. */
function typingLine(line: string): string {
  let s = line
    .replace(/(?<!\\)\$\$?([^$]+?)\$\$?/g, (_, tex: string) => mathPlain(tex))
    .replace(/^\s{0,3}#{1,6}\s+/, '')
    .replace(/\s+#+\s*$/, '')
    .replace(/^\s*>\s?/, '')
    .replace(/^\s*[-*+]\s+(\[[ xX]\]\s+)?/, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/\*\*|__|`|(?<!\\)\$|\\(?=[\\`*_{}[\]()#+\-.!$|])/g, '')
    .replace(/(^|[\s(])[*_](?=\S)|(?<=\S)[*_](?=[\s).,;:!?]|$)/g, '$1');
  for (const [from, to] of TYPOGRAPHY) s = s.replace(from, to);
  return s.replace(/\s+/g, ' ').trim();
}

/**
 * Notes as plain text to type over: one line per paragraph line, heading or
 * list item, Markdown markers removed, curly quotes and dashes made
 * typeable. Front matter, fence lines and table rules are dropped; code
 * inside fences is kept as written.
 */
export function typingText(markdown: string): string {
  const out: string[] = [];
  // Compose decomposed accents (e + combining acute) once, so every line is
  // the single character a keyboard or IME produces for it.
  const lines = markdown.normalize('NFC').replace(/\r\n?/g, '\n').split('\n');
  let i = 0;
  if (lines[0]?.trim() === '---') {
    const end = lines.findIndex((l, j) => j > 0 && /^(---|\.\.\.)\s*$/.test(l));
    if (end > 0) i = end + 1;
  }
  let fence: string | null = null;
  let math = false;
  for (; i < lines.length; i += 1) {
    const line = lines[i]!;
    const open = FENCE.exec(line);
    if (open) {
      const run = open[1]!;
      if (!fence) fence = run;
      else if (run[0] === fence[0] && run.length >= fence.length) fence = null;
      continue;
    }
    if (/^\s*\$\$\s*$/.test(line)) {
      math = !math;
      continue;
    }
    if (math) {
      const tex = mathPlain(line);
      if (tex) out.push(tex);
      continue;
    }
    if (fence) {
      const code = line.replace(/\s+$/, '').replace(/\t/g, '  ');
      if (code.trim()) out.push(code);
      continue;
    }
    if (/^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line) || /^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) continue;
    const text = typingLine(line);
    if (text) out.push(text);
  }
  return out.join('\n');
}

/**
 * Whether a typed character counts for the one in the text. Line ends take
 * Enter or a space; a character no keyboard has (π, →, é) takes any key, so
 * the learner can keep going without hunting for it.
 */
export function typedMatches(want: string, got: string): boolean {
  if (want === '\n') return got === '\n' || got === ' ';
  if (want.charCodeAt(0) > 0x7e) return got !== '\n';
  return got === want;
}
