/**
 * PRD-1 phase 2: text from .pdf, .docx and .pptx files, in the browser. No
 * upload, no OCR, no hosted service. PDF uses pdf.js, loaded only when a PDF
 * is opened; .docx and .pptx are zips of XML, read here with the browser's
 * own DecompressionStream and DOMParser.
 */

import { MAX_DOCUMENT_BYTES } from './readNotes';

export { MAX_DOCUMENT_BYTES };
export const MAX_PDF_PAGES = 300;
/** Extraction stops past this many characters (the notes limit is 100 KB of bytes, always at most 100k chars). */
const MAX_PDF_TEXT_CHARS = 150_000;
const MAX_XML_BYTES = 20 * 1024 * 1024;
/** Characters pulled from one Word or PowerPoint file when no caller limit is given. */
const MAX_DOCX_PPTX_TEXT_CHARS = 5_000_000;
/** Limits for Word/PowerPoint text extraction; the unpacked byte cap is shared by every part read. */
export type TextLimits = { maxChars?: number; maxUnpackedBytes?: number; signal?: AbortSignal };
type UnpackBudget = { remaining: number };
const checkAbort = (signal?: AbortSignal) => {
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
};

export class FileTextError extends Error {}

// ── PDF ───────────────────────────────────────────────────────────────────────

/** One positioned run of text from a PDF page, in reading order. `x`/`width` are text-space units when the producer supplies them. */
export type PdfItem = { str: string; hasEOL: boolean; y: number; height: number; x?: number; width?: number };

const BULLET = /^(?:[•◦▪▫●○■□–—*·]|-(?=\s))\s*/;

type Line = { text: string; y: number; height: number };

/** An item's horizontal start when known (`x`, or a pdf.js-style `transform[4]`). */
const itemX = (item: PdfItem): number | undefined => {
  if (typeof item.x === 'number' && Number.isFinite(item.x)) return item.x;
  const transform = (item as { transform?: unknown }).transform;
  return Array.isArray(transform) && typeof transform[4] === 'number' ? (transform[4] as number) : undefined;
};

/** Group one ordered run of items into lines, exactly as the single-column path always has. */
const groupLines = (items: readonly PdfItem[]): Line[] => {
  const lines: Line[] = [];
  let current: Line | null = null;
  let breakNext = true;
  for (const item of items) {
    const sameRow = current && Math.abs(item.y - current.y) <= Math.max(item.height, current.height) * 0.5;
    if (!current || breakNext || !sameRow) {
      if (current && current.text.trim()) lines.push(current);
      current = { text: item.str, y: item.y, height: item.height };
    } else {
      current.text += item.str;
      current.height = Math.max(current.height, item.height);
    }
    breakNext = item.hasEOL;
  }
  if (current && current.text.trim()) lines.push(current);
  return lines.map((l) => ({ ...l, text: l.text.replace(/\s+/g, ' ').trim() })).filter((l) => l.text);
};

/** Estimated right edge of an item: its real width when given, else a mean character width. */
const itemEnd = (item: PdfItem, x: number): number =>
  x + (typeof item.width === 'number' && item.width > 0 ? item.width : item.str.length * item.height * 0.5);

/**
 * The x where a second column starts, or null. All of: most items carry x, a
 * cluster of item-starts sits well right of the left margin, left and right
 * items share at least two rows, and no item crosses the gutter (a full-width
 * line vetoes the split, so single-column pages keep their stream order).
 */
