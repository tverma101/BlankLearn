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
 * Where each stretch of code begins and ends: fenced blocks and inline spans.
 * Image syntax inside either one is literal text, never an image.
 */
function codeSpans(text: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  const fence = /^ {0,3}(?:(?:[-*+>]|\d+[.)]) +)*(`{3,}|~{3,})[^\n]*$/gm;
  let at = 0;
  for (let open = fence.exec(text); open; open = fence.exec(text)) {
    const marks = open[1] as string;
    const close = new RegExp(`^[ >]*${marks[0] === '~' ? '~' : '`'}{${marks.length},}[ \t]*$`, 'gm');
    close.lastIndex = fence.lastIndex;
    const end = close.exec(text) ? close.lastIndex : text.length;
    spans.push([open.index, end]);
    fence.lastIndex = end;
  }
  const inline = /(?<!`)(`+)(?!`)/g;
  const out: Array<[number, number]> = [];
  for (const [from, to] of [...spans, [text.length, text.length] as [number, number]]) {
    inline.lastIndex = at;
    for (let open = inline.exec(text); open && open.index < from; open = inline.exec(text)) {
      if (text[open.index - 1] === '\\') continue;
      const run = open[1] as string;
      let end = -1;
      for (let i = text.indexOf(run, inline.lastIndex); i >= 0 && i < from; i = text.indexOf(run, i + 1)) {
        if (text[i - 1] !== '`' && text[i + run.length] !== '`') {
          end = i + run.length;
          break;
        }
        while (text[i + 1] === '`') i += 1;
      }
      // Inline code stops at a blank line.
      if (end < 0 || /\n[ \t]*\n/.test(text.slice(open.index, end))) continue;
      out.push([open.index, end]);
      inline.lastIndex = end;
    }
    if (to > from) out.push([from, to]);
    at = to;
  }
  return out;
}

/** Dollar math spans, using the same currency rule as the card renderer. */
function mathSpans(text: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '\\') {
      i += 1;
      continue;
    }
    if (text[i] !== '$') continue;
    if (text[i + 1] === '$') {
      const end = text.indexOf('$$', i + 2);
      if (end >= 0) {
        spans.push([i, end + 2]);
        i = end + 1;
      }
      continue;
    }
    let end = i + 1;
    while (end < text.length && text[end] !== '$') end += text[end] === '\\' ? 2 : 1;
    const inside = text.slice(i + 1, end);
    if (end >= text.length || /\n[ \t]*\n/.test(inside)) continue;
    const padded = /^\s/.test(inside) && /\s$/.test(inside);
    const money = !padded && (/\s$/.test(inside) || /\d/.test(text[end + 1] ?? ''));
    if (!money) {
      spans.push([i, end + 1]);
      i = end;
    }
  }
  return spans;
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
  const ranges: Array<[number, number]> = [];
  let at = 0;
  for (const [from, to] of codeSpans(s)) {
    ranges.push(...mathSpans(s.slice(at, from)).map(([a, b]) => [a + at, b + at] as [number, number]), [from, to]);
    at = to;
  }
  ranges.push(...mathSpans(s.slice(at)).map(([a, b]) => [a + at, b + at] as [number, number]));
  ranges.sort((a, b) => a[0] - b[0]);

  let out = '';
  at = 0;
  for (const [from, to] of ranges) {
    out += stripImagesOutsideSpans(s.slice(at, from)) + s.slice(from, to);
    at = to;
  }
  return out + stripImagesOutsideSpans(s.slice(at));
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
