/**
 * Shows a card without the sentence that was glued to its definition.
 *
 * `sentencesOf` starts a new sentence only at an upper-case letter, so
 * "Osmosis is the movement of water. 2 ATP molecules are used." makes one card
 * holding both. Splitting there would give the card a new id and drop the
 * learner's history, so the card stays as it is and only its shown text ends
 * earlier. The full text stays in `fullDefinition` for every check that compares
 * cards. When in doubt, nothing is cut.
 */

import { cardStatesItsAnswer, type CardEdits, type StudyCard } from './card-model.js';
import { asksQuestion, plain } from './card-text.js';
import { sentencesOf } from './card-units.js';
import { normalizeAnswer } from './normalize.js';

/** Lower-case abbreviations of five letters or more, and words no sentence ends with. A shorter word is never taken for an end. */
const ABBREVIATIONS = new Set(
  (
    'abbrev accel amend annot apprx approx approxim aprox archit arith assoc avail bioch chapt chaps circa circum coeff compar concl concn ' +
    'const contd contr coord corinth coroll defns deriv descr devel distr elect equiv estab estim exper expts exper extra figur horiz hypoth illus ' +
    'illust incls infin instr intro invol isoln lects lemma maint manuf mater maths matth measr metab micro minim molec norma numer observ ' +
    'orthog oppos param paras parag paren physiol prelim probl propn props prosp pseud psych publs quant reactn recip refls respir sched ' +
    'secnd sects solns speci specif stand stats struct subcut subsec subst suppl symp synon techn technol temps theor theorm thurs trans ' +
    'transl trigon ventr verss vocab weigh ' +
    'about above after around below beneath beyond exactly nearly roughly through under until'
  ).split(' '),
);

/** Longer than any sentence worth shortening; keeps the checks below cheap. */
const MAX_SENTENCE = 1_000;

/**
 * A definition that stands by itself: "the movement of water" names one thing.
 * "A group of musicians" does not; the "4 players …" after it tells which.
 */
const WHOLE_DEFINITION_RE =
  /^(?:(?:is|are|was|were)\s+)?the\s+(?=.*\s(?:of|in|for|that|which|with|by|from|between|into|across|through|where|when)\s)\S+(?:\s+\S+){2,}$/u;

/**
 * Words that point at what comes next ("as follows", "two stages"), so the next
 * sentence is part of the definition, and any digit, which may count or number it.
 */
const POINTS_ON_RE =
  /\d|[:;=]|\b(?:th(?:is|ese|ose)|following|follows?|below|above|here|next|such|like|same|other|another|things?|different|various|several|many|multiple|some|certain|both|each|numbers?|sets?|list(?:ed|s)?|steps?|stages?|parts?|phases?|rules?|laws?|kinds?|types?|forms?|sorts?|class|groups?|units?|measures?|examples?|names?|words?|terms?|isotopes?|ways?|reasons?|conditions?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|dozen|pair|couple)\b/iu;

/**
 * A whole sentence about something else that starts with a number: "2 ATP
 * molecules are …", "1929 was …". "12 are in it" or "5 mg is the dose" gives the
 * term's own value, so it stays.
 */