const columnSplit = (items: readonly PdfItem[]): number | null => {
  // Whitespace-only runs (the filler pdf.js puts between columns) carry no
  // text and their starts/widths span the gutter, so they never vote.
  const textItems = items.filter((item) => item.str.trim() !== '');
  const placed = textItems.flatMap((item) => {
    const x = itemX(item);
    return x === undefined ? [] : [{ item, x }];
  });
  if (placed.length < 4 || placed.length < textItems.length * 0.8) return null;
  const avgHeight = placed.reduce((sum, p) => sum + p.item.height, 0) / placed.length || 10;
  const tol = Math.max(6, avgHeight * 1.25);
  // Clusters of start positions no wider than tol, left to right.
  const clusters: Array<{ start: number; members: Array<(typeof placed)[number]> }> = [];
  for (const entry of [...placed].sort((a, b) => a.x - b.x)) {
    const cluster = clusters[clusters.length - 1];
    if (cluster && entry.x - cluster.start <= tol) cluster.members.push(entry);
    else clusters.push({ start: entry.x, members: [entry] });
  }
  const minX = clusters[0]?.start ?? 0;
  for (const cluster of clusters.slice(1)) {
    const split = cluster.start;
    if (split < minX + Math.max(30, avgHeight * 3)) continue;
    const inCluster = new Set(cluster.members);
    const left = placed.filter((p) => !inCluster.has(p));
    if (cluster.members.length < 2 || left.length < 2) continue;
    // Gutter width on rows both sides share: a column starts after a real
    // gutter, while a second fragment of a single-column line starts a
    // word-space after the first fragment ends.
    const gaps: number[] = [];
    for (const right of cluster.members) {
      const partners = left.filter(
        (l) => Math.abs(l.item.y - right.item.y) <= Math.max(l.item.height, right.item.height) * 0.5
      );
      if (!partners.length) continue;
      const partner = partners.reduce((best, l) => (itemEnd(l.item, l.x) > itemEnd(best.item, best.x) ? l : best));
      gaps.push(right.x - itemEnd(partner.item, partner.x));
    }
    if (gaps.length < 2 || gaps.filter((gap) => gap >= avgHeight * 1.5).length < 2) continue;
    const crosses = placed.some((p) => !inCluster.has(p) && p.x < split && itemEnd(p.item, p.x) > split + avgHeight * 1.5);
    if (!crosses) return split;
  }
  return null;
};

/** `42`, `Page 42`, `42 of 200`… as a page-number candidate, or null. */
const pageNumberOf = (text: string): { value: number; total?: number } | null => {
  const m = /^page\s+(\d+)(?:\s*(?:of|\/)\s*(\d+))?$/i.exec(text) ?? /^(\d+)(?:\s*(?:of|\/)\s*(\d+))?$/.exec(text);
  return m ? { value: Number(m[1]), total: m[2] === undefined ? undefined : Number(m[2]) } : null;
};

/**
 * Drop only likely page furniture: a bare number that is the first or last
 * line of its page and matches the page's place (`1` on page one, `2 of 5`),
 * or that runs in sequence with the same edge position on neighbouring
 * pages (an excerpt numbered 47, 48…). Body numbers — years, counts, a lone
 * trailing figure with no sequence — always stay.
 */
const dropPageNumbers = (pageLines: Line[][]): Line[][] => {
  type Candidate = { page: number; at: number; pos: 'first' | 'last'; value: number; total?: number };
  const candidates: Candidate[] = [];
  pageLines.forEach((lines, page) => {
    const first = lines[0] ? pageNumberOf(lines[0].text) : null;
    if (first && lines[0]) candidates.push({ page, at: 0, pos: 'first', ...first });
    if (lines.length > 1) {
      const last = pageNumberOf((lines[lines.length - 1] as Line).text);
      if (last) candidates.push({ page, at: lines.length - 1, pos: 'last', ...last });
    }
  });
  const sequenced = new Set<Candidate>();
  for (const pos of ['first', 'last'] as const) {
    const ordered = candidates.filter((c) => c.pos === pos).sort((a, b) => a.page - b.page);
    let run: Candidate[] = [];
    const flushRun = () => {
      if (run.length > 1) run.forEach((c) => sequenced.add(c));
      run = [];
    };
    for (const candidate of ordered) {
      const prev = run[run.length - 1];
      if (prev && candidate.page === prev.page + 1 && candidate.value - candidate.page === prev.value - prev.page) run.push(candidate);
      else {
        flushRun();
        run = [candidate];
      }
    }
    flushRun();
  }
  const drop = new Set<string>();
  for (const candidate of candidates) {
    const lines = pageLines[candidate.page] as Line[];
    const likely =
      (candidate.total !== undefined && candidate.value >= 1 && candidate.value <= candidate.total) ||
      (candidate.value === candidate.page + 1 && lines.length > 1) ||
      sequenced.has(candidate);
    if (likely) drop.add(`${candidate.page}:${candidate.at}`);
  }
  return pageLines.map((lines, page) => lines.filter((_line, at) => !drop.has(`${page}:${at}`)));
};

