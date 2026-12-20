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
const pressed = (name: string) => screen.getByRole('button', { name }).getAttribute('aria-pressed');
const start = () => fireEvent.click(screen.getByRole('button', { name: 'Start game' }));

beforeEach(() => clientStorage.clear());
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Match, with the tiles face up or face down', () => {
  it('starts face up, and one switch turns it into the memory version', () => {
    render(<MatchGame {...props} cards={cards(3)} />);
    expect(pressed('Face up')).toBe('true');
    start();
    expect(screen.getByText('Meaning 1')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Face down' }));
    expect(pressed('Face down')).toBe('true');
    expect(screen.queryByText('Meaning 1')).toBeNull();
  });

  it('remembers the choice on this device', () => {
    const first = render(<MatchGame {...props} cards={cards(3)} />);
    fireEvent.click(screen.getByRole('button', { name: 'Face down' }));
    first.unmount();
    render(<MatchGame {...props} cards={cards(3)} />);
    expect(pressed('Face down')).toBe('true');
  });

  it('the old Memory address deals face down', () => {
    chooseFaceDown();
    render(<MatchGame {...props} cards={cards(3)} />);
    expect(pressed('Face down')).toBe('true');
  });

  it('two pairs are too few to hide, so the board stays face up with nothing to choose', () => {
    chooseFaceDown();
    render(<MatchGame {...props} cards={cards(2)} />);
    expect(screen.queryByRole('button', { name: 'Face down' })).toBeNull();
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
    fireEvent.click(screen.getByRole('button', { name: 'Face down' }));
    expect(document.body.textContent).toContain('20.0s');
  });
});
