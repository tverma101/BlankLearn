/**
 * Card extraction from Markdown notes (ENG-8).
 *
 * Deterministic, rule-based, no model. Each card keeps its Markdown so the
 * client can render math and emphasis, and its source line for context.
 *
 * Patterns, in priority order per sentence:
 *   1. definition: a bold term, or a short capitalised subject, followed by
 *      "means / is / are / refers to / is called / is known as" and a rest;
 *   2. list or table definition: "Term: definition", "Term – definition",
 *      or a two-column table row;
 *   3. key term in context: the first usable bold span becomes the answer and
 *      the sentence, with that span hidden, becomes the prompt.
 *
 * The safety boundary is the parsed document from `markdown.ts`. Cards
 * inferred from prose are taken only outside protected spans (code, math,
 * links, raw HTML, entities, front matter) and illustrative spans (worked
 * examples, sample problems, `for example` sentences). A `**term**: ...` card
 * is author-supplied, so it keeps its protected Markdown and example-section
 * placement; fact seeds separately re-check both span sets, so an explicit
 * card can never make the cloze engine blank protected or example content.
 */

import { createAnswerVisibility, promptStatesAnswer } from './leaks.js';
import type { ParsedDocument } from './internal.js';
import { parseMarkdownDocument } from './markdown.js';
import { normalizeAnswer } from './normalize.js';
import { buildRangeIndex } from './ranges.js';
import type { SourceRange } from './types.js';
import { hasUnsafe, plain, wordsIn } from './card-text.js';
import {
  CLOZE_GAP,
  MAX_CARDS,
  cardId,
  cardStatesItsAnswer,
  type CardKind,
  type StudyCard,
} from './card-model.js';
import {
  cleanTerm,
  definitionFrom,
  definitionLines,
  hasProtectedMarkup,
  isExplicitTerm,
  isGoodTerm,
  listDefinition,
  sentenceFact,
  trimDefinition,
  type DefinitionCandidate,
} from './card-definitions.js';
import {
  collectUnits,
  mappedRange,
  sentenceRange,
  sentencesOf,
  shortSentencesOf,
  type SentencePart,
} from './card-units.js';

/** A card plus the exact source range of its answer side. The range is kept
 * internal so cloze selection can reuse the same fact terms without changing
 * the public card shape. */
type ExtractedCard = { card: StudyCard; termRange: SourceRange; shorter?: ShorterText };

/** A card's text without the sentence that was glued to it. */
type ShorterText = { definition: string; context: string };

/** The definition cut at `end`, with or without its closing stop as before; null when nothing is left. */
function shortDefinition(def: DefinitionCandidate, text: string, end: number): string | null {
  const from = def.definitionIndex;
  if (from >= end || from + def.definition.length <= end || !text.startsWith(def.definition, from)) return null;
  const cut = text.slice(from, end).trim();
  const definition = /[.!?]$/.test(def.definition.trim()) ? cut : trimDefinition(cut);
  return wordsIn(definition).length >= 1 ? definition : null;
}

/**
 * Show each card without a glued-on sentence. The card keeps the id of its
 * full text, so its history, stars and edits stay. A shorter text that would
 * repeat another card, or a definition in `taken`, or give the answer away is
 * not used, so no card is lost.
 */
function withShorterText(records: readonly ExtractedCard[], taken: readonly string[]): ExtractedCard[] {
  const used = new Set([...records.map(({ card }) => card.definition), ...taken].map((text) => normalizeAnswer(plain(text))));
  return records.map((record) => {
    if (!record.shorter) return record;
    const card = { ...record.card, ...record.shorter };
    const key = normalizeAnswer(plain(card.definition));
    if (!key || used.has(key) || key === normalizeAnswer(plain(card.term)) || cardStatesItsAnswer(card)) return record;
    used.add(key);
    return { ...record, card };
  });
}

