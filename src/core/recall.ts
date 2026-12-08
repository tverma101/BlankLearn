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
