import { describe, expect, it } from 'vitest';
import {
  addCards,
  addProblem,
  BACKUP_FORMAT,
  buildBackup,
  cleanCardField,
  editCard,
  editCardProgress,
  editProblem,
  fileStem,
  fitFreshCards,
  mergedEdits,
  notesFromCards,
  parseBackup,
  setBackupSizeProblem,
  parseCsv,
  parseImport,
  toCsv,
  toTsv,
  undoDelete,
  usableImportCards
} from '../../src/client/cardIO';
import { mergeProgress, type SetProgress } from '../../src/client/studyStore';
import { shortenGluedCards } from '../../src/core/card-shorten';
import { addedCardId, applyCardEdits, extractCards, withFullText, type CardEdits } from '../../src/core/facts';
import { buildTest, learnRound } from '../../src/core/study';

describe('parseCsv', () => {
  it('handles quoted commas, doubled quotes, newlines inside quotes and CRLF', () => {
    const rows = parseCsv('a,"b, c"\r\n"say ""hi""","line one\nline two"\n');
    expect(rows).toEqual([
      ['a', 'b, c'],
      ['say "hi"', 'line one\nline two']
    ]);
  });
});

describe('parseImport', () => {
  it('reads tab-separated lines (spreadsheet or Quizlet export) and counts skipped lines', () => {
    const { cards, skipped } = parseImport('ATP\tenergy currency\nNADH\telectron carrier\nno definition here\n\n', { term: 'tab', card: 'newline' });
    expect(cards).toEqual([
      { term: 'ATP', definition: 'energy currency' },
      { term: 'NADH', definition: 'electron carrier' }
    ]);
    expect(skipped).toBe(1);
  });

  it('skips a CSV header row', () => {
    const { cards } = parseImport('term,definition\nATP,"energy, mostly"\n', { term: 'comma', card: 'newline' });
    expect(cards).toEqual([{ term: 'ATP', definition: 'energy, mostly' }]);
  });

  it('clips a long field at a character boundary instead of splitting an emoji in half', () => {
    const cleaned = cleanCardField(`${'a'.repeat(999)}\u{1F600}${'b'.repeat(10)}`);
    expect([...cleaned]).toHaveLength(1000);
    expect(cleaned.endsWith('\u{1F600}')).toBe(true);
  });

  it('skips a CSV header row after leading blank lines instead of importing it as a card', () => {
    const parsed = parseImport('\n\nterm,definition\nATP,energy\n', { term: 'comma', card: 'newline' });
    expect(parsed.cards).toEqual([{ term: 'ATP', definition: 'energy' }]);
    expect(parsed.skipped).toBe(0);
  });

  it('supports custom separators between term and definition and between cards', () => {
    const { cards } = parseImport('ATP - energy; NADH - carrier;', { term: 'custom', customTerm: ' - ', card: 'semicolon' });
    expect(cards).toEqual([
      { term: 'ATP', definition: 'energy' },
      { term: 'NADH', definition: 'carrier' }
    ]);
  });

  it('keeps a semicolon inside a definition when Semicolon separates cards', () => {
    const { cards, skipped } = parseImport('ATP\tenergy;NADH carrier; NADH\telectron carrier;', { term: 'tab', card: 'semicolon' });
    expect(cards).toEqual([
      { term: 'ATP', definition: 'energy;NADH carrier' },
      { term: 'NADH', definition: 'electron carrier' }
    ]);
    expect(skipped).toBe(0);
  });

  it('still splits a manual semicolon list with no space after the semicolon', () => {
    const { cards, skipped } = parseImport('ATP - energy;NADH - carrier', { term: 'custom', customTerm: ' - ', card: 'semicolon' });
    expect(cards).toEqual([
      { term: 'ATP', definition: 'energy' },
      { term: 'NADH', definition: 'carrier' }
    ]);
    expect(skipped).toBe(0);
  });

  it('quotes a field holding a carriage return so the CSV row survives the round trip', () => {
    const pairs = [{ term: 'A', definition: 'x\ry' }];
    expect(parseImport(toCsv(pairs), { term: 'comma', card: 'newline' })).toEqual({ cards: [{ term: 'A', definition: 'x y' }], skipped: 0 });
  });

  it('round-trips through CSV and TSV export', () => {
    const pairs = [
      { term: 'Krebs, cycle', definition: 'Makes "NADH" and FADH2' },
      { term: 'ATP', definition: 'energy' }
    ];
    expect(parseImport(toCsv(pairs), { term: 'comma', card: 'newline' }).cards).toEqual(pairs);
    expect(parseImport(toTsv(pairs), { term: 'tab', card: 'newline' }).cards).toEqual(pairs);
  });

  it('treats quotes as ordinary characters in tab-separated text', () => {
    // Spreadsheet and Quizlet TSV never quote fields: a definition that
    // starts with a quotation mark is literal text. Reading it as CSV
    // quoting swallowed every following card into the open quote.
    const text = 'A\t"starts with a quote\nB\tsecond def\nC\t"quoted" third def';
    expect(parseImport(text, { term: 'tab', card: 'newline' })).toEqual({
      cards: [
        { term: 'A', definition: '"starts with a quote' },
        { term: 'B', definition: 'second def' },
        { term: 'C', definition: '"quoted" third def' }
      ],
      skipped: 0
    });
    const pairs = [{ term: 'ATP', definition: '"Energy" currency of the cell' }];
    expect(parseImport(toTsv(pairs), { term: 'tab', card: 'newline' }).cards).toEqual(pairs);
  });

  it('reads strict spreadsheet TSV quoted multiline cells and other escaped fields', () => {
    // Standard spreadsheet/Python excel-tab output: the first definition
    // occupies two physical lines; the second has an embedded tab and the
    // third has escaped quotes. All are still exactly four cards.
    const text = 'term\tdefinition\r\nFree indirect discourse\t"Narrator uses a character’s vocabulary.\r\nExample: Was this all she wanted?"\r\nAnaphora\t"Repeated opening phrase.\tEffect: rhythmic emphasis."\r\nDirect discourse\t"A character’s precise words, such as ""I knew it."""\r\nMetalepsis\tA crossing between narrative levels.\r\n';
    expect(parseImport(text, { term: 'tab', card: 'newline' })).toEqual({
      cards: [
        { term: 'Free indirect discourse', definition: 'Narrator uses a character’s vocabulary. Example: Was this all she wanted?' },
        { term: 'Anaphora', definition: 'Repeated opening phrase. Effect: rhythmic emphasis.' },
        { term: 'Direct discourse', definition: 'A character’s precise words, such as "I knew it."' },
        { term: 'Metalepsis', definition: 'A crossing between narrative levels.' }
      ],
      skipped: 0
    });
  });

  it('keeps complete literal quote fields and avoids swallowing ambiguous plain TSV cards', () => {
    // This might superficially look like a quoted multiline definition, but
    // the continuation is itself a full tab-separated record.
    const text = 'Aphorism\t"An unexamined life\nAnalogy\tLike cures like"\nCliché\t"Time flies"';
    expect(parseImport(text, { term: 'tab', card: 'newline' })).toEqual({
      cards: [
        { term: 'Aphorism', definition: '"An unexamined life' },
        { term: 'Analogy', definition: 'Like cures like"' },
        { term: 'Cliché', definition: '"Time flies"' }
      ],
      skipped: 0
    });
    expect(parseImport('Aphorism\t"Time flies"\nAnalogy\tA comparison', { term: 'tab', card: 'newline' }).cards[0]?.definition).toBe('"Time flies"');
  });

  it('keeps adjacent literal-quote cards separate instead of merging them into one quoted field', () => {
    const pairs = [
      { term: '"Alpha', definition: 'first letter' },
      { term: 'Beta"', definition: 'second letter' }
    ];
    const text = '"Alpha\tfirst letter\nBeta"\tsecond letter\n';
    expect(parseImport(text, { term: 'tab', card: 'newline' })).toEqual({ cards: pairs, skipped: 0 });
    expect(parseImport(toTsv(pairs), { term: 'tab', card: 'newline' }).cards).toEqual(pairs);
  });

  it('round-trips TSV cells with fenced code, tabs, CRLF and escaped quotes', () => {
    const code = '```js\nconst x =\t1;\n\nconst y = 2;\n```';
    const pairs = [
      { term: 'Code', definition: code },
      { term: 'CRLF', definition: 'one\r\ntwo' },
      { term: 'Quote', definition: 'say "hi"' }
    ];
    expect(parseImport(toTsv(pairs), { term: 'tab', card: 'newline' }).cards).toEqual([
      { term: 'Code', definition: code },
      { term: 'CRLF', definition: 'one two' },
      { term: 'Quote', definition: 'say "hi"' }
    ]);
  });

  it('shields formula-leading cells from spreadsheets with a leading apostrophe', () => {
    const csv = toCsv([
      { term: '+2 charge', definition: 'a cation' },
      { term: '-40 degrees', definition: 'where Fahrenheit meets Celsius' },
      { term: '@handle', definition: 'social' },
      { term: '=HYPERLINK("http://evil")', definition: 'crafted' },
      { term: 'ordinary', definition: 'mid-text = is fine' }
    ]);
    const lines = csv.split('\n');
    // Both columns carry one protective apostrophe; quoting rules are unchanged.
    expect(lines[1]).toBe("'+2 charge,a cation");
    expect(lines[2]).toBe("'-40 degrees,where Fahrenheit meets Celsius");
    expect(lines[3]).toBe("'@handle,social");
    expect(lines[4]).toBe(`"'=HYPERLINK(""http://evil"")",crafted`);
    // Only the first character decides: mid-text operators stay bare.
    expect(lines[5]).toBe('ordinary,mid-text = is fine');
  });

  it('shields formula-leading cells in TSV exports the same way', () => {
    const tsv = toTsv([
      { term: '=2+5', definition: 'crafted' },
      { term: 'ATP', definition: 'energy' }
    ]);
    const lines = tsv.split('\n');
    expect(lines[0]).toBe("'=2+5\tcrafted");
    expect(lines[1]).toBe('ATP\tenergy');
  });

  it('round-trips ordinary terms exactly and keeps the shield on formula-leading ones', () => {
    // Documented round-trip behavior: the protective apostrophe is part of the
    // file, so re-importing a formula-leading term keeps it (an import cannot
    // tell it apart from a typed apostrophe). Every other term is unchanged.
    const { cards } = parseImport(toCsv([
      { term: '=SUM(A1)', definition: 'crafted' },
      { term: 'ATP', definition: 'energy' }
    ]), { term: 'comma', card: 'newline' });
    expect(cards).toEqual([
      { term: "'=SUM(A1)", definition: 'crafted' },
      { term: 'ATP', definition: 'energy' }
    ]);
  });
});

