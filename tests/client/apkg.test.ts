import { unzipSync } from 'fflate';
import initSqlJs, { type SqlJsStatic } from 'sql.js';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  BASIC_MODEL_ID,
  ankiCsum,
  ankiHtml,
  buildApkg,
  deckIdFor,
  guidFor,
  sha1Hex
} from '../../src/client/exportApkg';

const NOW = 1_700_000_000_000;
const cards = [
  { term: '**Mitochondria**', definition: 'Makes $ATP$ energy & stores it.' },
  { term: 'Nucleus <control>', definition: 'Holds DNA.\nSecond line.' },
  { term: 'Ribosome', definition: 'Builds proteins.' }
];

let SQL: SqlJsStatic;
beforeAll(async () => {
  SQL = await initSqlJs();
});

const rowsOf = (db: InstanceType<SqlJsStatic['Database']>, sql: string) => db.exec(sql)[0]?.values ?? [];

describe('sha1 (Anki checksum primitive)', () => {
  it('matches the standard test vectors', () => {
    expect(sha1Hex('')).toBe('da39a3ee5e6b4b0d3255bfef95601890afd80709');
    expect(sha1Hex('abc')).toBe('a9993e364706816aba3e25717850c26c9cd0d89d');
    expect(sha1Hex('The quick brown fox jumps over the lazy dog')).toBe('2fd4e1c67a2d28fced849ee1bb76e7391b93eb12');
    expect(sha1Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')).toBe(
      '84983e441c3bd26ebaae4aa1f95129e5e54670f1'
    );
  });

  it('reads the csum as the first four bytes, unsigned', () => {
    expect(ankiCsum('abc')).toBe(0xa9993e36);
    expect(ankiCsum('abc')).toBeGreaterThan(2 ** 31);
  });
});

describe('ankiHtml', () => {
  it('turns inline Markdown into Anki HTML', () => {
    expect(ankiHtml('**Bold** and *italic* and `code`')).toBe('<b>Bold</b> and <i>italic</i> and <code>code</code>');
  });

  it('escapes HTML in the learner text', () => {
    expect(ankiHtml('a < b & "c"')).toBe('a &lt; b &amp; &quot;c&quot;');
  });

  it('converts dollar math to Anki MathJax delimiters', () => {
    expect(ankiHtml('Energy $x^{2}$ and $$y = 1$$')).toBe('Energy \\(x^{2}\\) and \\[y = 1\\]');
  });

  it('keeps links only for web addresses', () => {
    expect(ankiHtml('[site](https://example.com)')).toBe('<a href="https://example.com">site</a>');
    expect(ankiHtml('[x](javascript:alert(1))')).toBe('[x](javascript:alert(1))');
  });

  it('keeps prices as prices and only real maths as maths', () => {
    expect(ankiHtml('It costs $5 to $10 today')).toBe('It costs $5 to $10 today');
    expect(ankiHtml('Price $5. Range $5 to $10 end')).toBe('Price $5. Range $5 to $10 end');
    expect(ankiHtml('Costs $5, energy $e=mc^2$ wins')).toBe('Costs $5, energy ' + String.raw`\(e=mc^2\)` + ' wins');
  });

  it('does not format inside code spans or fences', () => {
    expect(ankiHtml('Use `$x$` here')).toBe('Use <code>$x$</code> here');
    expect(ankiHtml('`**not bold**`')).toBe('<code>**not bold**</code>');
    expect(ankiHtml('```js\nlet a = $b$;\n```')).toBe('<code>let a = $b$;</code>');
  });

  it('does not italicise multiplication asterisks', () => {
    expect(ankiHtml('Multiply 2 * 3 * 4')).toBe('Multiply 2 * 3 * 4');
    expect(ankiHtml('Text *italic* here')).toBe('Text <i>italic</i> here');
  });

  it('keeps balanced parentheses in link addresses', () => {
    expect(ankiHtml('[wiki](https://en.wikipedia.org/wiki/A_(b))')).toBe('<a href="https://en.wikipedia.org/wiki/A_(b)">wiki</a>');
  });

  it('turns stored images into img fields and other pictures into their alt text', () => {
    const files = new Map([['abc123xy', '0.png']]);
    expect(ankiHtml('![the cell](media:abc123xy)', files)).toBe('<img src="0.png" alt="the cell">');
    // An occluded reference must never fall back to the unmasked picture: the
    // label printed on the diagram is the answer. Only its masked file counts.
    expect(ankiHtml('![Hidden label](media:abc123xy#0,0,0.5,0.5)', files)).toBe('Hidden label');
    const masked = new Map([['abc123xy#0,0,0.5,0.5', '1.png']]);
    expect(ankiHtml('![Hidden label](media:abc123xy#0,0,0.5,0.5)', masked)).toBe('<img src="1.png" alt="Hidden label">');
    expect(ankiHtml('![the cell](media:abc123xy)')).toBe('the cell');
    expect(ankiHtml('![the cell](https://example.com/a.png)')).toBe('the cell');
  });

  it('turns line breaks into <br> and cloze gaps into blanks', () => {
    expect(ankiHtml('one\ntwo')).toBe('one<br>two');
    expect(ankiHtml('The \\_\\_\\_\\_ gap')).toBe('The ____ gap');
  });
});

