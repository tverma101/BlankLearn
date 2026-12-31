// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { deflateSync, unzipSync, zipSync } from 'fflate';
import initSqlJs, { type SqlJsStatic } from 'sql.js';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { extractCards } from '../../src/core/facts';
import { usableImportCards } from '../../src/client/cardIO';
import { readZipEntry } from '../../src/client/fileText';
import { createFolderPath, folderPath, folderStore } from '../../src/client/folders';
import {
  ankiHtmlToText,
  detectQuizletImport,
  ImportFileError,
  listZipEntries,
  parseAnkiPackage,
  parseImportZip,
  parseMarkdownZip,
  readSqliteTables
} from '../../src/client/importFiles';
import { createNote, noteStore } from '../../src/client/notes';
import { readNotesFile } from '../../src/client/readNotes';
import { titleFromMarkdown } from '../../src/client/recent';
import { MAX_PART_BYTES } from '../../src/client/sourceFiles';

const fixture = (name: string) => new Uint8Array(readFileSync(`tests/fixtures/import/${name}`));
const enc = new TextEncoder();

type CraftedEntry = {
  name: string;
  /** The bytes physically sitting after the local header (the entry's real content). */
  data: Uint8Array;
  method?: number;
  /** Declared sizes, defaulting to the physical length — hostile zips can lie. */
  compressedSize?: number;
  unpackedSize?: number;
};