describe('notesFromCards', () => {
  it('writes a heading and one bold-term item per card that extraction turns back into the same cards', () => {
    const pairs = [
      { term: 'Glycolysis', definition: 'Splits glucose into pyruvate.' },
      { term: 'Osmosis', definition: 'Water moving across a membrane.' }
    ];
    const notes = notesFromCards('Bio 101', pairs);
    expect(notes.startsWith('# Bio 101\n')).toBe(true);
    const terms = extractCards(notes).map((c) => c.term.replace(/\*\*/g, ''));
    expect(terms).toEqual(expect.arrayContaining(['Glycolysis', 'Osmosis']));
  });

  it('keeps a fenced code block in a definition on its own lines', () => {
    const code = '```js\nfor (let i = 0;\n  i < 3; i++) {}\n```';
    const notes = notesFromCards('Code', [
      { term: 'Loop', definition: code },
      { term: 'Plain', definition: 'A normal card.' }
    ]);
    expect(notes).toContain(code);
    expect(notes).not.toContain('```js for');
    expect(notes).toContain('- **Plain**: A normal card.');
  });

  it('round-trips long explicit cards unchanged and still studies them', () => {
    const pairs = [
      {
        term: 'Explain how the sodium-potassium pump maintains the resting membrane potential',
        definition: 'It moves three sodium ions out and two potassium ions in per ATP.'
      },
      { term: 'L'.repeat(800), definition: 'D'.repeat(900) },
      {
        term: 'Sodium-potassium adenosine triphosphatase membrane transport pump',
        definition: 'Moves sodium out; moves potassium in, and uses ATP.'
      }
    ];
    const notes = notesFromCards('Long cards', pairs);
    const cards = extractCards(notes);
    expect(cards.map((c) => ({ term: c.term, definition: c.definition }))).toEqual(pairs);

    expect(
      buildTest(cards.slice(0, 1), { count: 1, types: ['written'], answerWith: 'term' }, 'long')
        .questions,
    ).toHaveLength(1);
    expect(learnRound(cards.slice(0, 1), { mastery: {} }, 'long').questions).toHaveLength(1);
    expect(
      buildTest(cards, { count: 3, types: ['matching'], answerWith: 'term' }, 'long')
        .questions,
    ).toHaveLength(1);
  });
});

