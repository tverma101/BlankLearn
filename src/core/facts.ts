/**
 * Fact and card extraction from Markdown notes (ENG-8, first slice).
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

import { STOPWORDS, tokenizeNode } from './candidates.js';
import { sha256Hex } from './hash.js';
import { createAnswerVisibility, promptStatesAnswer } from './leaks.js';
import type { ParsedDocument, ParsedTextNode } from './internal.js';
import { parseMarkdownDocument } from './markdown.js';
import { normalizeAnswer } from './normalize.js';
import { buildRangeIndex } from './ranges.js';
import { COMMON_CLAUSE_VERBS } from './illustrative.js';
import { enumerateNominalAmbiguityRuns } from './term-proof.js';
import type { SourceRange } from './types.js';

export const FACTS_VERSION = 'blanklearn-facts-v1';
export const MAX_CARDS = 200;
export const CLOZE_GAP = '\\_\\_\\_\\_';

export type CardKind = 'definition' | 'cloze';

export type StudyCard = {
  id: string;
  kind: CardKind;
  /** The answer side for cloze cards; the term for definitions. Markdown. */
  term: string;
  /** The definition, or the sentence with the term hidden. Markdown. */
  definition: string;
  /** The source sentence, unchanged. Markdown. */
  context: string;
  /** 1-based line in the notes. */
  line: number;
};

/** A card plus the exact source range of its answer side. The range is kept
 * internal so cloze selection can reuse the same fact terms without changing
 * the public card shape. */
type ExtractedCard = { card: StudyCard; termRange: SourceRange };

const DEFINITION_VERB =
  /^(?<term>.+?)\s+(?<verb>means|is called|is known as|refers to|is defined as|is|are)\s+(?<rest>.+)$/u;

const LINKING_VERBS = new Set([
  'is', 'are', 'was', 'were', 'becomes', 'become', 'remains', 'remain', 'seems', 'seem',
]);

/** Irregular past forms a sentence-fact predicate may start with. Regular
 * `-ed` predicates are detected by shape. */
const IRREGULAR_PAST = new Set([
  'was', 'were', 'became', 'began', 'bred', 'brought', 'built', 'chose', 'came', 'did',
  'drew', 'drove', 'fell', 'felt', 'found', 'gave', 'got', 'grew', 'had', 'heard', 'held',
  'kept', 'knew', 'led', 'left', 'lost', 'made', 'meant', 'met', 'paid', 'ran', 'read',
  'rose', 'said', 'saw', 'sent', 'set', 'shone', 'showed', 'spoke', 'spent', 'stood',
  'told', 'took', 'understood', 'went', 'won', 'wore', 'wrote',
]);

/** Determiners and possessives that commonly open a predicate's object. */
const OBJECT_STARTERS = new Set([
  'a', 'an', 'the', 'this', 'that', 'these', 'those', 'its', 'their', 'his', 'her',
  'our', 'your', 'my', 'some', 'any', 'each', 'every', 'most', 'many', 'several',
  'two', 'three', 'four', 'five', 'both', 'all',
]);

/** Function words that can follow a plural subject without being its predicate.
 * A base-form predicate (`verbs take…`) is the remaining content word. */
const NON_PREDICATE_BASE = new Set([
  ...OBJECT_STARTERS,
  ...LINKING_VERBS,
  'that', 'which', 'who', 'whom', 'whose', 'where', 'when', 'why', 'how', 'whether',
  'if', 'such', 'because', 'while', 'although', 'though', 'since', 'unless', 'until',
  'than', 'as', 'so', 'but', 'and', 'or', 'nor', 'not', 'also', 'then', 'there', 'here',
  'it', 'they', 'we', 'you', 'he', 'she',
]);

/** Common base-form predicates. A plural subject followed by one of these is
 * a complete sentence fact even when its object opens with a content word
 * rather than a determiner (`Neurons transmit electrical signals`). The list
 * only disambiguates the word after a plural subject; noun compounds are not
 * affected because the branch is unreachable unless the previous word already
 * looks plural. */
