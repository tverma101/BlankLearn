/**
 * What the note editor hides and styles in one line of Markdown: the marks
 * around bold, italic, struck, code and linked words, and what the line opens
 * with. Places are offsets in the line, so the note's own text never changes.
 * The rules follow the Read view's parser: a mark is only hidden when Read
 * would hide it too.
 */
export type SpanKind = 'bold' | 'italic' | 'strike' | 'code' | 'link' | 'image' | 'math' | 'escape';
/** `from`–`to` is the whole span; its words are between `open` and `close`. */
export type Span = { kind: SpanKind; from: number; open: number; close: number; to: number; url?: string };

const PUNCT = /[\p{P}\p{S}]/u;
const ESCAPED = /\\[!-/:-@[-`{-~]/y;
const LINK = /!?\[((?:\\.|[^\]\\\n])*)\]\((<[^<>\n]*>|[^()\s<]*(?:\([^()\s]*\)[^()\s]*)*)(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*\)/y;
const MATH = /(\$\$?)(?!\$)[^$]+?\1(?!\$)/y;
const PLAIN = /https?:\/\/[^\s<>)\]]+|<[^<>\s][^<>\n]*>/y;

/** Whether what stands between two dollar signs is only words between amounts ("$5 to $10", "$HOME and $PATH"), by what comes after the second. Read goes by this too. */
export const isMoney = (inside: string, after: string | undefined): boolean =>
  /\s$/.test(inside) ? !/^\s/.test(inside) : /\d/.test(after ?? '');

const at = (re: RegExp, text: string, i: number): RegExpExecArray | null => {
  re.lastIndex = i;
  return re.exec(text);
};
const runLength = (text: string, i: number, to: number): number => {
  let n = 1;
  while (i + n < to && text[i + n] === text[i]) n += 1;
  return n;
};
const space = (ch: string | undefined): boolean => ch === undefined || /\s/.test(ch);

/** Anything the scan steps over whole, or null: escapes, code, maths, links, addresses. */
function solid(text: string, i: number, to: number): Span | { kind?: undefined; to: number } | null {
  const ch = text[i];
  const fits = (match: RegExpExecArray | null) => (match && i + match[0].length <= to ? match : null);
  if (ch === '\\') return fits(at(ESCAPED, text, i)) ? { kind: 'escape', from: i, open: i + 1, close: i + 2, to: i + 2 } : null;
  if (ch === '`') {
    const n = runLength(text, i, to);
    for (let j = i + n; j < to; j += 1) {
      if (text[j] !== '`') continue;
      const m = runLength(text, j, to);
      if (m === n) return { kind: 'code', from: i, open: i + n, close: j, to: j + n };
      j += m - 1;
    }
    return { to: i + n };
  }
  if (ch === '$') {
    const math = fits(at(MATH, text, i));
    if (math && math[1] === '$' && isMoney(math[0].slice(1, -1), text[i + math[0].length])) return { to: i + 1 };
    if (math) return { kind: 'math', from: i, open: i, close: i + math[0].length, to: i + math[0].length };
    return { to: i + runLength(text, i, to) };
  }
  if (ch === '[' || (ch === '!' && text[i + 1] === '[')) {
    const link = fits(at(LINK, text, i));
    if (link) {
      const image = ch === '!';
      const open = i + (image ? 2 : 1);
      return { kind: image ? 'image' : 'link', from: i, open, close: open + link[1].length, to: i + link[0].length, url: link[2].replace(/^<|>$/g, '') };
    }
  }
  if (ch === 'h' || ch === '<') {
    const plain = fits(at(PLAIN, text, i));
    if (plain) return { to: i + plain[0].length };
  }
  return null;
}

/** Whether a run of marks can open or close, by what stands on either side of it (CommonMark's flanking rules). */
function flanks(text: string, i: number, n: number): { opens: boolean; closes: boolean } {
  const before = text[i - 1];
  const after = text[i + n];
  const left = !space(after) && (!PUNCT.test(after!) || space(before) || PUNCT.test(before!));
  const right = !space(before) && (!PUNCT.test(before!) || space(after) || PUNCT.test(after!));
  if (text[i] !== '_') return { opens: left, closes: right };
  return { opens: left && (!right || PUNCT.test(before!)), closes: right && (!left || PUNCT.test(after!)) };
}

/** A run of marks not yet paired: what is left of it is between `lo` and `hi`. */
type Run = { mark: string; lo: number; hi: number; opens: boolean; closes: boolean };

/**
 * The spans of one line, or of part of it, in reading order with outer ones
 * first. Marks pair up the way CommonMark pairs them, so "***a** b*" and stray
 * stars come out as they do in Read.
 */
