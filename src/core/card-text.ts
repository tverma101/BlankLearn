/**
 * Text normalization shared by card identity, definition recognition and
 * extraction safety checks. Keep this module dependency-free so every card
 * layer can use the same definition of "plain text".
 */

export const stripEmphasis = (s: string) =>
  s
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(^|[^*\w])[*_]([^*_]+)[*_](?=[^*\w]|$)/g, '$1$2');

export const plain = (s: string) => stripEmphasis(s).replace(/\s+/g, ' ').trim();

/**
 * Explicit term alternatives. "or" and ";" always mark alternatives.
 * A slash alone is ambiguous: fractions and units are whole answers. Keep
 * conventional abbreviation/formula aliases (ATP/adenosine triphosphate,
 * H₂O / water, NAD+ / NADH) and spaced multiword names (Glycolysis / glucose
 * splitting); for two ordinary single-word names, use "or" or ";" instead.
 * An element symbol names its element (Na / sodium, H⁺ / proton), and two
 * multiword names are aliases with or without spaces around the slash.
 * Only a spaced lowercase "or" separates: fight-or-flight and Odds ratio (OR)
 * are one name each.
 * This is a syntactic convention, not a semantic synonym or equation parser.
 */
export function termAlternativeParts(text: string): string[] {
  const compactName = (name: string) => {
    const n = name.normalize('NFKC');
    // An abbreviation or chemistry formula, not one short unit/variable.
    return /^(?:(?:[A-Z][a-z]?\d*){2,}|[A-Z][a-z]?\d+)[+-]?$/.test(n);
  };
  // One element symbol, optionally charged. Only an alias beside a written-out name.
  const symbolName = (name: string) => /^[A-Z][a-z]?[+-]?$/.test(name.normalize('NFKC'));
  const wordName = (name: string) => /^\p{L}[\p{L}\p{M}]*(?:\s+\p{L}[\p{L}\p{M}]*)*$/u.test(name);
  const longWord = (name: string) => wordName(name) && /\p{L}{4}/u.test(name);
  const multiword = (name: string) => /\p{L}\s+\p{L}/u.test(name);
  return text.split(/\s*;\s*|\s+or\s+/).flatMap((part) => {
    const names = part.trim().split(/\s*\/\s*/);
    if (names.length < 2 || names.some((name) => !compactName(name) && !symbolName(name) && !wordName(name))) return [part];
    const compactAlias = names.some(compactName) && names.every((name) => compactName(name) || /\p{L}{4}/u.test(name));
    const symbolAlias = names.some(symbolName) && names.some(longWord) && names.every((name) => symbolName(name) || compactName(name) || longWord(name));
    const spacedMultiword = part.split(/\s+\/\s+/).length === names.length && names.some(multiword);
    return compactAlias || symbolAlias || spacedMultiword || names.every(multiword) ? names : [part];
  }).filter(Boolean);
}

/**
 * Literal text spans: fenced code, inline code, and dollar math. Inline spans
 * are found in one left-to-right pass because whichever marker opens first
 * wins; this also keeps dollar currency out of math using the renderer's rule.
 */
export function literalSpans(text: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  const fence = /^ {0,3}(?:(?:[-*+>]|\d+[.)]) +)*(`{3,}|~{3,})[^\n]*$/gm;
  for (let open = fence.exec(text); open; open = fence.exec(text)) {
    const marks = open[1] as string;
    const close = new RegExp(`^[ >]*${marks[0] === '~' ? '~' : '`'}{${marks.length},}[ \t]*$`, 'gm');
    close.lastIndex = fence.lastIndex;
    const end = close.exec(text) ? close.lastIndex : text.length;
    ranges.push([open.index, end]);
    fence.lastIndex = end;
  }

  const scanInline = (from: number, to: number) => {
    let i = from;
    while (i < to) {
      if (text[i] === '\\') {
        i += 2;
        continue;
      }
      if (text[i] === '`') {
        let runLength = 0;
        while (text[i + runLength] === '`') runLength += 1;
        let close = -1;
        for (let at = i + runLength; at < to; ) {
          if (text[at] !== '`') {
            at += 1;
            continue;
          }
          let runEnd = at;
          while (runEnd < to && text[runEnd] === '`') runEnd += 1;
          // Only a backtick run of the same length closes the span; a longer
          // run (such as the two literal backticks inside `` `a `` b` ``) is
          // content, never the start of its closer.
          if (runEnd - at === runLength) {
            close = runEnd;
            break;
          }
          at = runEnd;
        }
        // Inline code stops at a blank line.
        if (close > 0 && close <= to && !/\n[ \t]*\n/.test(text.slice(i, close))) {
          ranges.push([i, close]);
          i = close;
          continue;
        }
        i += runLength;
        continue;
      }
      if (text[i] === '$') {
        if (text[i + 1] === '$') {
          let close = -1;
          for (let at = i + 2; at < to - 1; at += 1) {
            if (text[at] === '\\') {
              at += 1;
              continue;
            }
            if (text.startsWith('$$', at)) {
              close = at + 2;
              break;
            }
          }
          if (close > 0 && close <= to) {
            ranges.push([i, close]);
            i = close;
            continue;
          }
          i += 2;
          continue;
        }
        let end = i + 1;
        while (end < to && text[end] !== '$') end += text[end] === '\\' ? 2 : 1;
        const inside = text.slice(i + 1, end);
        if (end < to && !/\n[ \t]*\n/.test(inside)) {
          const padded = /^\s/.test(inside) && /\s$/.test(inside);
          const money = !padded && (/\s$/.test(inside) || /\d/.test(text[end + 1] ?? ''));
          if (!money) {
            ranges.push([i, end + 1]);
            i = end + 1;
            continue;
          }
        }
      }
      i += 1;
    }
  };

  let at = 0;
  for (const [from, to] of [...ranges].sort((a, b) => a[0] - b[0])) {
    scanInline(at, from);
    at = to;
  }
  scanInline(at, text.length);
  return ranges.sort((a, b) => a[0] - b[0]);
}