const PLURAL_SUBJECT_PREDICATES = new Set([
  'absorb', 'accelerate', 'accept', 'account', 'add', 'affect', 'alter', 'apply',
  'attach', 'bind', 'break', 'build', 'calculate', 'capture', 'carry', 'cause',
  'change', 'combine', 'compare', 'conduct', 'connect', 'consist', 'contain',
  'continue', 'control', 'convert', 'create', 'decrease', 'define', 'depend',
  'describe', 'determine', 'diffuse', 'display', 'divide', 'emit', 'enable',
  'enter', 'equal', 'exchange', 'export', 'express', 'form', 'generate', 'give',
  'grow', 'help', 'hold', 'import', 'improve', 'include', 'increase', 'inhibit',
  'involve', 'keep', 'lack', 'lead', 'lower', 'maintain', 'make', 'mean',
  'measure', 'mediate', 'move', 'need', 'occur', 'open', 'operate', 'pass',
  'prevent', 'produce', 'provide', 'pump', 'raise', 'reach', 'receive', 'record',
  'reduce', 'regulate', 'release', 'remain', 'remove', 'require', 'resist',
  'respond', 'result', 'retain', 'return', 'send', 'show', 'signal', 'store',
  'supply', 'support', 'synthesize', 'take', 'transfer', 'transmit', 'transport',
  'trigger', 'use', 'work',
]);
const LEADING_SKIP = new Set([
  'it', 'this', 'that', 'these', 'those', 'there', 'here', 'they', 'he', 'she', 'we', 'you', 'i',
  'when', 'if', 'while', 'because', 'although', 'so', 'but', 'and', 'or', 'then', 'first', 'next',
  'what', 'which', 'who', 'why', 'how', 'rule', 'note', 'remember', 'tip'
]);

/** Coordinators and subordinators that cannot end a complete term. */
const CLAUSE_CONNECTORS = new Set([
  'and', 'or', 'but', 'so', 'yet', 'nor', 'then', 'while', 'whereas', 'because',
  'although', 'though',
]);

/** Closed list of generic sentence subjects. This only applies to definition
 * sentences whose term was inferred from grammar (`A process is spontaneous…`),
 * never to an explicitly marked term (`**Process** is…`, a list entry or a
 * table cell). Those markers mean the author chose the term deliberately.
 */
const GENERIC_SENTENCE_TERMS = new Set([
  'process', 'processes', 'thing', 'things', 'system', 'systems',
  'result', 'results', 'form', 'forms', 'part', 'parts', 'type', 'types',
  'way', 'ways'
]);

/** Text copied from the source plus a map from each character to its source offset. */
type MappedText = { text: string; map: number[] };

type ProseUnit = MappedText & {
  /** 1-based source line where the block starts. */
  line: number;
  /** A list item gets whole-item definition detection before sentence fallback. */
  list: boolean;
};

type TableRow = {
  term: string;
  definition: string;
  termRange: SourceRange;
  definitionRange: SourceRange;
  line: number;
};

type SentencePart = { text: string; start: number; end: number };

type DefinitionCandidate = {
  term: string;
  definition: string;
  /** Offsets of the kept text inside the sentence/unit it was read from. */
  termIndex: number;
  definitionIndex: number;
  /** The author wrote `**term**: definition` or `**term** — definition`.
   * Unlike a term inferred from prose, this card is explicit and its text is
   * preserved even when it contains protected Markdown. */
  explicit?: boolean;
};

