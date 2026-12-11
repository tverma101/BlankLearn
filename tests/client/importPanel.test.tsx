// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BACKUP_FORMAT, notesFromCards, parseImport } from '../../src/client/cardIO';
import ImportPanel from '../../src/client/components/ImportPanel';
import SetCards from '../../src/client/components/SetCards';
import { applyCardEdits, extractCards, MAX_CARDS } from '../../src/core/facts';

afterEach(cleanup);

const rows = (n: number) => Array.from({ length: n }, (_, i) => `Term ${i + 1}\tMeaning number ${i + 1}`).join('\n');
const box = () => screen.getByLabelText('Cards to import') as HTMLTextAreaElement;

function panel(room?: number) {
  const onImport = vi.fn();
  render(<ImportPanel actionLabel={(n) => `Add ${n} cards`} onImport={onImport} onCancel={() => {}} room={room} />);
  return onImport;
}

describe('import capacity', () => {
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

  it('checks the cards of a backup file opened into a set', async () => {
    const onImport = panel(1);
    const backup = JSON.stringify({ format: BACKUP_FORMAT, title: 'Two', sourceMarkdown: '# Two', difficulty: 45, edits: {}, cards: [{ term: 'A', definition: 'first' }, { term: 'B', definition: 'second' }] });
    const file = new File([backup], 'two.blanklearn.json', { type: 'application/json' });
    fireEvent.change(screen.getByLabelText('Cards file'), { target: { files: [file] } });
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('This backup has 2 cards but the set has room for 1. Import it as a new set from the Library instead.'));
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

  it("counts the set's own cards in the card list import", () => {
    const cards = extractCards('# Bio\n\n- **Glycolysis**: Splits glucose.\n- **Osmosis**: Water moving.\n');
    render(<SetCards cards={cards} starred={[]} onToggleStar={() => {}} onEdit={() => {}} onAdd={() => {}} onUndoDelete={null} onExport={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    fireEvent.change(box(), { target: { value: rows(199) } });
    expect(screen.getByRole('alert').textContent).toContain('This import has 199 cards but the set has room for 198.');
    expect((screen.getByRole('button', { name: 'Add 199 cards' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('leaves out rows whose term the set already has, so they do not use up room', () => {
    const cards = extractCards('# Bio\n\n- **Glycolysis**: Splits glucose.\n- **Osmosis**: Water moving.\n');
    const onAdd = vi.fn();
    render(<SetCards cards={cards} starred={[]} onToggleStar={() => {}} onEdit={() => {}} onAdd={onAdd} onUndoDelete={null} onExport={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    fireEvent.change(box(), { target: { value: 'osmosis\tWater moving.\nLactate\tMade without oxygen' } });
    // The preview already leaves the duplicate out, so it never counts against the room.
    fireEvent.click(screen.getByRole('button', { name: 'Add 1 card' }));
    expect(onAdd).toHaveBeenCalledWith([{ term: 'Lactate', definition: 'Made without oxygen' }]);
  });
});
