// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { extractCards } from '../../src/core/facts';
import { clientStorage } from '../../src/client/clientStorage';
import Sort from '../../src/client/components/Sort';
import { gameModesReady, modeShortfall } from '../../src/client/games';
import { OLD_SAMPLE_MARKDOWN, SAMPLE_MARKDOWN } from '../../src/client/sample';
import { buildSortRound, mayHaveGroups, sortGroups, sortRoundLength, topicShortfall, type SortCard } from '../../src/client/sort';

const MEANING: Record<string, string> = {
  Meander: 'a bend in a river',
  Delta: 'land built where a river meets the sea',
  Channel: 'the bed that water runs in',
  Landforms: 'the shapes of the ground',
  Erosion: 'the wearing away of rock',
  Deposition: 'the dropping of sediment',
  Transport: 'the carrying of sand downstream',
  Basin: 'all the ground one river drains',
  Source: 'the place where a stream begins'
};
const list = (...terms: string[]) => terms.map((term) => `- **${term}** is ${MEANING[term]}.`).join('\n');
const groupsOf = (notes: string) => sortGroups(extractCards(notes), notes).map((group) => [group.title, group.cards.map((card) => card.term)]);

function seeded(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a * 1103515245 + 12345) % 2147483648;
    return a / 2147483648;
  };
}

describe('the groups in a set of notes', () => {
  it('are its headings, with the terms under each', () => {
    expect(groupsOf(`# Rivers\n\n## Landforms\n\n${list('Meander', 'Delta')}\n\n## Processes\n\n${list('Erosion', 'Deposition', 'Transport')}\n`)).toEqual([
      ['Landforms', ['Meander', 'Delta']],
      ['Processes', ['Erosion', 'Deposition', 'Transport']]
    ]);
  });

  it('leave out headings that only name a part of the page', () => {
    for (const title of ['Key terms', 'Vocabulary', 'Summary', 'Important definitions', 'Terms and definitions', 'Terms to know', '1. Overview', 'Chapter 3', 'Week 2', 'Part IV', '2.1', 'Other']) {
      expect(groupsOf(`## Landforms\n\n${list('Meander', 'Delta')}\n\n## ${title}\n\n${list('Erosion', 'Deposition')}\n`), title).toEqual([]);
    }
    for (const title of ['Chapter 3: Processes', 'Civil', 'Information and entropy', 'Other metabolism', 'Key dates', 'Ideas of the Enlightenment']) {
      expect(groupsOf(`## Landforms\n\n${list('Meander', 'Delta')}\n\n## ${title}\n\n${list('Erosion', 'Deposition')}\n`), title).toHaveLength(2);
    }
  });

  it('use the level that places the most terms, and a heading ends at the next one above it', () => {
    const deep = `# Unit 1\n\n## Key terms\n\n### Landforms\n\n${list('Meander', 'Delta')}\n\n### Processes\n\n${list('Erosion', 'Deposition')}\n\n## Summary\n\n${list('Basin', 'Source')}\n`;
    expect(groupsOf(deep)).toEqual([
      ['Landforms', ['Meander', 'Delta']],
      ['Processes', ['Erosion', 'Deposition']]
    ]);
  });

  it('drop a term that stands under two of them, and one that is the heading itself', () => {
    const notes = '## Landforms\n\n\n\n\n\n## Processes\n\n\n\n';
    const at = (line: number, term: string): SortCard => ({ term, definition: `${term} at ${line}`, line });
    const cards = [at(2, 'Meander'), at(3, 'Delta'), at(4, 'Channel'), at(5, 'landforms'), at(8, 'Erosion'), at(9, 'Deposition'), at(10, 'channel')];
    expect(sortGroups(cards, notes).map((group) => group.cards.map((card) => card.term))).toEqual([['Meander', 'Delta'], ['Erosion', 'Deposition']]);
  });

  it('need notes: loose cards and cards the learner added have none', () => {
    const cards = extractCards(SAMPLE_MARKDOWN);
    expect(sortGroups(cards, null)).toEqual([]);
    expect(sortGroups(cards.map((card) => ({ ...card, line: 0 })), SAMPLE_MARKDOWN)).toEqual([]);
    expect(modeShortfall('sort', cards)).toMatch(/^Sort needs notes with 2 topic headings/);
    expect(gameModesReady(cards)).not.toContain('sort');
    expect(gameModesReady(cards, SAMPLE_MARKDOWN)).toContain('sort');
  });

  it('are the topics on the cards when the notes have no headings', () => {
    const card = (term: string, topic?: string): SortCard => ({ term, definition: MEANING[term]!, line: 0, topic });
    const cards = [card('Meander', 'Landforms'), card('Delta', 'landforms'), card('Erosion', 'Processes'), card('Transport', 'Processes'), card('Basin'), card('Source', 'Alone')];
    const titles = (notes: string | null) => sortGroups(cards, notes).map((group) => [group.title, group.cards.map((c) => c.term)]);
    expect(titles(null)).toEqual([['Landforms', ['Meander', 'Delta']], ['Processes', ['Erosion', 'Transport']]]);
    expect(titles('# Imported cards\n')).toHaveLength(2);
    expect(gameModesReady(cards)).toContain('sort');
    expect(topicShortfall(cards)).toBeNull();
    expect(topicShortfall(cards.slice(0, 3))).toBe('Sort needs 4 cards with different terms; this set has 3');
  });

  it('are quick to rule out from the notes alone', () => {
    expect(mayHaveGroups(SAMPLE_MARKDOWN)).toBe(true);
    expect(mayHaveGroups('# Rivers\n\n## Key terms\n\n## Landforms\n')).toBe(false);
  });

  it('come with the sample, whose cards keep their ids from before it had them', () => {
    expect(groupsOf(SAMPLE_MARKDOWN)).toHaveLength(4);
    const ids = (notes: string) => extractCards(notes).map((card) => card.id).sort();
    expect(OLD_SAMPLE_MARKDOWN).toContain('## Key terms\n\n- **ATP**');
    expect(OLD_SAMPLE_MARKDOWN).toContain('- **Mitochondria** are the organelles where the later stages of respiration happen.\n\n## The overall equation');
    expect(ids(OLD_SAMPLE_MARKDOWN)).toEqual(ids(SAMPLE_MARKDOWN));
  });
});