describe('markup cards', () => {
  it('round-trips explicit cards with protected Markdown and keeps them usable', () => {
    const pairs = [
      { term: '$x^2$', definition: 'The square of x.' },
      { term: '`ATP`', definition: 'The energy currency of the cell.' },
      { term: 'Chemiosmosis', definition: 'Uses the molecule `ATP` to carry energy.' },
      { term: '[mitochondria](https://example.com)', definition: 'The powerhouse of the cell.' },
      { term: 'Mitochondrion', definition: 'See [the cell](https://example.com) for its role.' },
      { term: 'LinkOnly', definition: '[cell](https://example.com)' },
      { term: 'LinkAtEnd', definition: 'See [the cell](https://example.com)' },
      { term: 'CodeOnly', definition: '`ATP`' },
      { term: 'MathOnly', definition: '$x$' },
      {
        term: 'Quadratic formula',
        definition: 'The roots are given by $x = (-b \\pm \\sqrt{b^2-4ac})/2a$.',
      },
      { term: 'A and B', definition: 'This card uses &amp; in its definition.' },
      { term: 'Identity', definition: '$x = x$' },
    ];
    const notes = notesFromCards('Markup cards', pairs);
    const cards = extractCards(notes);
    expect(cards.map((c) => ({ term: c.term, definition: c.definition }))).toEqual(pairs);

    expect(
      buildTest(cards, { count: cards.length, types: ['written'], answerWith: 'term' }, 'markup')
        .questions,
    ).toHaveLength(cards.length);
    expect(learnRound(cards, { mastery: {} }, 'markup').questions).toHaveLength(7);
    const matching = buildTest(
      cards,
      { count: 3, types: ['matching'], answerWith: 'term' },
      'markup',
    ).questions;
    expect(matching).toHaveLength(3);
    expect(matching.every((question) => question.type === 'matching')).toBe(true);
  });

  it('keeps a markup card inside an example-titled set', () => {
    const pairs = [{ term: 'Chemiosmosis', definition: 'Uses the molecule `ATP` to carry energy.' }];
    const cards = extractCards(notesFromCards('Worked example: chemiosmosis', pairs));
    expect(cards.map((c) => ({ term: c.term, definition: c.definition }))).toEqual(pairs);
  });
});

describe('import rows that survive saving', () => {
  it('drops rows that state their answer or repeat a term or definition', () => {
    const { cards, dropped } = usableImportCards([
      { term: 'Osmosis', definition: 'Water moving across a membrane' },
      { term: 'Osmosis', definition: 'A repeated term' },
      { term: 'Diffusion', definition: 'Water moving across a membrane' },
      { term: 'Photosynthesis', definition: 'Photosynthesis converts sunlight into food in plants' }
    ]);
    expect(cards).toEqual([{ term: 'Osmosis', definition: 'Water moving across a membrane' }]);
    expect(dropped).toBe(3);
  });

  it('keeps new cards within the room left under the 200-card cap', () => {
    const pairs = [
      { term: 'Existing', definition: 'Already in the set' },
      { term: 'New one', definition: 'First new' },
      { term: 'New two', definition: 'Second new' },
      { term: 'New three', definition: 'Third new' }
    ];
    const have = new Set(['existing']);
    expect(fitFreshCards(pairs, have, 199)).toEqual({ fresh: [pairs[1]], skipped: 1, overflow: 2 });
    expect(fitFreshCards(pairs, have, 200)).toEqual({ fresh: [], skipped: 1, overflow: 3 });
    expect(fitFreshCards(pairs, have, 0)).toEqual({ fresh: pairs.slice(1), skipped: 1, overflow: 0 });
  });

  it('counts a repeated term within the new cards themselves as skipped, not fresh', () => {
    const pairs = [
      { term: 'Osmosis', definition: 'First spelling' },
      { term: 'osmosis', definition: 'Second spelling' },
      { term: 'Diffusion', definition: 'Another card' }
    ];
    expect(fitFreshCards(pairs, new Set(), 0)).toEqual({ fresh: [pairs[0], pairs[2]], skipped: 1, overflow: 0 });
  });
});

