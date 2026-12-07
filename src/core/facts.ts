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
 * Never takes an answer from code, math, URLs, HTML, headings or front matter.
 */

import { STOPWORDS } from './candidates.js';
import { sha256Hex } from './hash.js';
import { normalizeAnswer } from './normalize.js';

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

const DEFINITION_VERB =
  /^(?<term>.+?)\s+(?<verb>means|is called|is known as|refers to|is defined as|is|are)\s+(?<rest>.+)$/u;
const LEADING_SKIP = new Set([
  'it', 'this', 'that', 'these', 'those', 'there', 'here', 'they', 'he', 'she', 'we', 'you', 'i',
  'when', 'if', 'while', 'because', 'although', 'so', 'but', 'and', 'or', 'then', 'first', 'next',
  'what', 'which', 'who', 'why', 'how', 'rule', 'note', 'remember', 'tip'
]);

type Block = { text: string; line: number; list: boolean };

/** Split notes into prose blocks (paragraphs, list items, quotes) and tables, skipping unsafe regions. */
function blocksOf(markdown: string): { prose: Block[]; tableRows: Array<{ cells: string[]; line: number }> } {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const prose: Block[] = [];
  const tableRows: Array<{ cells: string[]; line: number }> = [];
  let fence: string | null = null;
  let mathBlock = false;
  let para: Block | null = null;
  const flush = () => {
    if (para && para.text.trim()) prose.push({ ...para, text: para.text.trim() });
    para = null;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i] as string;
    const line = raw.trim();
    // Front matter at the very top.
    if (i === 0 && /^(---|\+\+\+)$/.test(line)) {
      const close = line;
      let j = i + 1;
      while (j < lines.length && (lines[j] as string).trim() !== close) j += 1;
      if (j < lines.length) {
        i = j;
        continue;
      }
    }
    const fenceMatch = /^(```+|~~~+)/.exec(line);
    if (fence) {
      if (fenceMatch && line.startsWith(fence)) fence = null;
      continue;
    }
    if (fenceMatch) {
      flush();
      fence = fenceMatch[1] as string;
      continue;
    }
    if (line === '$$' || (line.startsWith('$$') && !line.slice(2).includes('$$'))) {
      flush();
      mathBlock = !mathBlock;
      continue;
    }
    if (mathBlock) continue;
    if (!line) {
      flush();
      continue;
    }
    if (/^#{1,6}\s/.test(line) || /^<[^>]+>/.test(line) || /^([-*_])\1{2,}$/.test(line)) {
      flush();
      continue;
    }
    if (/^\|.*\|$/.test(line)) {
      flush();
      if (/^\|[\s:|-]+\|$/.test(line)) continue;
      tableRows.push({ cells: line.slice(1, -1).split('|').map((c) => c.trim()), line: i + 1 });
      continue;
    }
    const item = /^(?:[-*+]|\d+[.)])\s+(.*)$/.exec(line.replace(/^>\s?/, ''));
    if (item) {
      flush();
      para = { text: item[1] as string, line: i + 1, list: true };
      continue;
    }
    const text = line.replace(/^>\s?/, '');
    if (para) para.text += ` ${text}`;
    else para = { text, line: i + 1, list: false };
  }
  flush();
  // A two-column table with a header: drop the header row.
  return { prose, tableRows: tableRows.slice(1).filter((r) => r.cells.length === 2) };
}

/** Sentence split that leaves "vs.", "e.g." and decimals alone. */
function sentencesOf(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+(?=[\p{Lu}*$`(“"])/u)
    .map((s) => s.trim())
    .filter(Boolean);
}

const hasUnsafe = (s: string) => /`|\$|https?:\/\/|<[a-z/]/i.test(s);
const stripEmphasis = (s: string) => s.replace(/(\*\*|__)(.+?)\1/g, '$2').replace(/(^|[^*\w])[*_]([^*_]+)[*_](?=[^*\w]|$)/g, '$1$2');
const plain = (s: string) => stripEmphasis(s).replace(/\s+/g, ' ').trim();
const wordsIn = (s: string) => plain(s).split(' ').filter(Boolean);

function trimDefinition(rest: string): string {
  // Keep the first clause: "X means A, while Y means B" teaches A for X.
  const firstClause = rest.split(/;\s+|,\s+(?=(?:while|whereas|but|so|which)\b)/u)[0] as string;
  return firstClause.replace(/\s*[.;:!?]+$/u, '').trim();
}

function isGoodTerm(term: string): boolean {
  const p = plain(term);
  if (!p || hasUnsafe(term) && !/^\$[^$]+\$$/.test(term.trim())) return false;
  const words = p.split(' ');
  if (words.length > 5 || p.length > 60) return false;
  const first = (words[0] as string).toLowerCase();
  if (LEADING_SKIP.has(first)) return false;
  if (words.length === 1 && (STOPWORDS.has(first) || [...p].filter((c) => /\p{L}|\p{N}/u.test(c)).length < 2)) return false;
  return true;
}

function cleanTerm(term: string): string {
  return term.trim().replace(/^(the|a|an)\s+/i, '').replace(/[:,]$/, '').trim();
}

function definitionFrom(sentence: string): { term: string; definition: string } | null {
  const bold = /^(\*\*|__)(.+?)\1\s*(?:[:–—-]\s+|\s+(?:means|is called|is known as|refers to|is defined as|is|are)\s+)(.+)$/u.exec(sentence);
  if (bold) {
    const term = bold[2] as string;
    const definition = trimDefinition(bold[3] as string);
    if (isGoodTerm(term) && wordsIn(definition).length >= 2) return { term, definition };
  }
  const m = DEFINITION_VERB.exec(sentence);
  if (m?.groups) {
    const term = cleanTerm(m.groups.term as string);
    const definition = trimDefinition(m.groups.rest as string);
    const startsCapital = /^[\p{Lu}*$]/u.test((m.groups.term as string).trim());
    if (startsCapital && isGoodTerm(term) && !/[,;]/.test(term) && wordsIn(definition).length >= 2) {
      return { term, definition };
    }
  }
  return null;
}

function listDefinition(text: string): { term: string; definition: string } | null {
  const m = /^(.{2,60}?)\s*(?::|\s[–—-])\s+(.+)$/u.exec(text);
  if (!m) return null;
  const term = cleanTerm(m[1] as string);
  const definition = trimDefinition(m[2] as string);
  if (!isGoodTerm(term) || wordsIn(definition).length < 1) return null;
  return { term, definition };
}

function cardId(kind: CardKind, term: string, definition: string): string {
  return `card_${sha256Hex(`${FACTS_VERSION}\u0000${kind}\u0000${term}\u0000${definition}`).slice(0, 16)}`;
}

/** Extract study cards from Markdown notes. Same input, same cards, same order. */
export function extractCards(sourceMarkdown: string): StudyCard[] {
  const { prose, tableRows } = blocksOf(sourceMarkdown);
  const cards: StudyCard[] = [];
  const seen = new Set<string>();
  const add = (kind: CardKind, term: string, definition: string, context: string, line: number) => {
    const key = normalizeAnswer(plain(term));
    if (!key || seen.has(key) || cards.length >= MAX_CARDS) return;
    if (normalizeAnswer(plain(definition)) === key) return;
    seen.add(key);
    cards.push({ id: cardId(kind, term, definition), kind, term: term.trim(), definition: definition.trim(), context, line });
  };

  // Walk prose and tables in source order.
  const items: Array<{ line: number; run: () => void }> = [];
  for (const block of prose) {
    items.push({
      line: block.line,
      run: () => {
        if (block.list) {
          const def = definitionFrom(block.text) ?? listDefinition(block.text);
          if (def) {
            add('definition', def.term, def.definition, block.text, block.line);
            return;
          }
        }
        for (const sentence of sentencesOf(block.text)) {
          const def = definitionFrom(sentence);
          if (def) {
            add('definition', def.term, def.definition, sentence, block.line);
            continue;
          }
          // One key term per sentence, so a prompt never shows another card's answer from the same sentence.
          for (const b of sentence.matchAll(/(\*\*|__)(.+?)\1/g)) {
            const answer = b[2] as string;
            if (!isGoodTerm(answer) || hasUnsafe(answer)) continue;
            const before = sentence.slice(0, b.index);
            const after = sentence.slice((b.index ?? 0) + (b[0] as string).length);
            const prompt = `${before}${CLOZE_GAP}${after}`;
            if (wordsIn(prompt).length < 4) continue;
            add('cloze', answer, prompt, sentence, block.line);
            break;
          }
        }
      }
    });
  }
  for (const row of tableRows) {
    items.push({
      line: row.line,
      run: () => {
        const [term, definition] = row.cells as [string, string];
        if (isGoodTerm(term) && !hasUnsafe(term) && wordsIn(definition).length >= 1) {
          add('definition', cleanTerm(term), trimDefinition(definition), `${term} — ${definition}`, row.line);
        }
      }
    });
  }
  items.sort((a, b) => a.line - b.line).forEach((item) => item.run());
  return cards;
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
 * Added cards whose term already exists (after normalisation) are skipped.
 */
export function applyCardEdits(cards: readonly StudyCard[], edits: CardEdits | undefined): StudyCard[] {
  if (!edits) return [...cards];
  const deleted = new Set(edits.deleted ?? []);
  const out: StudyCard[] = [];
  const seen = new Set<string>();
  for (const card of cards) {
    if (deleted.has(card.id)) continue;
    const change = edits.changed?.[card.id];
    const next = change && clean(change.term) && clean(change.definition)
      ? { ...card, term: clean(change.term), definition: clean(change.definition) }
      : card;
    seen.add(normalizeAnswer(plain(next.term)));
    out.push(next);
  }
  for (const added of edits.added ?? []) {
    const term = clean(added.term);
    const definition = clean(added.definition);
    const key = normalizeAnswer(plain(term));
    if (!term || !definition || !key || seen.has(key) || out.length >= MAX_CARDS) continue;
    seen.add(key);
    out.push({ id: addedCardId(term, definition), kind: 'definition', term, definition, context: '', line: 0 });
  }
  return out;
}
