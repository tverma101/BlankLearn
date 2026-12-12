/**
 * PRD-1 phase 2: text from .pdf and .docx files, in the browser. No upload,
 * no OCR, no hosted service. PDF uses pdf.js, loaded only when a PDF is
 * opened; .docx is a zip of XML, read here with the browser's own
 * DecompressionStream and DOMParser.
 */

/** Largest .pdf or .docx accepted; the extracted text still has to fit the notes limit. */
export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;
export const MAX_PDF_PAGES = 300;
/** Extraction stops past this many characters (the notes limit is 100 KB of bytes, always at most 100k chars). */
const MAX_PDF_TEXT_CHARS = 150_000;
const MAX_XML_BYTES = 20 * 1024 * 1024;

export class FileTextError extends Error {}

// ── PDF ───────────────────────────────────────────────────────────────────────

/** One positioned run of text from a PDF page, in reading order. */
export type PdfItem = { str: string; hasEOL: boolean; y: number; height: number };

const BULLET = /^(?:[•◦▪▫●○■□–—*·]|-(?=\s))\s*/;

/** Lines → Markdown paragraphs, with bigger text as headings and bullets as list items. */
export function pdfPagesToMarkdown(pages: ReadonlyArray<readonly PdfItem[]>): string {
  type Line = { text: string; y: number; height: number };
  const pageLines: Line[][] = pages.map((items) => {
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
    return lines
      .map((l) => ({ ...l, text: l.text.replace(/\s+/g, ' ').trim() }))
      .filter((l) => l.text && !/^(page\s+)?\d+(\s*(of|\/)\s*\d+)?$/i.test(l.text));
  });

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

export async function readPdfText(bytes: Uint8Array): Promise<string> {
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
    if (doc.numPages > MAX_PDF_PAGES) throw new FileTextError(`has ${doc.numPages} pages; the limit is ${MAX_PDF_PAGES}`);
    const pages: PdfItem[][] = [];
    let extractedChars = 0;
    for (let n = 1; n <= doc.numPages; n += 1) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      const items: PdfItem[] = [];
      for (const item of content.items) {
        if (!('transform' in item)) continue;
        items.push({ str: item.str, hasEOL: item.hasEOL, y: item.transform[5] as number, height: Math.abs(item.height || (item.transform[3] as number)) });
      }
      // A small file can inflate to megabytes of text across its pages; stop
      // as soon as the total is far past what notes could ever accept.
      extractedChars += items.reduce((sum, item) => sum + item.str.length, 0);
      page.cleanup();
      if (extractedChars > MAX_PDF_TEXT_CHARS) {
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
export async function readZipEntry(bytes: Uint8Array, name: string, limit = MAX_XML_BYTES): Promise<Uint8Array | null> {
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
      if (unpacked > limit) throw new FileTextError('is too large once unpacked');
      if (local + 30 > bytes.length || view.getUint32(local, true) !== 0x04034b50) return null;
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      // The compressed bytes the central directory declares must actually be in
      // the file; a subarray would otherwise clamp the shortfall silently.
      if (start + size > bytes.length) return null;
      const data = bytes.subarray(start, start + size);
      if (method === 0) {
        // Stored bytes unpack one for one, so the compressed length is the
        // unpacked length — the same actual-size limit inflateRaw enforces.
        if (size > limit) throw new FileTextError('is too large once unpacked');
        return data;
      }
      if (method === 8) return inflateRaw(data, limit);
      return null;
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

function paragraph(p: Element): { text: string; list: boolean } | null {
  const text = runsOf(p);
  if (!text) return null;
  const pPr = kid(p, 'pPr');
  const style = val(kid(pPr, 'pStyle')) ?? '';
  const heading = /^title$/i.test(style) ? 1 : Number(/^heading\s?([1-6])$/i.exec(style)?.[1] ?? 0);
  if (heading) return { text: `${'#'.repeat(heading)} ${text.replace(/\*\*/g, '')}`, list: false };
  if (kid(pPr, 'numPr') || /list/i.test(style)) return { text: `- ${text}`, list: true };
  return { text, list: false };
}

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

/** WordprocessingML → Markdown: headings, bold, lists and tables. */
export function docxXmlToMarkdown(xml: string): string {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new FileTextError("isn't a readable Word document");
  const body = doc.getElementsByTagNameNS(W, 'body')[0];
  if (!body) throw new FileTextError("isn't a readable Word document");
  const blocks: Array<{ text: string; list: boolean }> = [];
  const walk = (parent: Element) => {
    for (const child of Array.from(parent.children)) {
      if (child.localName === 'p') {
        const p = paragraph(child);
        if (p) blocks.push(p);
      } else if (child.localName === 'tbl') {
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

export async function readDocxText(bytes: Uint8Array): Promise<string> {
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new FileTextError("isn't a Word .docx file");
  const xml = await readZipEntry(bytes, 'word/document.xml');
  if (!xml) throw new FileTextError("isn't a Word .docx file");
  return docxXmlToMarkdown(new TextDecoder().decode(xml));
}
