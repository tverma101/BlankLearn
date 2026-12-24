// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StudyCard } from '../../src/core/facts';
import { clientStorage } from '../../src/client/clientStorage';
import MatchGame from '../../src/client/components/MatchGame';
import { chooseFaceDown } from '../../src/client/gameShared';

const cards = (count: number): StudyCard[] =>
  Array.from({ length: count }, (_, i) => ({ id: `card_${i}`, kind: 'definition', term: `Term ${i}`, definition: `Meaning ${i}`, context: '', line: i + 1 }));
const props = { best: null, bestFaceDown: null, onFinish: vi.fn(), random: () => 0.5 };
const settings = () => fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
const tiles = (name: string) => screen.getByRole<HTMLInputElement>('radio', { name });
const start = () => fireEvent.click(screen.getByRole('button', { name: 'Ready' }));

beforeEach(() => clientStorage.clear());
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Match, with the tiles face up or face down', () => {
  it('starts face up, and one switch turns it into the memory version', () => {
    render(<MatchGame {...props} cards={cards(3)} />);
    settings();
    expect(tiles('Face up').checked).toBe(true);
    start();
    expect(screen.getByText('Meaning 1')).toBeTruthy();

    settings();
    fireEvent.click(tiles('Face down'));
    expect(tiles('Face down').checked).toBe(true);
    expect(screen.queryByText('Meaning 1')).toBeNull();
  });

  it('remembers the choice on this device', () => {
    const first = render(<MatchGame {...props} cards={cards(3)} />);
    settings();
    fireEvent.click(tiles('Face down'));
    first.unmount();
    render(<MatchGame {...props} cards={cards(3)} />);
    settings();
    expect(tiles('Face down').checked).toBe(true);
  });

  it('the old Memory address deals face down', () => {
    chooseFaceDown();
    render(<MatchGame {...props} cards={cards(3)} />);
    settings();
    expect(tiles('Face down').checked).toBe(true);
  });

  it('two pairs are too few to hide, so the board stays face up with nothing to choose', () => {
    chooseFaceDown();
    render(<MatchGame {...props} cards={cards(2)} />);
    settings();
    expect(screen.queryByRole('radio', { name: 'Face down' })).toBeNull();
    start();
    expect(screen.getByText('Meaning 1')).toBeTruthy();
  });

  it('deals at least two pairs when the available cards overlap', () => {
    const [a, b, duplicate] = cards(3);
    duplicate.term = a.term;
    duplicate.definition = b.definition;
    render(<MatchGame {...props} cards={[a, b, duplicate]} random={() => 0.4} />);
    start();
    expect(document.querySelectorAll('.match-grid .match-tile')).toHaveLength(4);
  });

  it('each way of playing keeps its own best time', () => {
    clientStorage.setItem('blanklearn:game-settings:v1', JSON.stringify({ timer: true }));
    render(<MatchGame {...props} cards={cards(3)} best={50} bestFaceDown={200} />);
    expect(document.body.textContent).toContain('5.0s');
    expect(document.body.textContent).not.toContain('20.0s');
    settings();
    fireEvent.click(tiles('Face down'));
    expect(document.body.textContent).toContain('20.0s');
  });
});
