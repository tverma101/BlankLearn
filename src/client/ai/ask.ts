/**
 * Questions study screens hand to Ask AI ("Explain this card", "Why was I
 * wrong?"). Each comes with a context: what will be sent alongside it, shown
 * as a removable chip in the composer. Nothing is sent until the learner sends.
 */

import { CLOZE_GAP, type StudyCard } from '../../core/facts';

export type AskContext = {
  /** The chip's words: what will be sent, e.g. "Card: Mitochondria". */
  label: string;
  /** The text added to the message when it is sent. */
  text: string;
};

/** How a study screen opens Ask AI: an editable question plus its context. */
export type OnAsk = (question: string, context?: AskContext) => void;

export const EXPLAIN_CARD = 'Explain this card simply and give me a quick way to remember it.';
export const WHY_WRONG = 'Why was my answer wrong? Explain briefly, then give me a quick way to remember the right answer.';
export const EXPLAIN_MISSES = 'I missed these cards in review. Explain what links them and how to remember each one.';
export const RECALL_FEEDBACK =
  'I wrote down everything I remember from my notes, without looking. Compare it with my notes: what did I get wrong, what important ideas did I leave out, and what should I review first?';

const MAX_LABEL = 40;
const short = (s: string) => {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > MAX_LABEL ? `${one.slice(0, MAX_LABEL - 1)}…` : one;
};
const plain = (s: string) => s.split(CLOZE_GAP).join('___');

/** A flashcard: both sides. */
export function cardContext(card: StudyCard): AskContext {
  const text =
    card.kind === 'cloze'
      ? `Sentence from my notes: ${plain(card.definition)}\nMissing word: ${card.term}`
      : `Term: ${card.term}\nDefinition: ${plain(card.definition)}`;
  return { label: `Card: ${short(card.term)}`, text };
}

/** A missed question: what was asked, what the learner answered, and the feedback on screen. */
export function missContext(miss: { prompt: string; response: string; expected: string; context?: string }): AskContext {
  const lines = [
    `Question: ${plain(miss.prompt)}`,
    `My answer: ${miss.response.trim() || '(left blank)'}`,
    `Correct answer: ${miss.expected}`
  ];
  if (miss.context) lines.push(`From my notes: ${plain(miss.context)}`);
  return { label: `Your answer to: ${short(plain(miss.prompt))}`, text: lines.join('\n') };
}

/** The cards missed in a review session. */
export function missesContext(cards: readonly { term: string; definition: string }[]): AskContext {
  return {
    label: `${cards.length} missed ${cards.length === 1 ? 'card' : 'cards'}`,
    text: cards.map((c) => `- ${c.term}: ${plain(c.definition)}`).join('\n')
  };
}

/** A free-recall write-up, sent as written. */
export function recallContext(text: string): AskContext {
  const words = text.split(/\s+/).filter(Boolean).length;
  return { label: `What I recalled (${words} ${words === 1 ? 'word' : 'words'})`, text: `What I recalled:\n${text.trim()}` };
}

/** The message as sent: the learner's words, then the context they kept. */
export function withContext(text: string, context: AskContext | null): string {
  const words = text.trim();
  if (!context) return words;
  return words ? `${words}\n\n${context.text}` : context.text;
}
