// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';

// A fake pdf.js whose every page extracts to 50 KB of text, so a 300-page
// document would build ~15 MB of strings if extraction ran to the end.
const pdfStub = vi.hoisted(() => ({ pagesRead: 0 }));
vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: {},
  getDocument: () => ({
    promise: Promise.resolve({
      numPages: 300,
      getPage: async () => {
        pdfStub.pagesRead += 1;
        return {
          getTextContent: async () => ({
            items: [{ str: 'x'.repeat(50_000), hasEOL: true, height: 10, transform: [1, 0, 0, 10, 0, 100] }]
          }),
          cleanup: () => undefined
        };
      }
    }),
    destroy: () => undefined
  })
}));
vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({ default: 'worker.js' }));
import { docxXmlToMarkdown, FileTextError, pdfPagesToMarkdown, readDocxText, readPdfText, readZipEntry, type PdfItem } from '../../src/client/fileText';
import { readNotesFile } from '../../src/client/App';
import { withFileTitle } from '../../src/client/readNotes';

const enc = new TextEncoder();

async function deflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(data);
      controller.close();
    }
  }).pipeThrough(new CompressionStream('deflate-raw') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** A minimal zip (no CRC check needed by the reader). */
async function zip(files: Record<string, string>, deflate = true): Promise<Uint8Array<ArrayBuffer>> {
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = enc.encode(text);
    const data = deflate ? await deflateRaw(raw) : raw;
    const nameBytes = enc.encode(name);
    const local = new Uint8Array(30 + nameBytes.length + data.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(8, deflate ? 8 : 0, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, raw.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(data, 30 + nameBytes.length);
    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(10, deflate ? 8 : 0, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, raw.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    locals.push(local);
    centrals.push(central);
    offset += local.length;
  }
  const centralSize = centrals.reduce((n, c) => n + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, centrals.length, true);
  ev.setUint16(10, centrals.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  const parts = [...locals, ...centrals, end];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const DOCUMENT = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${W}><w:body>
  <w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>Cell energy</w:t></w:r></w:p>
  <w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>Glycolysis</w:t></w:r></w:p>
  <w:p><w:r><w:rPr><w:b/></w:rPr><w:t>ATP</w:t></w:r><w:r><w:t xml:space="preserve"> is the energy currency.</w:t></w:r></w:p>
  <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>First item</w:t></w:r></w:p>
  <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:rPr><w:b w:val="0"/></w:rPr><w:t>Second</w:t></w:r><w:r><w:tab/><w:t>item</w:t></w:r></w:p>
  <w:tbl><w:tr><w:tc><w:p><w:r><w:t>Term</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Meaning</w:t></w:r></w:p></w:tc></w:tr>
  <w:tr><w:tc><w:p><w:r><w:t>NADH</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>a|carrier</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
  <w:p/>
</w:body></w:document>`;

const EXPECTED = `# Cell energy

## Glycolysis

**ATP** is the energy currency.

1. First item
2. Second item

| Term | Meaning |
| --- | --- |
| NADH | a\\|carrier |
`;

describe('Word .docx text (PRD-1 phase 2)', () => {
  it('turns headings, bold runs, list items and tables into Markdown', () => {
    expect(docxXmlToMarkdown(DOCUMENT)).toBe(EXPECTED);
  });

  it('keeps numbering for numbered lists, including nested levels', () => {
    const item = (text: string, ilvl = 0) =>
      `<w:p><w:pPr><w:numPr><w:ilvl w:val="${ilvl}"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
    const doc = `<?xml version="1.0"?><w:document ${W}><w:body>${item('Preheat oven')}${item('Mix flour')}${item('Bake 20 min')}</w:body></w:document>`;
    expect(docxXmlToMarkdown(doc)).toBe('1. Preheat oven\n2. Mix flour\n3. Bake 20 min\n');
    const nested = `<?xml version="1.0"?><w:document ${W}><w:body>${item('First')}${item('Sub a', 1)}${item('Sub b', 1)}${item('Second')}</w:body></w:document>`;
    expect(docxXmlToMarkdown(nested)).toBe('1. First\n  1. Sub a\n  2. Sub b\n2. Second\n');
  });

  it('honours numbering.xml formats and start values when present', async () => {
    const numbering = (fmt: string, start: number) =>
      `<?xml version="1.0"?><w:numbering ${W}><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="${start}"/><w:numFmt w:val="${fmt}"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`;
    const item = (text: string) =>
      `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
    const doc = (inner: string) => `<?xml version="1.0"?><w:document ${W}><w:body>${inner}</w:body></w:document>`;
    expect(docxXmlToMarkdown(doc(item('One') + item('Two')), numbering('decimal', 4))).toBe('4. One\n5. Two\n');
    expect(docxXmlToMarkdown(doc(item('One') + item('Two')), numbering('lowerLetter', 1))).toBe('a. One\nb. Two\n');
    expect(docxXmlToMarkdown(doc(item('One') + item('Two')), numbering('bullet', 1))).toBe('- One\n- Two\n');
    const bytes = await zip({
      'word/document.xml': doc(item('One') + item('Two')),
      'word/numbering.xml': numbering('upperRoman', 1)
    });
    expect(await readDocxText(bytes)).toBe('I. One\nII. Two\n');
  });

  it('reads word/document.xml from a deflated or stored zip', async () => {
    expect(await readDocxText(await zip({ '[Content_Types].xml': '<Types/>', 'word/document.xml': DOCUMENT }))).toBe(EXPECTED);
    expect(await readDocxText(await zip({ 'word/document.xml': DOCUMENT }, false))).toBe(EXPECTED);
    expect(await readZipEntry(await zip({ 'a.txt': 'x' }), 'missing.xml')).toBeNull();
  });

  it('refuses files that are not .docx, and bombs that unpack too large', async () => {
    await expect(readDocxText(enc.encode('plain text'))).rejects.toBeInstanceOf(FileTextError);
    await expect(readDocxText(await zip({ 'other.xml': '<x/>' }))).rejects.toThrow("isn't a Word .docx file");
    await expect(readZipEntry(await zip({ 'big.xml': 'a'.repeat(5000) }), 'big.xml', 1000)).rejects.toThrow('too large');
  });

  it('gives the same notes as pasting the extracted text', async () => {
    const file = new File([await zip({ 'word/document.xml': DOCUMENT })], 'notes.docx');
    expect(await readNotesFile(file)).toEqual({ text: EXPECTED });
  });
});

describe('PDF text (PRD-1 phase 2)', () => {
  const line = (str: string, y: number, height = 10): PdfItem => ({ str, hasEOL: true, y, height });

  it('builds headings from larger text, joins wrapped lines, keeps bullets and drops page numbers', () => {
    const pages: PdfItem[][] = [
      [
        line('Cell energy', 760, 18),
        { str: 'ATP is the energy ', hasEOL: false, y: 720, height: 10 },
        { str: 'currency of the cell and is re-', hasEOL: true, y: 720, height: 10 },
        line('generated by respiration.', 708),
        line('• Glycolysis splits glucose', 680),
        line('- The Krebs cycle makes NADH', 668),
        line('Oxidative phosphorylation makes most ATP.', 640),
        line('1', 40)
      ],
      [line('Page 2 of 2', 800), line('Fermentation regenerates NAD+.', 760)]
    ];
    expect(pdfPagesToMarkdown(pages)).toBe(
      '## Cell energy\n\nATP is the energy currency of the cell and is regenerated by respiration.\n\n- Glycolysis splits glucose\n- The Krebs cycle makes NADH\n\nOxidative phosphorylation makes most ATP.\n\nFermentation regenerates NAD+.\n'
    );
  });

  it('keeps bare-number body lines and only drops sequenced edge page numbers', () => {
    const body = pdfPagesToMarkdown([
      [line('The treaty was signed in', 100), line('1919', 88), line('and took effect.', 76), line('1984', 64)],
      [line('A new page of history.', 100), line('47', 40)]
    ]);
    expect(body).toContain('1919');
    expect(body).toContain('1984');
    // Excerpt pages numbered 47, 48 at the foot: both follow the sequence.
    const excerpt = pdfPagesToMarkdown([
      [line('First excerpt page.', 100), line('47', 40)],
      [line('Second excerpt page.', 100), line('48', 40)]
    ]);
    expect(excerpt).toBe('First excerpt page.\n\nSecond excerpt page.\n');
    // A lone trailing number that matches no sequence stays as data.
    const lone = pdfPagesToMarkdown([[line('Answer count:', 100), line('42', 40)]]);
    expect(lone).toContain('42');
  });

  it('reads row-wise two-column pages column by column', () => {
    const at = (str: string, x: number, y: number): PdfItem => ({ str, hasEOL: true, y, height: 12, x });
    const pages: PdfItem[][] = [
      [
        at('Left col line one', 50, 100),
        at('Right col line one', 300, 100),
        at('Left col line two', 50, 88),
        at('Right col line two', 300, 88)
      ]
    ];
    expect(pdfPagesToMarkdown(pages)).toBe('Left col line one Left col line two Right col line one Right col line two\n');
    // Without a consistent gutter the stream order is kept as it was.
    const single: PdfItem[][] = [[at('Indented line', 300, 100), at('Margin line', 50, 88), at('Another indent', 300, 76)]];
    expect(pdfPagesToMarkdown(single)).toBe('Indented line Margin line Another indent\n');
    // Two fragments of one single-column line start a word-space apart, not
    // a gutter apart: never split those into columns.
    const frag = (str: string, x: number, y: number, eol: boolean): PdfItem => ({ str, hasEOL: eol, y, height: 12, x });
    const fragments: PdfItem[][] = [
      [
        frag('Alpha part one ', 50, 100, false),
        frag('continues here', 130, 100, true),
        frag('Beta part two ', 50, 88, false),
        frag('continues here', 130, 88, true),
        frag('Gamma part 3 ', 50, 76, false),
        frag('continues here', 130, 76, true)
      ]
    ];
    expect(pdfPagesToMarkdown(fragments)).toBe(
      'Alpha part one continues here Beta part two continues here Gamma part 3 continues here\n'
    );
  });

  it('keeps a wrapped bullet line with its bullet at loose line spacing', () => {
    const pages: PdfItem[][] = [[line('• Glycolysis splits glucose', 700), line('and makes ATP.', 686), line('Fermentation follows.', 630)]];
    expect(pdfPagesToMarkdown(pages)).toBe('- Glycolysis splits glucose and makes ATP.\n\nFermentation follows.\n');
  });

  it('refuses a file that is not a PDF before loading pdf.js', async () => {
    await expect(readPdfText(enc.encode('hello'))).rejects.toThrow("isn't a PDF");
    const result = await readNotesFile(new File(['hello'], 'lecture.pdf'));
    expect(result).toEqual({ error: "lecture.pdf isn't a PDF." });
  });

  it('stops extracting once the text is far past the notes limit, instead of reading every page', async () => {
    pdfStub.pagesRead = 0;
    await expect(readPdfText(enc.encode('%PDF-1.4 fake'))).rejects.toThrow(/too much text|split/i);
    expect(pdfStub.pagesRead).toBeLessThan(300);
  });

  it('rejects oversized documents by size before reading them', async () => {
    const big = new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'huge.pdf');
    expect(await readNotesFile(big)).toEqual({ error: 'huge.pdf is 10.0 MB; the limit for .pdf files is 10 MB.' });
  });
});

describe('notes file encoding', () => {
  const utf16le = (s: string) => {
    const bytes = new Uint8Array(2 + s.length * 2);
    bytes[0] = 0xff;
    bytes[1] = 0xfe;
    for (let i = 0; i < s.length; i += 1) {
      bytes[2 + i * 2] = s.charCodeAt(i) & 0xff;
      bytes[3 + i * 2] = s.charCodeAt(i) >> 8;
    }
    return bytes;
  };

  it('reads a UTF-16 text file instead of calling it binary', async () => {
    const file = new File([utf16le('Café notes.')], 'notes.txt');
    expect(await readNotesFile(file)).toEqual({ text: 'Café notes.' });
  });

  it('reads a Windows-1252 text file without mojibake', async () => {
    const file = new File([new Uint8Array([0x43, 0x61, 0x66, 0xe9, 0x0a])], 'notes.txt');
    expect(await readNotesFile(file)).toEqual({ text: 'Café\n' });
  });
});

describe('withFileTitle', () => {
  it('adds the file name as a heading only when the notes have none', () => {
    expect(withFileTitle('Plain text.', 'Unit 4 Exam Notes.txt')).toBe('# Unit 4 Exam Notes\n\nPlain text.');
    expect(withFileTitle('Intro\n\n## Part\n\nText.', 'a.md')).toBe('Intro\n\n## Part\n\nText.');
    expect(withFileTitle('Text.', 'cost_$5 *draft*.md')).toBe('# cost 5 draft\n\nText.');
    expect(withFileTitle('Text.', '.md')).toBe('Text.');
    expect(withFileTitle('```\n# comment\n```\n\nBody.', 'My Notes.md')).toBe('# My Notes\n\n```\n# comment\n```\n\nBody.');
  });
});