/** A hand-rolled zip with full control over the declared-versus-actual layout, for hostile cases. */
function craftedZip(entries: CraftedEntry[], comment: Uint8Array = new Uint8Array()): Uint8Array {
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBytes = enc.encode(entry.name);
    const method = entry.method ?? 0;
    const compressed = entry.compressedSize ?? entry.data.length;
    const unpacked = entry.unpackedSize ?? entry.data.length;
    const local = new Uint8Array(30 + nameBytes.length + entry.data.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(8, method, true);
    lv.setUint32(18, compressed, true);
    lv.setUint32(22, unpacked, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(entry.data, 30 + nameBytes.length);
    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(10, method, true);
    cv.setUint32(20, compressed, true);
    cv.setUint32(24, unpacked, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    locals.push(local);
    centrals.push(central);
    offset += local.length;
  }
  const end = new Uint8Array(22 + comment.length);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, centrals.length, true);
  ev.setUint16(10, centrals.length, true);
  ev.setUint32(12, centrals.reduce((n, c) => n + c.length, 0), true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, comment.length, true);
  end.set(comment, 22);
  const parts = [...locals, ...centrals, end];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** A minimal stored (uncompressed) zip, for malformed-input cases. */
function storedZip(files: Record<string, string | Uint8Array>): Uint8Array {
  return craftedZip(
    Object.entries(files).map(([name, content]) => ({ name, data: typeof content === 'string' ? enc.encode(content) : content }))
  );
}

beforeEach(() => {
  localStorage.clear();
});

const DOCX_MARKDOWN = [
  '# Cell energy',
  '',
  '## Glycolysis',
  '',
  '**ATP** is the energy currency of the cell.',
  '',
  "**Mitochondria**: make most of the cell's ATP.",
  '',
  'Glycolysis splits glucose into two pyruvate molecules.',
  '',
  '- **Fermentation**: regenerates NAD+ without oxygen.',
  '',
  '## Key terms',
  '',
  '| Term | Meaning |',
  '| --- | --- |',
  '| NADH | Electron carrier |',
  '| Osmosis | Water moving across a membrane |',
  ''
].join('\n');

describe('Google Docs .docx import (issue #283)', () => {
  it('turns the real fixture into notes and the cards a study set exposes', async () => {
    const file = new File([fixture('google-docs-notes.docx')], 'Cell energy.docx');
    const imported = await readNotesFile(file);
    expect(imported).toEqual({ text: DOCX_MARKDOWN });
    if (!('text' in imported)) return;

    const notes = imported.text;
    expect(titleFromMarkdown(notes)).toBe('Cell energy');

    const cards = extractCards(notes);
    expect(cards.map(({ kind, term, definition }) => [kind, term, definition])).toEqual([
      ['definition', 'ATP', 'the energy currency of the cell'],
      ['definition', 'Mitochondria', "make most of the cell's ATP."],
      ['definition', 'Glycolysis', 'splits glucose into two pyruvate molecules'],
      ['definition', 'Fermentation', 'regenerates NAD+ without oxygen.'],
      ['definition', 'NADH', 'Electron carrier'],
      ['definition', 'Osmosis', 'Water moving across a membrane']
    ]);
    expect(new Set(cards.map((card) => card.id)).size).toBe(cards.length);
  });

  it('reports a non-Word file, a zip without document.xml, and malformed XML', async () => {
    await expect(readNotesFile(new File(['plain text'], 'broken.docx'))).resolves.toEqual({
      error: "broken.docx isn't a Word .docx file."
    });

    const missing = new File([new Uint8Array(storedZip({ '[Content_Types].xml': '<Types/>' }))], 'missing.docx');
    await expect(readNotesFile(missing)).resolves.toEqual({ error: "missing.docx isn't a Word .docx file." });

    const malformed = new File(
      [
        new Uint8Array(
          storedZip({
            'word/document.xml':
              '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p></w:body></w:document>'
          })
        )
      ],
      'malformed.docx'
    );
    await expect(readNotesFile(malformed)).resolves.toEqual({
      error: "malformed.docx isn't a readable Word document."
    });
  });

  it('reports a Word file with no text instead of importing an empty set', async () => {
    const empty = new File(
      [
        new Uint8Array(
          storedZip({
            'word/document.xml':
              '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p/></w:body></w:document>'
          })
        )
      ],
      'empty.docx'
    );
    await expect(readNotesFile(empty)).resolves.toEqual({ error: 'empty.docx has no text.' });
  });
});

describe('Anki .apkg import (issue #283)', () => {
  it('imports basic and cloze notes from the real fixture, decks to folders, nothing lost', async () => {
    const { groups, skipped } = await parseAnkiPackage(fixture('anki-bio.apkg'), 'anki-bio');
    expect(groups).toEqual([
      {
        title: 'Cell energy',
        folderPath: ['Biology'],
        cards: [
          { term: 'Mitochondria', definition: "Makes most of the cell's energy (ATP)." },
          { term: 'Glycolysis', definition: 'Splits glucose into two pyruvate molecules.' },
          { term: 'Chlorophyll', definition: 'Green pigment in chloroplasts. [image: leaf.jpg]' }
        ]
      },
      {
        title: 'Respiration',
        folderPath: ['Biology', 'Cell energy'],
        cards: [
          { term: 'The ______ produces NADH.', definition: 'Krebs cycle · Anaerobic steps first.' },
          { term: 'The Krebs cycle produces ______ (electron carrier).', definition: 'NADH · Anaerobic steps first.' },
          { term: 'Water moves by ______ across a membrane.', definition: 'osmosis' }
        ]
      }
    ]);
    // Every kept card survives the same filtering a save applies: no lost cards.
    for (const group of groups) expect(usableImportCards(group.cards).cards).toEqual(group.cards);
    expect(skipped).toEqual([
      { name: 'leaf.jpg', reason: 'media files are not imported' },
      { name: 'Orphan term', reason: 'has no card in any deck' },
      { name: 'What is ATP synthase?', reason: 'has an empty front or back' }
    ]);
  });

  it('reads a many-note deck (interior pages) and a long field (overflow pages)', async () => {
    const { groups, skipped } = await parseAnkiPackage(fixture('anki-many.apkg'), 'anki-many');
    expect(skipped).toEqual([]);
    expect(groups).toHaveLength(1);
    const cards = groups[0]!.cards;
    expect(cards).toHaveLength(301);
    expect(new Set(cards.map((c) => c.term)).size).toBe(301);
    expect(cards.find((c) => c.term === 'Term 299')?.definition).toBe('Meaning number 299');
    const long = cards.find((c) => c.term === 'Long back term');
    expect(long?.definition).toHaveLength(1000);
    expect(long?.definition.startsWith('Long xxx')).toBe(true);
  });

  it('turns field HTML into card text', () => {
    expect(ankiHtmlToText('One<br>two &amp; <b>three</b> &#39;four&#39;')).toBe("One two & **three** 'four'");
    expect(ankiHtmlToText('<strong>Strong</strong> and <em>emphasis</em> and <i>italics</i>')).toBe('**Strong** and *emphasis* and *italics*');
    expect(ankiHtmlToText('caf&eacute; &rsquo;quoted&rsquo; &hellip; &copy; &deg;C &Eacute;tude')).toBe('café ’quoted’ … © °C Étude');
    expect(ankiHtmlToText('<img src="media/pic 1.jpg">after')).toBe('[image: pic 1.jpg] after');
    // Anki writes MathJax delimiters; BlankLearn cards render $…$, so the
    // backslash forms must convert instead of showing literally — except
    // inside code, where they are just characters.
    expect(ankiHtmlToText('Energy \\(x^{2}\\) and display \\[y=1\\] done')).toBe('Energy $x^{2}$ and display $$y=1$$ done');
    expect(ankiHtmlToText('<code>\\(not math\\)</code>')).toBe('\\(not math\\)');
  });

  it('keeps plain-text angle brackets and only strips tag-shaped markup', () => {
    expect(ankiHtmlToText('a < b and c > d')).toBe('a < b and c > d');
    expect(ankiHtmlToText('I <3 this and a < b > c')).toBe('I <3 this and a < b > c');
    expect(ankiHtmlToText('<span class="x">kept</span> <!-- gone -->text')).toBe('kept text');
    expect(ankiHtmlToText('&lt;tag&gt; shown as text')).toBe('<tag> shown as text');
  });

  it('keeps line breaks inside multiline code as a fenced block', () => {
    expect(ankiHtmlToText('<code>let a = 1;<br>let b = 2;</code>')).toBe('```\nlet a = 1;\nlet b = 2;\n```');
    expect(ankiHtmlToText('<code>line1<br/>line2</code> after')).toBe('```\nline1\nline2\n```\nafter');
    expect(ankiHtmlToText('<code>if (a < b) { run(); }</code>')).toBe('if (a < b) { run(); }');
  });

  it('decodes Greek and math named entities and digit entities', () => {
    expect(ankiHtmlToText('&alpha; &beta; &gamma; &theta; &lambda; &mu; &pi; &sigma; &omega; &Alpha; &Omega;')).toBe(
      'α β γ θ λ μ π σ ω Α Ω'
    );
    expect(ankiHtmlToText('&infin; &sum; &prod; &radic; &ne; &le; &ge; &minus; &rarr; &larr; &forall; &isin; &int;')).toBe(
      '∞ ∑ ∏ √ ≠ ≤ ≥ − → ← ∀ ∈ ∫'
    );
    expect(ankiHtmlToText('&frac12; &sup2; &sup3;')).toBe('½ ² ³');
    expect(ankiHtmlToText('&#55296; &#xD800;')).toBe('&#55296; &#xD800;');
  });

  it('drops [sound:] references from card text', () => {
    expect(ankiHtmlToText('Listen [sound:pronounce.mp3] now')).toBe('Listen now');
    expect(ankiHtmlToText('[sound:a.mp3]word[sound:b.mp3]')).toBe('word');
  });

  it('refuses a modern .anki21b package instead of importing its decoy collection.anki2 (#368)', async () => {
    const zip = storedZip({ 'collection.anki2': 'SQLite format 3 decoy', 'collection.anki21b': 'zstd bytes' });
    await expect(parseAnkiPackage(zip)).rejects.toThrow(/anki21b/);
    await expect(parseAnkiPackage(zip)).rejects.toThrow(/Support older Anki versions/);
    await expect(parseImportZip(zip)).rejects.toThrow(/anki21b/);
  });

  it('fails safely on malformed files', async () => {
    await expect(parseImportZip(enc.encode('not a zip'))).rejects.toBeInstanceOf(ImportFileError);
    await expect(parseAnkiPackage(storedZip({ 'readme.txt': 'hello' }))).rejects.toThrow("isn't an Anki .apkg file");
    await expect(parseAnkiPackage(storedZip({ 'collection.anki2': 'SQLite format 3 is a lie' }))).rejects.toThrow("couldn't be read as an Anki deck");
    await expect(parseImportZip(storedZip({ 'a.txt': 'hello' }))).rejects.toThrow("isn't an Anki .apkg file or a Markdown-export zip");
    // A damaged deflate stream is a readable-zip ImportFileError, never a bare stream TypeError.
    const garbage = new Uint8Array(32).fill(0x07);
    await expect(
      parseAnkiPackage(craftedZip([{ name: 'collection.anki2', data: garbage, method: 8 }, { name: 'media', data: enc.encode('{}') }]))
    ).rejects.toThrow("isn't a readable zip file");
  });

  it('enforces the file and unpacked size guards from SECURITY_MODEL', async () => {
    const bytes = fixture('anki-bio.apkg');
    expect(() => listZipEntries(bytes, { maxFileBytes: 100 })).toThrow('is too large');
    expect(() => listZipEntries(bytes, { maxUnpackedBytes: 100 })).toThrow('is too large once unpacked');
    await expect(parseAnkiPackage(bytes, 'x', { maxFileBytes: 100 })).rejects.toThrow('is too large');
  });
});

describe('Markdown-export zip import (Obsidian, Notion)', () => {
  it('caps titles by code point so an emoji at the boundary stays whole', async () => {
    const bytes = zipSync({ 'Emoji.md': enc.encode(`# ${'a'.repeat(119)}😀tail\n\nBody text.`) });
    const { notes } = await parseMarkdownZip(bytes);
    expect(notes[0]?.title).toBe(`${'a'.repeat(119)}😀`);
  });

  it('makes one note per file with folders kept, and lists what it skipped', async () => {
    const { notes, skipped } = await parseMarkdownZip(fixture('obsidian-vault.zip'));
    expect(notes.map((n) => ({ title: n.title, folderPath: n.folderPath }))).toEqual([
      { title: 'Cells', folderPath: ['Biology', 'Unit 1'] },
      { title: 'Genetics', folderPath: ['Biology'] },
      { title: 'Welcome', folderPath: [] },
      { title: 'Geography', folderPath: ['School'] }
    ]);
    expect(notes[0]?.body).toContain('smallest unit of life');
    expect(skipped).toEqual([
      { name: 'Biology/Unit 1/diagram.png', reason: 'is not a Markdown file' },
      { name: 'Empty.md', reason: 'is empty' }
    ]);
  });

  it('routes a zip by its contents', async () => {
    expect((await parseImportZip(fixture('anki-bio.apkg'))).kind).toBe('anki');
    expect((await parseImportZip(fixture('obsidian-vault.zip'))).kind).toBe('notes');
  });

  it('creates the folders and notes without touching existing ones', async () => {
    const existing = createNote({ title: 'Cells', body: 'My own cells note.' });
    const { notes } = await parseMarkdownZip(fixture('obsidian-vault.zip'));
    for (const note of notes) createNote({ title: note.title, body: note.body, folderId: createFolderPath(note.folderPath) });

    const folders = folderStore.all();
    const cells = noteStore.all().find((n) => n.title === 'Cells' && n.id !== existing.id);
    expect(cells).toBeTruthy();
    expect(folderPath(folders, cells?.folderId ?? null).map((f) => f.name)).toEqual(['Biology', 'Unit 1']);
    // The learner's own note is untouched, and the import only added.
    expect(noteStore.get(existing.id)?.body).toBe('My own cells note.');
    expect(noteStore.all()).toHaveLength(notes.length + 1);
  });

  it('splits a long Markdown note into parts that fit one study set', async () => {
    const body = Array.from({ length: 100 }, (_, i) => `Section ${i}: ${'word '.repeat(500)}end-${i}.`).join('\n\n');
    const { notes } = await parseMarkdownZip(zipSync({ 'Biology/Unit 1/Biology.md': enc.encode(`# Biology\n\n${body}`) }));
    expect(notes.length).toBeGreaterThan(2);
    expect(notes[0]?.title).toBe(`Biology (part 1 of ${notes.length})`);
    expect(notes.at(-1)?.title).toBe(`Biology (part ${notes.length} of ${notes.length})`);
    for (const note of notes) {
      expect(enc.encode(note.body).length).toBeLessThanOrEqual(MAX_PART_BYTES);
      expect(note.folderPath).toEqual(['Biology', 'Unit 1']);
    }
    const joined = notes.map((note) => note.body).join('\n');
    for (let i = 0; i < 100; i += 1) expect(joined).toContain(`end-${i}.`);
    // A title at the length cap still fits its part suffix.
    const longTitle = 'a'.repeat(119);
    const capped = await parseMarkdownZip(zipSync({ 'Long.md': enc.encode(`# ${longTitle}\n\n${body}`) }));
    const suffix = ` (part 1 of ${capped.notes.length})`;
    expect(capped.notes[0]?.title).toBe(`${'a'.repeat(120 - suffix.length)}${suffix}`);
  });

  it('imports a vault with more than 1,000 small notes instead of refusing it whole', async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 1001; i += 1) files[`note-${i}.md`] = `# Note ${i}\n\nBody ${i}.`;
    const { notes, skipped } = await parseMarkdownZip(storedZip(files));
    expect(notes).toHaveLength(1001);
    expect(skipped).toEqual([]);
    expect(notes[1000]?.title).toBe('Note 1000');
  });

  it('folds paths deeper than folders nest, and reuses folders', () => {
    const deep = createFolderPath(['A', 'B', 'C', 'D']);
    expect(folderPath(folderStore.all(), deep).map((f) => f.name)).toEqual(['A', 'B / C / D']);
    expect(createFolderPath(['A', 'B / C / D'])).toBe(deep);
    expect(createFolderPath([])).toBeNull();
  });
});