describe('set backups', () => {
  it('round-trips and rejects other JSON', () => {
    const text = buildBackup({ title: 'T', sourceMarkdown: '# T\n', difficulty: 60, edits: { deleted: [] }, cards: [] });
    expect(parseBackup(text)).toEqual({ format: BACKUP_FORMAT, title: 'T', sourceMarkdown: '# T\n', difficulty: 60, edits: { deleted: [] }, cards: [] });
    expect(parseBackup('{"format":"other","sourceMarkdown":"x"}')).toBeNull();
    expect(parseBackup('not json')).toBeNull();
  });

  it('keeps the decoys cards were given', () => {
    const decoys = [{ term: 'Catabolism', wrong: ['Anabolism', 'Metabolism'] }];
    const text = buildBackup({ title: 'T', sourceMarkdown: '# T\n', difficulty: 60, edits: { decoys }, cards: [] });
    expect(parseBackup(text)?.edits).toEqual({ decoys });
    expect(parseBackup(text.replace('"Metabolism"', '7'))?.edits).toEqual({ decoys: [{ term: 'Catabolism', wrong: ['Anabolism'] }] });
  });

  it('caps hostile card and edit lists instead of taking them all', () => {
    const cards = Array.from({ length: 5000 }, (_, i) => ({ term: `Term ${i}`, definition: `Meaning ${i}` }));
    const edits = {
      added: cards,
      deleted: cards.map((c) => c.term),
      changed: Object.fromEntries(cards.map((c) => [c.term, c]))
    };
    const parsed = parseBackup(JSON.stringify({ format: BACKUP_FORMAT, title: 'T', sourceMarkdown: '# T\n', difficulty: 60, edits, cards }));
    expect(parsed?.cards.length).toBeLessThanOrEqual(200);
    expect(parsed?.edits.added?.length).toBeLessThanOrEqual(1000);
    expect(parsed?.edits.deleted?.length).toBeLessThanOrEqual(1000);
    expect(Object.keys(parsed?.edits.changed ?? {}).length).toBeLessThanOrEqual(1000);
  });

  it('rejects a backup whose notes are far past any savable set size', () => {
    const text = JSON.stringify({ format: BACKUP_FORMAT, title: 'T', sourceMarkdown: 'x'.repeat(300_000), difficulty: 60, edits: {}, cards: [] });
    expect(parseBackup(text)).toBeNull();
  });

  it('drops malformed edit rows instead of crashing the restore (#367)', () => {
    const parsed = parseBackup(
      JSON.stringify({
        format: BACKUP_FORMAT,
        title: 'T',
        sourceMarkdown: '# T\n',
        difficulty: 60,
        edits: {
          added: [null, { term: 'ATP' }, { term: 'ATP', definition: 'energy' }, { term: '', definition: 'x' }],
          changed: { card_0000000000000001: null, card_0000000000000002: { term: 'A', definition: 'B' } },
          deleted: ['card_0000000000000003', 7, null]
        },
        cards: [null, { term: 3, definition: 'x' }]
      })
    );
    expect(parsed?.edits).toEqual({
      added: [{ term: 'ATP', definition: 'energy' }],
      changed: { card_0000000000000002: { term: 'A', definition: 'B' } },
      deleted: ['card_0000000000000003']
    });
    expect(parsed?.cards).toEqual([]);
  });

  it('drops malformed backup cards, trims fields and caps the list', () => {
    const cards = Array.from({ length: 250 }, (_, i) => ({ term: `Term ${i}`, definition: `Meaning ${i}` }));
    const parsed = parseBackup(
      JSON.stringify({
        format: BACKUP_FORMAT,
        title: 'T',
        sourceMarkdown: '# T\n',
        difficulty: 60,
        edits: {},
        cards: [null, { term: '   ', definition: 'x' }, { term: '  Padded  ', definition: '  value  ' }, ...cards]
      })
    );
    expect(parsed?.cards).toHaveLength(200);
    expect(parsed?.cards[0]).toEqual({ term: 'Padded', definition: 'value' });
  });

  it('round-trips exam settings and drops malformed ones', () => {    const input = { title: 'T', sourceMarkdown: '# T\n', difficulty: 60, edits: {}, cards: [], examDate: '2026-03-01', examCapacity: 12 };
    expect(parseBackup(buildBackup(input))).toMatchObject({ examDate: '2026-03-01', examCapacity: 12 });
    const malformed = JSON.stringify({ ...input, format: BACKUP_FORMAT, examDate: '2026-02-29', examCapacity: 0 });
    const parsedMalformed = parseBackup(malformed);
    expect(parsedMalformed?.examDate).toBeUndefined();
    expect(parsedMalformed?.examCapacity).toBeUndefined();
  });

  it('knows which backup sizes it can restore', () => {
    expect(setBackupSizeProblem('{"format":"blanklearn-set-v1"}', 64)).toBeNull();
    expect(setBackupSizeProblem('x'.repeat(65), 64)).toContain('restore limit is 60 MB');
  });

  it('round-trips hand-picked blanks and progress (#213, #223)', () => {
    const progress = {
      starred: ['card_0000000000000001'],
      known: [],
      learning: [],
      mastery: {},
      testBest: 80,
      matchBest: null,
      cardCount: 3,
      edits: {},
      review: {},
      attempts: [{ at: 123, mode: 'learn' as const, correct: 2, total: 3, missed: [] }]
    };
    const text = buildBackup({
      title: 'T',
      sourceMarkdown: '# T\n',
      difficulty: 60,
      edits: {},
      cards: [],
      overrides: { include: [{ range: { start: 2, end: 3 } }] },
      progress
    });
    const parsed = parseBackup(text);
    expect(parsed?.overrides).toEqual({ include: [{ range: { start: 2, end: 3 } }] });
    expect(parsed?.progress).toEqual(progress);
  });

  it('restores unset flashcard preferences but keeps explicit local choices', () => {
    const empty = parseBackup(buildBackup({
      title: 'T', sourceMarkdown: '# T', difficulty: 60, edits: {}, cards: [],
      progress: { starred: [], known: [], learning: [], mastery: {}, testBest: null, matchBest: null,
        cardCount: null, edits: {}, review: {}, attempts: [] }
    }))!.progress!;
    const backup = parseBackup(buildBackup({
      title: 'T', sourceMarkdown: '# T', difficulty: 60, edits: {}, cards: [],
      progress: { ...empty, termFirst: false, starredOnly: true }
    }))!.progress!;
    expect(mergeProgress(empty, backup)).toMatchObject({ termFirst: false, starredOnly: true });
    expect(mergeProgress({ ...empty, termFirst: true, starredOnly: false }, backup))
      .toMatchObject({ termFirst: true, starredOnly: false });
  });

  it('drops out-of-range blank ranges and sanitizes progress in a backup', () => {
    const text = JSON.stringify({
      format: BACKUP_FORMAT,
      title: 'T',
      sourceMarkdown: '# T\n',
      difficulty: 60,
      edits: {},
      cards: [],
      overrides: { include: [{ range: { start: 0, end: 99 } }, { range: { start: 2, end: 3 } }], exclude: [{ range: { start: 3, end: 3 } }] },
      progress: { starred: 'nope', attempts: [{ at: 1, mode: 'bogus', correct: 1, total: 1, missed: [] }], testBest: -5 }
    });
    const parsed = parseBackup(text);
    expect(parsed?.overrides).toEqual({ include: [{ range: { start: 2, end: 3 } }] });
    expect(parsed?.progress?.starred).toEqual([]);
    expect(parsed?.progress?.attempts).toEqual([]);
    expect(parsed?.progress?.testBest).toBeNull();
  });

  it('merges a backup progress into stored progress without losing either (#223)', () => {
    const base = (over: Partial<SetProgress>): SetProgress => ({
      starred: [],
      known: [],
      learning: [],
      mastery: {},
      testBest: null,
      matchBest: null,
      cardCount: null,
      edits: {},
      review: {},
      attempts: [],
      ...over
    });
    const current = base({
      starred: ['card_0000000000000001'],
      known: ['card_0000000000000002'],
      testBest: 60,
      attempts: [{ at: 200, mode: 'test', correct: 1, total: 2, missed: [] }]
    });
    const restored = base({
      starred: ['card_0000000000000001', 'card_0000000000000003'],
      mastery: { card_0000000000000002: 2 },
      testBest: 80,
      matchBest: 42,
      cardCount: 5,
      attempts: [{ at: 100, mode: 'learn', correct: 2, total: 2, missed: [] }]
    });
    const merged = mergeProgress(current, restored);
    expect(merged.starred).toEqual(['card_0000000000000001', 'card_0000000000000003']);
    expect(merged.known).toEqual(['card_0000000000000002']);
    expect(merged.mastery).toEqual({ card_0000000000000002: 2 });
    expect(merged.testBest).toBe(80);
    expect(merged.matchBest).toBe(42);
    expect(merged.cardCount).toBe(5);
    expect(merged.attempts.map((a) => a.at)).toEqual([100, 200]);
  });

  it('keeps the faster match best from either side when merging backup progress', () => {
    const base = (over: Partial<SetProgress>): SetProgress => ({
      starred: [],
      known: [],
      learning: [],
      mastery: {},
      testBest: null,
      matchBest: null,
      cardCount: null,
      edits: {},
      review: {},
      attempts: [],
      ...over
    });
    // A match best is a time: the smaller value is the better one.
    expect(mergeProgress(base({ matchBest: 80 }), base({ matchBest: 40 })).matchBest).toBe(40);
    expect(mergeProgress(base({ matchBest: 40 }), base({ matchBest: 80 })).matchBest).toBe(40);
  });

  it('does not count a restored sitting twice, overlapped piles stay exclusive, and cardCount keeps the larger (#223 round 1)', () => {
    const base = (over: Partial<SetProgress>): SetProgress => ({
      starred: [],
      known: [],
      learning: [],
      mastery: {},
      testBest: null,
      matchBest: null,
      cardCount: null,
      edits: {},
      review: {},
      attempts: [],
      ...over
    });
    const sitting = { at: 100, mode: 'learn' as const, correct: 2, total: 2, missed: [] };
    const current = base({ known: ['card_0000000000000001'], cardCount: 10, attempts: [sitting] });
    const restored = base({ learning: ['card_0000000000000001'], cardCount: 3, attempts: [sitting] });
    const merged = mergeProgress(current, mergeProgress(current, restored));
    expect(merged.known).toEqual([]);
    expect(merged.learning).toEqual(['card_0000000000000001']);
    expect(merged.cardCount).toBe(10);
    expect(merged.attempts).toEqual([sitting]);
  });

  it('caps hostile backup progress: id lists, records, and attempt fields (#223 round 1)', () => {
    const manyIds = Array.from({ length: 5000 }, (_, i) => `card_${String(i).padStart(16, '0')}`);
    const text = JSON.stringify({
      format: BACKUP_FORMAT,
      title: 'T',
      sourceMarkdown: '# T\n',
      difficulty: 60,
      edits: {},
      cards: [],
      progress: {
        starred: [...manyIds, 'not-a-card-id'],
        known: manyIds,
        mastery: Object.fromEntries(manyIds.map((id) => [id, 3])),
        attempts: [{ at: 1, mode: 'learn', correct: 1, total: 1, missed: manyIds, extra: 'drop me' }]
      }
    });
    const parsed = parseBackup(text);
    expect(parsed?.progress?.starred).toHaveLength(1000);
    expect(parsed?.progress?.starred).not.toContain('not-a-card-id');
    expect(parsed?.progress?.known).toHaveLength(200);
    expect(Object.keys(parsed?.progress?.mastery ?? {})).toHaveLength(1000);
    const [attempt] = parsed?.progress?.attempts ?? [];
    expect(attempt).toEqual({ at: 1, mode: 'learn', correct: 1, total: 1, missed: manyIds.slice(0, 200) });
  });
});