/** Lines → Markdown paragraphs, with bigger text as headings and bullets as list items. */
export function pdfPagesToMarkdown(pages: ReadonlyArray<readonly PdfItem[]>): string {
  const pageLines: Line[][] = dropPageNumbers(
    pages.map((items) => {
      const split = columnSplit(items);
      if (split === null) return groupLines(items);
      // Row-wise producers interleave the columns; reading the left column
      // then the right restores each column's own order. The split is only
      // taken on the evidence `columnSplit` demands, never on a guess.
      const left: PdfItem[] = [];
      const right: PdfItem[] = [];
      for (const item of items) {
        const x = itemX(item);
        if (x !== undefined && x >= split) right.push(item);
        else left.push(item);
      }
      return [...groupLines(left), ...groupLines(right)];
    })
  );

  // Body text size: the height most characters are set in.
  const weight = new Map<number, number>();
  for (const line of pageLines.flat()) {
    const h = Math.round(line.height * 2) / 2;
    weight.set(h, (weight.get(h) ?? 0) + line.text.length);
  }
  const body = [...weight.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;

  const blocks: string[] = [];
  for (const lines of pageLines) {
    let para: string[] = [];
    let prev: Line | null = null;
    const flush = () => {
      if (para.length) blocks.push(para.join(' ').replace(/(\p{Ll})- (\p{Ll})/gu, '$1$2'));
      para = [];
    };
    for (const line of lines) {
      const heading = body > 0 && line.height >= body * 1.2 && line.text.length <= 100;
      const bullet = BULLET.test(line.text);
      const gap = prev ? Math.abs(prev.y - line.y) : 0;
      const newPara = !prev || gap > Math.max(prev.height, line.height) * 1.8;
      if (heading) {
        flush();
        const last = blocks[blocks.length - 1];
        // A heading set over two lines stays one heading.
        if (prev && !newPara && last?.startsWith('## ')) blocks[blocks.length - 1] = `${last} ${line.text}`;
        else blocks.push(`## ${line.text.replace(/^#+\s*/, '')}`);
      } else if (bullet) {
        flush();
        blocks.push(`- ${line.text.replace(BULLET, '')}`);
      } else if (para.length === 0 && blocks[blocks.length - 1]?.startsWith('- ') && prev && !newPara) {
        // A bullet that wraps onto the next line stays with its bullet, even
        // when the wrapped lines sit a little looser than a paragraph's.
        blocks[blocks.length - 1] += ` ${line.text}`;
      } else if (newPara) {
        flush();
        para.push(line.text);
      } else {
        para.push(line.text);
      }
      prev = line;
    }
    flush();
  }
  // Keep runs of list items together.
  return blocks.reduce((out, block, i) => (i === 0 ? block : `${out}${block.startsWith('- ') && blocks[i - 1]?.startsWith('- ') ? '\n' : '\n\n'}${block}`), '') + '\n';
}

export type PdfLimits = { maxPages?: number; maxChars?: number };

export async function readPdfText(bytes: Uint8Array, { maxPages = MAX_PDF_PAGES, maxChars = MAX_PDF_TEXT_CHARS }: PdfLimits = {}, signal?: AbortSignal): Promise<string> {
  checkAbort(signal);
  if (new TextDecoder().decode(bytes.subarray(0, 1024)).indexOf('%PDF-') < 0) throw new FileTextError("isn't a PDF");
  const pdfjs = await import('pdfjs-dist');
  const { default: workerSrc } = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
  pdfjs.GlobalWorkerOptions.workerSrc = workerSrc;
  const task = pdfjs.getDocument({ data: bytes, disableFontFace: true, enableXfa: false, stopAtErrors: false });
  try {
    let doc;
    try {
      doc = await task.promise;
    } catch (err) {
      if (err instanceof Error && err.name === 'PasswordException') throw new FileTextError('is password protected');
      throw new FileTextError("couldn't be opened as a PDF");
    }
    if (doc.numPages > maxPages) throw new FileTextError(`has ${doc.numPages} pages; the limit is ${maxPages}`);
    const pages: PdfItem[][] = [];
    let extractedChars = 0;
    for (let n = 1; n <= doc.numPages; n += 1) {
      checkAbort(signal);
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      checkAbort(signal);
      const items: PdfItem[] = [];
      for (const item of content.items) {
        if (!('transform' in item)) continue;
        items.push({
          str: item.str,
          hasEOL: item.hasEOL,
          y: item.transform[5] as number,
          height: Math.abs(item.height || (item.transform[3] as number)),
          x: item.transform[4] as number,
          width: (item as { width?: number }).width
        });
      }
      // A small file can inflate to megabytes of text across its pages; stop
      // as soon as the total is far past what notes could ever accept.
      extractedChars += items.reduce((sum, item) => sum + item.str.length, 0);
      page.cleanup();
      if (extractedChars > maxChars) {
        throw new FileTextError('extracts to too much text. Split the PDF, or paste part of it instead.');
      }
      pages.push(items);
    }
    return pdfPagesToMarkdown(pages);
  } finally {
    void task.destroy();
  }
}

// ── DOCX ──────────────────────────────────────────────────────────────────────

async function inflateRaw(data: Uint8Array, limit: number): Promise<Uint8Array> {
  const input = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(data);
      controller.close();
    }
  });
  const reader = input.pipeThrough(new DecompressionStream('deflate-raw') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > limit) {
      await reader.cancel();
      throw new FileTextError('is too large once unpacked');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

/** One file from a zip archive (stored or deflated), or null when it isn't there. */
export async function readZipEntry(bytes: Uint8Array, name: string, limit = MAX_XML_BYTES, budget?: UnpackBudget): Promise<Uint8Array | null> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 0xffff); i -= 1) {
    // The end record's own comment length must land exactly at the end of the
    // file; a signature inside the comment (or other trailing bytes) is not it.
    if (view.getUint32(i, true) === 0x06054b50 && i + 22 + view.getUint16(i + 20, true) === bytes.length) {
      end = i;
      break;
    }
  }
  if (end < 0) return null;
  const count = view.getUint16(end + 10, true);
  let p = view.getUint32(end + 16, true);
  const decoder = new TextDecoder();
  for (let n = 0; n < count; n += 1) {
    if (p + 46 > bytes.length || view.getUint32(p, true) !== 0x02014b50) return null;
    const method = view.getUint16(p + 10, true);
    const size = view.getUint32(p + 20, true);
    const unpacked = view.getUint32(p + 24, true);
    const nameLength = view.getUint16(p + 28, true);
    const extraLength = view.getUint16(p + 30, true);
    const commentLength = view.getUint16(p + 32, true);
    const local = view.getUint32(p + 42, true);
    if (decoder.decode(bytes.subarray(p + 46, p + 46 + nameLength)) === name) {
      const allowed = budget ? Math.min(limit, budget.remaining) : limit;
      if (allowed <= 0 || unpacked > allowed) throw new FileTextError('is too large once unpacked');
      if (local + 30 > bytes.length || view.getUint32(local, true) !== 0x04034b50) return null;
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      // The compressed bytes the central directory declares must actually be in
      // the file; a subarray would otherwise clamp the shortfall silently.
      if (start + size > bytes.length) return null;
      const data = bytes.subarray(start, start + size);
      let out: Uint8Array | null;
      if (method === 0) {
        // Stored bytes unpack one for one, so the compressed length is the
        // unpacked length — the same actual-size limit inflateRaw enforces.
        if (size > allowed) throw new FileTextError('is too large once unpacked');
        out = data;
      } else if (method === 8) out = await inflateRaw(data, allowed);
      else return null;
      if (budget) budget.remaining -= out.byteLength;
      return out;
    }
    p += 46 + nameLength + extraLength + commentLength;
  }
  return null;
}

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const kids = (el: Element, name: string) => Array.from(el.children).filter((c) => c.localName === name);
const kid = (el: Element | undefined, name: string) => (el ? kids(el, name)[0] : undefined);
const val = (el: Element | undefined) => el?.getAttributeNS(W, 'val') ?? el?.getAttribute('w:val') ?? null;
const on = (el: Element | undefined) => Boolean(el) && !['0', 'false', 'none'].includes(val(el) ?? '');