export function inlineSpans(text: string, from = 0, to = text.length): Span[] {
  const spans: Span[] = [];
  const runs: Run[] = [];
  for (let i = from; i < to; ) {
    const whole = solid(text, i, to);
    if (whole) {
      if (whole.kind) spans.push(whole);
      if (whole.kind === 'link') spans.push(...inlineSpans(text, whole.open, whole.close));
      i = whole.to;
      continue;
    }
    const mark = text[i];
    if (mark !== '*' && mark !== '_' && mark !== '~') {
      i += 1;
      continue;
    }
    const n = runLength(text, i, to);
    if (mark !== '~' || n < 3) runs.push({ mark, lo: i, hi: i + n, ...flanks(text, i, n) });
    i += n;
  }
  for (let c = 0; c < runs.length; c += 1) {
    const closer = runs[c];
    for (let o = c - 1; closer.closes && closer.hi > closer.lo && o >= 0; o -= 1) {
      const opener = runs[o];
      const left = opener.hi - opener.lo;
      const right = closer.hi - closer.lo;
      if (opener.mark !== closer.mark || !opener.opens || !left) continue;
      if (closer.mark === '~' ? left !== right : (opener.closes || closer.opens) && right % 3 && !((left + right) % 3)) continue;
      const size = left > 1 && right > 1 ? 2 : 1;
      const kind = closer.mark === '~' ? 'strike' : size === 2 ? 'bold' : 'italic';
      spans.push({ kind, from: opener.hi - size, open: opener.hi, close: closer.lo, to: closer.lo + size });
      opener.hi -= size;
      closer.lo += size;
      // Marks between the two can no longer pair with anything outside them.
      for (let k = o + 1; k < c; k += 1) runs[k].hi = runs[k].lo;
      o += 1;
    }
  }
  return spans.sort((a, b) => a.from - b.from || b.to - a.to);
}

/** What a line opens with. `to` is where its words start; `quote` is where a quote's marks end (0 without one). */
export type Lead = {
  kind: 'text' | 'heading' | 'bullet' | 'number' | 'task' | 'rule';
  quote: number;
  /** Spaces before the mark. */
  indent: number;
  from: number;
  to: number;
  level?: number;
  number?: number;
  checked?: boolean;
  /** The mark itself: "-", "2.", "##". */
  mark?: string;
};

const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;

export function lineLead(line: string): Lead {
  const quote = /^ {0,3}>[ \t]?(?:[ \t]*>[ \t]?)*/.exec(line)?.[0].length ?? 0;
  const rest = line.slice(quote);
  const base = { quote, indent: 0, from: quote, to: quote };
  if (RULE.test(rest)) return { ...base, kind: 'rule', to: line.length };
  const heading = /^( {0,3})(#{1,6})(?:[ \t]+|$)/.exec(rest);
  if (heading) return { kind: 'heading', quote, indent: heading[1].length, from: quote, to: quote + heading[0].length, level: heading[2].length, mark: heading[2] };
  const item = /^([ \t]*)([-*+]|\d{1,9}[.)])(?:[ \t]+|$)(?:\[([ xX])\](?:[ \t]+|$))?/.exec(rest);
  if (!item) return { ...base, kind: 'text' };
  // A lone "-" is not a bullet until its space is typed.
  if (item[0] === rest && !/[ \t]$/.test(rest)) return { ...base, kind: 'text' };
  const shared = { quote, indent: item[1].length, from: quote, to: quote + item[0].length, mark: item[2] };
  if (item[3] !== undefined) return { ...shared, kind: 'task', checked: item[3] !== ' ', number: /\d/.test(item[2]) ? parseInt(item[2], 10) : undefined };
  return /\d/.test(item[2]) ? { ...shared, kind: 'number', number: parseInt(item[2], 10) } : { ...shared, kind: 'bullet' };
}

export type BlockKind = 'code' | 'math';
/** A fenced block, by its first and last line. */
export type FencedBlock = { kind: BlockKind; first: number; last: number; closed: boolean };
export type NoteBlocks = {
  /** Lines that hold no Markdown: indented or fenced code, or a block of maths, their own marks included. */
  kinds: (BlockKind | null)[];
  fenced: FencedBlock[];
  /** For a line in such a block: what it stands behind in the note, a list item's indent or a quote's marks. */
  behind: string[];
};

