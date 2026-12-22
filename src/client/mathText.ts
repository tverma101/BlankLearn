/**
 * Getting Markdown text ready for the math renderer, which reads any two
 * dollar signs as the ends of a formula. Pure: the same text gives the same
 * result, and code is never touched.
 */

import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import { unified } from 'unified';

const parser = unified().use(remarkParse).use(remarkGfm);
type Node = { type: string; children?: Node[]; position?: { start: { offset?: number }; end: { offset?: number } } };

/** Where each stretch of code begins and ends: fenced blocks and `inline`. */
function simpleCodeSpans(text: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  const fence = /^ {0,3}(?:(?:[-*+>]|\d+[.)]) +)*(`{3,}|~{3,})[^\n]*$/gm;
  let at = 0;
  for (let open = fence.exec(text); open; open = fence.exec(text)) {
    const marks = open[1] as string;
    const close = new RegExp(`^[ >]*${marks[0] === '~' ? '~' : '`'}{${marks.length},}[ \\t]*$`, 'gm');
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

/** Match the renderer's actual Markdown code syntax (including indented code,
 * containers and variable-length fences), rather than guessing where it ends. */
function structuralCodeSpans(text: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  const visit = (node: Node) => {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if ((node.type === 'code' || node.type === 'inlineCode') && start !== undefined && end !== undefined) {
      spans.push([start, end]);
      return;
    }
    node.children?.forEach(visit);
  };
  visit(parser.parse(text));
  return spans;
}

/** Could this line start indented or fenced code? Walk its possible leading Markdown
 * containers in any order, rather than assuming that quotes precede lists.
 * The test is deliberately conservative: the parser, not this scan, decides
 * whether the indentation really is code. Stop as soon as prose begins. */
function leadingCodeSyntax(line: string): 'indent' | 'fence' | null {
  let i = 0;
  while (i < line.length) {
    const start = i;
    while (line[i] === ' ' || line[i] === '\t') {
      if (line[i] === '\t') return 'indent';
      i += 1;
    }
    if (i - start >= 4) return 'indent';
    if (line[i] === '>') {
      i += 1;
      continue;
    }
    if (/[-+*]/.test(line[i] ?? '') && /[ \t]/.test(line[i + 1] ?? '')) {
      i += 1;
      continue;
    }
    // CommonMark ordered list markers allow up to nine decimal digits.
    const digits = i;
    while (i - digits < 9 && /[0-9]/.test(line[i] ?? '')) i += 1;
    if (i > digits && /[.)]/.test(line[i] ?? '') && /[ \t]/.test(line[i + 1] ?? '')) {
      i += 1;
      continue;
    }
    if (line.startsWith('~~~', i) || line.startsWith('```', i)) return 'fence';
    return null;
  }
  return null;
}

/** Existing fast scanner handles ordinary spans without parsing the note again.
 * Only ambiguous code syntax with potentially editable characters outside
 * the known spans needs the renderer's structural parser. This keeps long mixed
 * notes with ordinary fenced examples on the inexpensive path. */
function codeSpans(text: string): Array<[number, number]> {
  const spans = simpleCodeSpans(text);
  const candidates = /^[^\r\n]*(?:\$|\\[()[\]]|`{3,}|~{3,})[^\r\n]*/gm;
  let idx = 0;
  let uncoveredMath = false;
  let uncoveredFence = false;
  for (const candidate of text.matchAll(candidates)) {
    const at = candidate.index;
    while (idx < spans.length && spans[idx]![1] <= at) idx += 1;
    if (idx < spans.length && spans[idx]![0] <= at) continue;
    const syntax = leadingCodeSyntax(candidate[0]);
    const mayChange = /\$|\\[()[\]]/.test(candidate[0]);
    if (mayChange && syntax === 'indent') return structuralCodeSpans(text);
    if (mayChange) uncoveredMath = true;
    if (syntax === 'fence') uncoveredFence = true;
    // A quote may touch its fence (e.g. >~~~), so a fast-scanner miss
    // can leave literal maths markers further inside that block unprotected.
    if (uncoveredMath && uncoveredFence) return structuralCodeSpans(text);
  }
  return spans;
}

/** Dollar amounts ("$5 to $10", "$HOME and $PATH") keep their signs instead of turning into a formula. */
function escapeMoney(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] as string;
    if (ch === '\\') {
      out += text.slice(i, i + 2);
      i += 1;
      continue;
    }
    if (ch !== '$') {
      out += ch;
      continue;
    }
    if (text[i + 1] === '$') {
      // $$…$$ is always math.
      const end = text.indexOf('$$', i + 2);
      const stop = end < 0 ? text.length : end + 2;
      out += text.slice(i, stop);
      i = stop - 1;
      continue;
    }
    let j = i + 1;
    while (j < text.length && text[j] !== '$') j += text[j] === '\\' ? 2 : 1;
    const inside = text.slice(i + 1, j);
    if (j >= text.length || /\n[ \t]*\n/.test(inside)) {
      out += ch;
      continue;
    }
    const padded = /^\s/.test(inside) && /\s$/.test(inside);
    const money = !padded && (/\s$/.test(inside) || /\d/.test(text[j + 1] ?? ''));
    if (money) out += '\\$';
    else {
      out += text.slice(i, j + 1);
      i = j;
    }
  }
  return out;
}

const PARAGRAPH = String.raw`((?:(?!\n[ \t]*\n)[\s\S])+?)`;
const DISPLAY_LINE = /^(?:\\\[([^\n]+?)\\\]|\$\$([^$\n]+)\$\$)[ \t]*$/gm;
const DISPLAY = new RegExp(String.raw`(?<!\\)\\\[${PARAGRAPH}(?<!\\)\\\]`, 'g');
const INLINE = new RegExp(String.raw`(?<!\\)\\\(${PARAGRAPH}(?<!\\)\\\)`, 'g');
/** `\[a note\]` is an escaped bracket in Markdown; `\[x^2\]` is math. */
const isMath = (tex: string) => /[\\^_=+]|\d\s*[-*/<>]/.test(tex);

/** The \( … \) and \[ … \] some AI models write, as the dollar signs the renderer knows; a formula alone on a line is a display. */
const latexBrackets = (text: string) =>
  text
    .replace(DISPLAY_LINE, (all, a: string | undefined, b: string | undefined) => (b !== undefined || isMath(a ?? '') ? `$$\n${(b ?? a ?? '').trim()}\n$$` : all))
    .replace(DISPLAY, (all, tex: string) => (isMath(tex) ? `$$${tex}$$` : all))
    .replace(INLINE, (_all, tex: string) => `$${tex.trim()}$`);

function outsideCode(text: string, change: (part: string) => string): string {
  let out = '';
  let at = 0;
  for (const [from, to] of codeSpans(text)) {
    out += change(text.slice(at, from)) + text.slice(from, to);
    at = to;
  }
  return out + change(text.slice(at));
}

/** Markdown with money left as money. */
export const keepMoney = (text: string): string => (text.includes('$') ? outsideCode(text, escapeMoney) : text);

/** The same for AI-written Markdown, which may also use LaTeX's own brackets. */
export function aiMarkdown(text: string): string {
  const hasBrackets = /\\[([]|\$\$/.test(text);
  if (!hasBrackets) return keepMoney(text);
  return outsideCode(text, (part) => escapeMoney(latexBrackets(part)));
}