describe('dealing a round', () => {
  const group = (title: string, n: number) => ({ title, cards: Array.from({ length: n }, (_, i): SortCard => ({ id: `${title}${i}`, term: `${title} ${i}`, definition: 'd' })) });

  it('puts each term on one board, under its own group, two to four groups at a time', () => {
    for (const [sizes, size] of [[[2, 2], 5], [[9, 2, 1, 3, 4, 6], 16], [[20, 2], 25], [[3, 3, 3, 3, 3, 3, 3], 25], [[4, 3, 2, 3], 16]] as const) {
      const groups = sizes.map((n, i) => group('ABCDEFG'[i]!, n));
      for (let seed = 1; seed < 20; seed += 1) {
        const boards = buildSortRound(groups, size, seeded(seed));
        const ids = boards.flatMap((board) => board.tiles.map((tile) => tile.card.id));
        expect(new Set(ids).size).toBe(ids.length);
        expect(ids.length).toBeLessThanOrEqual(size);
        expect(ids.length).toBe(sortRoundLength(groups, size));
        for (const board of boards) {
          expect(board.titles.length).toBeGreaterThanOrEqual(2);
          expect(board.titles.length).toBeLessThanOrEqual(4);
          expect(board.tiles.length).toBeLessThanOrEqual(10);
          expect(new Set(board.tiles.map((tile) => tile.group)).size).toBe(Math.min(board.titles.length, board.tiles.length));
          for (const tile of board.tiles) expect(tile.card.id!.startsWith(board.titles[tile.group]!)).toBe(true);
        }
      }
    }
  });
});

