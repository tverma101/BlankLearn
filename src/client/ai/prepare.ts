/**
 * Validate AI-written notes through the same deterministic server paths the
 * study modes use. Nothing here exposes an answer key: /api/cards, /api/generate,
 * /api/test and /api/learn/round are the public routes the app already calls.
 */

import { ApiError, fetchCards, fetchLearnRound, fetchTest, generateCloze } from '../api';
import { plainTerm, type CardPair } from '../cardIO';

export const STUDY_MODES = ['blanks', 'flashcards', 'learn', 'test', 'match', 'recall', 'review'] as const;
export type StudyMode = (typeof STUDY_MODES)[number];

export const STUDY_MODE_LABELS: Record<StudyMode, string> = {
  blanks: 'Fill-in blanks',
  flashcards: 'Flashcards',
  learn: 'Learn',
  test: 'Practice test',
  match: 'Match',
  recall: 'Free recall',
  review: 'Spaced review'
};

export type ModeReport = { mode: StudyMode; ok: boolean; detail: string };
export type PrepareReport = {
  ok: boolean;
  notes: string;
  cards: CardPair[];
  /** The error the model should repair, when the material failed. */
  error?: string;
  modes: ModeReport[];
};

const apiMessage = (err: unknown): string => (err instanceof ApiError ? err.message : err instanceof Error ? err.message : 'The study service failed.');
const isAbort = (err: unknown) => err instanceof DOMException && err.name === 'AbortError';

/** Exact repair instruction for one bounded model retry. */
export function repairPrompt(error: string): string {
  return `Those study notes failed validation: ${error}\n\nFix that and reply with the full corrected notes only, in the same Markdown format. Do not add commentary.`;
}

/**
 * Check notes before the learner saves them. A zero-card, zero-blank,
 * duplicate-heavy or unusable mode result is a failure with an actionable
 * message; every selected mode is checked against the production route.
 */
export async function prepareStudyMaterial(
  notes: string,
  modes: readonly StudyMode[] = STUDY_MODES,
  signal?: AbortSignal
): Promise<PrepareReport> {
  const text = notes.trim();
  const selected = [...new Set(modes)];
  const reports = new Map<StudyMode, ModeReport>();
  let cardPairs: CardPair[] = [];
  const set = (mode: StudyMode, ok: boolean, detail: string) => reports.set(mode, { mode, ok, detail });
  const finish = (error?: string): PrepareReport => {
    const list = selected.map((mode) => reports.get(mode) ?? { mode, ok: false, detail: error ?? 'Not checked.' });
    const failed = list.filter((m) => !m.ok);
    return {
      ok: failed.length === 0,
      notes: text,
      cards: cardPairs,
      ...(failed.length ? { error: failed.map((m) => m.detail).join(' ') } : {}),
      modes: list
    };
  };
  if (!text) return finish('The AI returned no notes. Ask it to write study notes again.');

  let cards: Awaited<ReturnType<typeof fetchCards>>['cards'];
  try {
    ({ cards } = await fetchCards({ sourceMarkdown: text }, signal));
  } catch (err) {
    if (isAbort(err)) throw err;
    return finish(`The notes could not be turned into cards: ${apiMessage(err)}`);
  }
  if (!Array.isArray(cards)) return finish('The study service sent cards this app could not read.');
  cardPairs = cards.map((card) => ({ term: card.term, definition: card.definition }));
  if (!cards.length) {
    return finish('No cards were extracted from the notes. Put key terms and definitions in **bold** or a short "term: definition" sentence.');
  }

  const terms = new Map<string, number>();
  for (const card of cards) terms.set(plainTerm(card.term), (terms.get(plainTerm(card.term)) ?? 0) + 1);
  const repeated = [...terms.entries()].find(([, n]) => n > 1);
  if (repeated) {
    return finish(`The notes repeat the term “${repeated[0]}” on ${repeated[1]} cards, which makes study modes ambiguous. Keep each term once.`);
  }
  const definitions = new Set(cards.map((card) => plainTerm(card.definition)));
  if (cards.length >= 4 && definitions.size < cards.length / 2) {
    return finish('Too many cards share the same definition, so test and learn answers would be ambiguous. Give each card a distinct definition.');
  }

  const note = (mode: StudyMode, detail: string) => set(mode, true, detail);
  if (selected.includes('flashcards')) note('flashcards', `${cards.length} cards`);
  if (selected.includes('recall')) note('recall', `${cards.length} cards to write from memory`);
  if (selected.includes('review')) note('review', `${cards.length} cards for spaced review`);
  if (selected.includes('match')) {
    if (cards.length < 3) set('match', false, 'Match needs at least three cards; the notes produced only ' + cards.length + '.');
    else note('match', `${cards.length} cards`);
  }

  if (selected.includes('blanks')) {
    try {
      const generated = await generateCloze({ sourceMarkdown: text, difficulty: 50 }, signal);
      if (!generated.blanks.length) {
        set('blanks', false, 'No fill-in blanks were generated from the notes. Make key facts full sentences with terms that can be hidden.');
      } else note('blanks', `${generated.blanks.length} blanks`);
    } catch (err) {
      if (isAbort(err)) throw err;
      set('blanks', false, `Fill-in blanks failed: ${apiMessage(err)}`);
    }
  }

  if (selected.includes('test')) {
    try {
      const paper = await fetchTest(
        {
          sourceMarkdown: text,
          config: { count: Math.min(10, Math.max(1, cards.length)), types: ['written', 'choice'], answerWith: 'term' },
          seed: 'prepare-study-material'
        },
        signal
      );
      if (!paper.questions.length) set('test', false, 'No practice-test questions could be built from the notes.');
      else note('test', `${paper.questions.length} questions`);
    } catch (err) {
      if (isAbort(err)) throw err;
      set('test', false, `Practice test failed: ${apiMessage(err)}`);
    }
  }

  if (selected.includes('learn')) {
    try {
      const round = await fetchLearnRound({ sourceMarkdown: text, mastery: {}, seed: 'prepare-study-material' }, signal);
      if (!round.questions.length) set('learn', false, 'No learn questions could be built from the notes.');
      else note('learn', `${round.questions.length} questions`);
    } catch (err) {
      if (isAbort(err)) throw err;
      set('learn', false, `Learn round failed: ${apiMessage(err)}`);
    }
  }

  const list = selected.map((mode) => reports.get(mode) ?? { mode, ok: false, detail: 'Not checked.' });
  const failed = list.filter((m) => !m.ok);
  return {
    ok: failed.length === 0,
    notes: text,
    cards: cardPairs,
    ...(failed.length ? { error: failed.map((m) => m.detail).join(' ') } : {}),
    modes: list
  };
}