function lineStartsOf(source: string): number[] {
  const starts = [0];
  for (let i = 0; i < source.length; i += 1) {
    if (source.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return starts;
}

/** 1-based line for a source offset. */
function lineAt(starts: readonly number[], offset: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  let found = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if ((starts[mid] as number) <= offset) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found + 1;
}

/**
 * Copy a source slice into a parser-friendly single line. Structural prefixes
 * (list markers, blockquote `>`, table pipes) are removed, but every kept
 * character keeps its exact source offset so a sentence can be checked
 * against the parser's protected/illustrative spans.
 */
function mappedSlice(
  source: string,
  start: number,
  end: number,
  opts: { list?: boolean; quote?: boolean; tableCell?: boolean } = {},
): MappedText {
  let from = Math.max(0, Math.min(source.length, start));
  let to = Math.max(from, Math.min(source.length, end));

  if (opts.list) {
    const raw = source.slice(from, to);
    const marker = /^[ \t]*(?:>[ \t]*)*(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/.exec(raw);
    if (marker) from += marker[0].length;
  }
  if (opts.tableCell) {
    while (from < to && /[ \t|]/.test(source[from] as string)) from += 1;
    while (to > from && /[ \t|\r]/.test(source[to - 1] as string)) to -= 1;
  }

  const chars: string[] = [];
  const map: number[] = [];
  let atLineStart = true;
  for (let i = from; i < to; i += 1) {
    if (opts.quote && atLineStart) {
      let j = i;
      while (j < to && (source[j] === ' ' || source[j] === '\t')) j += 1;
      if (source[j] === '>') {
        j += 1;
        if (source[j] === ' ') j += 1;
        i = j - 1;
        continue;
      }
    }
    const ch = source[i] as string;
    if (ch === '\r') continue;
    if (ch === '\n') {
      // One Markdown source line is one prose space for definition matching.
      chars.push(' ');
      map.push(i);
      atLineStart = true;
      continue;
    }
    chars.push(ch);
    map.push(i);
    atLineStart = false;
  }

  let left = 0;
  let right = chars.length;
  while (left < right && /\s/.test(chars[left] as string)) left += 1;
  while (right > left && /\s/.test(chars[right - 1] as string)) right -= 1;
  return { text: chars.slice(left, right).join(''), map: map.slice(left, right) };
}

function mappedRange(
  mapped: MappedText,
  start = 0,
  end = mapped.text.length,
): SourceRange | null {
  if (start < 0 || end > mapped.text.length || end <= start) return null;
  const first = mapped.map[start];
  const last = mapped.map[end - 1];
  if (first === undefined || last === undefined) return null;
  return { start: first, end: last + 1 };
}

function textNodesByBlock(parsed: ParsedDocument): Map<string, ParsedTextNode[]> {
  const byBlock = new Map<string, ParsedTextNode[]>();
  for (const node of parsed.textNodes) {
    const list = byBlock.get(node.blockId);
    if (list) list.push(node);
    else byBlock.set(node.blockId, [node]);
  }
  for (const list of byBlock.values()) {
    list.sort((a, b) => a.range.start - b.range.start || a.range.end - b.range.end);
  }
  return byBlock;
}

/**
 * Prose is what the parser says is prose: paragraph, list-item and blockquote
 * blocks with their own text nodes. Headings, code, display math, HTML and
 * front matter never reach this stage.
 */
function proseUnits(parsed: ParsedDocument, nodesByBlock: Map<string, ParsedTextNode[]>): ProseUnit[] {
  const starts = lineStartsOf(parsed.sourceMarkdown);
  const protectedByStart = [...parsed.protectedSpans].sort(
    (a, b) => a.range.start - b.range.start || a.range.end - b.range.end,
  );
  const firstProtectedAtOrAfter = (offset: number): number => {
    let lo = 0;
    let hi = protectedByStart.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if ((protectedByStart[mid] as (typeof protectedByStart)[number]).range.start < offset) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    return lo;
  };
  // Link text and its destination are separate protected spans; the syntax
  // between them (`](`, `][`, a title quote) is not prose. Allow only those
  // delimiters when bridging spans, never a word or a nested-list marker.
  const isMarkupGap = (gap: string): boolean =>
    /^[\s\]\[\(\)<>"'`*_{}~|.,;:!?]*$/u.test(gap);
  const units: ProseUnit[] = [];
  for (const block of parsed.blocks) {
    if (block.type !== 'paragraph' && block.type !== 'list-item' && block.type !== 'blockquote') {
      continue;
    }
    const nodes = nodesByBlock.get(block.blockId);
    if (!nodes || nodes.length === 0) continue;
    // Stop at the block's own last node. A containing list item's range can
    // include nested items; only its own nodes belong to this card unit.
    // A trailing protected span (math-only definition, link destination) has
    // no text node of its own. Include those spans, but stop at a line break:
    // a child block or a different source line is not this unit's text.
    const last = nodes[nodes.length - 1] as ParsedTextNode;
    let end = last.range.end;
    for (let i = firstProtectedAtOrAfter(end); i < protectedByStart.length; i += 1) {
      const span = protectedByStart[i] as (typeof protectedByStart)[number];
      if (span.range.start >= block.range.end) break;
      const gap = parsed.sourceMarkdown.slice(end, span.range.start);
      if (/[\r\n]/u.test(gap) || !isMarkupGap(gap)) break;
      const spanEnd = Math.min(block.range.end, span.range.end);
      if (spanEnd > end) end = spanEnd;
    }
    // A nested item can make the block range cover later lines; only extend
    // over delimiter characters on the card's own line (e.g. the closing `)`).
    const lineTail =
      parsed.sourceMarkdown.slice(end, block.range.end).split(/[\r\n]/u, 1)[0] ?? '';
    if (isMarkupGap(lineTail)) end += lineTail.length;
    const mapped = mappedSlice(parsed.sourceMarkdown, block.range.start, end, {
      list: block.type === 'list-item',
      quote: block.type === 'blockquote' || block.type === 'list-item',
    });
    if (mapped.text.trim() === '') continue;
    units.push({
      ...mapped,
      line: lineAt(starts, block.range.start),
      list: block.type === 'list-item',
    });
  }
  return units;
}

/**
 * Two-column tables only, with the parser's header row and example-column
 * spans excluded. Cells are grouped by source line because each table cell is
 * its own parser block.
 */
function tableRows(
  parsed: ParsedDocument,
  nodesByBlock: Map<string, ParsedTextNode[]>,
): TableRow[] {
  const starts = lineStartsOf(parsed.sourceMarkdown);
  const rowsByLine = new Map<
    number,
    Array<{ header: boolean; text: MappedText; range: SourceRange }>
  >();
  for (const block of parsed.blocks) {
    if (block.type !== 'table-cell') continue;
    const nodes = nodesByBlock.get(block.blockId);
    if (!nodes || nodes.length === 0) continue;
    const mapped = mappedSlice(parsed.sourceMarkdown, block.range.start, block.range.end, {
      tableCell: true,
    });
    const range = mappedRange(mapped);
    if (!range || mapped.text.trim() === '') continue;
    const line = lineAt(starts, block.range.start);
    const row = rowsByLine.get(line) ?? [];
    row.push({ header: block.isTableHeader === true, text: mapped, range });
    rowsByLine.set(line, row);
  }

  const rows: TableRow[] = [];
  for (const line of [...rowsByLine.keys()].sort((a, b) => a - b)) {
    const cells = rowsByLine.get(line) as Array<{
      header: boolean;
      text: MappedText;
      range: SourceRange;
    }>;
    if (cells.length !== 2 || cells.some((cell) => cell.header)) continue;
    const [termCell, definitionCell] = cells as [
      (typeof cells)[number],
      (typeof cells)[number],
    ];
    rows.push({
      term: termCell.text.text,
      definition: definitionCell.text.text,
      termRange: termCell.range,
      definitionRange: definitionCell.range,
      line,
    });
  }
  return rows;
}

/**
 * Sentence ranges that leave "vs.", "e.g." and decimals alone. The offsets
 * are relative to the mapped unit text, so mappedRange can recover source
 * ranges for protection checks.
 */
function sentencesOf(text: string): SentencePart[] {
  const parts: SentencePart[] = [];
  const push = (from: number, to: number): void => {
    let start = from;
    let end = to;
    while (start < end && /\s/.test(text[start] as string)) start += 1;
    while (end > start && /\s/.test(text[end - 1] as string)) end -= 1;
    if (end > start) parts.push({ text: text.slice(start, end), start, end });
  };

  const boundary = /(?<=[.!?])\s+(?=[\p{Lu}*$`(“"])/gu;
  let from = 0;
  for (const match of text.matchAll(boundary)) {
    const index = match.index ?? 0;
    push(from, index);
    from = index + match[0].length;
  }
  push(from, text.length);
  return parts;
}

const hasUnsafe = (s: string) => /`|\$|https?:\/\/|<[a-z/]/i.test(s);
const stripEmphasis = (s: string) => s.replace(/(\*\*|__)(.+?)\1/g, '$2').replace(/(^|[^*\w])[*_]([^*_]+)[*_](?=[^*\w]|$)/g, '$1$2');
const plain = (s: string) => stripEmphasis(s).replace(/\s+/g, ' ').trim();
const wordsIn = (s: string) => plain(s).split(' ').filter(Boolean);

function trimDefinition(rest: string): string {
  // Keep the first clause: "X means A, while Y means B" teaches A for X.
  // A comma plus a coordinator starts a new clause too; keeping it would make
  // the card say `vacuole => stores water, and the chloroplast captures light`.
  const firstClause = rest.split(
    /;\s+|,\s+(?=(?:and|then|while|whereas|but|so|which)\b)/u,
  )[0] as string;
  return firstClause.replace(/\s*[.;:!?]+$/u, '').trim();
}

/** Longest explicit card term, matching the import/API field limit. */
const MAX_EXPLICIT_TERM = 1_000;

/** An explicit card is author-chosen; only storage's field limit applies. */
function isExplicitTerm(term: string): boolean {
  const p = plain(term);
  return p.length > 0 && p.length <= MAX_EXPLICIT_TERM;
}

/** Confidence rules for a term inferred from prose. */
function isGoodTerm(term: string): boolean {
  const p = plain(term);
  if (!p) return false;
  // Inferred terms may contain code, links or math only when the term is a
  // complete math span; explicit cards are handled by isExplicitTerm instead.
  if (hasUnsafe(term) && !/^\$[^$]+\$$/.test(term.trim())) return false;
  const words = p.split(' ');
  if (words.length > 5 || p.length > 60) return false;
  const first = (words[0] as string).toLowerCase();
  if (LEADING_SKIP.has(first)) return false;
  // A term ending in a coordinator is the tail of a clause, not a subject:
  // `Mitochondria produce ATP, and` and `Enzymes lower activation energy, so`
  // are sentence fragments the card must never create.
  if (words.length > 1 && CLAUSE_CONNECTORS.has(words[words.length - 1] as string)) {
    return false;
  }
  if (words.length === 1 && (STOPWORDS.has(first) || [...p].filter((c) => /\p{L}|\p{N}/u.test(c)).length < 2)) return false;
  return true;
}

function cleanTerm(term: string): string {
  return term.trim().replace(/^(the|a|an)\s+/i, '').replace(/[:,]$/, '').trim();
}

function definitionFrom(sentence: string): DefinitionCandidate | null {
  const bold = /^(\*\*|__)(.+?)\1\s*((?:[:–—-])\s+|\s+(?:means|is called|is known as|refers to|is defined as|is|are)\s+)(.+)$/u.exec(sentence);
  if (bold) {
    const term = bold[2] as string;
    // A colon or dash is the card-list spelling used by notes export; the
    // definition is the author's text, so keep it verbatim. "**Term** means …"
    // is prose and still gets the inferred first-clause treatment.
    const explicit = /^[:–—-]/u.test(bold[3] as string);
    const definition = explicit
      ? (bold[4] as string).trim()
      : trimDefinition(bold[4] as string);
    if ((explicit || isGoodTerm(term)) && wordsIn(definition).length >= (explicit ? 1 : 2)) {
      const termIndex = bold[0].indexOf(term);
      const definitionIndex = bold[0].lastIndexOf(definition);
      return {
        term,
        definition,
        explicit,
        termIndex: termIndex >= 0 ? termIndex : 0,
        definitionIndex:
          definitionIndex >= 0
            ? definitionIndex
            : Math.max(0, sentence.length - definition.length),
      };
    }
  }
  const m = DEFINITION_VERB.exec(sentence);
  if (m?.groups) {
    const rawTerm = m.groups.term as string;
    const term = cleanTerm(rawTerm);
    const definition = trimDefinition(m.groups.rest as string);
    const startsCapital = /^[\p{Lu}*$]/u.test(rawTerm.trim());
    if (
      startsCapital &&
      isGoodTerm(term) &&
      !/[,;]/.test(term) &&
      !GENERIC_SENTENCE_TERMS.has(normalizeAnswer(term)) &&
      wordsIn(definition).length >= 2
    ) {
      const termIndex = rawTerm.indexOf(term);
      const definitionIndex = m[0].lastIndexOf(definition);
      return {
        term,
        definition,
        termIndex: termIndex >= 0 ? termIndex : 0,
        definitionIndex:
          definitionIndex >= 0
            ? definitionIndex
            : Math.max(0, sentence.length - definition.length),
      };
    }
  }
  return null;
}

/** A proper noun survives inside a subject after its leading article. Lower-
 * case sentence-initial words do not count: `Students` is not a proper name. */
function hasProperSubject(subject: string): boolean {
  const core = subject.replace(/^(?:The|A|An)\s+/u, '');
  return /[\p{Lu}]/u.test(core.slice(1));
}

function isPastPredicate(word: string): boolean {
  return IRREGULAR_PAST.has(word) || /ed$/u.test(word);
}

function isPluralLooking(word: string): boolean {
  return /s$/u.test(word) && !/ss$/u.test(word);
}

/**
 * A sentence-form fact: `Term <finite predicate> …`, where the subject is a
 * short noun phrase. This is the shape most notes use for key facts
 * (`Glycolysis splits glucose…`, `A buffer resists pH change…`), and it is
 * deliberately narrower than a clause parser:
 *
 * - Present-tense predicates are facts.
 * - Past-tense predicates are narrative unless the subject is a proper name
 *   (`The Third Estate declared itself…` is history; `The class worked…` is
 *   not a fact card).
 * - A plural subject followed by a base-form predicate (`verbs take…`,
 *   `Neurotransmitters cross…`) splits before the predicate, not the plural.
 */
function sentenceFact(sentence: string): DefinitionCandidate | null {
  const text = sentence.trim();
  // A fragment is not a fact sentence; it has no complete predicate.
  if (!text || !/[.!?]["'”’)\]]?$/u.test(text)) return null;
  if (text.includes('**') || text.includes('__')) return null;
  const words = [...text.matchAll(/\S+/g)].map((m) => ({
    text: m[0] as string,
    start: m.index ?? 0,
  }));
  if (words.length < 4) return null;

  let sentenceTokens: ReturnType<typeof tokenizeNode> | null = null;
  let ambiguityRuns: ReturnType<typeof enumerateNominalAmbiguityRuns> | null = null;
  /** Split before the predicate of a plural-headed subject. The term-proof
   * layer already marks a compound head's complete window
   * (`… membrane proteins`); a plain head (`… glucose transporters`) needs a
   * known base-form predicate to prove the next word is not its object.
   * Nothing is split when neither signal is present. */
  const subjectSplit = (i: number): DefinitionCandidate | null => {
    if (sentenceTokens === null) {
      const node: ParsedTextNode = {
        nodeId: 'sentence-fact',
        blockId: 'sentence-fact',
        text,
        range: { start: 0, end: text.length },
        context: {
          inStrong: false,
          inEmphasis: false,
          inLink: false,
          inListItem: false,
          inBlockquote: false,
          inTableCell: false,
        },
      };
      sentenceTokens = tokenizeNode(node);
      ambiguityRuns = enumerateNominalAmbiguityRuns(node, sentenceTokens);
    }
    const token = sentenceTokens.find(
      (candidate) => candidate.start === words[i]?.start,
    );
    if (token === undefined) return null;
    const run = ambiguityRuns?.find((candidate) => candidate.from === 0 && candidate.to >= token.idx);
    const end = run?.to ?? token.idx;
    const predicate = sentenceTokens[end + 1];
    if (predicate === undefined) return null;
    // A plain plural head needs a known base-form predicate (`transporters
    // move`); without one the following noun is more likely an object
    // (`pathway moves cargo`), so keep the existing split at the head.
    if (run === undefined && !COMMON_CLAUSE_VERBS.has(predicate.normalized)) return null;
    if (
      isPastPredicate(predicate.normalized) &&
      !hasProperSubject(text.slice(0, predicate.start).trim())
    ) {
      return null;
    }
    const at = words.findIndex((candidate) => candidate.start === predicate.start);
    return at > 0 ? splitAt(at) : null;
  };

  const bare = (i: number): string =>
    (words[i]?.text ?? '').replace(/[^\p{L}'-]/gu, '').toLowerCase();
  const splitAt = (index: number): DefinitionCandidate | null => {
    const subjectText = text.slice(0, words[index]?.start ?? 0).trim();
    const predicateText = text.slice(words[index]?.start ?? 0).trim();
    const term = cleanTerm(subjectText);
    const definition = trimDefinition(predicateText);
    if (!isGoodTerm(term) || wordsIn(definition).length < 2) return null;
    if (GENERIC_SENTENCE_TERMS.has(normalizeAnswer(term))) return null;
    return {
      term,
      definition,
      termIndex: text.indexOf(term),
      definitionIndex: text.lastIndexOf(definition),
    };
  };

  for (let i = 1; i < words.length - 1; i += 1) {
    // An apostrophe token is a possessive or a foreign contraction
    // (`d’états`), never the finite predicate this English sentence splitter
    // is looking for. Splitting there produced half a French clause as the
    // card term (`L’entropie mesure le nombre`).
    if (/['’]/u.test(words[i]?.text ?? '')) continue;
    const word = bare(i);
    if (!word) continue;
    // A capitalised word after the first token is a name or adjective, not a
    // sentence-initial past predicate (`A Brønsted acid…`).
    if (/^\p{Lu}/u.test(words[i]?.text ?? '')) continue;
    const subject = text.slice(0, words[i]?.start ?? 0).trim();
    const proper = hasProperSubject(subject);

    if (LINKING_VERBS.has(word)) {
      if ((word === 'was' || word === 'were') && !proper) return null;
      return splitAt(i);
    }
    if (isPastPredicate(word)) {
      return proper ? splitAt(i) : null;
    }
    if (isPluralLooking(word)) {
      const next = bare(i + 1);
      // `The readings were recorded`: a plural subject head, not a predicate.
      if (LINKING_VERBS.has(next)) continue;
      // A plural head followed by a base-form predicate is the subject of that
      // predicate (`… proteins regulate…`, `… transporters move…`). Split
      // before the predicate so the seed keeps the complete subject instead
      // of cutting the head noun off.
      const nextIsBase =
        next !== '' &&
        !NON_PREDICATE_BASE.has(next) &&
        !isPastPredicate(next) &&
        !isPluralLooking(next) &&
        !/ing$/u.test(next);
      if (nextIsBase) {
        const subject = subjectSplit(i);
        if (subject) return subject;
        // `Regular -ar verbs take a set`: the base predicate's determiner-led
        // object is evidence for the plural head, so split at the predicate on
        // the next iteration instead of at the head.
        if (i + 2 < words.length && OBJECT_STARTERS.has(bare(i + 2))) continue;
      }
      return splitAt(i);
    }
    // Present-tense plural subjects take a base-form predicate (`verbs take…`).
    // A listed predicate is enough even when its object is a bare content
    // word (`Neurons transmit electrical signals`); requiring a determiner
    // made the loop continue into the object and split at its plural head.
    if (
      isPluralLooking(bare(i - 1)) &&
      !NON_PREDICATE_BASE.has(word) &&
      i + 1 < words.length &&
      (OBJECT_STARTERS.has(bare(i + 1)) || PLURAL_SUBJECT_PREDICATES.has(word))
    ) {
      return splitAt(i);
    }
  }
  return null;
}

function listDefinition(text: string): DefinitionCandidate | null {
  const m = /^(.{2,60}?)\s*(?::|\s[–—-])\s+(.+)$/u.exec(text);
  if (!m) return null;
  const term = cleanTerm(m[1] as string);
  const definition = trimDefinition(m[2] as string);
  if (!isGoodTerm(term) || wordsIn(definition).length < 1) return null;
  const termIndex = m[1].indexOf(term);
  const definitionIndex = m[0].lastIndexOf(definition);
  return {
    term,
    definition,
    termIndex: termIndex >= 0 ? termIndex : 0,
    definitionIndex:
      definitionIndex >= 0 ? definitionIndex : Math.max(0, text.length - definition.length),
  };
}

function sentenceRange(
  unit: MappedText,
  sentence: SentencePart,
  start: number,
  length: number,
): SourceRange | null {
  return mappedRange(unit, sentence.start + start, sentence.start + start + length);
}

/**
 * Markup that must never be the *content* of a card. A cloze prompt may show a
 * formula or link as visible context, exactly as the cloze passage does, but a
 * card's answer/term and its definition text stay prose.
 */
function hasProtectedMarkup(text: string): boolean {
  return /`|\$|https?:\/\/|<[a-z/]|\[[^\]]*\]\(|&(?:[A-Za-z][A-Za-z0-9]{1,31}|#\d{1,7}|#x[0-9A-Fa-f]{1,6});/i.test(
    text,
  );
}

function cardId(kind: CardKind, term: string, definition: string): string {
  return `card_${sha256Hex(`${FACTS_VERSION}\u0000${kind}\u0000${term}\u0000${definition}`).slice(0, 16)}`;
}

/** A card whose own prompt already states the answer cannot make a fair
 * question in either direction. Extraction applies the same rule while it
 * builds a card; this covers edited, added and directly supplied cards. */
function cardStatesItsAnswer(card: StudyCard): boolean {
  const term = plain(card.term);
  const definition = plain(card.definition);
  return (
    promptStatesAnswer(definition, term) || promptStatesAnswer(term, definition)
  );
}

/**
 * One card per normalized term and one per normalized prompt/definition.
 * Two cards that share either side can only produce identical prompts or
 * duplicate answer options, so the first card in reading order wins. Empty
 * sides are dropped rather than treated as one shared empty value.
 */
export function dedupeCards(cards: readonly StudyCard[]): StudyCard[] {
  const seenTerms = new Set<string>();
  const seenDefinitions = new Set<string>();
  const out: StudyCard[] = [];
  for (const card of cards) {
    const term = normalizeAnswer(plain(card.term));
    const definition = normalizeAnswer(plain(card.definition));
    if (!term || !definition) continue;
    if (seenTerms.has(term) || seenDefinitions.has(definition)) continue;
    if (cardStatesItsAnswer(card)) continue;
    seenTerms.add(term);
    seenDefinitions.add(definition);
    out.push(card);
  }
  return out;
}

function extractCardRecords(
  sourceMarkdown: string,
  parsedInput?: ParsedDocument,
): ExtractedCard[] {
  const parsed = parsedInput ?? parseMarkdownDocument(sourceMarkdown);
  const nodesByBlock = textNodesByBlock(parsed);
  const prose = proseUnits(parsed, nodesByBlock);
  const rows = tableRows(parsed, nodesByBlock);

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
  ) => {
    const termKey = normalizeAnswer(plain(term));
    const definitionKey = normalizeAnswer(plain(definition));
    if (!termKey || !definitionKey || termKey === definitionKey) return;
    if (answerVisibleInPrompt(definition, term)) return;
    if (seenTerms.has(termKey) || seenDefinitions.has(definitionKey)) return;
    if (records.length >= MAX_CARDS) return;
    seenTerms.add(termKey);
    seenDefinitions.add(definitionKey);
    records.push({
      card: { id: cardId(kind, term, definition), kind, term: term.trim(), definition: definition.trim(), context, line },
      termRange,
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

  // Walk prose and tables in source order.
  const items: Array<{ line: number; run: () => void }> = [];
  for (const block of prose) {
    items.push({
      line: block.line,
      run: () => {
        const whole = mappedRange(block);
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
              add('definition', def.term, def.definition, sentence.text, block.line, termRange);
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
            add('cloze', answer, prompt, sentence.text, block.line, answerRange);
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
  return records;
}

/** Extract study cards from Markdown notes. Same input, same cards, same order. */
export function extractCards(sourceMarkdown: string): StudyCard[] {
  return extractCardRecords(sourceMarkdown).map((record) => record.card);
}

/** Exact source ranges of the answer side of every extracted fact card. The
 * caller must pass the document it already parsed; this never re-parses. */
export function extractFactTermRanges(parsed: ParsedDocument): SourceRange[] {
  return extractCardRecords(parsed.sourceMarkdown, parsed).map((record) => record.termRange);
}

// ── Card edits (PRD-10) ───────────────────────────────────────────────────────

/** A learner's changes to the extracted cards. The notes never change. */
export type CardEdits = {
  /** New text for an extracted card, keyed by its id (progress stays with the id). */
  changed?: Record<string, { term: string; definition: string }>;
  /** Extracted cards the learner deleted. */
  deleted?: string[];
  /** Cards the learner added or imported. */
  added?: Array<{ term: string; definition: string }>;
};

const clean = (s: string) => s.replace(/\s+/g, ' ').trim();

/** Id of a learner-added card: stable for the same text. */
export function addedCardId(term: string, definition: string): string {
  return `card_${sha256Hex(`${FACTS_VERSION}\u0000added\u0000${clean(term)}\u0000${clean(definition)}`).slice(0, 16)}`;
}

/**
 * Apply edits to extracted cards. Pure: same cards and edits, same result.
 * Cards whose normalized term or definition already exists are skipped.
 */
export function applyCardEdits(cards: readonly StudyCard[], edits: CardEdits | undefined): StudyCard[] {
  if (!edits) return dedupeCards(cards);
  const deleted = new Set(edits.deleted ?? []);
  const out: StudyCard[] = [];
  const seenTerms = new Set<string>();
  const seenDefinitions = new Set<string>();
  const add = (card: StudyCard): void => {
    const term = normalizeAnswer(plain(card.term));
    const definition = normalizeAnswer(plain(card.definition));
    if (!term || !definition || seenTerms.has(term) || seenDefinitions.has(definition)) return;
    // Edited and added cards bypass extraction, so the same answer-visibility
    // rule has to live here too; otherwise `/api/test` can print the answer in
    // the question.
    if (cardStatesItsAnswer(card)) return;
    if (out.length >= MAX_CARDS) return;
    seenTerms.add(term);
    seenDefinitions.add(definition);
    out.push(card);
  };
  for (const card of cards) {
    if (deleted.has(card.id)) continue;
    const change = edits.changed?.[card.id];
    const next = change && clean(change.term) && clean(change.definition)
      ? { ...card, term: clean(change.term), definition: clean(change.definition) }
      : card;
    add(next);
  }
  for (const added of edits.added ?? []) {
    const term = clean(added.term);
    const definition = clean(added.definition);
    if (!term || !definition) continue;
    add({ id: addedCardId(term, definition), kind: 'definition', term, definition, context: '', line: 0 });
  }
  return out;
}