function runsOf(p: Element): string {
  const parts: Array<{ text: string; bold: boolean }> = [];
  for (const r of Array.from(p.getElementsByTagNameNS(W, 'r'))) {
    const rPr = kid(r, 'rPr');
    const bold = on(kid(rPr, 'b'));
    let text = '';
    for (const c of Array.from(r.children)) {
      if (c.localName === 't') text += c.textContent ?? '';
      else if (c.localName === 'tab' || c.localName === 'br' || c.localName === 'cr') text += ' ';
      else if (c.localName === 'noBreakHyphen') text += '-';
    }
    if (!text) continue;
    const last = parts[parts.length - 1];
    if (last && last.bold === bold) last.text += text;
    else parts.push({ text, bold });
  }
  return parts
    .map(({ text, bold }) => {
      if (!bold || !text.trim()) return text;
      const lead = text.match(/^\s*/)?.[0] ?? '';
      const trail = text.match(/\s*$/)?.[0] ?? '';
      return `${lead}**${text.trim().replace(/\*\*/g, '')}**${trail}`;
    })
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
}

type ParagraphInfo =
  | { kind: 'heading' | 'text'; text: string; list: false }
  | { kind: 'bullet'; text: string; list: true }
  | { kind: 'numbered'; text: string; list: true; ilvl: number; numId: string };