describe('guids and deck ids', () => {
  it('are stable for the same input and differ for different input', () => {
    expect(guidFor('a\u001fb', BASIC_MODEL_ID)).toBe(guidFor('a\u001fb', BASIC_MODEL_ID));
    expect(guidFor('a\u001fb', BASIC_MODEL_ID)).not.toBe(guidFor('a\u001fc', BASIC_MODEL_ID));
    expect(deckIdFor('Cell biology')).toBe(deckIdFor('Cell biology'));
    expect(deckIdFor('Cell biology')).not.toBe(deckIdFor('Chemistry'));
    expect(deckIdFor('Cell biology')).toBeGreaterThan(1);
  });
});

describe('buildApkg', () => {
  it('writes a minimal Anki package that sql.js can read back', async () => {
    const bytes = await buildApkg(cards, { deckName: 'Cell biology', nowMs: NOW });
    const files = unzipSync(bytes);
    expect(Object.keys(files).sort()).toEqual(['collection.anki2', 'media']);
    expect(new TextDecoder().decode(files['media'])).toBe('{}');

    const db = new SQL.Database(files['collection.anki2']);
    try {
      const [col] = rowsOf(db, 'select ver, models, decks, dconf, conf from col');
      expect(col?.[0]).toBe(11);
      const models = JSON.parse(String(col?.[1])) as Record<string, { name: string; flds: Array<{ name: string }> }>;
      expect(models[String(BASIC_MODEL_ID)]?.name).toBe('Basic');
      expect(models[String(BASIC_MODEL_ID)]?.flds.map((f) => f.name)).toEqual(['Front', 'Back']);
      const decks = JSON.parse(String(col?.[2])) as Record<string, { id: number; name: string }>;
      const deck = decks[String(deckIdFor('Cell biology'))];
      expect(deck?.name).toBe('Cell biology');
      // Anki always writes the built-in Default deck next to the custom one.
      for (const entry of [decks['1'], deck]) {
        expect(entry).toMatchObject({
          conf: 1, dyn: 0, lrnToday: [0, 0], newToday: [0, 0], revToday: [0, 0], timeToday: [0, 0]
        });
      }
      expect(decks['1']).toMatchObject({ id: 1, name: 'Default' });
      expect(JSON.parse(String(col?.[3]))['1']).toMatchObject({ name: 'Default', maxTaken: 60 });

      const notes = rowsOf(db, 'select id, guid, mid, tags, flds, sfld, csum from notes order by id');
      expect(notes).toHaveLength(3);
      expect(new Set(notes.map((n) => n[1])).size).toBe(3);
      for (const note of notes) {
        expect(note[2]).toBe(BASIC_MODEL_ID);
        expect(note[3]).toBe(' BlankLearn ');
        expect(note[6]).toBe(ankiCsum(String(note[5])));
      }
      const [front0, back0] = String(notes[0]?.[4]).split('\u001f');
      expect(front0).toContain('<b>Mitochondria</b>');
      expect(back0).toContain('\\(ATP\\)');
      expect(back0).toContain('&amp;');
      const [front1] = String(notes[1]?.[4]).split('\u001f');
      expect(front1).toContain('&lt;control&gt;');
      expect(String(notes[0]?.[5])).toBe('Mitochondria');

      const noteIds = new Set(notes.map((n) => n[0]));
      const cardRows = rowsOf(db, 'select nid, did, ord, due from cards order by due');
      expect(cardRows).toHaveLength(3);
      cardRows.forEach((row, i) => {
        expect(noteIds.has(row[0])).toBe(true);
        expect(row[1]).toBe(deckIdFor('Cell biology'));
        expect(row[2]).toBe(0);
        expect(row[3]).toBe(i + 1);
      });
      expect(rowsOf(db, 'select count(*) from revlog')[0]?.[0]).toBe(0);
    } finally {
      db.close();
    }
  });

  it('is byte-identical for the same input and anchor time', async () => {
    const a = await buildApkg(cards, { deckName: 'Cell biology', nowMs: NOW });
    const b = await buildApkg(cards, { deckName: 'Cell biology', nowMs: NOW });
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
    const later = await buildApkg(cards, { deckName: 'Cell biology', nowMs: NOW + 60_000 });
    expect(Buffer.from(a).equals(Buffer.from(later))).toBe(false);
  });

  it('embeds card images in the package and names them in the media map', async () => {
    const png = new Uint8Array([137, 80, 78, 71, 13, 10]);
    const dataUrl = `data:image/png;base64,${Buffer.from(png).toString('base64')}`;
    const withPictures = [
      { term: '![the cell](media:abc123xy)', definition: 'Makes energy.' },
      { term: 'Plain', definition: '![diagram](media:abc123xy) again, plus ![missing](media:zzz999zz)' }
    ];
    const opts = { deckName: 'Cells', nowMs: NOW, media: (id: string) => (id === 'abc123xy' ? dataUrl : null) };
    const bytes = await buildApkg(withPictures, opts);
    expect(Buffer.from(bytes).equals(Buffer.from(await buildApkg(withPictures, opts)))).toBe(true);
    const files = unzipSync(bytes);
    // Anki's own layout: zip entries are named by number ("0") and the media
    // file maps that number to the filename the card HTML references.
    expect(Object.keys(files).sort()).toEqual(['0', 'collection.anki2', 'media']);
    expect(files['0']).toEqual(png);
    expect(JSON.parse(new TextDecoder().decode(files['media']))).toEqual({ '0': '0.png' });
    const db = new SQL.Database(files['collection.anki2']);
    try {
      const notes = rowsOf(db, 'select flds from notes order by id');
      const [front0, back0] = String(notes[0]?.[0]).split('\u001f');
      const [front1, back1] = String(notes[1]?.[0]).split('\u001f');
      expect(front0).toBe('<img src="0.png" alt="the cell">');
      expect(front1).toBe('Plain');
      expect(back0).toBe('Makes energy.');
      expect(back1).toContain('<img src="0.png" alt="diagram">');
      expect(back1).toContain('missing');
      expect(back1).not.toContain('media:');
    } finally {
      db.close();
    }
  });

  it('never exports the unmasked picture for an occlusion card', async () => {
    const png = new Uint8Array([137, 80, 78, 71, 13, 10]);
    const dataUrl = `data:image/png;base64,${Buffer.from(png).toString('base64')}`;
    const withOcclusion = [
      { term: '![Hidden label](media:abc123xy#0.1,0.2,0.3,0.4)', definition: 'Mitochondria' },
      { term: '![the cell](media:abc123xy)', definition: 'Makes energy.' }
    ];
    const opts = { deckName: 'Cells', nowMs: NOW, media: (id: string) => (id === 'abc123xy' ? dataUrl : null) };
    const bytes = await buildApkg(withOcclusion, opts);
    const files = unzipSync(bytes);
    const db = new SQL.Database(files['collection.anki2']);
    try {
      const notes = rowsOf(db, 'select flds from notes order by id');
      const [front0] = String(notes[0]?.[0]).split('\u001f');
      const [front1] = String(notes[1]?.[0]).split('\u001f');
      // Outside a browser there is no canvas to burn the mask in, so the
      // occluded front keeps only its alt text — never the revealing picture.
      expect(front0).toBe('Hidden label');
      expect(front1).toBe('<img src="0.png" alt="the cell">');
      expect(files['0']).toEqual(png);
      expect(Object.keys(files).sort()).toEqual(['0', 'collection.anki2', 'media']);
    } finally {
      db.close();
    }
  });

  it('refuses an empty deck', async () => {
    await expect(buildApkg([], { deckName: 'Empty', nowMs: NOW })).rejects.toThrow('No cards to export.');
    await expect(buildApkg([{ term: ' ', definition: '' }], { deckName: 'Empty', nowMs: NOW })).rejects.toThrow(
      'No cards to export.'
    );
  });

  it('falls back to a BlankLearn deck name', async () => {
    const bytes = await buildApkg(cards, { deckName: '  ', nowMs: NOW });
    const db = new SQL.Database(unzipSync(bytes)['collection.anki2']);
    try {
      const decks = JSON.parse(String(rowsOf(db, 'select decks from col')[0]?.[0])) as Record<string, { name: string }>;
      expect(decks[String(deckIdFor('BlankLearn'))]?.name).toBe('BlankLearn');
      expect(decks['1']?.name).toBe('Default');
    } finally {
      db.close();
    }
  });

  it('exports only one note for a repeated card, so every guid is unique', async () => {
    const dupes = [
      { term: 'Mitochondria', definition: 'Makes ATP.' },
      { term: 'Mitochondria', definition: 'Makes ATP.' },
      { term: 'Nucleus', definition: 'Holds DNA.' }
    ];
    const bytes = await buildApkg(dupes, { deckName: 'Dupes', nowMs: NOW });
    const db = new SQL.Database(unzipSync(bytes)['collection.anki2']);
    try {
      const notes = rowsOf(db, 'select guid from notes');
      expect(notes).toHaveLength(2);
      expect(new Set(notes.map((n) => n[0])).size).toBe(2);
      expect(rowsOf(db, 'select count(*) from cards')[0]?.[0]).toBe(2);
    } finally {
      db.close();
    }
  });

  it('deduplicates cards whose different Markdown renders to the same fields', async () => {
    const alike = [
      { term: '**ATP**', definition: 'Energy currency.' },
      { term: '__ATP__', definition: 'Energy currency.' }
    ];
    const bytes = await buildApkg(alike, { deckName: 'Alike', nowMs: NOW });
    const db = new SQL.Database(unzipSync(bytes)['collection.anki2']);
    try {
      expect(rowsOf(db, 'select count(*) from notes')[0]?.[0]).toBe(1);
    } finally {
      db.close();
    }
  });

  it('never lets the unit separator into a field, keeping flds two-part', async () => {
    const bytes = await buildApkg([{ term: 'one\u001ftwo', definition: 'def' }], { deckName: 'Ctrl', nowMs: NOW });
    const db = new SQL.Database(unzipSync(bytes)['collection.anki2']);
    try {
      const flds = String(rowsOf(db, 'select flds from notes')[0]?.[0]);
      expect(flds.split('\u001f')).toHaveLength(2);
      expect(flds.split('\u001f')[0]).toBe('one two');
    } finally {
      db.close();
    }
  });

  it('keeps referential integrity against the Anki collection schema', async () => {
    // Read back with sql.js the way Anki's schema-11 importer trusts it:
    // one col row whose models/decks JSON names the ids the notes and cards
    // actually use, unique guids, and cards pointing at real notes and decks.
    const bytes = await buildApkg(cards, { deckName: 'Integrity', nowMs: NOW });
    const files = unzipSync(bytes);
    const db = new SQL.Database(files['collection.anki2']);
    try {
      const col = rowsOf(db, 'select ver, models, decks, dconf, conf, tags from col');
      expect(col).toHaveLength(1);
      const [ver, modelsRaw, decksRaw, dconfRaw, confRaw, tagsRaw] = col[0] ?? [];
      expect(ver).toBe(11);
      const models = JSON.parse(String(modelsRaw)) as Record<string, { id: number; flds: { ord: number }[]; tmpls: { ord: number }[] }>;
      const modelIds = Object.keys(models).map(Number);
      expect(modelIds).toEqual([BASIC_MODEL_ID]);
      expect(models[String(BASIC_MODEL_ID)]?.flds.map((f) => f.ord)).toEqual([0, 1]);
      expect(models[String(BASIC_MODEL_ID)]?.tmpls.map((t) => t.ord)).toEqual([0]);
      const decks = JSON.parse(String(decksRaw)) as Record<string, { id: number; name: string }>;
      const deckIds = Object.values(decks).map((d) => d.id);
      expect(deckIds).toContain(deckIdFor('Integrity'));
      expect(JSON.parse(String(dconfRaw))).toHaveProperty('1');
      expect(JSON.parse(String(confRaw))).toEqual({});
      expect(JSON.parse(String(tagsRaw))).toEqual({});

      const notes = rowsOf(db, 'select id, guid, mid, flds, sfld, csum from notes');
      const noteIds = new Set(notes.map((n) => n[0]));
      const guids = notes.map((n) => n[1]);
      expect(new Set(guids).size).toBe(guids.length);
      for (const note of notes) {
        expect(modelIds).toContain(note[2]);
        expect(String(note[3]).split('\u001f')).toHaveLength(2);
        expect(note[5]).toBe(ankiCsum(String(note[4])));
      }
      const cardRows = rowsOf(db, 'select nid, did, ord, due from cards');
      expect(cardRows).toHaveLength(notes.length);
      for (const card of cardRows) {
        expect(noteIds.has(card[0])).toBe(true);
        expect(deckIds).toContain(card[1]);
        expect(card[2]).toBe(0);
      }
      expect(cardRows.map((c) => c[3]).sort((a, b) => Number(a) - Number(b))).toEqual(notes.map((_, i) => i + 1));
    } finally {
      db.close();
    }
  });
});