const FENCE = /^ {0,3}(`{3,}|~{3,}|\${2,})(.*)$/;
const QUOTE = /^ {0,3}> ?/;
const ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])( +|$)/;
const indentOf = (text: string): number => /^ */.exec(text)![0].length;

/** Tabs as the spaces they stand for, and the place in the line each character came from. */
function spaced(line: string): { text: string; from: (at: number) => number } {
  if (!line.includes('\t')) return { text: line, from: (at) => at };
  let text = '';
  const places: number[] = [];
  for (let i = 0; i < line.length; i += 1) {
    const part = line[i] === '\t' ? ' '.repeat(4 - (text.length % 4)) : line[i];
    for (let k = 0; k < part.length; k += 1) places.push(i);
    text += part;
  }
  return { text, from: (at) => places[at] ?? line.length };
}

/**
 * The blocks of code and maths, found the way Read's parser does: a block can
 * stand in a list item or a quote, at any depth, and ends where that does.
 */
export function noteBlocks(lines: readonly string[]): NoteBlocks {
  const kinds: NoteBlocks['kinds'] = [];
  const fenced: FencedBlock[] = [];
  const behind: string[] = [];
  /** The quotes and list items around the line; an item by how far its words are indented. */
  let around: { quote: boolean; width: number; empty?: boolean }[] = [];
  let open: { mark: string; block: FencedBlock } | null = null;
  /** The line before was words, which indented ones only carry on. */
  let words = false;
  /** The line before was indented code, which a list can't break into either. */
  let indented = false;

  lines.forEach((line, n) => {
    const { text, from } = spaced(line);
    const inCode = indented;
    let busy = words || inCode;
    indented = false;
    let at = 0;
    let depth = 0;
    const rest = () => text.slice(at);
    const set = (kind: BlockKind | null) => {
      kinds.push(kind);
      behind.push(kind ? line.slice(0, from(at)).replace(/[^>\s]/g, ' ') : '');
    };

    for (; depth < around.length; depth += 1) {
      const outer = around[depth];
      const left = rest();
      if (outer.quote) {
        const mark = QUOTE.exec(left);
        if (!mark) break;
        at += mark[0].length;
      } else if (!left.trim()) {
        if (outer.empty) break;
        at = Math.min(text.length, at + outer.width);
      } else if (indentOf(left) >= outer.width) {
        outer.empty = false;
        at += outer.width;
      } else break;
    }

    if (open) {
      if (depth === around.length) {
        const mark = FENCE.exec(rest());
        open.block.last = n;
        set(open.block.kind);
        if (mark && mark[1][0] === open.mark[0] && mark[1].length >= open.mark.length && !mark[2].trim()) {
          open.block.closed = true;
          open = null;
        }
        return;
      }
      open = null;
    }

    for (;;) {
      const left = rest();
      if (!left.trim() || indentOf(left) > 3) break;
      const quote = QUOTE.exec(left);
      const item = quote || RULE.test(left) ? null : ITEM.exec(left);
      if (!quote && !item) break;
      const bare = item !== null && !left.slice(item[0].length).trim();
      // Among words, only a list that starts at 1 and says something is a list.
      if (item && busy && depth === around.length && (bare || (/\d/.test(item[2]) && parseInt(item[2], 10) !== 1))) break;
      const mark = item ? item[1].length + item[2].length : 0;
      const width = item ? mark + (bare || item[3].length > 4 ? 1 : item[3].length) : 0;
      around = [...around.slice(0, depth), { quote: Boolean(quote), width, empty: bare }];
      depth += 1;
      at = Math.min(text.length, at + (quote ? quote[0].length : width));
      words = false;
      busy = false;
    }

    const left = rest();
    const mark = FENCE.exec(left);
    const fence = mark && (mark[1][0] === '~' || !mark[2].includes(mark[1][0])) ? mark[1] : null;
    const heading = /^ {0,3}#{1,6}(?: |$)/.test(left);
    // A row of "-" or "=" right under words makes them a heading.
    const underline = words && depth === around.length && /^ {0,3}(?:-+|=+) *$/.test(left);
    const plain = Boolean(left.trim()) && !fence && !heading && !underline && !RULE.test(left);
    const outside = depth < around.length;
    if (outside) {
      // Words right under a quote's or an item's words still belong to it.
      if (words && plain) return set(null);
      around = around.slice(0, depth);
      words = false;
    }
    if (fence) {
      const block: FencedBlock = { kind: fence[0] === '$' ? 'math' : 'code', first: n, last: n, closed: false };
      fenced.push(block);
      open = { mark: fence, block };
      words = false;
      return set(block.kind);
    }
    if (left.trim() && !words && indentOf(left) > 3) {
      indented = !outside;
      return set('code');
    }
    // An empty line does not end indented code.
    if (!left.trim()) indented = inCode;
    words = plain;
    set(null);
  });
  return { kinds, fenced, behind };
}

export const blockLines = (lines: readonly string[]): NoteBlocks['kinds'] => noteBlocks(lines).kinds;