function paragraph(p: Element): ParagraphInfo | null {
  const text = runsOf(p);
  if (!text) return null;
  const pPr = kid(p, 'pPr');
  const style = val(kid(pPr, 'pStyle')) ?? '';
  const heading = /^title$/i.test(style) ? 1 : Number(/^heading\s?([1-6])$/i.exec(style)?.[1] ?? 0);
  if (heading) return { kind: 'heading', text: `${'#'.repeat(heading)} ${text.replace(/\*\*/g, '')}`, list: false };
  const numPr = kid(pPr, 'numPr');
  if (numPr) {
    const ilvl = Math.max(0, Number(val(kid(numPr, 'ilvl')) ?? 0) || 0);
    return { kind: 'numbered', text, list: true, ilvl, numId: val(kid(numPr, 'numId')) ?? '' };
  }
  if (/list/i.test(style)) {
    // A numbered-list style without numbering.xml: count stays with the
    // walk's fallback counter rather than flattening every item to a bullet.
    if (/number/i.test(style)) return { kind: 'numbered', text, list: true, ilvl: 0, numId: '' };
    return { kind: 'bullet', text: `- ${text}`, list: true };
  }
  return { kind: 'text', text, list: false };
}

type NumLevel = { fmt: string; start: number };

/** `word/numbering.xml` → numId → ilvl → format/start. Absent or unreadable numbering falls back to counting decimal items. */
function parseNumbering(xml: string | undefined): Map<string, Map<number, NumLevel>> {
  const byNum = new Map<string, Map<number, NumLevel>>();
  if (!xml) return byNum;
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) return byNum;
  const attr = (el: Element, name: string) => el.getAttributeNS(W, name) ?? el.getAttribute(`w:${name}`) ?? null;
  const abstracts = new Map<string, Map<number, NumLevel>>();
  for (const abstract of Array.from(doc.getElementsByTagNameNS(W, 'abstractNum'))) {
    const levels = new Map<number, NumLevel>();
    for (const lvl of kids(abstract, 'lvl')) {
      const ilvl = Number(attr(lvl, 'ilvl') ?? 0) || 0;
      const fmt = val(kid(lvl, 'numFmt')) ?? 'decimal';
      const start = Number(val(kid(lvl, 'start')) ?? 1) || 1;
      levels.set(ilvl, { fmt, start });
    }
    const id = attr(abstract, 'abstractNumId');
    if (id !== null) abstracts.set(id, levels);
  }
  for (const num of Array.from(doc.getElementsByTagNameNS(W, 'num'))) {
    const numId = attr(num, 'numId');
    const abstractId = val(kid(num, 'abstractNumId'));
    const levels = abstractId !== null ? abstracts.get(abstractId) : undefined;
    if (numId !== null && levels) byNum.set(numId, levels);
  }
  return byNum;
}