const NUMBER_SENTENCE_RE =
  /^(?!.*\b(?:its?|this|these|those|such)\b)(?:(?:1\d{3}|20\d{2})\s+(?:is|was)|\d+(?:[.,]\d+)*(?:\s+(?!(?:that|which|who|whose|whom|where|when|while|if|as|than|or|and|but|to|in|of|on|at|by|for|from|with)\b)[\p{L}][\p{L}'’-]*){1,3}\s+(?:are|were|have|had|can|could|may|might|will|would|must|should|do|did))\s+\S/iu;

/** Marks still open once every closed pair is taken out. */
function hasOpenMark(text: string): boolean {
  let rest = text;
  for (let pass = 0; pass < 3; pass += 1) {
    rest = rest
      .replace(/(`+)[^`]+\1/g, ' x ')
      .replace(/\$[^$]+\$/g, ' x ')
      .replace(/(\*\*|__|\*|_)(?=\S)[^*_]+(?<=\S)\1/g, ' x ')
      .replace(/\([^()[\]{}]*\)|\[[^()[\]{}]*\]|\{[^()[\]{}]*\}/g, ' x ')
      .replace(/“[^“”]*”|"[^"]*"/g, ' x ');
  }
  return /[*_`$~()[\]{}"“”„«»‹›<>\\&|]|(?:^|\s)['‘‚]/u.test(rest);
}

/** Where the card's own sentence ends inside `context`, or -1 to leave the card alone. */
function ownSentenceEnd(context: string, from: number): number {
  // More than one number after a stop is a list ("1. … 2. …"), and stays whole.
  const starts = [...context.matchAll(/[.!?)]\s+(?=\d)/g)];
  const match = /\s(\S+)\s+(\p{Ll}{5,})\.\s+(?=\d)/u.exec(context);
  if (starts.length !== 1 || !match) return -1;
  const stop = match.index + match[0].trimEnd().length - 1;
  const tail = context.slice(match.index + match[0].length);
  if (ABBREVIATIONS.has(match[2] as string) || !NUMBER_SENTENCE_RE.test(tail)) return -1;
  // "the plague in which approx" or "after about" is not the end of a sentence.
  if (/^(?:that|which|who|whose|whom|where|when|while|if|as|than|because)$/i.test(match[1] as string)) return -1;
  const own = context.slice(from, stop);
  return !WHOLE_DEFINITION_RE.test(own) || POINTS_ON_RE.test(own) || hasOpenMark(context.slice(0, stop)) ? -1 : stop;
}

/** The shown text of one card without its glued sentence, or null. */
function shortText(card: StudyCard): Pick<StudyCard, 'definition' | 'context'> | null {
  if (card.kind !== 'definition' || card.quiz || asksQuestion(card)) return null;
  const { context, definition } = card;
  if (context.length > MAX_SENTENCE || !/\p{Ll}{5}\.\s+\d/u.test(definition) || !/[.!?]$/.test(context.trim())) return null;
  const from = context.indexOf(definition);
  // `Term: …`, `Term — …` and table rows are the author's own cards and keep their words.
  if (from <= 0 || /[:=|—–\t]|\s-\s/.test(context.slice(0, from)) || sentencesOf(context).length !== 1) return null;
  const end = ownSentenceEnd(context, from);
  if (end < 0 || end >= from + definition.length) return null;
  return { definition: context.slice(from, end).trim(), context: context.slice(0, end + 1).trim() };
}

const FUNCTION_WORDS = new Set('a an the of in on at by for from to with and or is are was were be been as into its that which who where when'.split(' '));

/** The words that carry a definition, cut to five letters so "nucleus" and "nuclei" agree. */
const contentWords = (text: string): Set<string> =>
  new Set((plain(text).toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((word) => !FUNCTION_WORDS.has(word)).map((word) => word.slice(0, 5)));

/**
 * Whether another definition says much the same: two of the words, and at least
 * half. Mitosis and Meiosis are both "the division of a cell nucleus …", and only
 * the glued sentence tells them apart.
 */
function looksLike(short: ReadonlySet<string>, other: ReadonlySet<string>): boolean {
  let shared = 0;
  for (const word of short) if (other.has(word)) shared += 1;
  return shared >= Math.max(2, short.size / 2);
}

/**
 * The set's cards, each shown without a glued sentence where that is safe. Runs
 * last, on the cards the learner's edits already produced, so it never decides
 * which cards a set has. A card the learner edited keeps their words.
 */
export function shortenGluedCards(cards: readonly StudyCard[], edits?: CardEdits): StudyCard[] {
  const key = (text: string) => normalizeAnswer(plain(text));
  let whole: Array<ReadonlySet<string>> | null = null;
  return cards.map((card) => {
    const short = edits?.changed && Object.hasOwn(edits.changed, card.id) ? null : shortText(card);
    if (!short) return card;
    whole ??= cards.map((other) => contentWords(other.definition));
    const next = { ...card, ...short, fullDefinition: card.definition };
    const shortKey = key(short.definition);
    const words = contentWords(short.definition);
    if (!shortKey || words.size < 2 || whole.some((other, i) => cards[i] !== card && looksLike(words, other))) return card;
    return shortKey === key(card.term) || cardStatesItsAnswer(next) ? card : next;
  });
}