describe('Quizlet Export detection', () => {
  it('detects the app default (tab, newline) in the fixture export', () => {
    const text = new TextDecoder().decode(fixture('quizlet-export.txt'));
    const detected = detectQuizletImport(text);
    expect(detected.options.term).toBe('tab');
    expect(detected.options.card).toBe('newline');
    expect(detected.cards).toEqual([
      { term: 'ATP', definition: 'Energy currency of the cell' },
      { term: 'NADH', definition: 'Electron carrier' },
      { term: 'Glycolysis', definition: 'Splits glucose into pyruvate' }
    ]);
    expect(detected.skipped).toBe(1);
  });

  it('detects comma terms and semicolon or blank-line card breaks', () => {
    const comma = detectQuizletImport('ATP,energy currency\nNADH,electron carrier\n');
    expect(comma.options).toMatchObject({ term: 'comma', card: 'newline' });
    expect(comma.cards).toHaveLength(2);

    const semicolon = detectQuizletImport('ATP - energy currency; NADH - electron carrier;');
    expect(semicolon.options).toMatchObject({ term: 'custom', customTerm: ' - ', card: 'semicolon' });
    expect(semicolon.cards).toEqual([
      { term: 'ATP', definition: 'energy currency' },
      { term: 'NADH', definition: 'electron carrier' }
    ]);

    const bareSemicolon = detectQuizletImport('ATP - energy;NADH - carrier');
    expect(bareSemicolon.options).toMatchObject({ term: 'custom', customTerm: ' - ', card: 'semicolon' });
    expect(bareSemicolon.cards).toEqual([
      { term: 'ATP', definition: 'energy' },
      { term: 'NADH', definition: 'carrier' }
    ]);

    const semicolonInWord = detectQuizletImport('ATP\tenergy;NADH carrier; NADH\telectron carrier;');
    expect(semicolonInWord.options).toMatchObject({ term: 'tab', card: 'semicolon' });
    expect(semicolonInWord.cards).toEqual([
      { term: 'ATP', definition: 'energy;NADH carrier' },
      { term: 'NADH', definition: 'electron carrier' }
    ]);

    const semicolonsInLines = detectQuizletImport('run\tto move fast, sprint;to operate, manage;to flow, stream\nset\tto put, place;a group, collection\n');
    expect(semicolonsInLines.options).toMatchObject({ term: 'tab', card: 'newline' });
    expect(semicolonsInLines.cards).toEqual([
      { term: 'run', definition: 'to move fast, sprint;to operate, manage;to flow, stream' },
      { term: 'set', definition: 'to put, place;a group, collection' }
    ]);

    const blankLines = detectQuizletImport('ATP - energy currency\n\nNADH - electron carrier\n');
    expect(blankLines.options.card).toBe('custom');
    expect(blankLines.cards).toHaveLength(2);
  });
});