const toLetters = (n: number, upper: boolean): string => {
  let value = Math.max(1, Math.floor(n));
  let out = '';
  while (value > 0) {
    value -= 1;
    out = String.fromCharCode((upper ? 65 : 97) + (value % 26)) + out;
    value = Math.floor(value / 26);
  }
  return out;
};

const toRoman = (n: number, upper: boolean): string => {
  const table: Array<[number, string]> = [
    [1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']
  ];
  let value = Math.max(1, Math.floor(n));
  let out = '';
  for (const [amount, glyph] of table) {
    while (value >= amount) {
      out += glyph;
      value -= amount;
    }
  }
  return upper ? out.toUpperCase() : out;
};

/** The marker label for one counter value, or null when the format is a bullet. */
const formatCounter = (fmt: string, n: number): string | null => {
  switch (fmt) {
    case 'decimal':
    case 'decimalZero':
      return String(n);
    case 'lowerLetter':
      return toLetters(n, false);
    case 'upperLetter':
      return toLetters(n, true);
    case 'lowerRoman':
      return toRoman(n, false);
    case 'upperRoman':
      return toRoman(n, true);
    default:
      return null;
  }
};

function table(tbl: Element): string {
  const rows = kids(tbl, 'tr').map((tr) =>
    kids(tr, 'tc').map((tc) =>
      kids(tc, 'p')
        .map(runsOf)
        .filter(Boolean)
        .join(' ')
        .replace(/\|/g, '\\|')
    )
  );
  const width = Math.max(0, ...rows.map((r) => r.length));
  if (!width || rows.length === 0) return '';
  const pad = (r: string[]) => `| ${[...r, ...Array(width - r.length).fill('')].join(' | ')} |`;
  return [pad(rows[0] as string[]), `|${' --- |'.repeat(width)}`, ...rows.slice(1).map(pad)].join('\n');
}

/** WordprocessingML → Markdown: headings, bold, lists and tables. `numberingXml` (word/numbering.xml) supplies list formats; without it numbered items are counted as they come. */
export function docxXmlToMarkdown(xml: string, numberingXml?: string): string {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new FileTextError("isn't a readable Word document");
  const body = doc.getElementsByTagNameNS(W, 'body')[0];
  if (!body) throw new FileTextError("isn't a readable Word document");
  const numbering = parseNumbering(numberingXml);
  const blocks: Array<{ text: string; list: boolean }> = [];
  // One counter per numId+level, restarted by any non-list block. A deeper
  // level restarts when its parent advances; a bullet format never counts.
  const counters = new Map<string, number>();
  const numberedText = (info: Extract<ParagraphInfo, { kind: 'numbered' }>): string => {
    const level = numbering.get(info.numId)?.get(info.ilvl);
    const fmt = level?.fmt ?? 'decimal';
    const indent = '  '.repeat(info.ilvl);
    const labelFmt = formatCounter(fmt, 1);
    if (labelFmt === null) return `${indent}- ${info.text}`;
    const key = `${info.numId}|${info.ilvl}`;
    if (!counters.has(key)) counters.set(key, (level?.start ?? 1) - 1);
    const next = (counters.get(key) ?? 1) + 1;
    counters.set(key, next);
    for (const other of [...counters.keys()]) {
      const [id, at] = other.split('|');
      if (id === info.numId && Number(at) > info.ilvl) counters.delete(other);
    }
    return `${indent}${formatCounter(fmt, next) ?? String(next)}. ${info.text}`;
  };
  const walk = (parent: Element) => {
    for (const child of Array.from(parent.children)) {
      if (child.localName === 'p') {
        const p = paragraph(child);
        if (!p) continue;
        if (p.kind === 'numbered') blocks.push({ text: numberedText(p), list: true });
        else {
          counters.clear();
          blocks.push({ text: p.text, list: p.list });
        }
      } else if (child.localName === 'tbl') {
        counters.clear();
        const t = table(child);
        if (t) blocks.push({ text: t, list: false });
      } else if (child.localName === 'sdt') {
        const content = kid(child, 'sdtContent');
        if (content) walk(content);
      }
    }
  };
  walk(body);
  return blocks.reduce((out, b, i) => (i === 0 ? b.text : `${out}${b.list && blocks[i - 1]?.list ? '\n' : '\n\n'}${b.text}`), '') + '\n';
}

export async function readDocxText(bytes: Uint8Array, limits: TextLimits = {}): Promise<string> {
  const { maxChars = MAX_DOCX_PPTX_TEXT_CHARS, maxUnpackedBytes = MAX_DOCUMENT_BYTES, signal } = limits;
  checkAbort(signal);
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new FileTextError("isn't a Word .docx file");
  const budget: UnpackBudget = { remaining: maxUnpackedBytes };
  const xml = await readZipEntry(bytes, 'word/document.xml', MAX_XML_BYTES, budget);
  checkAbort(signal);
  if (!xml) throw new FileTextError("isn't a Word .docx file");
  const numbering = await readZipEntry(bytes, 'word/numbering.xml', MAX_XML_BYTES, budget);
  checkAbort(signal);
  const text = docxXmlToMarkdown(
    new TextDecoder().decode(xml),
    numbering ? new TextDecoder().decode(numbering) : undefined
  );
  if (text.length > maxChars) throw new FileTextError('extracts to too much text. Split the file, or paste part of it instead.');
  return text;
}

// ── PPTX ──────────────────────────────────────────────────────────────────────

const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const MAX_SLIDES = 1000;

const parseXml = (bytes: Uint8Array): Document => new DOMParser().parseFromString(new TextDecoder().decode(bytes), 'application/xml');
const byName = (root: Document | Element, name: string) => Array.from(root.getElementsByTagName('*')).filter((el) => el.localName === name);

/** A part's relationships: id → the part it points at, as a path from the zip's root. */
async function partRels(bytes: Uint8Array, part: string, budget?: UnpackBudget, signal?: AbortSignal): Promise<Map<string, { type: string; target: string }>> {
  checkAbort(signal);
  const slash = part.lastIndexOf('/');
  const folder = part.slice(0, slash);
  const xml = await readZipEntry(bytes, `${folder}/_rels/${part.slice(slash + 1)}.rels`, MAX_XML_BYTES, budget);
  checkAbort(signal);
  const out = new Map<string, { type: string; target: string }>();
  if (!xml) return out;
  for (const rel of byName(parseXml(xml), 'Relationship')) {
    const id = rel.getAttribute('Id');
    const target = rel.getAttribute('Target');
    if (!id || !target || rel.getAttribute('TargetMode') === 'External') continue;
    const path = target.startsWith('/') ? [] : folder.split('/');
    for (const step of target.split('/')) {
      if (step === '..') path.pop();
      else if (step && step !== '.') path.push(step);
    }
    out.set(id, { type: rel.getAttribute('Type') ?? '', target: path.join('/') });
  }
  return out;
}

/** A DrawingML paragraph's text: its runs, with line breaks as spaces. */
const drawnText = (p: Element): string =>
  byName(p, 't')
    .concat(byName(p, 'br'))
    .sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))
    .map((el) => (el.localName === 'br' ? ' ' : (el.textContent ?? '')))
    .join('')
    .replace(/\s+/g, ' ')
    .trim();