/** End offset after a Markdown inline image starting at `at`, or -1. */
function imageEnd(text: string, at: number): number {
  if (!text.startsWith('![', at)) return -1;
  let brackets = 0;
  let closeBracket = -1;
  for (let i = at + 1; i < text.length; i += 1) {
    if (text[i] === '\\') {
      i += 1;
      continue;
    }
    if (text[i] === '[') brackets += 1;
    else if (text[i] === ']') {
      brackets -= 1;
      if (brackets === 0) {
        closeBracket = i;
        break;
      }
    }
  }
  if (closeBracket < 0 || text[closeBracket + 1] !== '(') return -1;
  let parens = 0;
  for (let i = closeBracket + 1; i < text.length; i += 1) {
    if (text[i] === '\\') {
      i += 1;
      continue;
    }
    if (text[i] === '(') parens += 1;
    else if (text[i] === ')') {
      parens -= 1;
      if (parens === 0) return i + 1;
    }
  }
  return -1;
}

/** Remove image syntax from a segment already known to be outside code and math. */
function stripImagesOutsideSpans(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '\\') {
      out += text.slice(i, i + 2);
      i += 1;
      continue;
    }
    const end = text[i] === '!' ? imageEnd(text, i) : -1;
    if (end < 0) {
      out += text[i];
      continue;
    }
    const before = out[out.length - 1] ?? '';
    const after = text[end] ?? '';
    // Images occupy visual space; removing one must not join surrounding words.
    if (before && after && !/\s/.test(before) && !/\s/.test(after) && !text.startsWith('![', end)) out += ' ';
    i = end - 1;
  }
  return out;
}

/**
 * Markdown image syntax is visual content, not typeable answer text. Code,
 * math, and backslash-escaped image-looking text are literal and stay intact.
 */
export const stripMarkdownImages = (s: string) => {
  const ranges = literalSpans(s);
  let out = '';
  let at = 0;
  for (const [from, to] of ranges) {
    out += stripImagesOutsideSpans(s.slice(at, from)) + s.slice(from, to);
    at = to;
  }
  return out + stripImagesOutsideSpans(s.slice(at));
};

const TYPEABLE = /[\p{L}\p{N}]/u;

type CardSides = { kind?: string; term: string; definition: string; quiz?: { choices: string[]; answer: number } };

const ENDS_AS_QUESTION = /[?？؟]["'”’»)\]*_\s]*$/;

/**
 * Whether a card's term is a question its definition answers, from a quiz or
 * the learner's own. A question for a question is a phrase and its
 * translation, and one lone word with a question mark is a term.
 */
export const asksQuestion = (card: CardSides): boolean => {
  if (card.kind === 'cloze') return false;
  if (card.quiz) return true;
  const term = card.term.trim();
  return ENDS_AS_QUESTION.test(term) && (/\S\s+\S/.test(term) || term.endsWith('？')) && !ENDS_AS_QUESTION.test(card.definition);
};

/** The definition side as an answer: a quiz card's right choice, without its explanation. */
export const definitionAnswer = (card: CardSides): string => card.quiz?.choices[card.quiz.answer] ?? card.definition;

/**
 * Cards recalled by giving the definition instead of the term: a question is
 * asked and answered, never the other way round, and an image occlusion card
 * is only a picture on the term side, so its label is typed.
 */
export const recallsDefinition = (card: CardSides): boolean => {
  if (card.kind === 'cloze') return false;
  if (asksQuestion(card)) return true;
  const term = stripMarkdownImages(card.term);
  // Only a term that is images and nothing else: a symbol term such as `+` is still typed.
  return term !== card.term && term.trim() === '' && TYPEABLE.test(stripMarkdownImages(card.definition));
};

export const wordsIn = (s: string) => plain(s).split(' ').filter(Boolean);

/** Card text on one line. */
export const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

/** Learner-supplied card text with its whitespace collapsed, except inside a fenced code block, where line breaks matter. */
export const clean = (s: string) =>
  s.includes('```')
    ? s
        .split(/(?:^|\n)[ \t]*(```[^\n`]*\n[\s\S]*?\n[ \t]*```)[ \t]*(?=\n|$)/)
        .map((part, i) => (i % 2 ? part : oneLine(part)))
        .filter(Boolean)
        .join('\n')
    : oneLine(s);

/** Markup that cannot be the prose content of an inferred card. */
export const hasUnsafe = (s: string) => /`|\$|https?:\/\/|<[a-z/]/i.test(s);