// ── Security-review regression tests ─────────────────────────────────────────

/** SQLite varint bytes (7 bits per byte, big-endian, high bit continuing). */
function sqliteVarintBytes(value: number): number[] {
  const groups: number[] = [];
  let rest = value;
  do {
    groups.unshift(rest % 128);
    rest = Math.floor(rest / 128);
  } while (rest > 0);
  return groups.map((group, i) => (i < groups.length - 1 ? group | 0x80 : group));
}

/**
 * A one-page SQLite file whose single table cell declares a payload length of
 * 2^53 bytes. Two properties make this the discriminating case: allocating that
 * much must throw a RangeError in every ECMAScript implementation (the length
 * is past the 2^53 - 1 index range), so the pre-fix scan crashed differently
 * than the post-fix rejection; and the spill formula happens to leave exactly
 * `minLocal` bytes on the page, so every pre-allocation bounds check passes and
 * only the capacity check can reject it.
 */
function sqliteWithHugePayload(): Uint8Array {
  const pageSize = 4096;
  const usable = pageSize;
  const maxLocal = usable - 35;
  const minLocal = Math.floor(((usable - 12) * 32) / 255) - 23;
  const length = 2 ** 53;
  let local = minLocal + ((length - minLocal) % (usable - 4));
  if (local > maxLocal) local = minLocal;
  expect(local).toBe(minLocal);
  const lengthBytes = sqliteVarintBytes(length);

  const bytes = new Uint8Array(pageSize);
  bytes.set(enc.encode('SQLite format 3\0'), 0);
  const view = new DataView(bytes.buffer);
  view.setUint16(16, pageSize, false);
  // Page 1 is a leaf table b-tree page with one cell, its header at offset 100.
  const cellAt = 110;
  bytes[100] = 0x0d;
  view.setUint16(103, 1, false); // one cell
  view.setUint16(105, cellAt, false); // cell content area
  view.setUint16(108, cellAt, false); // the cell pointer
  bytes.set(lengthBytes, cellAt);
  bytes[cellAt + lengthBytes.length] = 1; // rowid 1
  // The local payload bytes and the 4-byte overflow pointer stay zeroed.
  return bytes;
}

