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

type Marks = { bold: boolean; italic: boolean; strike: boolean };
const NONE: Marks = { bold: false, italic: false, strike: false };
const SKIP = new Set(['STYLE', 'SCRIPT', 'HEAD', 'TITLE', 'META', 'LINK', 'TEMPLATE', 'NOSCRIPT', 'SVG', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'IFRAME', 'O:P']);
const BLOCK = 'address,article,aside,blockquote,dd,details,div,dl,dt,figure,footer,h1,h2,h3,h4,h5,h6,header,hr,li,main,nav,ol,p,pre,section,table,ul';
/** Deep enough for any real page; past it a hostile one would only use up the stack. */
const MAX_DEPTH = 120;

/** What an element adds to the words in it. Google Docs writes weight as a style, and wraps everything in a <b> that is not bold. */
function marksOf(el: HTMLElement, on: Marks): Marks {
  const tag = el.tagName;
  const { fontWeight, fontStyle, textDecoration } = el.style;
  const weight = fontWeight === 'normal' ? 400 : fontWeight === 'bold' ? 700 : Number(fontWeight) || 0;
  return {
    bold: weight ? weight >= 600 : on.bold || tag === 'B' || tag === 'STRONG',
    italic: fontStyle ? fontStyle !== 'normal' : on.italic || tag === 'I' || tag === 'EM',
    strike: on.strike || tag === 'S' || tag === 'DEL' || tag === 'STRIKE' || /line-through/.test(textDecoration)
  };
}

type Run = Marks & { text: string; raw?: boolean };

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
  if (child.tagName === 'BR') out.push({ ...NONE, text: '\n', raw: true });
  else if (child.tagName === 'IMG') {
    const src = child.getAttribute('src') ?? '';
    if (/^https?:/i.test(src)) out.push({ ...NONE, text: `![${(child.getAttribute('alt') ?? '').replace(/[[\]\\\n]/g, ' ').trim()}](${address(src)})`, raw: true });
  } else if (child.tagName === 'CODE' || child.tagName === 'KBD' || child.tagName === 'SAMP') {
    const text = (child.textContent ?? '').replace(/\s+/g, ' ').trim();
    if (text) out.push({ ...on, text: text.includes('`') ? `\`\` ${text} \`\`` : `\`${text}\``, raw: true });
  } else if (child.tagName === 'A' && /^(?:https?|mailto):/i.test(child.getAttribute('href') ?? '')) {
    const inner: Run[] = [];
    runsOf(child, NONE, depth + 1, inner);
    const label = inline(inner).replace(/\n/g, ' ').trim();
    if (label) out.push({ ...marksOf(child, on), text: label.startsWith('![') ? label : `[${label}](${address(child.getAttribute('href')!)})`, raw: true });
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

function table(el: HTMLElement): string {
  const rows = [...el.querySelectorAll('tr')].filter((row) => row.closest('table') === el).map((row) =>
    [...row.children].filter((cell) => /^T[HD]$/.test(cell.tagName)).map((cell) => words(cell, NONE, 0).replace(/\s*\n\s*/g, ' ').replace(/(?<!\\)\|/g, '\\|'))
  ).filter((row) => row.length);
  const width = Math.max(0, ...rows.map((row) => row.length));
  // A one-cell table is only page layout.
  if (width < 2) return rows.map((row) => row[0]).filter(Boolean).join('\n\n');
  const line = (row: readonly string[]) => `| ${[...row, ...Array<string>(width - row.length).fill('')].join(' | ')} |`;
  return [line(rows[0]), `|${' --- |'.repeat(width)}`, ...rows.slice(1).map(line)].join('\n');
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
    copy.querySelectorAll('ul,ol').forEach((inner) => inner.remove());
    out.push(`${indent}${mark} ${task}${words(copy, marksOf(item, on), depth + 1).replace(/\s*\n\s*/g, ' ')}`);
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
    if (text) out.push(text.split('\n').map((line) => (lineLead(line).to > 0 && !line.startsWith('\\') ? line.replace(/^(\s*\d*)/, '$1\\') : line)).join('\n'));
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
      // A heading is already bold.
      const text = words(child, NONE, depth + 1).replace(/\*\*/g, '').replace(/\s*\n\s*/g, ' ');
      if (text) out.push(`${'#'.repeat(Number(heading[1]))} ${text}`);
    } else if (child.tagName === 'UL' || child.tagName === 'OL') out.push(list(child, marks, '', depth + 1));
    else if (child.tagName === 'TABLE') out.push(table(child));
    else if (child.tagName === 'HR') out.push('---');
    else if (child.tagName === 'PRE') {
      const code = (child.textContent ?? '').replace(/\n+$/, '');
      const fence = '`'.repeat(Math.max(3, ...[...code.matchAll(/`+/g)].map((m) => m[0].length + 1)));
      if (code.trim()) out.push(`${fence}\n${code}\n${fence}`);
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