describe('card edits', () => {
  const notes = '# Bio\n\n- **Glycolysis**: Splits glucose.\n- **Osmosis**: Water moving.\n';
  const cards = extractCards(notes);
  const [first] = cards as [(typeof cards)[0]];

  it('changes and deletes extracted cards, and undo brings a deleted one back with its change', () => {
    const changed = editCard({}, first, { term: 'Glycolysis', definition: 'Splits glucose in two.' });
    expect(changed.changed?.[first.id]).toEqual({ term: 'Glycolysis', definition: 'Splits glucose in two.' });
    const deleted = editCard(changed, first, null);
    expect(deleted.deleted).toEqual([first.id]);
    expect(deleted.changed?.[first.id]).toBeUndefined();
    const back = undoDelete(deleted, first, changed);
    expect(applyCardEdits(cards, back).find((c) => c.id === first.id)?.definition).toBe('Splits glucose in two.');
  });

  it('edits and deletes added cards inside the added list', () => {
    const edits = addCards({}, [{ term: 'ATP', definition: 'energy' }]);
    const added = applyCardEdits(cards, edits).find((c) => c.term === 'ATP')!;
    expect(added.id).toBe(addedCardId('ATP', 'energy'));
    const renamed = editCard(edits, added, { term: 'ATP', definition: 'energy currency' });
    expect(renamed.added).toEqual([{ term: 'ATP', definition: 'energy currency' }]);
    // The old hash-derived id is retired, so its stored review history cannot
    // count as due for a card that no longer exists.
    expect(renamed.deleted).toEqual([added.id]);
    const removed = editCard(edits, added, null);
    expect(removed.added).toEqual([]);
    expect(removed.deleted).toEqual([added.id]);
    const restored = undoDelete(removed, added, edits);
    expect(restored.added).toEqual([{ term: 'ATP', definition: 'energy' }]);
    expect(restored.deleted).toEqual([]);
  });

  it('carries an added card’s star and progress to its new id when its text is edited', () => {
    const edits = addCards({}, [{ term: 'ATP', definition: 'energy' }]);
    const added = applyCardEdits(cards, edits).find((c) => c.term === 'ATP')!;
    const progress: SetProgress = {
      starred: [added.id],
      known: [added.id],
      learning: [],
      mastery: { [added.id]: 2 },
      testBest: null,
      matchBest: null,
      cardCount: null,
      edits,
      review: { [added.id]: { box: 3, due: 123, seen: 4, misses: 1 } },
      attempts: [],
      flashcardOrder: { [added.id]: 7 }
    };
    const after = editCardProgress(progress, added, { term: 'ATP', definition: 'energy currency' });
    const newId = addedCardId('ATP', 'energy currency');
    expect(newId).not.toBe(added.id);
    expect(after.starred).toEqual([newId]);
    expect(after.known).toEqual([newId]);
    expect(after.mastery).toEqual({ [newId]: 2 });
    expect(after.review[newId]).toEqual({ box: 3, due: 123, seen: 4, misses: 1 });
    expect(after.flashcardOrder).toEqual({ [newId]: 7 });
    expect(applyCardEdits(cards, after.edits).find((c) => c.id === newId)?.definition).toBe('energy currency');
    // Deleting keeps the dormant progress for undo; editing an extracted card keeps its id.
    expect(editCardProgress(progress, added, null).starred).toEqual([added.id]);
    const extractedEdit = editCardProgress({ ...progress, edits: {} }, first, { term: 'Glycolysis', definition: 'Splits glucose in two.' });
    expect(extractedEdit.edits.changed?.[first.id]).toBeDefined();
  });

  it('refuses edits that the set rules would drop, and allows safe ones', () => {
    const second = cards[1]!;
    const saved = (next: { term: string; definition: string }) => applyCardEdits(cards, editCard({}, first, next));
    // The definition spells out the term: saving it would remove the card.
    const leak = { term: 'Glycolysis', definition: 'Glycolysis splits glucose.' };
    expect(saved(leak).some((c) => c.id === first.id)).toBe(false);
    expect(editProblem(cards, first, leak)).toBe('The definition gives away the term.');
    // The term repeats another card's: one of the two would disappear.
    const sameTerm = { term: 'osmosis', definition: 'Splits glucose.' };
    expect(saved(sameTerm)).toHaveLength(cards.length - 1);
    expect(editProblem(cards, first, sameTerm)).toBe('Another card already uses this term.');
    expect(editProblem(cards, second, { term: 'Diffusion', definition: 'splits  glucose.' })).toBe('Another card already uses this definition.');
    // Ordinary edits, including a no-op, are fine.
    expect(editProblem(cards, first, { term: 'Glycolysis', definition: 'Splits glucose in two.' })).toBeNull();
    expect(editProblem(cards, first, { term: first.term, definition: first.definition })).toBeNull();
  });

  it('rejects edits past the 1,000-character field limit the server enforces (#383)', () => {
    const long = 'x'.repeat(1001);
    expect(editProblem(cards, first, { term: long, definition: 'Splits glucose.' })).toContain('1,000 characters');
    expect(addProblem(cards, { term: 'ATP', definition: long })).toContain('1,000 characters');
    expect(editProblem(cards, first, { term: 'x'.repeat(1000), definition: 'Splits glucose.' })).toBeNull();
    expect(addProblem(cards, { term: 'ATP', definition: 'x'.repeat(1000) })).toBeNull();
  });

  it('merged edits keep the decoys of the cards that were kept', () => {
    const extracted = extractCards('# A\n\n- **ATP**: energy currency\n- **NADH**: electron carrier\n');
    const effective = applyCardEdits(extracted, { deleted: [extracted[1]!.id], decoys: [{ term: 'ATP', wrong: ['ADP'] }, { term: 'NADH', wrong: ['NADPH'] }] });
    expect(mergedEdits([{ extracted, effective }])).toEqual({ deleted: [extracted[1]!.id], decoys: [{ term: 'ATP', wrong: ['ADP'] }] });
  });

  it('merged edits reproduce the union of both sets\' effective cards', () => {
    const notesA = '# A\n\n- **ATP**: energy currency\n- **NADH**: electron carrier\n';
    const notesB = '# B\n\n- **Glucose**: blood sugar\n- **Insulin**: hormone\n';
    const cardsA = extractCards(notesA);
    const cardsB = extractCards(notesB);
    const atp = cardsA[0]!;
    const glucose = cardsB[0]!;
    const editsA = {
      changed: { [atp.id]: { term: atp.term, definition: 'the energy currency of the cell' } },
      added: [{ term: 'Lactate', definition: 'Made without oxygen' }]
    };
    const editsB = { deleted: [glucose.id] };
    const notes = `# A + B\n\n${notesA.trim()}\n\n${notesB.trim()}`;
    const merged = mergedEdits([
      { extracted: cardsA, effective: applyCardEdits(cardsA, editsA) },
      { extracted: cardsB, effective: applyCardEdits(cardsB, editsB) }
    ]);
    const pairs = (cards: readonly { term: string; definition: string }[]) =>
      cards.map((c) => [c.term.toLowerCase(), c.definition.toLowerCase()]).sort();
    const union: { term: string; definition: string }[] = [];
    for (const card of [...applyCardEdits(cardsA, editsA), ...applyCardEdits(cardsB, editsB)]) {
      if (!union.some((c) => c.term.toLowerCase() === card.term.toLowerCase())) union.push(card);
    }
    const expected = pairs(union);
    expect(pairs(applyCardEdits(extractCards(notes), merged))).toEqual(expected);
    // The learner's wording survives, and the deleted card stays deleted.
    const applied = applyCardEdits(extractCards(notes), merged);
    expect(applied.some((c) => c.definition === 'the energy currency of the cell')).toBe(true);
    expect(applied.some((c) => c.term.toLowerCase().includes('lactate'))).toBe(true);
    expect(applied.some((c) => c.term.toLowerCase().includes('glucose'))).toBe(false);
    expect(applied.some((c) => c.term.toLowerCase().includes('insulin'))).toBe(true);
  });

  it('merged edits keep a later card blocked by an earlier deleted card with the same term', () => {
    const notesA = '# A\n\n- **Glucose**: blood sugar\n';
    const notesB = '# B\n\n- **Glucose**: plant sugar\n';
    const cardsA = extractCards(notesA);
    const cardsB = extractCards(notesB);
    const notes = `# A + B\n\n${notesA.trim()}\n\n${notesB.trim()}`;
    const merged = mergedEdits([
      { extracted: cardsA, effective: applyCardEdits(cardsA, { deleted: [cardsA[0]!.id] }) },
      { extracted: cardsB, effective: cardsB }
    ]);
    const applied = applyCardEdits(extractCards(notes), merged);
    expect(applied.map((c) => [c.term, c.definition])).toEqual([['Glucose', 'plant sugar']]);
  });

  it('merged edits keep a later card blocked by an earlier deleted card with the same definition', () => {
    const notesA = '# A\n\n- **ATP**: energy currency\n';
    const notesB = '# B\n\n- **Adenosine triphosphate**: energy currency\n';
    const cardsA = extractCards(notesA);
    const cardsB = extractCards(notesB);
    const notes = `# A + B\n\n${notesA.trim()}\n\n${notesB.trim()}`;
    const merged = mergedEdits([
      { extracted: cardsA, effective: applyCardEdits(cardsA, { deleted: [cardsA[0]!.id] }) },
      { extracted: cardsB, effective: cardsB }
    ]);
    const applied = applyCardEdits(extractCards(notes), merged);
    expect(applied.map((c) => [c.term, c.definition])).toEqual([['Adenosine triphosphate', 'energy currency']]);
  });

  it('keeps every card when a shortened definition matches a card of the learner', () => {
    const glued = 'Osmosis is the movement of water. 2 ATP molecules are used in the process.';
    const notesB = '# B\n\n- **Glycolysis**: splitting of glucose\n';
    const show = (notes: string, edits?: CardEdits) => shortenGluedCards(applyCardEdits(extractCards(notes), edits), edits);
    const [glycolysis] = extractCards(notesB);
    const notes = `${glued}\n\n${notesB}`;
    for (const editsB of [
      { added: [{ term: 'Water flow', definition: 'the movement of water' }] },
      { changed: { [glycolysis!.id]: { term: 'Glycolysis', definition: 'the movement of water' } } }
    ] as CardEdits[]) {
      const merged = mergedEdits([
        { extracted: show(glued), effective: show(glued) },
        { extracted: show(notesB), effective: show(notesB, editsB) }
      ]);
      const pairs = show(notes, merged).map((c) => `${c.term}: ${withFullText(c).definition}`);
      for (const card of [...show(glued), ...show(notesB, editsB)]) expect(pairs).toContain(`${card.term}: ${withFullText(card).definition}`);
    }
  });

  it('backs up the whole text of a shortened card', () => {
    const sourceMarkdown = 'Osmosis is the movement of water. 2 ATP molecules are used in the process.';
    const backup = JSON.parse(buildBackup({ title: 'Osmosis', sourceMarkdown, difficulty: 50, edits: {}, cards: shortenGluedCards(extractCards(sourceMarkdown)) })) as { cards: unknown };
    expect(backup.cards).toEqual([{ term: 'Osmosis', definition: 'the movement of water. 2 ATP molecules are used in the process' }]);
  });

  it('refuses a card that repeats the whole text of a shortened one', () => {
    const whole = 'the movement of water. 2 ATP molecules are used in the process';
    const cards = shortenGluedCards(extractCards(`Osmosis is ${whole}.\n\n- **Glycolysis**: splitting of glucose\n`));
    expect(cards[0]?.definition).toBe('the movement of water');
    const twin = { term: 'Water flow', definition: whole };
    expect(addProblem(cards, twin)).toBe('Another card already uses this definition.');
    expect(editProblem(cards, cards[1]!, twin)).toBe('Another card already uses this definition.');
    expect(usableImportCards([twin], cards)).toEqual({ cards: [], dropped: 1 });
    expect(addProblem(cards, { term: 'Water flow', definition: 'the movement of water' })).toBeNull();
  });

  it('makes safe file names', () => {
    expect(fileStem('Cellular respiration: feedback!')).toBe('cellular-respiration-feedback');
    expect(fileStem('***')).toBe('blanklearn-set');
  });
});