describe('SQLite payload length is bounded by the database bytes (MEDIUM 1)', () => {
  it('rejects a cell declaring a payload the file cannot hold instead of allocating it', () => {
    const hostile = sqliteWithHugePayload();
    // Before the fix this threw a RangeError (or worse) allocating gigabytes;
    // the corrupt database must be rejected as what it is.
    expect(() => readSqliteTables(hostile)).toThrow(ImportFileError);
    expect(() => readSqliteTables(hostile)).toThrow("couldn't be read as an Anki deck");
  });

  it('still reads a database whose spilling cells the file really holds', () => {
    // The many-note fixture carries a field long enough to spill onto overflow
    // pages: exactly the legitimate shape the capacity check must not reject.
    const db = unzipSync(fixture('anki-many.apkg'))['collection.anki2'] as Uint8Array;
    const tables = readSqliteTables(db);
    expect(tables.get('notes')?.rows).toHaveLength(301);
    const long = tables.get('notes')?.rows.some((row) => String(row[5]).length > 5000);
    expect(long).toBe(true);
  });
});

describe('Markdown note titles keep heading content ending in #', () => {
  it('does not treat an unspaced trailing # as a closing heading sequence', async () => {
    const { notes } = await parseMarkdownZip(
      storedZip({
        'csharp.md': '# C#\n\nA language.\n',
        'fsharp.md': '# F#\n\nA functional language.\n',
        'closing.md': '# Closing ###\n\nBody.\n',
        'issue.md': '# Issue#\n\nBody.\n'
      })
    );
    expect(notes.map((n) => n.title)).toEqual(['C#', 'F#', 'Closing', 'Issue#']);
  });
});

