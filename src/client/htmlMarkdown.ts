/**
 * Formatted text from the clipboard (a web page, Google Docs, Word) as the
 * note's Markdown: headings, bold, lists, links, tables and code are kept;
 * fonts, colours and layout are not.
 *
 * The HTML is untrusted. DOMParser's document is inert: nothing in it loads or
 * runs. That ends the moment a node is moved or copied into the page's own
 * document (an <img onerror> fires even when it is never shown), so nodes here
 * are only read, or cloned within their own document.
 */
import { inlineSpans, lineLead } from './noteSpans';

/** `heading`: a heading is already bold, so nothing in it is marked bold. */
type Marks = { bold: boolean; italic: boolean; strike: boolean; heading?: boolean };
const NONE: Marks = { bold: false, italic: false, strike: false };
const SKIP = new Set(['STYLE', 'SCRIPT', 'HEAD', 'TITLE', 'META', 'LINK', 'TEMPLATE', 'NOSCRIPT', 'SVG', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'IFRAME', 'O:P']);
const BLOCK = 'address,article,aside,blockquote,dd,details,div,dl,dt,figure,footer,h1,h2,h3,h4,h5,h6,header,hr,li,main,nav,ol,p,pre,section,table,ul';
/** What starts and ends a line of its own, a table's parts included. */
const LINE = `${BLOCK},tr,td,th`;
/** Deep enough for any real page; past it a hostile one would only use up the stack. */
const MAX_DEPTH = 120;

/** What an element adds to the words in it. Google Docs writes weight as a style, and wraps everything in a <b> that is not bold. */
function marksOf(el: HTMLElement, on: Marks): Marks {
  const tag = el.tagName;
  const { fontWeight, fontStyle, textDecoration } = el.style;
  const weight = fontWeight === 'normal' ? 400 : fontWeight === 'bold' ? 700 : Number(fontWeight) || 0;
  return {
    bold: !on.heading && (weight ? weight >= 600 : on.bold || tag === 'B' || tag === 'STRONG'),
    italic: fontStyle ? fontStyle !== 'normal' : on.italic || tag === 'I' || tag === 'EM',
    strike: on.strike || tag === 'S' || tag === 'DEL' || tag === 'STRIKE' || /line-through/.test(textDecoration),
    heading: on.heading
  };
}

/** `code` is a whole block of code, for where there is room for its lines; `text` is the same in one line. */
type Run = Marks & { text: string; raw?: boolean; code?: string };
const BREAK: Run = { ...NONE, text: '\n', raw: true };

