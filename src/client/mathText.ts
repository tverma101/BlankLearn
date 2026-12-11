/**
 * Getting Markdown text ready for the math renderer, which reads any two
 * dollar signs as the ends of a formula. Pure: the same text gives the same
 * result, and code is never touched.
 */

/** Where each stretch of code begins and ends: fenced blocks and `inline`. */
function codeSpans(text: string): Array<[number, number]> {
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
  const math = /\\[([]|\$\$/.test(text) ? outsideCode(text, latexBrackets) : text;
  return keepMoney(math);
}
