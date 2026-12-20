// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clientStorage } from '../../src/client/clientStorage';
import { rulesSeen } from '../../src/client/components/GameRules';
import Match from '../../src/client/components/Match';
import TrueFalse from '../../src/client/components/TrueFalse';
import { gameHidden } from '../../src/client/components/useVisibleInterval';

const cards = ['Nucleus', 'Ribosome', 'Golgi'].map((term, n) => ({
  id: `card_${n}`,
  kind: 'definition' as const,
  term,
  definition: `definition ${n}`,
  context: '',
  line: n
}));

beforeEach(() => localStorage.clear());
afterEach(cleanup);

describe('game rules', () => {
  it('shows the rules the first time only; after that the game starts straight away', () => {
    const onExit = vi.fn();
    // A best time is only worth showing to someone playing against the clock.
    clientStorage.setItem('blanklearn:game-settings:v1', JSON.stringify({ timer: true }));
    const first = render(<Match cards={cards} best={40} onFinish={vi.fn()} onExit={onExit} />);
    const dialog = screen.getByRole('dialog', { name: 'Match' });
    expect(dialog.textContent).toContain('Best: 4.0s.');
    expect(rulesSeen('match')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Start game' }));
    expect(rulesSeen('match')).toBe(true);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Nucleus' })).toBeTruthy();
    first.unmount();

    render(<Match cards={cards} best={40} onFinish={vi.fn()} onExit={onExit} />);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Nucleus' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Exit' }));
    expect(onExit).toHaveBeenCalledTimes(1);
  });

  it('Back and Escape on the first-time rules leave the game without marking them read', () => {
    const onExit = vi.fn();
    render(<Match cards={cards} best={null} onFinish={vi.fn()} onExit={onExit} />);
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    fireEvent.keyDown(screen.getByRole('dialog', { name: 'Match' }), { key: 'Escape' });
    expect(onExit).toHaveBeenCalledTimes(2);
    expect(rulesSeen('match')).toBe(false);
  });

  it('keeps the rules before every round when the game has no way out, so Exit never restarts it', () => {
    localStorage.setItem('blanklearn:game-rules-seen:v1', JSON.stringify(['match']));
    render(<Match cards={cards} best={null} onFinish={vi.fn()} />);
    expect(screen.getByRole('dialog', { name: 'Match' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
  });

  it('the True or false rules match the untimed default instead of promising seven seconds', () => {
    const tfCards = ['Mercury', 'Venus', 'Earth', 'Mars'].map((term, n) => ({
      id: `card_${n}`,
      kind: 'definition' as const,
      term,
      definition: `definition of ${term}`,
      context: '',
      line: n
    }));
    render(<TrueFalse cards={tfCards} best={null} revealMs={20} stampMs={20} />);
    const dialog = screen.getByRole('dialog', { name: 'True or false' });
    expect(dialog.textContent).not.toContain('seven seconds');
    expect(dialog.textContent).toContain('timer is off by default');
  });

  it('How to play mid-round pauses the clock until the rules close', () => {
    localStorage.setItem('blanklearn:game-rules-seen:v1', JSON.stringify(['match']));
    render(<Match cards={cards} best={null} onFinish={vi.fn()} onExit={vi.fn()} />);
    expect(gameHidden()).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'How to play' }));
    expect(screen.getByRole('dialog', { name: 'Match' })).toBeTruthy();
    expect(gameHidden()).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Keep playing' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(gameHidden()).toBe(false);
  });
});