function extractCardRecords(
  sourceMarkdown: string,
  parsedInput?: ParsedDocument,
  taken: readonly string[] = [],
): { records: ExtractedCard[]; totalCards: number } {
  const parsed = parsedInput ?? parseMarkdownDocument(sourceMarkdown);
  const { prose, rows } = collectUnits(parsed);

  const protectedIndex = buildRangeIndex(parsed.protectedSpans.map((span) => span.range));
  const illustrativeIndex = buildRangeIndex(
    parsed.illustrativeSpans.map((span) => span.range),
  );
  // Math may stay visible in a cloze prompt, as it does in the cloze passage.
  // Code, links, HTML, entities and front matter disqualify the whole sentence
  // because they are not prose a card should be built from.
  const nonMathProtectedIndex = buildRangeIndex(
    parsed.protectedSpans
      .filter((span) => span.kind !== 'inline-math' && span.kind !== 'display-math')
      .map((span) => span.range),
  );
  const isProtected = (range: SourceRange): boolean =>
    protectedIndex.overlaps(range.start, range.end);
  const isUnsafeContext = (range: SourceRange): boolean =>
    nonMathProtectedIndex.overlaps(range.start, range.end);
  const isIllustrative = (range: SourceRange): boolean =>
    illustrativeIndex.overlaps(range.start, range.end);
  const entirelyProtected = (range: SourceRange): boolean =>
    protectedIndex.covers(range.start, range.end);

  const records: ExtractedCard[] = [];
  /** Cards past MAX_CARDS are counted, not kept, so callers can say what the notes hold. */
  let totalCards = 0;
  const seenTerms = new Set<string>();
  const seenDefinitions = new Set<string>();
  const promptVisibility = new Map<string, ReturnType<typeof createAnswerVisibility>>();
  const answerVisibleInPrompt = (prompt: string, term: string): boolean => {
    const text = prompt.trim();
    const answer = plain(term).trim();
    if (!text || !answer) return false;
    let visibility = promptVisibility.get(text);
    if (!visibility) {
      visibility = createAnswerVisibility(text);
      promptVisibility.set(text, visibility);
    }
    // The card itself hides the term; any grammatical variant left in the
    // prompt would still answer it. This mirrors the cloze passage rule
    // without treating unrelated occurrences elsewhere in the notes as a
    // leak, because a card review shows only its prompt.
    return promptStatesAnswer(text, answer, visibility);
  };
  const add = (
    kind: CardKind,
    term: string,
    definition: string,
    context: string,
    line: number,
    termRange: SourceRange,
    shorter?: ShorterText,
  ) => {
    const termKey = normalizeAnswer(plain(term));
    const definitionKey = normalizeAnswer(plain(definition));
    if (!termKey || !definitionKey || termKey === definitionKey) return;
    if (answerVisibleInPrompt(definition, term)) return;
    if (seenTerms.has(termKey) || seenDefinitions.has(definitionKey)) return;
    seenTerms.add(termKey);
    seenDefinitions.add(definitionKey);
    totalCards += 1;
    if (records.length >= MAX_CARDS) return;
    records.push({
      card: { id: cardId(kind, term, definition), kind, term: term.trim(), definition: definition.trim(), context, line },
      termRange,
      ...(shorter ? { shorter } : {}),
    });
  };

  // One admission rule for definition cards: an explicit `**term**: ...` card
  // is author-supplied and keeps protected Markdown and example placement;
  // an inferred card must stay outside protected/illustrative spans and must
  // not put protected Markdown in its definition.
  const definitionAllowed = (
    def: DefinitionCandidate,
    contextRange: SourceRange,
    termRange: SourceRange,
    definitionRange: SourceRange,
  ): boolean => {
    // Placeholder-shaped text is literal user text, not engine structure. An
    // inferred card whose grammar depends on it is too corrupt to trust; an
    // explicit card remains the author's deliberate text and is rendered as text.
    if (def.explicit !== true && /⟦BL\d{6}⟧/u.test(`${def.term}\0${def.definition}`)) return false;
    if (def.explicit === true) {
      return isExplicitTerm(def.term) && wordsIn(def.definition).length >= 1;
    }
    return (
      !isIllustrative(contextRange) &&
      !isUnsafeContext(contextRange) &&
      !isProtected(termRange) &&
      !entirelyProtected(definitionRange) &&
      !hasProtectedMarkup(def.definition)
    );
  };

  // Plain `Term: definition` lines count as a glossary only when two or more
  // sit together, in one paragraph or in neighbouring ones. A repeated term
  // means a script or an interview (`Romeo: …`), not definitions.
  const glossary = new Map<(typeof prose)[number], DefinitionCandidate[]>();
  let run: Array<[(typeof prose)[number], DefinitionCandidate[]]> = [];
  const closeRun = () => {
    const terms = run.flatMap(([, defs]) => defs.map((def) => normalizeAnswer(plain(def.term))));
    if (terms.length >= 2 && new Set(terms).size === terms.length) {
      for (const [block, defs] of run) glossary.set(block, defs);
    }
    run = [];
  };
  // Units join source lines with one space; put the breaks back in place.
  const sourceLines = (block: (typeof prose)[number]): string =>
    block.map.map((at, i) => (sourceMarkdown[at] === '\n' ? '\n' : block.text[i])).join('');
  for (const block of prose) {
    const defs = block.list ? null : definitionLines(sourceLines(block));
    if (defs) run.push([block, defs]);
    else closeRun();
  }
  closeRun();

  // Walk prose and tables in source order.
  const items: Array<{ line: number; run: () => void }> = [];
  for (const block of prose) {
    items.push({
      line: block.line,
      run: () => {
        const whole = mappedRange(block);
        const lines = glossary.get(block);
        if (lines) {
          // Counted, not kept: past the card cap no record is added, and the
          // block must still not fall through to cards it never yields.
          const before = totalCards;
          for (const def of lines) {
            const termRange = mappedRange(block, def.termIndex, def.termIndex + def.term.length);
            const definitionRange = mappedRange(block, def.definitionIndex, def.definitionIndex + def.definition.length);
            if (!termRange || !definitionRange) continue;
            const context = block.text.slice(def.termIndex, def.definitionIndex + def.definition.length);
            if (definitionAllowed(def, { start: termRange.start, end: definitionRange.end }, termRange, definitionRange)) {
              add('definition', def.term, def.definition, context, block.line + sourceLines(block).slice(0, def.termIndex).split('\n').length - 1, termRange);
            }
          }
          if (totalCards > before) return;
        }
        if (block.list) {
          const explicitDef = definitionFrom(block.text);
          if (explicitDef?.explicit) {
            if (whole) {
              const termRange = mappedRange(
                block,
                explicitDef.termIndex,
                explicitDef.termIndex + explicitDef.term.length,
              );
              const definitionRange = mappedRange(
                block,
                explicitDef.definitionIndex,
                explicitDef.definitionIndex + explicitDef.definition.length,
              );
              if (
                termRange &&
                definitionRange &&
                definitionAllowed(explicitDef, whole, termRange, definitionRange)
              ) {
                add(
                  'definition',
                  explicitDef.term,
                  explicitDef.definition,
                  block.text,
                  block.line,
                  termRange,
                );
              }
            }
            return;
          }
          const def = listDefinition(block.text);
          if (whole && def) {
            const termRange = mappedRange(block, def.termIndex, def.termIndex + def.term.length);
            const definitionRange = mappedRange(
              block,
              def.definitionIndex,
              def.definitionIndex + def.definition.length,
            );
            if (
              termRange &&
              definitionRange &&
              definitionAllowed(def, whole, termRange, definitionRange)
            ) {
              add('definition', def.term, def.definition, block.text, block.line, termRange);
            }
          }
        }
        for (const sentence of sentencesOf(block.text)) {
          const parts = shortSentencesOf(sentence.text);
          const partAt = (index: number): SentencePart | undefined =>
            parts.length > 1 ? parts.find((part) => index >= part.start && index < part.end) : undefined;
          const range = mappedRange(block, sentence.start, sentence.end);
          if (!range) continue;
          const def = definitionFrom(sentence.text) ?? sentenceFact(sentence.text);
          if (def) {
            const termRange = sentenceRange(block, sentence, def.termIndex, def.term.length);
            const definitionRange = sentenceRange(
              block,
              sentence,
              def.definitionIndex,
              def.definition.length,
            );
            if (
              termRange &&
              definitionRange &&
              definitionAllowed(def, range, termRange, definitionRange)
            ) {
              const part = partAt(def.termIndex);
              const definition = part && shortDefinition(def, sentence.text, part.end);
              add('definition', def.term, def.definition, sentence.text, block.line, termRange, definition ? { definition, context: part.text } : undefined);
            }
            continue;
          }
          if (isIllustrative(range) || isUnsafeContext(range)) continue;
          // One key term per sentence, so a prompt never shows another card's answer from the same sentence.
          for (const b of sentence.text.matchAll(/(\*\*|__)(.+?)\1/g)) {
            const answer = b[2] as string;
            if (!isGoodTerm(answer) || hasUnsafe(answer)) continue;
            const answerStart = (b.index ?? 0) + (b[1] as string).length;
            const answerRange = sentenceRange(block, sentence, answerStart, answer.length);
            // A cloze prompt may show a protected span as visible context; the
            // answer itself must never come from one.
            if (!answerRange || isProtected(answerRange)) continue;
            const before = sentence.text.slice(0, b.index);
            const after = sentence.text.slice((b.index ?? 0) + (b[0] as string).length);
            const prompt = `${before}${CLOZE_GAP}${after}`;
            if (wordsIn(prompt).length < 4) continue;
            const part = partAt(b.index ?? 0);
            const shortPrompt = part && `${sentence.text.slice(part.start, b.index)}${CLOZE_GAP}${sentence.text.slice((b.index ?? 0) + (b[0] as string).length, part.end)}`;
            const shorter = part && shortPrompt && wordsIn(shortPrompt).length >= 4 ? { definition: shortPrompt, context: part.text } : undefined;
            add('cloze', answer, prompt, sentence.text, block.line, answerRange, shorter);
            break;
          }
        }
      }
    });
  }
  for (const row of rows) {
    items.push({
      line: row.line,
      run: () => {
        if (isIllustrative(row.termRange) || isIllustrative(row.definitionRange)) return;
        if (isUnsafeContext(row.termRange) || isUnsafeContext(row.definitionRange)) return;
        if (isProtected(row.termRange) || entirelyProtected(row.definitionRange)) return;
        // The parser already reads emphasis, so the term uses its text without
        // the markers; literal or escaped asterisks stay intact (#374). The
        // definition keeps its markup, which renders.
        const term = row.term;
        const definition = row.definition;
        if (
          isGoodTerm(term) &&
          !hasUnsafe(term) &&
          !hasProtectedMarkup(definition) &&
          wordsIn(definition).length >= 1
        ) {
          add('definition', cleanTerm(term), trimDefinition(definition), `${term} — ${definition}`, row.line, row.termRange);
        }
      }
    });
  }
  items.sort((a, b) => a.line - b.line).forEach((item) => item.run());
  return { records: withShorterText(records, taken), totalCards };
}

