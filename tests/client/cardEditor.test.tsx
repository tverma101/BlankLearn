// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cardsFromReply, cardsSoFar } from '../../src/client/ai/chat';
import { cleanCardField, parseImport, type CardPair } from '../../src/client/cardIO';
import CardEditor from '../../src/client/components/CardEditor';

const SET = { id: 'cells', title: 'Cell biology', sourceMarkdown: '# Cells\n\n- **Mitochondria**: makes ATP.\n' };

function fakeResponse(body: unknown): Response {
  return { ok: true, status: 200, text: async () => JSON.stringify(body) } as Response;
}

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: unknown) =>
      String(url) === '/api/cards' ? fakeResponse({ cards: [{ id: 'c1', kind: 'term', term: '**Mitochondria**', definition: 'makes ATP' }] }) : fakeResponse({})
    )
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const editor = (cards: CardPair[], extra: Partial<Parameters<typeof CardEditor>[0]> = {}) => (
  <CardEditor cards={cards} sets={[SET]} defaultSetId={null} defaultTitle="AI cards" onCreate={() => {}} onAdd={() => {}} {...extra} />
);
const terms = () => screen.getAllByLabelText(/^Term \d+$/).map((i) => (i as HTMLInputElement).value);

describe('reviewing AI cards', () => {
  it('reads only finished lines while a reply streams', () => {
    const partial = 'Here you go:\n```cards\nOsmosis | water crossing a membrane\nRibosome | builds prot';
    expect(cardsSoFar(partial)).toEqual([{ term: 'Osmosis', definition: 'water crossing a membrane' }]);
    expect(cardsSoFar('Osmosis | water')).toEqual([]); // no line has ended yet
    expect(cardsFromReply(partial).map((c) => c.term)).toEqual(['Osmosis', 'Ribosome']); // the full parse, once it ends
  });

  it('adds rows as they stream in without undoing edits, and waits to save until the reply ends', () => {
    const first = [{ term: 'Osmosis', definition: 'water crossing a membrane' }];
    const { rerender } = render(editor(first, { streaming: true }));
    fireEvent.change(screen.getByLabelText('Definition 1'), { target: { value: 'water moving toward more solute' } });
    expect((screen.getByRole('button', { name: 'Writing…' }) as HTMLButtonElement).disabled).toBe(true);
    rerender(editor([...first, { term: 'Ribosome', definition: 'builds proteins' }], { streaming: true }));
    rerender(editor([...first, { term: 'Ribosome', definition: 'builds proteins' }, { term: 'Nucleus', definition: 'holds DNA' }], { streaming: false }));
    expect(terms()).toEqual(['Osmosis', 'Ribosome', 'Nucleus']);
    expect((screen.getByLabelText('Definition 1') as HTMLTextAreaElement).value).toBe('water moving toward more solute');
    expect(screen.getByText(/3 cards · 3 selected/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save 3 cards & study' })).toBeTruthy();
  });

  it('saves only checked, valid rows to a new set, cleaned like card import', () => {
    const onCreate = vi.fn();
    render(
      editor(
        [
          { term: 'Osmosis', definition: 'water' },
          { term: 'Ribosome', definition: 'proteins' },
          { term: 'Nucleus', definition: 'DNA' }
        ],
        { onCreate }
      )
    );
    fireEvent.click(screen.getByLabelText('Keep card 2'));
    fireEvent.change(screen.getByLabelText('Term 3'), { target: { value: '' } });
    expect(screen.getByText('needs a term')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Definition 1'), { target: { value: 'water moving\n  across a membrane' } });
    fireEvent.change(screen.getByLabelText('New set title'), { target: { value: 'Cells, by AI' } });
    expect(screen.getByText(/3 cards · 1 selected/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save 1 card & study' }));
    expect(onCreate).toHaveBeenCalledWith([{ term: 'Osmosis', definition: 'water moving across a membrane' }], 'Cells, by AI');
  });

  it('flags terms the chosen set already has, the way the app compares answers, and adds the rest to it', async () => {
    const onAdd = vi.fn();
    render(
      editor(
        [
          { term: 'mitochondria', definition: 'powerhouse' },
          { term: 'Ribosome', definition: 'proteins' }
        ],
        { onAdd }
      )
    );
    fireEvent.change(screen.getByLabelText('Save to'), { target: { value: 'cells' } });
    await waitFor(() => expect(screen.getByText('already in set')).toBeTruthy()); // "**Mitochondria**" in the set
    expect((screen.getByLabelText('Keep card 1') as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Save 1 card & study' }));
    expect(onAdd).toHaveBeenCalledWith('cells', [{ term: 'Ribosome', definition: 'proteins' }]);
  });

  it('reports the chosen cards without its own save row when hideSave is set', () => {
    const onChosenChange = vi.fn();
    render(
      editor(
        [
          { term: 'Osmosis', definition: 'water' },
          { term: 'Ribosome', definition: 'proteins' }
        ],
        { hideSave: true, onChosenChange }
      )
    );
    expect(screen.queryByLabelText('Save to')).toBeNull();
    expect(screen.queryByRole('button', { name: /Save \d+ cards/ })).toBeNull();
    expect(onChosenChange).toHaveBeenLastCalledWith([
      { term: 'Osmosis', definition: 'water' },
      { term: 'Ribosome', definition: 'proteins' }
    ]);
    fireEvent.click(screen.getByLabelText('Keep card 1'));
    expect(onChosenChange).toHaveBeenLastCalledWith([{ term: 'Ribosome', definition: 'proteins' }]);
    fireEvent.change(screen.getByLabelText('Definition 2'), { target: { value: 'builds\n proteins' } });
    expect(onChosenChange).toHaveBeenLastCalledWith([{ term: 'Ribosome', definition: 'builds proteins' }]);
  });

  it('clips overlong fields to the same limit as card import, and says so', () => {
    const onCreate = vi.fn();
    const long = 'x'.repeat(1_200);
    render(editor([{ term: 'Long', definition: long }], { onCreate }));
    expect(screen.getByText('clipped to 1,000 characters')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save 1 card & study' }));
    expect(onCreate.mock.calls[0]![0][0].definition).toHaveLength(1_000);
    expect(cleanCardField(long)).toBe(parseImport(`Long\t${long}`, { term: 'tab', card: 'newline' }).cards[0]!.definition);
  });
});