describe('playing Sort', () => {
  const cards = extractCards(SAMPLE_MARKDOWN);
  const home = new Map(sortGroups(cards, SAMPLE_MARKDOWN).flatMap((group) => group.cards.map((card) => [card.term, group.title] as const)));
  beforeEach(() => clientStorage.removeItem('blanklearn:game-settings:v1'));
  afterEach(cleanup);

  const begin = (over: Partial<Parameters<typeof Sort>[0]> = {}) => {
    const calls = { onAnswered: vi.fn(), onFinish: vi.fn(), onRoundDone: vi.fn(), onExit: vi.fn() };
    render(<Sort cards={cards} notes={SAMPLE_MARKDOWN} best={null} random={seeded(7)} {...calls} {...over} />);
    fireEvent.click(screen.getByRole('button', { name: 'Ready' }));
    return calls;
  };
  const tray = () => screen.getByRole('group', { name: 'Terms to sort' });
  const next = () => within(tray()).getByRole('button', { pressed: true });
  const drops = () => [...document.querySelectorAll<HTMLButtonElement>('.sort-drop')];
  const titleOf = (drop: HTMLElement) => drop.closest('.sort-group')!.querySelector('h3 > span')!.textContent!;
  const placeRight = () => fireEvent.click(drops().find((drop) => titleOf(drop) === home.get(next().textContent!))!);
  const placeWrong = () => fireEvent.click(drops().find((drop) => !drop.disabled && titleOf(drop) !== home.get(next().textContent!))!);

  it('is played through by putting every term under its heading', () => {
    const calls = begin();
    let placed = 0;
    while (!screen.queryByText('New best score.')) {
      const on = screen.queryByRole('button', { name: /^(Next|Finish)$/ });
      if (on) fireEvent.click(on);
      else {
        placeRight();
        placed += 1;
      }
    }
    expect(placed).toBe(12);
    expect(calls.onFinish).toHaveBeenCalledExactlyOnceWith(1200);
    expect(calls.onRoundDone).toHaveBeenCalledExactlyOnceWith({ correct: 12, total: 12, missed: [] });
    expect(calls.onAnswered).not.toHaveBeenCalled();
  });

  it('says what a term means after a wrong try, and shows its group after the second', () => {
    const calls = begin();
    const term = next().textContent!;
    const card = cards.find((c) => c.term === term)!;
    placeWrong();
    expect(screen.getByRole('status').textContent).toMatch(/^Not .+\. Try again\./);
    expect(screen.getByRole('status').textContent).toContain(card.definition);
    expect(next().textContent).toBe(term);
    expect(calls.onAnswered).toHaveBeenCalledExactlyOnceWith(card.id, 'missed');
    // The group it was turned away from takes no second press.
    expect(drops().filter((drop) => drop.disabled)).toHaveLength(1);
    placeWrong();
    expect(screen.getByRole('status').textContent).toContain(`That one goes under ${home.get(term)}.`);
    expect(within(tray()).queryByRole('button', { name: term })).toBeNull();
    expect(document.querySelector('.sort-group li.is-shown')?.textContent).toBe(term);
    expect(calls.onAnswered).toHaveBeenCalledOnce();
  });

  it('goes back to the term when the group just clicked turns off, so the keys keep working', () => {
    begin();
    const term = next();
    const wrong = drops().find((drop) => titleOf(drop) !== home.get(term.textContent!))!;
    wrong.focus();
    fireEvent.click(wrong);
    expect(wrong.disabled).toBe(true);
    expect(document.activeElement).toBe(term);
  });

  it('gives half the points for the second try, and still counts it as missed', () => {
    begin();
    placeWrong();
    placeRight();
    expect(screen.getByLabelText('Score 50')).toBeTruthy();
    expect(document.querySelectorAll('.play-pips .is-missed')).toHaveLength(1);
  });

  it('is played with the keyboard: arrows pick a term, a number places it', () => {
    begin();
    const first = document.activeElement!;
    expect(first).toBe(next());
    fireEvent.keyDown(first, { key: 'ArrowRight' });
    expect(document.activeElement).not.toBe(first);
    expect(document.activeElement).toBe(next());
    const term = next().textContent!;
    const number = drops().findIndex((drop) => titleOf(drop) === home.get(term)) + 1;
    fireEvent.keyDown(next(), { key: String(number) });
    expect(within(tray()).queryByRole('button', { name: term })).toBeNull();
    expect(document.activeElement).toBe(next());
  });

  it('keeps a dragged term from counting as a page flick, and leaves the tray around it to scroll', () => {
    begin();
    // fireEvent is false when the page called preventDefault.
    expect(fireEvent.touchMove(next())).toBe(false);
    expect(fireEvent.touchMove(tray())).toBe(true);
  });

  it('says what the notes need when they have no groups', () => {
    render(<Sort cards={cards} notes={OLD_SAMPLE_MARKDOWN} best={null} />);
    expect(screen.getByText(/needs notes with 2 topic headings/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Ready' })).toBeNull();
  });
});