const placeholderOf = (shape: Element): string | null => {
  const ph = byName(shape, 'ph')[0];
  return ph ? (ph.getAttribute('type') ?? 'body') : null;
};

/** One slide's title and its Markdown: text boxes as bullets, tables as tables. Exported for tests. */
export function slideXmlToMarkdown(xml: string): { title: string; body: string } {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  let title = '';
  const blocks: string[] = [];
  // In document order, so a table between two text boxes stays between them.
  for (const el of byName(doc, 'sp').concat(byName(doc, 'tbl')).sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))) {
    if (el.localName === 'tbl') {
      const rows = kids(el, 'tr').map((tr) => kids(tr, 'tc').map((tc) => byName(tc, 'p').map(drawnText).filter(Boolean).join(' ').replace(/\|/g, '\\|')));
      const width = Math.max(0, ...rows.map((row) => row.length));
      if (!width) continue;
      const line = (cells: string[]) => `| ${Array.from({ length: width }, (_, i) => cells[i] ?? '').join(' | ')} |`;
      blocks.push([line(rows[0] ?? []), `|${' --- |'.repeat(width)}`, ...rows.slice(1).map(line)].join('\n'));
      continue;
    }
    const kind = placeholderOf(el);
    // Slide numbers, dates and footers repeat on every slide.
    if (kind === 'sldNum' || kind === 'dt' || kind === 'ftr' || kind === 'hdr') continue;
    const paragraphs = byName(el, 'p')
      .map((p) => ({ text: drawnText(p), level: Math.min(4, Number(kid(p, 'pPr')?.getAttribute('lvl') ?? 0) || 0) }))
      .filter((p) => p.text);
    if (!paragraphs.length) continue;
    if (!title && (kind === 'title' || kind === 'ctrTitle')) {
      title = paragraphs.map((p) => p.text).join(' ');
      continue;
    }
    blocks.push(
      paragraphs.length === 1 && kind !== 'body'
        ? (paragraphs[0] as { text: string }).text
        : paragraphs.map((p) => `${'  '.repeat(p.level)}- ${p.text}`).join('\n')
    );
  }
  return { title, body: blocks.join('\n\n') };
}

