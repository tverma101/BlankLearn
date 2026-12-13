/**
 * Tutor mode (#295): the AI asks instead of telling. The instruction rides
 * along with one chat while it is on; the starter draws on the learner's
 * missed cards, whose counts come from saved progress in this browser
 * (progress.ts summarise, via the study tools or the note page button).
 * Nothing is sent until the learner sends, and tutor mode records nothing.
 */

import type { AskContext } from './ask';

/** Added to the system prompt while tutor mode is on in a chat. */
export const TUTOR_PROMPT = [
  'Tutor mode is on: help the learner reach the answer themselves instead of giving it.',
  'Ask one focused question at a time and wait for their answer before continuing. Give a hint, a smaller step, or a related example when they are stuck; do not answer your own question.',
  'When the learner asks to be told outright, give one short hint or the next small step, then a question again.',
  'Draw on the missed cards in the context when there are any: ask about those first, in plain words, without reading the definition back as the answer.',
  'When tools are available and no missed cards are attached, call get_weak_spots first and tutor from what it returns.',
  'Keep each message short. Say plainly when an answer is right or wrong, and why in one line.'
].join('\n');

/** The question tutor mode puts in the box, ready to edit and send. */
export function tutorStarter(hasMaterial: boolean): string {
  return hasMaterial
    ? 'Tutor me on this. Ask me one question at a time, starting with what I keep getting wrong, and do not just tell me the answers.'
    : 'Tutor me. Ask me one question at a time about what I keep getting wrong, and do not just tell me the answers.';
}

export type MissedCardLine = { term: string; definition: string; misses: number };

const MAX_TUTOR_CARDS = 8;

const plain = (s: string) => s.replace(/\s+/g, ' ').trim();

/**
 * The missed-cards context chip for a tutor starter, from progress counts.
 * Terms and definitions are the learner's own card text, shown in the chip
 * before anything is sent.
 */
export function missedCardsContext(misses: readonly MissedCardLine[]): AskContext | null {
  const shown = misses.filter((m) => m.term.trim()).slice(0, MAX_TUTOR_CARDS);
  if (!shown.length) return null;
  return {
    label: `${shown.length} missed ${shown.length === 1 ? 'card' : 'cards'} to tutor from`,
    text: [
      'Cards I keep getting wrong (tutor me on these first; do not read them back as answers):',
      ...shown.map((m) => `- ${plain(m.term)} (${m.misses} ${m.misses === 1 ? 'miss' : 'misses'}): ${plain(m.definition)}`)
    ].join('\n')
  };
}