describe('isCardOnlyNotes', () => {
  it('knows notes written from cards, and only those', async () => {
    const { isCardOnlyNotes, notesFromCards } = await import('../../src/client/cardIO');
    expect(isCardOnlyNotes(notesFromCards('Krebs', [{ term: 'ATP', definition: 'energy currency' }, { term: 'NADH', definition: 'carrier' }]))).toBe(true);
    expect(isCardOnlyNotes('# Krebs\n\n- **ATP**: energy currency\n\nATP is made in the mitochondria.')).toBe(false);
    expect(isCardOnlyNotes('# Krebs\n\nThe cycle turns twice per glucose.')).toBe(false);
    expect(isCardOnlyNotes('# Only a title')).toBe(false);
    expect(isCardOnlyNotes('')).toBe(false);
  });

  it('recognizes the multi-line items notesFromCards writes for cards with fenced code', async () => {
    const { isCardOnlyNotes, notesFromCards } = await import('../../src/client/cardIO');
    const fencedDefinition = notesFromCards('Code', [
      { term: 'print', definition: 'use it:\n```python\nprint("x")\n```' },
      { term: 'input', definition: 'reads a line' }
    ]);
    expect(isCardOnlyNotes(fencedDefinition)).toBe(true);
    const fencedTerm = notesFromCards('Code', [{ term: 'the print call:\n```python\nprint("x")\n```', definition: 'shows output' }]);
    expect(isCardOnlyNotes(fencedTerm)).toBe(true);
  });

  it('does not mistake plain bullet prose for cards', async () => {
    const { isCardOnlyNotes } = await import('../../src/client/cardIO');
    expect(isCardOnlyNotes('# Notes\n\n- one point\n- another point\n')).toBe(false);
    expect(isCardOnlyNotes('# Notes\n\n- **term**:\n\na prose paragraph, no code anywhere\n')).toBe(false);
  });
});