/** Code as written, where some pages end a line with a <br>. */
function codeText(el: Element): string {
  const copy = el.cloneNode(true) as Element;
  copy.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
  return (copy.textContent ?? '').replace(/\n+$/, '');
}
const inlineCode = (code: string): string => {
  const text = code.replace(/\s+/g, ' ').trim();
  return text.includes('`') ? `\`\` ${text} \`\`` : `\`${text}\``;
};
function fenced(code: string): string {
  const fence = '`'.repeat(Math.max(3, ...[...code.matchAll(/`+/g)].map((m) => m[0].length + 1)));
  return `${fence}\n${code}\n${fence}`;
}

const address = (url: string): string => {
  const clean = url.trim().replace(/[<>\n]/g, '');
  return /[\s()]/.test(clean) ? `<${clean}>` : clean;
};

function runsOf(node: Node, on: Marks, depth: number, out: Run[]): void {
  for (const child of node.childNodes) runOf(child, on, depth, out);
}

function runOf(child: Node, on: Marks, depth: number, out: Run[]): void {
  if (child.nodeType === Node.TEXT_NODE) {
    const text = (child.textContent ?? '').replace(/[\s\u00a0]+/g, ' ');
    if (text) out.push({ ...on, text });
    return;
  }
  if (!(child instanceof HTMLElement) || SKIP.has(child.tagName.toUpperCase()) || depth > MAX_DEPTH) return;
  if (child.tagName === 'BR') out.push(BREAK);
  else if (child.tagName === 'IMG') {
    const src = child.getAttribute('src') ?? '';
    if (/^https?:/i.test(src)) out.push({ ...NONE, text: `![${(child.getAttribute('alt') ?? '').replace(/[[\]\\\n]/g, ' ').trim()}](${address(src)})`, raw: true });
  } else if (child.tagName === 'PRE') {
    const code = codeText(child);
    if (code.trim()) out.push(BREAK, { ...NONE, text: inlineCode(code), raw: true, code }, BREAK);
  } else if (child.tagName === 'CODE' || child.tagName === 'KBD' || child.tagName === 'SAMP') {
    if (child.textContent?.trim()) out.push({ ...on, text: inlineCode(child.textContent), raw: true });
  } else if (child.tagName === 'A' && /^(?:https?|mailto):/i.test(child.getAttribute('href') ?? '')) {
    const inner: Run[] = [];
    runsOf(child, { ...NONE, heading: on.heading }, depth + 1, inner);
    const label = inline(inner).replace(/\s*\n\s*/g, ' ').trim();
    if (label) out.push({ ...marksOf(child, on), text: label.startsWith('![') ? label : `[${label}](${address(child.getAttribute('href')!)})`, raw: true });
  } else if (child.matches(LINE)) {
    // Two paragraphs in one list item or cell: their words must not run together.
    out.push(BREAK);
    runsOf(child, marksOf(child, on), depth + 1, out);
    out.push(BREAK);
  } else runsOf(child, marksOf(child, on), depth + 1, out);
}

/** Words that would read as marks are written so that they stay words. */
const plain = (text: string): string => (inlineSpans(text).length ? text.replace(/[\\`*_~$[\]]/g, '\\$&') : text);

/** Runs written out with their marks, spaces kept outside them. */
function inline(runs: readonly Run[]): string {
  const joined: Run[] = [];
  for (const run of runs) {
    const last = joined[joined.length - 1];
    const blank = !run.text.trim();
    if (last && !last.raw && !run.raw && (blank || (last.bold === run.bold && last.italic === run.italic && last.strike === run.strike))) last.text += run.text;
    else joined.push({ ...run });
  }
  return joined
    .map(({ text, raw, bold, italic, strike }) => {
      const words = text.trim();
      if (!words) return text;
      const mark = `${strike ? '~~' : ''}${bold ? '**' : ''}${italic ? '*' : ''}`;
      const start = text.slice(0, text.length - text.trimStart().length);
      const end = text.slice(text.trimEnd().length);
      return `${start}${mark}${raw ? words : plain(words)}${[...mark].reverse().join('')}${end}`;
    })
    .join('')
    .replace(/ *\n */g, '\n')
    .replace(/ {2,}/g, ' ')
    .trim();
}

const words = (node: Node, on: Marks, depth: number): string => {
  const runs: Run[] = [];
  runsOf(node, on, depth, runs);
  return inline(runs);
};

/**
 * A table's cells in their true columns. A merged cell's words go where it
 * starts and the rest of it is left empty, as spreadsheets do; a row or column
 * that is only ever the rest of merged cells is dropped.
 */
function grid(el: HTMLElement): string[][] {
  const rows: string[][] = [];
  const starts = new Set<number>();
  /** For each column, how many more rows a cell from above reaches down. */
  let down: number[] = [];
  let group: Element | null = null;
  for (const tr of el.querySelectorAll('tr')) {
    if (tr.closest('table') !== el) continue;
    // A cell can't reach out of its own part of the table.
    if (tr.parentElement !== group) down = [];
    group = tr.parentElement;
    const row: string[] = [];
    const reach = down.map((left) => Math.max(0, left - 1));
    let column = 0;
    for (const cell of tr.children) {
      if (!/^T[HD]$/.test(cell.tagName)) continue;
      while (down[column] > 0) column += 1;
      const span = (name: string, most: number) => { const n = parseInt(cell.getAttribute(name) ?? '', 10); return n >= 0 ? Math.min(n, most) : 1; };
      starts.add(column);
      row[column] = words(cell, NONE, 0).replace(/\s*\n\s*/g, ' ').replace(/(?<!\\)\|/g, '\\|');
      const below = (span('rowspan', 65534) || 65535) - 1;
      for (const end = column + (span('colspan', 1000) || 1); column < end; column += 1) reach[column] = below;
    }
    down = reach;
    if (row.length) rows.push(row);
  }
  const columns = [...starts].sort((a, b) => a - b);
  return rows.map((row) => columns.map((column) => row[column] ?? ''));
}

function table(el: HTMLElement): string {
  const rows = grid(el);
  const width = rows[0]?.length ?? 0;
  // A one-cell table is only page layout.
  if (width < 2) return rows.map((row) => row[0]).filter(Boolean).join('\n\n');
  const line = (row: readonly string[]) => `| ${row.join(' | ')} |`;
  return [line(rows[0]), `|${' --- |'.repeat(width)}`, ...rows.slice(1).map(line)].join('\n');
}

/** Words that would open a line as a list or a heading, kept as words. */
const asWords = (line: string): string => (lineLead(line).to > 0 && !line.startsWith('\\') ? line.replace(/^(\s*\d*)/, '$1\\') : line);

/** A list item's words after its mark. A block of code in it keeps its lines, indented to stay in the item. */
function itemOf(node: Node, on: Marks, task: string, indent: string, depth: number): string {
  const oneLine = (some: readonly Run[]) => inline(some).replace(/\s*\n\s*/g, ' ');
  const runs: Run[] = [];
  runsOf(node, on, depth, runs);
  const parts: string[] = [];
  let from = 0;
  const say = (to: number) => {
    const text = oneLine(runs.slice(from, to));
    if (text || !parts.length) parts.push(parts.length ? asWords(text) : text);
  };
  runs.forEach((run, i) => {
    if (run.code === undefined) return;
    say(i);
    parts.push(fenced(run.code));
    from = i + 1;
  });
  say(runs.length);
  // A checkbox is only one with words right after it.
  if (task && !parts[0]) return task + oneLine(runs);
  return task + parts.join('\n').replace(/\n(?=[^\n])/g, `\n${indent}`);
}

function list(el: HTMLElement, on: Marks, indent: string, depth: number): string {
  const out: string[] = [];
  let n = Number(el.getAttribute('start')) || 1;
  let nested = `${indent}  `;
  for (const item of el.children) {
    if (!(item instanceof HTMLElement)) continue;
    // Google Docs puts a nested list beside its item, not inside it.
    if (item.tagName === 'UL' || item.tagName === 'OL') {
      if (depth < MAX_DEPTH) out.push(list(item, on, nested, depth + 1));
      continue;
    }
    if (item.tagName !== 'LI') continue;
    const mark = el.tagName === 'OL' ? `${n}.` : '-';
    n += 1;
    nested = indent + ' '.repeat(mark.length + 1);
    const copy = item.cloneNode(true) as HTMLElement;
    const box = copy.querySelector<HTMLInputElement>('input[type="checkbox"]');
    const task = box || item.getAttribute('role') === 'checkbox' ? `[${box?.hasAttribute('checked') || item.getAttribute('aria-checked') === 'true' ? 'x' : ' '}] ` : '';
    copy.querySelectorAll('ul,ol').forEach((inner) => inner.replaceWith('\n'));
    out.push(`${indent}${mark} ${itemOf(copy, marksOf(item, on), task, nested, depth + 1)}`);
    for (const inner of item.querySelectorAll<HTMLElement>('ul,ol')) {
      if (inner.parentElement?.closest('li') === item && depth < MAX_DEPTH) out.push(list(inner, on, nested, depth + 1));
    }
  }
  return out.filter((line) => line.trim()).join('\n');
}

function blocks(node: Node, on: Marks, depth: number, out: string[]): void {
  let runs: Run[] = [];
  const flush = () => {
    const text = inline(runs);
    runs = [];
    if (text) out.push(text.split('\n').map(asWords).join('\n'));
  };
  for (const child of node.childNodes) {
    if (!(child instanceof HTMLElement) || !(child.matches(BLOCK) || child.querySelector(BLOCK))) {
      runOf(child, on, depth, runs);
      continue;
    }
    if (SKIP.has(child.tagName.toUpperCase()) || depth > MAX_DEPTH) continue;
    flush();
    const marks = marksOf(child, on);
    const heading = /^H([1-6])$/.exec(child.tagName);
    if (heading) {
      const text = words(child, { ...NONE, heading: true }, depth + 1).replace(/\s*\n\s*/g, ' ');
      if (text) out.push(`${'#'.repeat(Number(heading[1]))} ${text}`);
    } else if (child.tagName === 'UL' || child.tagName === 'OL') out.push(list(child, marks, '', depth + 1));
    else if (child.tagName === 'TABLE') out.push(table(child));
    else if (child.tagName === 'HR') out.push('---');
    else if (child.tagName === 'PRE') {
      const code = codeText(child);
      if (code.trim()) out.push(fenced(code));
    } else if (child.tagName === 'BLOCKQUOTE') {
      const inner: string[] = [];
      blocks(child, marks, depth + 1, inner);
      const text = inner.filter(Boolean).join('\n\n');
      if (text) out.push(text.split('\n').map((line) => (line ? `> ${line}` : '>')).join('\n'));
    } else blocks(child, marks, depth + 1, out);
  }
  flush();
}

/** The Markdown for pasted HTML, or null when it holds nothing the plain text doesn't. */
export function htmlToMarkdown(html: string): string | null {
  const body = new DOMParser().parseFromString(html, 'text/html').body;
  // A code editor copies its colours; its plain text is the whole of it.
  if (/monospace|Menlo|Consolas/i.test((body.firstElementChild as HTMLElement | null)?.style.fontFamily ?? '') && !body.querySelector('h1,h2,h3,ul,ol,table,a')) return null;
  const out: string[] = [];
  blocks(body, NONE, 0, out);
  const text = out.filter(Boolean).join('\n\n').trim();
  if (!text) return null;
  const formatted = /[*`~[\]|\\]|^(?:#{1,6} |[-*+] |\d+[.)] |> |---$)/m.test(text) || body.querySelector('p,br,div');
  return formatted ? text : null;
}