describe('stored zip entries enforce the actual-size guards (MEDIUM 2)', () => {
  it('skips a stored entry lying about its unpacked size instead of importing oversized notes', async () => {
    const big = new Uint8Array(1024 * 1024 + 1).fill(120); // 1 MB + 1 byte of 'x'
    const bytes = craftedZip([
      { name: 'First.md', data: enc.encode('# First\n\nA valid note.\n') },
      // The probe shape: 10 unpacked bytes declared, over 1 MB actually stored.
      { name: 'Big.md', data: big, method: 0, compressedSize: big.length, unpackedSize: 10 },
      { name: 'Last.md', data: enc.encode('# Last\n\nAnother valid note.\n') }
    ]);
    const { notes, skipped } = await parseMarkdownZip(bytes);
    expect(notes.map((n) => n.title)).toEqual(['First', 'Last']);
    for (const note of notes) expect(note.body.length).toBeLessThan(2000);
    expect(skipped).toEqual([{ name: 'Big.md', reason: 'is too large once unpacked' }]);
  });

  it('skips a stored entry whose declared bytes run past the end of the file', async () => {
    const bytes = craftedZip([
      { name: 'First.md', data: enc.encode('# First\n\nA valid note.\n') },
      // Only 16 bytes are really there, but the central directory claims 2000.
      { name: 'Cut.md', data: enc.encode('partial content!'), compressedSize: 2000, unpackedSize: 16 }
    ]);
    const { notes, skipped } = await parseMarkdownZip(bytes);
    expect(notes.map((n) => n.title)).toEqual(['First']);
    expect(skipped).toEqual([{ name: 'Cut.md', reason: "isn't a readable zip file" }]);
  });

  it('still imports honest stored entries, and the docx reader applies the same guards', async () => {
    const honest = craftedZip([{ name: 'Note.md', data: enc.encode('# Stored\n\nKept as is.\n') }]);
    const { notes, skipped } = await parseMarkdownZip(honest);
    expect(notes.map((n) => n.title)).toEqual(['Stored']);
    expect(skipped).toEqual([]);

    // fileText.ts carries its own copy of the zip reader: same lying entry
    // must throw there too, and a truncated one must read as absent.
    const lying = craftedZip([
      { name: 'word/document.xml', data: new Uint8Array(2000), method: 0, compressedSize: 2000, unpackedSize: 10 }
    ]);
    await expect(readZipEntry(lying, 'word/document.xml', 1000)).rejects.toThrow('is too large once unpacked');
    const truncated = craftedZip([
      { name: 'word/document.xml', data: enc.encode('partial content!'), compressedSize: 2000, unpackedSize: 16 }
    ]);
    expect(await readZipEntry(truncated, 'word/document.xml', 4000)).toBeNull();
    // An honest stored entry within the limit still reads fine.
    const fine = craftedZip([{ name: 'word/document.xml', data: enc.encode('<w:document/>') }]);
    const read = await readZipEntry(fine, 'word/document.xml', 1000);
    expect(read && new TextDecoder().decode(read)).toBe('<w:document/>');
  });
});

describe('one damaged entry does not abort the whole zip import (MEDIUM 3)', () => {
  it('imports the valid notes around a corrupt deflate entry and lists the damage', async () => {
    const bytes = craftedZip([
      { name: 'Before.md', data: enc.encode('# Before\n\nValid.\n') },
      // Not a deflate stream at all: the first byte already means BTYPE 3.
      { name: 'broken.md', data: new Uint8Array([0xff, 0xff, 0xff, 0xff, 0xff, 0xff]), method: 8, compressedSize: 6, unpackedSize: 6 },
      { name: 'After.md', data: enc.encode('# After\n\nAlso valid.\n') }
    ]);
    const { notes, skipped } = await parseMarkdownZip(bytes);
    expect(notes.map((n) => n.title)).toEqual(['Before', 'After']);
    expect(skipped).toEqual([{ name: 'broken.md', reason: "isn't a readable zip file" }]);
  });
});