/** Cards plus the source range of each card's answer side. Callers that need
 * both must use this once: extraction is the expensive part and re-parsing or
 * re-extracting just to recover ranges would double the work. */
export type ExtractedCardFacts = {
  cards: StudyCard[];
  termRanges: SourceRange[];
  /** How many cards the notes produce before the MAX_CARDS cap (equal to cards.length at or under it). */
  totalCards: number;
};

/** `taken` lists definitions the learner wrote for their own or edited cards,
 * which a shortened card must not repeat. */
export function extractCardFacts(
  sourceMarkdown: string,
  parsedInput?: ParsedDocument,
  taken?: readonly string[],
): ExtractedCardFacts {
  // Pathological Markdown (parser/extraction failure) degrades to no cards
  // instead of throwing, mirroring generate/analyze: callers turn an empty
  // card list into the documented no-candidates problem, never a crash.
  try {
    const parsed = parsedInput ?? parseMarkdownDocument(sourceMarkdown);
    const { records, totalCards } = extractCardRecords(sourceMarkdown, parsed, taken);
    return {
      cards: records.map((record) => record.card),
      termRanges: records.map((record) => record.termRange),
      totalCards,
    };
  } catch {
    return { cards: [], termRanges: [], totalCards: 0 };
  }
}

/** Extract study cards from Markdown notes. Same input, same cards, same order. */
export function extractCards(sourceMarkdown: string): StudyCard[] {
  return extractCardFacts(sourceMarkdown).cards;
}

/** Exact source ranges of the answer side of every extracted fact card. The
 * caller must pass the document it already parsed; this never re-parses. */
export function extractFactTermRanges(parsed: ParsedDocument): SourceRange[] {
  return extractCardFacts(parsed.sourceMarkdown, parsed).termRanges;
}
