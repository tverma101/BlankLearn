// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { usableImportCards } from '../../src/client/cardIO';
import { createFolderPath, folderPath, folderStore } from '../../src/client/folders';
import {
  ankiHtmlToText,
  detectQuizletImport,
  ImportFileError,
  listZipEntries,
  parseAnkiPackage,
  parseImportZip,
  parseMarkdownZip
} from '../../src/client/importFiles';
import { createNote, noteStore } from '../../src/client/notes';

const fixture = (name: string) => new Uint8Array(readFileSync(`tests/fixtures/import/${name}`));
const enc = new TextEncoder();

/** A minimal stored (uncompressed) zip, for malformed-input cases. */
function storedZip(files: Record<string, string | Uint8Array>): Uint8Array {
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const raw = typeof content === 'string' ? enc.encode(content) : content;
    const nameBytes = enc.encode(name);
    const local = new Uint8Array(30 + nameBytes.length + raw.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint32(18, raw.length, true);
    lv.setUint32(22, raw.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(raw, 30 + nameBytes.length);
    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint32(20, raw.length, true);
    cv.setUint32(24, raw.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    locals.push(local);
    centrals.push(central);
    offset += local.length;
  }
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, centrals.length, true);
  ev.setUint16(10, centrals.length, true);
  ev.setUint32(12, centrals.reduce((n, c) => n + c.length, 0), true);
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

beforeEach(() => {
  localStorage.clear();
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
    expect(ankiHtmlToText('One<br>two &amp; <b>three</b> &#39;four&#39;')).toBe("One two & three 'four'");
    expect(ankiHtmlToText('<img src="media/pic 1.jpg">after')).toBe('[image: pic 1.jpg] after');
  });

  it('fails safely on malformed files', async () => {
    await expect(parseImportZip(enc.encode('not a zip'))).rejects.toBeInstanceOf(ImportFileError);
    await expect(parseAnkiPackage(storedZip({ 'readme.txt': 'hello' }))).rejects.toThrow("isn't an Anki .apkg file");
    await expect(parseAnkiPackage(storedZip({ 'collection.anki2': 'SQLite format 3 is a lie' }))).rejects.toThrow("couldn't be read as an Anki deck");
    await expect(parseImportZip(storedZip({ 'a.txt': 'hello' }))).rejects.toThrow("isn't an Anki .apkg file or a Markdown-export zip");
  });

  it('enforces the file and unpacked size guards from SECURITY_MODEL', async () => {
    const bytes = fixture('anki-bio.apkg');
    expect(() => listZipEntries(bytes, { maxFileBytes: 100 })).toThrow('is too large');
    expect(() => listZipEntries(bytes, { maxUnpackedBytes: 100 })).toThrow('is too large once unpacked');
    await expect(parseAnkiPackage(bytes, 'x', { maxFileBytes: 100 })).rejects.toThrow('is too large');
  });
});

describe('Markdown-export zip import (Obsidian, Notion)', () => {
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

    const blankLines = detectQuizletImport('ATP - energy currency\n\nNADH - electron carrier\n');
    expect(blankLines.options.card).toBe('custom');
    expect(blankLines.cards).toHaveLength(2);
  });
});