describe('a zip that lies about unpacked sizes cannot exceed the total cap (zip bomb)', () => {
  it('stops at the actual unpacked total, not the declared one', async () => {
    // Each entry declares 10 unpacked bytes but really inflates to 300 KB.
    // The declared total slips under the 20 MB gate, so only counting the
    // actual bytes keeps the tab from holding ~27 MB of notes (and, with
    // more entries, far more).
    const body = 'x'.repeat(300_000);
    const deflated = deflateSync(enc.encode(`# Note\n\n${body}\n`));
    const entries = Array.from({ length: 90 }, (_, i) => ({
      name: `Note${i}.md`,
      data: deflated,
      method: 8,
      compressedSize: deflated.length,
      unpackedSize: 10
    }));
    const { notes, skipped } = await parseMarkdownZip(craftedZip(entries));
    const total = notes.reduce((n, note) => n + note.body.length, 0);
    expect(notes.length).toBeGreaterThan(0);
    expect(total).toBeLessThanOrEqual(20 * 1024 * 1024);
    expect(skipped.some((s) => /20 MB/.test(s.reason))).toBe(true);
  });
});

describe('macOS AppleDouble files are not imported as junk notes (LOW 2)', () => {
  it('passes over __MACOSX paths and ._ twins while real skips are still listed', async () => {
    const bytes = craftedZip([
      { name: 'Cells.md', data: enc.encode('# Cells\n\nThe real note.\n') },
      { name: '__MACOSX/._Cells.md', data: enc.encode('# ._Cells\n\nAppleDouble junk.\n') },
      { name: '__MACOSX/Cells.md', data: enc.encode('# Twin\n\nAlso junk.\n') },
      { name: '._Loose.md', data: enc.encode('# ._Loose\n\nTwin junk at the root.\n') },
      { name: 'pic.png', data: new Uint8Array([0x89, 0x50]) }
    ]);
    const { notes, skipped } = await parseMarkdownZip(bytes);
    expect(notes.map((n) => n.title)).toEqual(['Cells']);
    expect(skipped).toEqual([{ name: 'pic.png', reason: 'is not a Markdown file' }]);
  });
});

describe('the end-of-central-directory scan checks the comment length (LOW 3)', () => {
  it('reads entries past a fake end record planted in the zip comment', async () => {
    const comment = new Uint8Array(34);
    comment.set([0x50, 0x4b, 0x05, 0x06], 0); // the end-record signature, then zeros
    const bytes = craftedZip([{ name: 'Note.md', data: enc.encode('# Real\n\nFound anyway.\n') }], comment);
    // Before the fix the scan latched onto the planted signature: zero entries.
    expect(listZipEntries(bytes).map((e) => e.name)).toEqual(['Note.md']);
    const { notes } = await parseMarkdownZip(bytes);
    expect(notes.map((n) => n.title)).toEqual(['Real']);
    // The docx reader's copy of the scan agrees.
    expect(await readZipEntry(craftedZip([{ name: 'word/document.xml', data: enc.encode('<x/>') }], comment), 'word/document.xml')).not.toBeNull();
  });
});

// ── Multi-card Anki notes (LOW 1) ────────────────────────────────────────────

let SQL: SqlJsStatic;
beforeAll(async () => {
  SQL = await initSqlJs();
});

function openAnkiDb(): InstanceType<SqlJsStatic['Database']> {
  const db = new SQL.Database();
  db.run(`
    CREATE TABLE col (id integer primary key, crt integer not null, mod integer not null,
      scm integer not null, ver integer not null, dty integer not null, usn integer not null,
      ls integer not null, conf text not null, models text not null, decks text not null,
      dconf text not null, tags text not null);
    CREATE TABLE notes (id integer primary key, guid text not null, mid integer not null,
      mod integer not null, usn integer not null, flds text not null, sfld text not null,
      csum integer not null, flags integer not null, data text not null);
    CREATE TABLE cards (id integer primary key, nid integer not null, did integer not null,
      ord integer not null, mod integer not null, usn integer not null, type integer not null,
      queue integer not null, due integer not null, ivl integer not null, factor integer not null,
      reps integer not null, lapses integer not null, left integer not null, odue integer not null,
      odid integer not null, flags integer not null, data text not null);
  `);
  return db;
}

type AnkiModelSpec = {
  flds: Array<{ name: string; ord: number }>;
  tmpls: Array<{ name: string; ord: number; qfmt: string; afmt: string }>;
};

