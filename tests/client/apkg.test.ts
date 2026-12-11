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
      expect(JSON.parse(String(col?.[3]))['1']?.name).toBe('Default');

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
      expect(Object.values(decks)[0]?.name).toBe('BlankLearn');
    } finally {
      db.close();
    }
  });
});