/** A .pptx deck as Markdown: one heading per slide, its text, and the speaker notes. */
export async function readPptxText(bytes: Uint8Array, limits: TextLimits = {}): Promise<string> {
  const { maxChars = MAX_DOCX_PPTX_TEXT_CHARS, maxUnpackedBytes = MAX_DOCUMENT_BYTES, signal } = limits;
  checkAbort(signal);
  const budget: UnpackBudget = { remaining: maxUnpackedBytes };
  const deck = bytes[0] === 0x50 && bytes[1] === 0x4b ? await readZipEntry(bytes, 'ppt/presentation.xml', MAX_XML_BYTES, budget) : null;
  checkAbort(signal);
  if (!deck) throw new FileTextError("isn't a PowerPoint .pptx file");
  const rels = await partRels(bytes, 'ppt/presentation.xml', budget, signal);
  const slides = byName(parseXml(deck), 'sldId')
    .map((el) => rels.get(el.getAttributeNS(REL, 'id') ?? el.getAttribute('r:id') ?? '')?.target)
    .filter((part): part is string => Boolean(part))
    .slice(0, MAX_SLIDES);
  const out: string[] = [];
  let lastTitle = '';
  let totalChars = 0;
  for (const [i, part] of slides.entries()) {
    checkAbort(signal);
    const xml = await readZipEntry(bytes, part, MAX_XML_BYTES, budget);
    checkAbort(signal);
    if (!xml) continue;
    const { title, body } = slideXmlToMarkdown(new TextDecoder().decode(xml));
    const notesPart = [...(await partRels(bytes, part, budget, signal)).values()].find((rel) => rel.type.endsWith('/notesSlide'))?.target;
    const notesXml = notesPart ? await readZipEntry(bytes, notesPart, MAX_XML_BYTES, budget) : null;
    checkAbort(signal);
    const notes = notesXml
      ? byName(parseXml(notesXml), 'sp')
          .filter((shape) => placeholderOf(shape) === 'body')
          .flatMap((shape) => byName(shape, 'p').map(drawnText))
          .filter(Boolean)
          .join('\n\n')
      : '';
    if (!title && !body && !notes) continue;
    // "Photosynthesis" over three slides in a row is one section, not three.
    const heading = title || `Slide ${i + 1}`;
    const chunk = [heading === lastTitle ? '' : `## ${heading}`, body, notes].filter(Boolean).join('\n\n');
    totalChars += chunk.length;
    if (totalChars > maxChars) throw new FileTextError('extracts to too much text. Split the file, or paste part of it instead.');
    out.push(chunk);
    lastTitle = heading;
  }
  const text = out.join('\n\n');
  return text ? `${text}\n` : '';
}
