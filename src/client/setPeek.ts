import { useEffect, useState } from 'react';
import { ApiError, fetchCards } from './api';
import { contentHashFor, type RecentQuiz } from './recent';
import { loadProgress, type SetProgress } from './studyStore';

/** What Home shows of a set without opening it. */
export type SetPeek = { total: number; known: number; /** A term to print on its card; null when none is plain and short. */ term: string | null };

type PeekCard = { id: string; term: string };
/** Cards already read this visit, so coming back to Home shows them at once. `total` counts past the reply's card cap. */
const seen = new Map<string, { cards: readonly PeekCard[]; total: number }>();
const keep = (key: string, cards: readonly PeekCard[], total: number) => {
  if (seen.size >= MAX_SEEN) seen.delete(seen.keys().next().value!);
  seen.set(key, { cards: cards.map(({ id, term }) => ({ id, term })), total });
};
const MAX_SEEN = 40;

/** A term as plain words, or null when it holds math, code or a picture, or is too long for a small card. */
export function plainWords(term: string): string | null {
  const text = term.replace(/\*\*|__/g, '').trim();
  return text && text.length <= 48 && !/[$`\n]|!\[|\\[a-z]/i.test(text) ? text : null;
}

export function peekOf(cards: readonly PeekCard[], progress: Pick<SetProgress, 'known' | 'mastery'>, total = cards.length): SetPeek {
  const known = new Set(progress.known);
  const isKnown = (card: PeekCard) => known.has(card.id) || progress.mastery[card.id] === 3;
  const first = (list: readonly PeekCard[]) => {
    for (const card of list) {
      const term = plainWords(card.term);
      if (term) return term;
    }
    return null;
  };
  const left = cards.filter((card) => !isKnown(card));
  return { total, known: cards.length - left.length, term: first(left) ?? first(cards) };
}

/** Hashing a set's full source on every Home keystroke is wasted: sets and edits objects are immutable per revision. */
const sourceHashCache = new WeakMap<RecentQuiz, { source: string; hash: string }>();
const editsHashCache = new WeakMap<SetProgress['edits'], string>();

function peekKeyFor(set: RecentQuiz, progress: SetProgress): string {
  let source = sourceHashCache.get(set);
  if (!source || source.source !== set.sourceMarkdown) {
    source = { source: set.sourceMarkdown, hash: contentHashFor(set.sourceMarkdown) };
    sourceHashCache.set(set, source);
  }
  const edits = progress.edits;
  let editsHash = editsHashCache.get(edits);
  if (editsHash === undefined) {
    editsHash = contentHashFor(JSON.stringify(edits));
    editsHashCache.set(edits, editsHash);
  }
  return `${set.id}/${source.hash}/${editsHash}`;
}

/** Card counts for the few sets on screen, by set id; a set is missing until its cards are read. */
export function useSetPeeks(sets: readonly RecentQuiz[]): ReadonlyMap<string, SetPeek> {
  const [, redraw] = useState(0);
  const wanted = sets.map((set) => {
    const progress = loadProgress(set.id);
    const edits = progress.edits;
    return { set, progress, edits, key: peekKeyFor(set, progress) };
  });
  useEffect(() => {
    const stop = new AbortController();
    for (const { set, edits, key } of wanted) {
      if (seen.has(key)) continue;
      fetchCards({ sourceMarkdown: set.sourceMarkdown, edits }, stop.signal)
        .then(({ cards, totalCards }) => {
          keep(key, cards, totalCards ?? cards.length);
          if (!stop.signal.aborted) redraw((n) => n + 1);
        })
        // Home reads fine without the counts; the set itself says what went wrong when opened.
        .catch((error) => {
          if (error instanceof ApiError && error.status === 422) keep(key, [], 0);
        });
    }
    return () => stop.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted.map((item) => item.key).join()]);
  return new Map(wanted.flatMap(({ set, progress, key }) => (seen.has(key) ? [[set.id, peekOf(seen.get(key)!.cards, progress, seen.get(key)!.total)] as const] : [])));
}
