// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BACKUP_FORMAT, notesFromCards, parseImport } from '../../src/client/cardIO';
import { buildImportPreview } from '../../src/client/importPreview';
import ImportPanel from '../../src/client/components/ImportPanel';
import { mediaDataUrl, mediaKey } from '../../src/client/media';
import SetCards from '../../src/client/components/SetCards';
import { pickMore } from './studyPage';
import { applyCardEdits, extractCards, MAX_CARDS } from '../../src/core/facts';

afterEach(cleanup);

const rows = (n: number) => Array.from({ length: n }, (_, i) => `Term ${i + 1}\tMeaning number ${i + 1}`).join('\n');
const box = () => screen.getByLabelText('Cards to import') as HTMLTextAreaElement;

function panel(room?: number) {
  const onImport = vi.fn();
  render(<ImportPanel actionLabel={(n) => `Add ${n} cards`} onImport={onImport} onCancel={() => {}} room={room} />);
  return onImport;
}

it('cannot import old pasted cards while a new file is still being read', async () => {
  const onImport = panel();
  fireEvent.change(box(), { target: { value: 'Old\tprevious definition' } });
  const picked = new File(['Cell,Membrane bound structure'], 'new.csv');
  let finish!: (bytes: ArrayBuffer) => void;
  vi.spyOn(picked, 'arrayBuffer').mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
  fireEvent.change(screen.getByLabelText('Cards file'), { target: { files: [picked] } });
  const save = screen.getByRole('button', { name: 'Add 1 cards' }) as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  fireEvent.click(save);
  expect(onImport).not.toHaveBeenCalled();
  await act(async () => finish(new TextEncoder().encode('Cell,Membrane bound structure').buffer));
  expect(screen.getByText('Cell')).toBeTruthy();
  fireEvent.click(save);
  expect(onImport).toHaveBeenCalledWith([{ term: 'Cell', definition: 'Membrane bound structure' }], '');
});

it('a new typed paste supersedes the pending file and can be saved', async () => {
  const onImport = panel();
  fireEvent.change(box(), { target: { value: 'Old\tprevious definition' } });
  const picked = new File(['Cell,Membrane bound structure'], 'new.csv');
  let finish!: (bytes: ArrayBuffer) => void;
  vi.spyOn(picked, 'arrayBuffer').mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
  fireEvent.change(screen.getByLabelText('Cards file'), { target: { files: [picked] } });
  fireEvent.change(box(), { target: { value: 'Typed\tcurrent definition' } });
  await act(async () => finish(new TextEncoder().encode('Cell,Membrane bound structure').buffer));
  fireEvent.click(screen.getByRole('button', { name: 'Add 1 cards' }));
  expect(onImport).toHaveBeenCalledWith([{ term: 'Typed', definition: 'current definition' }], '');
});

it('keeps the prior paste but blocks saving until a failed archive read settles', async () => {
  const onImport = panel();
  fireEvent.change(box(), { target: { value: 'Cell\tMembrane bound structure' } });
  const picked = new File(['broken'], 'broken.zip');
  let finish!: (bytes: ArrayBuffer) => void;
  vi.spyOn(picked, 'arrayBuffer').mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
  fireEvent.change(screen.getByLabelText('Cards file'), { target: { files: [picked] } });
  const save = screen.getByRole('button', { name: 'Add 1 cards' }) as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  await waitFor(() => expect(finish).toBeDefined());
  await act(async () => finish(new TextEncoder().encode('broken').buffer));
  expect(screen.getByRole('alert').textContent).toContain('broken.zip');
  expect(save.disabled).toBe(false);
  expect(onImport).not.toHaveBeenCalled();
  expect(box().value).toBe('Cell\tMembrane bound structure');
});

describe('paste size limit', () => {
  it('caps pasted text at the file limit instead of parsing megabytes per keystroke', () => {
    panel();
    fireEvent.change(box(), { target: { value: 'word\tmeaning\n'.repeat(60_000) } });
    expect(box().value.length).toBe(512 * 1024);
    expect(screen.getByRole('alert').textContent).toMatch(/512 KB/);
  });
});

