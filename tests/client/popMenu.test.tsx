// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MoreMenu } from '../../src/client/components/PopMenu';
import StudyMenu, { shortReason } from '../../src/client/components/StudyMenu';
import { shortfallFrom } from '../../src/client/components/StudyStrip';
import { GAME_GROUPS, GAME_MODE_IDS, STUDY_MODE_IDS } from '../../src/client/modes';

afterEach(cleanup);

const cards = [1, 2].map((n) => ({ id: `card_${n}`, kind: 'definition' as const, term: `term ${n}`, definition: `def ${n}`, context: '', line: n }));

describe('the Study menu', () => {
  it('lists every study mode and every game once, with the games in their groups', () => {
    render(<StudyMenu label="Study Rivers" onOpen={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Study Rivers' }));
    expect(screen.getAllByRole('menuitem')).toHaveLength(STUDY_MODE_IDS.length + GAME_MODE_IDS.length);
    expect(new Set(GAME_MODE_IDS).size).toBe(5);
    for (const group of GAME_GROUPS) {
      const region = screen.getByRole('group', { name: `Games: ${group.title.toLowerCase()}` });
      expect(within(region).getAllByRole('menuitem')).toHaveLength(group.modes.length);
    }
  });

  it('keeps a game the item is too small for listed, says why, and does not open it', () => {
    const onOpen = vi.fn();
    render(<StudyMenu label="Study Rivers" onOpen={onOpen} shortfallOf={shortfallFrom(() => cards)} />);
    fireEvent.click(screen.getByRole('button', { name: 'Study Rivers' }));
    const trueFalse = screen.getByRole('menuitem', { name: /^True or false: True or false needs 4/ });
    expect(trueFalse.getAttribute('aria-disabled')).toBe('true');
    expect(trueFalse.textContent).toContain('Needs 4 cards');
    fireEvent.click(trueFalse);
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Match' }));
    expect(onOpen).toHaveBeenCalledWith('match');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('never shows a reason it could not shorten as a wall of text', () => {
    expect(shortReason('Something long and unexpected.')).toBe('Not ready yet');
    expect(shortReason('Loading cards…')).toBe('Loading cards…');
  });
});

describe('the ⋯ menu', () => {
  const open = () => {
    const run = vi.fn();
    render(
      <MoreMenu
        title="Rivers"
        groups={() => [
          { id: 'a', items: [{ id: 'share', label: 'Share link', run }] },
          { id: 'b', items: [{ id: 'delete', label: 'Delete', name: 'Delete Rivers', danger: true, run }] }
        ]}
      />
    );
    const button = screen.getByRole('button', { name: 'More for Rivers' });
    fireEvent.click(button);
    return { button, run };
  };

  it('moves with the arrow keys and gives focus back on Escape', () => {
    const { button, run } = open();
    const menu = screen.getByRole('menu', { name: 'More for Rivers' });
    expect(document.activeElement?.textContent).toBe('Share link');
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Delete Rivers' }));
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(document.activeElement?.textContent).toBe('Share link');
    fireEvent.keyDown(menu, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(button);
    expect(run).not.toHaveBeenCalled();
  });

  it('closes on a press outside', () => {
    open();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('menu')).toBeNull();
  });
});
