// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseFullBackup } from '../../src/client/backup';
import { BACKUP_FORMAT } from '../../src/client/cardIO';
import ImportPanel from '../../src/client/components/ImportPanel';
import { parseImportZip, parseMarkdownZip } from '../../src/client/importFiles';
import { parsePersistedSession, serializeSession } from '../../src/client/storage';
import { mergeBackupEdits } from '../../src/client/useLibrary';
import { MAX_CARDS } from '../../src/core/facts';

const enc = new TextEncoder();

type CraftedEntry = { name: string; data: Uint8Array; method?: number; compressedSize?: number; unpackedSize?: number };

function craftedZip(entries: CraftedEntry[]): Uint8Array {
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

beforeEach(() => localStorage.clear());
afterEach(cleanup);

describe('persisted session answers (more than 100 sets)', () => {
  it('keeps the newest set’s typed answers on reload instead of only the oldest 100', () => {
    const answersBySet = Object.fromEntries(
      Array.from({ length: 150 }, (_, i) => [`set${String(i).padStart(6, '0')}`, { answers: { B1: `answer-${i}` }, blanks: [] }])
    );
    const raw = serializeSession({
      sourceMarkdown: '',
      difficulty: 45,
      setId: null,
      generationInput: null,
      exercise: null,
      answers: {},
      answersBySet,
      draftMarkdown: '',
      grade: null,
      retryBlankIds: []
    });
    const parsed = parsePersistedSession(raw);
    expect(Object.keys(parsed?.answersBySet ?? {})).toHaveLength(150);
    expect(parsed?.answersBySet['set000149']?.answers).toEqual({ B1: 'answer-149' });
    expect(parsed?.answersBySet['set000100']?.answers).toEqual({ B1: 'answer-100' });
  });
});

describe('full backup session entry', () => {
  it('keeps an app-exported session over 2M characters instead of dropping it on restore', () => {
    const session = JSON.stringify({
      version: 1,
      sourceMarkdown: 'notes',
      difficulty: 45,
      generationInput: null,
      exercise: null,
      answers: {},
      answersBySet: {},
      draftMarkdown: 'd'.repeat(2_100_000),
      grade: null,
      retryBlankIds: []
    });
    expect(session.length).toBeGreaterThan(2_000_000);
    const backup = parseFullBackup(JSON.stringify({ format: 'blanklearn-backup-v1', entries: { 'blanklearn:v1': session } }));
    expect(backup?.entries['blanklearn:v1']).toBe(session);
    expect(backup?.dropped).toEqual([]);
  });
});

describe('Markdown-export zip total cap', () => {
  it('imports the valid notes when irrelevant attachments declare past the total cap', async () => {
    const bytes = craftedZip([
      { name: 'Cells.md', data: enc.encode('# Cells\n\nThe real note.\n') },
      // A 25 MB attachment the notes never read: its declared size must not
      // reject the whole vault.
      { name: 'diagram.png', data: new Uint8Array([0x89, 0x50]), unpackedSize: 25 * 1024 * 1024 },
      { name: 'Genetics.md', data: enc.encode('# Genetics\n\nAnother note.\n') }
    ]);
    const { notes, skipped } = await parseMarkdownZip(bytes);
    expect(notes.map((n) => n.title)).toEqual(['Cells', 'Genetics']);
    expect(skipped).toEqual([{ name: 'diagram.png', reason: 'is not a Markdown file' }]);

    const routed = await parseImportZip(bytes);
    expect(routed.kind).toBe('notes');
  });

  it('bounds Markdown notes by the actual unpacked total, importing the subset that fits', async () => {
    const note = (title: string) => enc.encode(`# ${title}\n\nBody text here.\n`);
    const bytes = craftedZip([
      { name: 'One.md', data: note('One') },
      { name: 'Two.md', data: note('Two') },
      { name: 'Three.md', data: note('Three') }
    ]);
    // Each note really unpacks to a few dozen bytes; a 60-byte actual total
    // fits the first two and leaves the third as a listed skip.
    const { notes, skipped } = await parseMarkdownZip(bytes, { maxUnpackedBytes: 60 });
    expect(notes.map((n) => n.title)).toEqual(['One', 'Two']);
    expect(skipped).toEqual([{ name: 'Three.md', reason: expect.stringMatching(/exceed/) }]);
  });

  it('keeps the full declared-total cap for Anki packages', async () => {
    const bytes = new Uint8Array(readFileSync('tests/fixtures/import/anki-bio.apkg'));
    await expect(parseImportZip(bytes, 'x', { maxUnpackedBytes: 100 })).rejects.toThrow('is too large once unpacked');
  });
});

const SOURCE = '# Cells\n\nThe mitochondria makes glucose energy.';
const backupJson = (edits: unknown, fields: Record<string, unknown> = {}) =>
  JSON.stringify({
    format: BACKUP_FORMAT,
    title: 'Cells',
    sourceMarkdown: SOURCE,
    difficulty: 45,
    edits,
    cards: [{ term: 'Mitochondria', definition: 'Makes glucose energy' }],
    ...fields
  });

function seedExistingSet(withLocalEdits: boolean, fields: Record<string, unknown> = {}) {
  localStorage.setItem(
    'blanklearn:recent:v1',
    JSON.stringify([{ id: 'setaa1234', title: 'Cells', sourceMarkdown: SOURCE, difficulty: 45, blankCount: 1, updatedAt: 1700000000000, score: null, ...fields }])
  );
  if (withLocalEdits) {
    localStorage.setItem(
      'blanklearn:set:v1:setaa1234',
      JSON.stringify({
        starred: [],
        known: [],
        learning: [],
        mastery: {},
        testBest: null,
        matchBest: null,
        cardCount: 1,
        edits: { added: [{ term: 'Local card', definition: 'typed here' }] },
        review: {},
        attempts: []
      })
    );
  }
}

describe('per-set backup restore over an existing set', () => {
  const panelWithBackup = () => {
    const onBackup = vi.fn();
    render(<ImportPanel actionLabel={(n) => `Create set with ${n} cards`} onImport={() => {}} onBackup={onBackup} onCancel={() => {}} />);
    return onBackup;
  };
  const pickBackup = (edits: unknown, fields: Record<string, unknown> = {}) =>
    fireEvent.change(screen.getByLabelText('Cards file'), {
      target: { files: [new File([backupJson(edits, fields)], 'cells.blanklearn.json', { type: 'application/json' })] }
    });

  it('previews a matching-set backup instead of silently overwriting local progress and hand edits', async () => {
    seedExistingSet(true);
    const onBackup = panelWithBackup();
    pickBackup({ added: [{ term: 'Backup card', definition: 'from backup' }] });
    expect(await screen.findByText(/already exists/)).toBeTruthy();
    expect(screen.getAllByText(/Cells/).length).toBeGreaterThan(0);
    expect(onBackup).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Keep existing set' }));
    expect(onBackup).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByText(/already exists/)).toBeNull());
  });

  it('restores the backup only after the learner confirms the overwrite', async () => {
    seedExistingSet(true);
    const onBackup = panelWithBackup();
    pickBackup({});
    expect(await screen.findByText(/already exists/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Restore backup' }));
    expect(onBackup).toHaveBeenCalledTimes(1);
    expect(onBackup.mock.calls[0]![0]).toMatchObject({ title: 'Cells', sourceMarkdown: SOURCE });
  });

  it('previews changed settings and lost manual blanks when a backup contains no progress', async () => {
    seedExistingSet(false, {
      difficulty: 90, blankCount: 5, examDate: '2027-06-01', examCapacity: 4,
      overrides: { include: [{ range: { start: 12, end: 24 } }] }
    });
    localStorage.setItem('blanklearn:set:v1:setaa1234', JSON.stringify({ testBest: 80 }));
    const onBackup = panelWithBackup();
    const backup = { difficulty: 15, examDate: '2027-12-31', examCapacity: 8 };

    pickBackup({}, backup);
    expect(await screen.findByText(/already exists/)).toBeTruthy();
    expect(screen.getByText('Difficulty: 90 → 15.')).toBeTruthy();
    expect(screen.getByText('Remove the set’s manual blank choices.')).toBeTruthy();
    expect(screen.getByText('New exam date: 2027-12-31.')).toBeTruthy();
    expect(screen.getByText('New exam review limit: 8 reviews per day.')).toBeTruthy();
    expect(screen.getByText(/number of blanks may change/)).toBeTruthy();
    expect(onBackup).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Keep existing set' }));
    expect(onBackup).not.toHaveBeenCalled();
    pickBackup({}, backup);
    fireEvent.click(await screen.findByRole('button', { name: 'Restore backup' }));
    expect(onBackup).toHaveBeenCalledOnce();
    expect(onBackup.mock.calls[0]![0]).toMatchObject(backup);
  });

  it('previews changed manual blanks even on an unstudied set', async () => {
    seedExistingSet(false, { overrides: { include: [{ range: { start: 12, end: 24 } }] } });
    const onBackup = panelWithBackup();
    pickBackup({});
    expect(await screen.findByText('Remove the set’s manual blank choices.')).toBeTruthy();
    expect(onBackup).not.toHaveBeenCalled();
  });

  it('updates the preview before overwriting settings edited after upload', async () => {
    seedExistingSet(false, { difficulty: 90 });
    const onBackup = panelWithBackup();
    pickBackup({}, { difficulty: 15 });
    expect(await screen.findByText('Difficulty: 90 → 15.')).toBeTruthy();

    seedExistingSet(false, { difficulty: 75 });
    fireEvent.click(screen.getByRole('button', { name: 'Restore backup' }));
    expect(screen.getByText('Difficulty: 75 → 15.')).toBeTruthy();
    expect(onBackup).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Restore backup' }));
    expect(onBackup).toHaveBeenCalledOnce();
  });

  it('does not warn about an exam plan the backup leaves unchanged', async () => {
    seedExistingSet(false, { examDate: '2027-06-01', examCapacity: 4 });
    const onBackup = panelWithBackup();
    pickBackup({});
    await waitFor(() => expect(onBackup).toHaveBeenCalledOnce());
  });

  it('restores at once when no set with these notes exists', async () => {
    const onBackup = panelWithBackup();
    pickBackup({ added: [{ term: 'Backup card', definition: 'from backup' }] });
    await waitFor(() => expect(onBackup).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(/already exists/)).toBeNull();
  });

  it('restores at once when the matching set has no local progress or hand edits to lose', async () => {
    seedExistingSet(false);
    const onBackup = panelWithBackup();
    pickBackup({ added: [{ term: 'Backup card', definition: 'from backup' }] });
    await waitFor(() => expect(onBackup).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(/already exists/)).toBeNull();
  });
});

describe('merging a backup’s hand edits over the stored ones', () => {
  const cardA = 'card_00000000000000a1';
  const cardB = 'card_00000000000000b2';
  const cardC = 'card_00000000000000c3';

  it('keeps edits that exist only locally, takes the backup’s change to a shared card, and unions deletions', () => {
    const local = {
      added: [{ term: 'Local only', definition: 'kept' }],
      changed: { [cardA]: { term: 'Local A', definition: 'local wording' }, [cardB]: { term: 'Local B', definition: 'local only change' } },
      deleted: [cardC]
    };
    const backup = {
      added: [
        { term: 'Local only', definition: 'kept' },
        { term: 'Backup only', definition: 'added too' }
      ],
      changed: { [cardA]: { term: 'Backup A', definition: 'backup wording' } },
      deleted: [cardB]
    };
    expect(mergeBackupEdits(local, backup)).toEqual({
      added: [
        { term: 'Local only', definition: 'kept' },
        { term: 'Backup only', definition: 'added too' }
      ],
      // Backup wins cardA; cardB is deleted by the backup, so neither
      // side's change to it survives.
      changed: { [cardA]: { term: 'Backup A', definition: 'backup wording' } },
      deleted: [cardC, cardB]
    });
  });

  it('keeps the decoys of both sides', () => {
    expect(
      mergeBackupEdits({ decoys: [{ term: 'ATP', wrong: ['ADP'] }] }, { decoys: [{ term: 'ATP', wrong: ['AMP'] }, { term: 'NADH', wrong: ['NADPH'] }] })
    ).toEqual({ decoys: [{ term: 'ATP', wrong: ['ADP', 'AMP'] }, { term: 'NADH', wrong: ['NADPH'] }] });
  });

  it('is the backup’s edits when the set has none stored', () => {
    const backup = { added: [{ term: 'T', definition: 'D' }] };
    expect(mergeBackupEdits({}, backup)).toEqual(backup);
    expect(mergeBackupEdits({ added: [{ term: 'T', definition: 'D' }] }, {})).toEqual({ added: [{ term: 'T', definition: 'D' }] });
  });

  it('refuses a combined edit list that could no longer load in study modes', () => {
    const added = Array.from({ length: MAX_CARDS }, (_, i) => ({ term: `Local term ${i}`, definition: `Definition ${i}` }));
    expect(mergeBackupEdits({ added }, { added: [added[0]!] })?.added).toHaveLength(MAX_CARDS);
    expect(mergeBackupEdits({ added }, { added: [{ term: 'Backup term', definition: 'Another definition' }] })).toBeNull();
  });
});

describe('stale async file reads and autodetection', () => {
  const box = () => screen.getByLabelText('Cards to import') as HTMLTextAreaElement;

  it('makes the picker available again when new text supersedes an archive read', async () => {
    render(<ImportPanel actionLabel={(n) => `Add ${n} cards`} onImport={() => {}} onCancel={() => {}} />);
    fireEvent.change(screen.getByLabelText('Cards file'), { target: { files: [new File(['archive'], 'cards.zip')] } });
    expect((screen.getByRole('button', { name: 'Reading…' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(box(), { target: { value: 'TypedTerm\tTypedDefinition' } });
    expect((screen.getByRole('button', { name: 'Open file' }) as HTMLButtonElement).disabled).toBe(false);
    await waitFor(() => expect(screen.getByText(/room for 199 more/)).toBeTruthy());
  });

  it('does not let a slow file read replace text typed after the file was picked', async () => {
    render(<ImportPanel actionLabel={(n) => `Add ${n} cards`} onImport={() => {}} onCancel={() => {}} />);
    fireEvent.change(screen.getByLabelText('Cards file'), {
      target: { files: [new File(['FileTerm\tFileDef'], 'cards.txt', { type: 'text/plain' })] }
    });
    // The learner types before the read lands: the typed text is newer.
    fireEvent.change(box(), { target: { value: 'TypedTerm\tTypedDef' } });
    await new Promise((r) => setTimeout(r, 120));
    expect(box().value).toBe('TypedTerm\tTypedDef');
  });

  it('does not let late Quizlet detection overwrite separators chosen meanwhile', async () => {
    render(<ImportPanel actionLabel={(n) => `Add ${n} cards`} onImport={() => {}} onCancel={() => {}} />);
    fireEvent.change(box(), { target: { value: 'ATP - energy currency; NADH - electron carrier;' } });
    fireEvent.click(screen.getByRole('button', { name: 'Detect Quizlet Export separators' }));
    // Hand-pick Comma while detection is still loading.
    const comma = screen.getByRole('button', { name: 'Comma' });
    fireEvent.click(comma);
    await new Promise((r) => setTimeout(r, 120));
    expect(comma.getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByText(/Detected/)).toBeNull();
    expect(screen.queryByText(/Couldn't detect/)).toBeNull();
  });
});