it('disables saving while a large preview is pending and ignores obsolete worker replies', () => {
  vi.useFakeTimers();
  const workers: FakeWorker[] = [];
  class FakeWorker {
    onmessage?: (event: { data: { cards: { term: string; definition: string }[]; count: number; skipped: number } }) => void;
    postMessage = vi.fn();
    terminate = vi.fn();
    constructor() { workers.push(this); }
  }
  vi.stubGlobal('Worker', FakeWorker);
  try {
    const save = panel();
    const advance = () => act(() => { vi.advanceTimersByTime(200); });
    fireEvent.change(box(), { target: { value: 'first\tvalue\n'.repeat(2_000) } });
    advance();
    fireEvent.click(screen.getByRole('button', { name: 'Comma' }));
    advance();
    expect(workers[0]?.terminate).toHaveBeenCalled();
    expect(workers[1]?.postMessage).toHaveBeenCalledWith(expect.objectContaining({ options: expect.objectContaining({ term: 'comma' }) }));
    act(() => workers[0]?.onmessage?.({ data: { cards: [{ term: 'first', definition: 'old' }], count: 1, skipped: 0 } }));
    const disabled = screen.getByRole('button', { name: 'Add 0 cards' }) as HTMLButtonElement;
    expect(disabled.disabled).toBe(true);
    fireEvent.click(disabled);
    expect(save).not.toHaveBeenCalled();
    const latest = [{ term: 'latest', definition: 'new' }];
    act(() => workers[1]?.onmessage?.({ data: { cards: latest, count: 1, skipped: 0 } }));
    fireEvent.click(screen.getByRole('button', { name: 'Add 1 cards' }));
    expect(save).toHaveBeenCalledWith(latest, '');
  } finally {
    cleanup();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it('keeps an exact rejected preview count without cloning hidden cards', () => {
  const options = { term: 'tab', card: 'newline' } as const;
  const preview = buildImportPreview({ text: rows(2000), options, room: 200 });
  expect(preview).toMatchObject({ count: 2000, skipped: 0 });
  expect(preview.cards.map((card) => card.term)).toEqual(['Term 1', 'Term 2', 'Term 3', 'Term 4', 'Term 5', 'Term 6']);
  expect(buildImportPreview({ text: rows(200), options, room: 200 }).cards).toHaveLength(200);
});

describe('import capacity', () => {
  it('saves once when the create button is double-clicked (#384)', async () => {
    let release: (() => void) | undefined;
    const onImport = vi.fn(() => new Promise<void>((resolve) => {
      release = resolve;
    }));
    render(<ImportPanel actionLabel={(n) => `Add ${n} cards`} onImport={onImport} onCancel={() => {}} />);
    fireEvent.change(box(), { target: { value: 'ATP\tenergy\nNADH\tcarrier' } });
    const button = screen.getByRole('button', { name: 'Add 2 cards' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(onImport).toHaveBeenCalledTimes(1);
    release?.();
    await waitFor(() => expect((screen.getByRole('button', { name: 'Add 2 cards' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Add 2 cards' }));
    expect(onImport).toHaveBeenCalledTimes(2);
  });

  it('counts only rows that survive saving: no answer stated in the prompt, no repeated term or definition', async () => {
    const onImport = panel();
    const text = [
      'Mitochondria\tMakes most of the cell energy',
      'Mitochondria\tA second meaning for the same term',
      'Glucose\tMakes most of the cell energy',
      'Photosynthesis\tPhotosynthesis converts sunlight into food in plants',
      'Osmosis\tWater moving across a membrane'
    ].join('\n');
    fireEvent.change(box(), { target: { value: text } });
    expect(screen.getByText(/2 cards · room for 198 more · 3 lines will be skipped/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add 2 cards' }));
    expect(onImport).toHaveBeenCalledWith(
      [
        { term: 'Mitochondria', definition: 'Makes most of the cell energy' },
        { term: 'Osmosis', definition: 'Water moving across a membrane' }
      ],
      ''
    );
  });

  it('shows the room left in a new set', () => {
    panel();
    fireEvent.change(box(), { target: { value: rows(57) } });
    expect(screen.getByText(/57 cards · room for 143 more/)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect((screen.getByRole('button', { name: 'Add 57 cards' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('does not count rows repeating a term or definition the set already has', () => {
    const onImport = vi.fn();
    render(
      <ImportPanel
        actionLabel={(n) => `Add ${n} cards`}
        onImport={onImport}
        onCancel={() => {}}
        room={198}
        existing={[{ term: 'Osmosis', definition: 'Water moving across a membrane' }]}
      />
    );
    fireEvent.change(box(), {
      target: {
        value: ['Osmosis\tAnother wording for the same term', 'Diffusion\tWater moving across a membrane', 'Mitochondria\tMakes most of the cell energy'].join('\n')
      }
    });
    expect(screen.getByText(/1 card · room for 197 more · 2 lines will be skipped/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add 1 cards' }));
    expect(onImport).toHaveBeenCalledWith([{ term: 'Mitochondria', definition: 'Makes most of the cell energy' }], '');
  });

  it('blocks an import that does not fit, keeping the pasted rows', () => {
    const onImport = panel(143);
    fireEvent.change(box(), { target: { value: rows(230) } });
    expect(screen.getByRole('alert').textContent).toBe('This import has 230 cards but the set has room for 143. Remove rows or split it into another set.');
    const save = screen.getByRole('button', { name: 'Add 230 cards' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.click(save);
    expect(onImport).not.toHaveBeenCalled();
    expect(box().value).toBe(rows(230));
    // Trimming the paste to fit re-enables saving.
    fireEvent.change(box(), { target: { value: rows(143) } });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText(/143 cards · fills the set/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add 143 cards' }));
    expect(onImport).toHaveBeenCalledTimes(1);
    expect(onImport.mock.calls[0]![0]).toHaveLength(143);
  });

  it('lets a full 200-card set through whole, and drops rows past it', () => {
    // Why the preview stops at MAX_CARDS: a new set's notes keep only that many cards.
    const deck = (n: number) => applyCardEdits(extractCards(notesFromCards('Big', parseImport(rows(n), { term: 'tab', card: 'newline' }).cards)), undefined);
    expect(deck(MAX_CARDS)).toHaveLength(MAX_CARDS);
    expect(deck(MAX_CARDS + 1)).toHaveLength(MAX_CARDS);
  });

  it('refuses more than 200 cards for a new set', () => {
    panel();
    fireEvent.change(box(), { target: { value: rows(201) } });
    expect(screen.getByRole('alert').textContent).toContain('room for 200');
  });

  it('restores card images from a backup file opened into a set (#286)', async () => {
    const onImport = panel();
    const key = mediaKey('abcdef12');
    const asset = JSON.stringify({ v: 1, mime: 'image/png', data: 'iVBORw0KGgo=', name: 'cell.png' });
    const media = { [key]: asset };
    const backup = JSON.stringify({
      format: BACKUP_FORMAT,
      title: 'Cell',
      sourceMarkdown: '# Cell',
      difficulty: 45,
      edits: {},
      cards: [{ term: '![cell](media:abcdef12)', definition: 'Cell' }],
      media
    });
    fireEvent.change(screen.getByLabelText('Cards file'), { target: { files: [new File([backup], 'cell.blanklearn.json', { type: 'application/json' })] } });
    await waitFor(() => expect(onImport).toHaveBeenCalled());
    expect(mediaDataUrl('abcdef12')).toMatch(/^data:image\/png;base64,/);
  });

  it('checks the cards of a backup file opened into a set', async () => {
    const onImport = panel(1);
    const backup = JSON.stringify({ format: BACKUP_FORMAT, title: 'Two', sourceMarkdown: '# Two', difficulty: 45, edits: {}, cards: [{ term: 'A', definition: 'first' }, { term: 'B', definition: 'second' }] });
    const file = new File([backup], 'two.blanklearn.json', { type: 'application/json' });
    fireEvent.change(screen.getByLabelText('Cards file'), { target: { files: [file] } });
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('This backup has 2 cards but the set has room for 1. Import it as a new set from Sets and quizzes instead.'));
    expect(onImport).not.toHaveBeenCalled();
    // Pasting rows instead clears the file's message.
    fireEvent.change(box(), { target: { value: rows(1) } });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('reads a UTF-16 cards file instead of calling it binary', async () => {
    panel();
    const text = 'Mitochondria\tMakes energy';
    const bytes = new Uint8Array(2 + text.length * 2);
    bytes[0] = 0xff;
    bytes[1] = 0xfe;
    for (let i = 0; i < text.length; i += 1) {
      bytes[2 + i * 2] = text.charCodeAt(i) & 0xff;
      bytes[3 + i * 2] = text.charCodeAt(i) >> 8;
    }
    fireEvent.change(screen.getByLabelText('Cards file'), { target: { files: [new File([bytes], 'cards.tsv')] } });
    expect(await screen.findByText(/1 card · room for 199 more/)).toBeTruthy();
  });

  it('says a full set is full as soon as Import opens', () => {
    panel(0);
    expect(screen.getByRole('alert').textContent).toBe('This set is full (200 cards at most). Delete cards or import into another set.');
  });

  it("counts the set's own cards in the card list import", async () => {
    const cards = extractCards('# Bio\n\n- **Glycolysis**: Splits glucose.\n- **Osmosis**: Water moving.\n');
    render(<SetCards cards={cards} starred={[]} onToggleStar={() => {}} onEdit={() => {}} onAdd={() => {}} onUndoDelete={null} onExport={() => {}} />);
    await pickMore('Import cards');
    fireEvent.change(box(), { target: { value: rows(199) } });
    expect(screen.getByRole('alert').textContent).toContain('This import has 199 cards but the set has room for 198.');
    expect((screen.getByRole('button', { name: 'Add 199 cards' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('leaves out rows whose term the set already has, so they do not use up room', async () => {
    const cards = extractCards('# Bio\n\n- **Glycolysis**: Splits glucose.\n- **Osmosis**: Water moving.\n');
    const onAdd = vi.fn();
    render(<SetCards cards={cards} starred={[]} onToggleStar={() => {}} onEdit={() => {}} onAdd={onAdd} onUndoDelete={null} onExport={() => {}} />);
    await pickMore('Import cards');
    fireEvent.change(box(), { target: { value: 'osmosis\tWater moving.\nLactate\tMade without oxygen' } });
    // The preview already leaves the duplicate out, so it never counts against the room.
    fireEvent.click(screen.getByRole('button', { name: 'Add 1 card' }));
    expect(onAdd).toHaveBeenCalledWith([{ term: 'Lactate', definition: 'Made without oxygen' }]);
  });
});

describe('import files from other apps (#283)', () => {
  const fixtureFile = (name: string) => new File([readFileSync(`tests/fixtures/import/${name}`)], name);
  const openFixture = (name: string) => fireEvent.change(screen.getByLabelText('Cards file'), { target: { files: [fixtureFile(name)] } });

  it('previews an Anki deck per deck with its skipped items, then hands the groups over', async () => {
    const onImportMany = vi.fn();
    render(<ImportPanel actionLabel={(n) => `Add ${n} cards`} onImport={() => {}} onImportMany={onImportMany} onCancel={() => {}} />);
    openFixture('anki-bio.apkg');
    expect(await screen.findByText(/6 cards in 2 decks/)).toBeTruthy();
    expect(screen.getByText('Biology / Cell energy')).toBeTruthy();
    expect(screen.getByText('Biology / Cell energy / Respiration')).toBeTruthy();
    expect(screen.getByText(/Skipped from the file/)).toBeTruthy();
    expect(screen.getByText('leaf.jpg')).toBeTruthy();
    expect(screen.getByText('What is ATP synthase?')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add 6 cards' }));
    expect(onImportMany).toHaveBeenCalledTimes(1);
    const groups = onImportMany.mock.calls[0]![0];
    expect(groups.map((g: { title: string }) => g.title)).toEqual(['Cell energy', 'Respiration']);
    expect(groups[1].folderPath).toEqual(['Biology', 'Cell energy']);
    expect(groups[1].cards[0]).toEqual({ term: 'The ______ produces NADH.', definition: 'Krebs cycle · Anaerobic steps first.' });
  });

  it('flattens an Anki deck into the set being edited when it cannot make sets', async () => {
    const onImport = vi.fn();
    render(<ImportPanel actionLabel={(n) => `Add ${n} cards`} onImport={onImport} onCancel={() => {}} />);
    openFixture('anki-bio.apkg');
    fireEvent.click(await screen.findByRole('button', { name: 'Add 6 cards' }));
    expect(onImport).toHaveBeenCalledTimes(1);
    expect(onImport.mock.calls[0]![0]).toHaveLength(6);
  });

  it('imports a Markdown-export zip as notes, and says so where notes cannot go', async () => {
    const onImportNotes = vi.fn();
    render(<ImportPanel actionLabel={(n) => `Add ${n} cards`} onImport={() => {}} onImportNotes={onImportNotes} onCancel={() => {}} />);
    openFixture('obsidian-vault.zip');
    expect(await screen.findByText(/4 notes — one per file \(long files split into parts\), folders kept/)).toBeTruthy();
    expect(screen.getByText('Biology / Unit 1 / Cells')).toBeTruthy();
    expect(screen.getByText('Empty.md')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Import 4 notes' }));
    expect(onImportNotes.mock.calls[0]![0]).toHaveLength(4);

    cleanup();
    render(<ImportPanel actionLabel={(n) => `Add ${n} cards`} onImport={() => {}} onCancel={() => {}} />);
    openFixture('obsidian-vault.zip');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('imports as notes from Sets and quizzes'));
  });

  it('refuses a malformed .apkg with a readable message', async () => {
    render(<ImportPanel actionLabel={(n) => `Add ${n} cards`} onImport={() => {}} onCancel={() => {}} />);
    fireEvent.change(screen.getByLabelText('Cards file'), { target: { files: [new File(['not a deck'], 'broken.apkg')] } });
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain("broken.apkg isn't a zip file"));
  });

  it('detects Quizlet Export separators on demand', async () => {
    const onImport = panel();
    fireEvent.change(box(), { target: { value: 'ATP - energy currency; NADH - electron carrier;' } });
    expect(screen.getByText(/0 cards · 1 line will be skipped/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Detect Quizlet Export separators' }));
    expect(await screen.findByText(/Detected/)).toBeTruthy();
    expect(screen.getByText(/2 cards · room for 198 more/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add 2 cards' }));
    expect(onImport).toHaveBeenCalledWith(
      [
        { term: 'ATP', definition: 'energy currency' },
        { term: 'NADH', definition: 'electron carrier' }
      ],
      ''
    );
  });
});