/** An .apkg with one deck and one two-card note of the given model shape. */
function twoCardApkg(model: AnkiModelSpec, fields: string[]): Uint8Array {
  const db = openAnkiDb();
  const mid = 1600000000003;
  const deck = 1700000000005;
  const models = { [String(mid)]: { id: mid, name: 'Test model', type: 0, flds: model.flds, tmpls: model.tmpls } };
  const decks = { '1': { id: 1, name: 'Default' }, [String(deck)]: { id: deck, name: 'German' } };
  db.run('INSERT INTO col VALUES (1, 0, 0, 0, 11, 0, -1, 0, ?, ?, ?, ?, ?)', ['{}', JSON.stringify(models), JSON.stringify(decks), '{}', '{}']);
  db.run("INSERT INTO notes VALUES (1001, 'guid-note', ?, 0, -1, ?, ?, 0, 0, '')", [mid, fields.join('\x1f'), fields[0]]);
  for (const ord of [0, 1]) {
    db.run("INSERT INTO cards VALUES (?, 1001, ?, ?, 0, -1, 2, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, '')", [2001 + ord, deck, ord]);
  }
  const bytes = db.export();
  db.close();
  return zipSync({ 'collection.anki2': bytes, media: enc.encode('{}') });
}

describe('a note with two cards in one deck imports both (LOW 1)', () => {
  it('imports the reversed card of a Basic (and reversed card) note with its own front', async () => {
    const apkg = twoCardApkg(
      {
        flds: [
          { name: 'Front', ord: 0 },
          { name: 'Back', ord: 1 }
        ],
        tmpls: [
          { name: 'Card 1', ord: 0, qfmt: '{{Front}}', afmt: '{{FrontSide}}<hr id="answer">{{Back}}' },
          { name: 'Card 2', ord: 1, qfmt: '{{Back}}', afmt: '{{FrontSide}}<hr id="answer">{{Front}}' }
        ]
      },
      ['Dog', 'Hund']
    );
    const { groups, skipped } = await parseAnkiPackage(apkg, 'reversed');
    expect(skipped).toEqual([]);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.cards).toEqual([
      { term: 'Dog', definition: 'Hund' },
      { term: 'Hund', definition: 'Dog' }
    ]);
  });

  it('lists a second card whose template is not a plain field instead of dropping it silently', async () => {
    const apkg = twoCardApkg(
      {
        flds: [
          { name: 'Front', ord: 0 },
          { name: 'Back', ord: 1 }
        ],
        tmpls: [
          { name: 'Card 1', ord: 0, qfmt: '{{Front}}', afmt: '{{FrontSide}}<hr id="answer">{{Back}}' },
          { name: 'Card 2', ord: 1, qfmt: '<div>{{Back}} extra</div>', afmt: '{{FrontSide}}<hr id="answer">{{Front}}' }
        ]
      },
      ['Hase', 'rabbit']
    );
    const { groups, skipped } = await parseAnkiPackage(apkg, 'custom');
    expect(groups[0]?.cards).toEqual([{ term: 'Hase', definition: 'rabbit' }]);
    expect(skipped).toEqual([{ name: 'Hase', reason: "card 2 uses a template BlankLearn can't read" }]);
  });

  it('lists [sound:] files in the skipped-media list, once', async () => {
    const model = {
      flds: [
        { name: 'Front', ord: 0 },
        { name: 'Back', ord: 1 }
      ],
      tmpls: [
        { name: 'Card 1', ord: 0, qfmt: '{{Front}}', afmt: '{{FrontSide}}<hr id="answer">{{Back}}' },
        { name: 'Card 2', ord: 1, qfmt: '{{Back}}', afmt: '{{FrontSide}}<hr id="answer">{{Front}}' }
      ]
    };
    const fields = ['Listen [sound:pronounce.mp3]', 'Audio word'];
    const { groups, skipped } = await parseAnkiPackage(twoCardApkg(model, fields), 'sound');
    expect(groups[0]?.cards).toEqual([
      { term: 'Listen', definition: 'Audio word' },
      { term: 'Audio word', definition: 'Listen' }
    ]);
    expect(skipped).toEqual([{ name: 'pronounce.mp3', reason: 'media files are not imported' }]);

    // When the .apkg does carry the sound file, it is still listed only once.
    const files = unzipSync(twoCardApkg(model, fields));
    files['media'] = enc.encode(JSON.stringify({ '0': 'pronounce.mp3' }));
    files['0'] = enc.encode('fake mp3 bytes');
    const again = await parseAnkiPackage(zipSync(files), 'sound');
    expect(again.skipped).toEqual([{ name: 'pronounce.mp3', reason: 'media files are not imported' }]);
  });
});
