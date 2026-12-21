// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clientStorage } from '../../src/client/clientStorage';
import Match from '../../src/client/components/Match';
import TrueFalse from '../../src/client/components/TrueFalse';
import { gameHidden } from '../../src/client/components/useVisibleInterval';
import { setTimer } from './playing';

const cards = ['Nucleus', 'Ribosome', 'Golgi', 'Vacuole'].map((term, n) => ({
  id: `card_${n}`,
  kind: 'definition' as const,
  term,
  definition: `definition ${n}`,
  context: '',
  line: n
}));
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const panel = () => screen.queryByRole('region', { name: 'Game settings' });

beforeEach(() => clientStorage.clear());
afterEach(cleanup);

describe('the frame every game is played in', () => {
  it('opens on Ready, with the best so far once there is a clock to beat', () => {
    render(<Match cards={cards} best={40} onFinish={vi.fn()} onExit={vi.fn()} />);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Ready' }));
    expect(document.body.textContent).not.toContain('your best');
    setTimer('On');
    expect(document.body.textContent).toContain('4.0s your best');
    expect(screen.queryByRole('button', { name: 'Nucleus' })).toBeNull();
    click('Ready');
    expect(screen.getByRole('button', { name: 'Nucleus' })).toBeTruthy();
  });

  it('goes back to Study from the start screen and from a round', () => {
    const onExit = vi.fn();
    render(<Match cards={cards} best={null} onFinish={vi.fn()} onExit={onExit} />);
    click('Back to Study');
    click('Ready');
    click('Back to Study');
    expect(onExit).toHaveBeenCalledTimes(2);
  });

  it('stops the clocks and the board while settings are open over a round', () => {
    render(<Match cards={cards} best={null} onFinish={vi.fn()} onExit={vi.fn()} />);
    click('Ready');
    expect(gameHidden()).toBe(false);
    click('Settings');
    expect(gameHidden()).toBe(true);
    expect(document.querySelector('.play-board')?.hasAttribute('inert')).toBe(true);
    fireEvent.keyDown(panel()!, { key: 'Escape' });
    expect(panel()).toBeNull();
    expect(gameHidden()).toBe(false);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Settings' }));
  });

  it('leaving with settings open starts the clocks again', () => {
    const { unmount } = render(<Match cards={cards} best={null} onFinish={vi.fn()} onExit={vi.fn()} />);
    click('Ready');
    click('Settings');
    unmount();
    expect(gameHidden()).toBe(false);
  });

  it('keeps the rules under How to play, and they match the untimed default', () => {
    render(<TrueFalse cards={cards} best={null} revealMs={20} stampMs={20} />);
    expect(screen.queryByRole('button', { name: 'Back to Study' })).toBeNull();
    click('Settings');
    const row = within(panel()!).getByRole('button', { name: 'How to play' });
    expect(row.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(row);
    expect(row.getAttribute('aria-expanded')).toBe('true');
    const rules = document.getElementById(row.getAttribute('aria-controls')!)!;
    expect(rules.hasAttribute('inert')).toBe(false);
    expect(rules.textContent).toContain('timer is off by default');
  });
});
