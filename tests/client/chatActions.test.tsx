// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { actionPrompt, CHAT_KEY, matchActions, splitAtCards } from '../../src/client/ai/chat';
import { newConnection, type AiSettings } from '../../src/client/ai/connections';
import { forgetAllKeys, setApiKey } from '../../src/client/ai/keyStore';
import { createNote } from '../../src/client/notes';
import Assistant from '../../src/client/components/Assistant';

const KEY = 'sk-test-abcdef1234567890';
const SET = { id: 'set1', title: 'Cell biology', sourceMarkdown: '# Cells\n\n- **Mitochondria**: makes ATP\n' };

function props(onClose = () => {}) {
  setApiKey('openai', KEY);
  const conn = newConnection('openai', []);
  const ai: AiSettings = { connections: [conn], active: { connectionId: conn.id, model: conn.defaultModel } };
  return {
    sets: [SET],
    contextSetId: null,
    ai,
    onAiChange: () => {},
    onManage: () => {},
    onPrivacy: () => {},
    onCreateSet: () => {},
    onAddCards: () => {},
    onClose,
    request: null
  };
}

const box = () => screen.getByLabelText('Message') as HTMLTextAreaElement;

beforeEach(() => {
  localStorage.clear();
  forgetAllKeys();
  vi.unstubAllGlobals();
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => (fn(0), 0));
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 500 })));
});
afterEach(cleanup);

describe('chat study actions', () => {
  it('matches actions by any word prefix', () => {
    expect(matchActions('').map((a) => a.id)).toEqual(['pack', 'flashcards', 'makequiz', 'writenotes', 'slides', 'tricks', 'audio', 'quiz', 'explain', 'teach', 'why', 'rubric', 'plan', 'notes', 'tutor']);
    expect(matchActions('te').map((a) => a.id)).toEqual(['teach']);
    expect(matchActions('why').map((a) => a.id)).toEqual(['why']);
    expect(matchActions('qu').map((a) => a.id)).toEqual(['makequiz', 'quiz']);
    expect(matchActions('pa').map((a) => a.id)).toEqual(['pack']);
    expect(matchActions('tr').map((a) => a.id)).toEqual(['tricks']);
    expect(matchActions('NOTES').map((a) => a.id)).toEqual(['writenotes', 'notes']);
    // "/make" finds everything that makes something, whatever its short label says.
    expect(matchActions('make').map((a) => a.id)).toEqual(['pack', 'flashcards', 'makequiz', 'writenotes', 'slides', 'tricks', 'audio']);
    expect(matchActions('zzz')).toEqual([]);
  });

  it('writes an editable request, ending where the topic goes when no notes are attached', () => {
    expect(actionPrompt('flashcards', true)).toBe('Make 10 flashcards from my notes.');
    expect(actionPrompt('flashcards', false)).toBe('Make 10 flashcards about ');
    expect(actionPrompt('quiz', false).endsWith('about ')).toBe(true);
    expect(actionPrompt('teach', true).endsWith('My explanation: ')).toBe(true);
    expect(actionPrompt('why', false).endsWith('about ')).toBe(true);
    expect(actionPrompt('plan', true)).toMatch(/recall, review\)\. My exam is in $/);
    expect(actionPrompt('pack', true)).toMatch(/full study pack from my notes.*one folder/);
    expect(actionPrompt('pack', false)).toBe('Make a full study pack about ');
    expect(actionPrompt('makequiz', true)).toMatch(/saved quiz from my notes/);
    expect(actionPrompt('makequiz', false).endsWith('about ')).toBe(true);
  });

  it('drops the cards block from the reading flow', () => {
    expect(splitAtCards('Here you go:\n\n```cards\nA | a\nB | b\n```\n\nGood luck.')).toEqual({ before: 'Here you go:', after: 'Good luck.' });
    expect(splitAtCards('Still writing\n```cards\nA | a\n')).toEqual({ before: 'Still writing', after: '' });
    expect(splitAtCards('No cards here')).toEqual({ before: 'No cards here', after: '' });
  });

  it('opens + by keyboard, moves with arrows, and fills the box without sending', () => {
    render(<Assistant {...props()} />);
    const plus = screen.getByRole('button', { name: 'Study actions' });
    expect(plus.getAttribute('aria-haspopup')).toBe('menu');
    fireEvent.click(plus);
    expect(plus.getAttribute('aria-expanded')).toBe('true');
    const menu = screen.getByRole('menu', { name: 'Study actions' });
    const items = Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemcheckbox"]'));
    expect(items.map((i) => i.querySelector('.as-menu-label')?.textContent)).toEqual([
      'Study pack', 'Flashcards', 'Quiz', 'Notes', 'Presentation', 'Memory tricks', 'Audio overview',
      'Quiz me', 'Explain simply', 'Teach it back', 'Ask me why', 'Mark my answer', 'Study plan',
      'Attach files', 'Attach notes', 'Tutor mode', 'Use memory'
    ]);
    // Each choice is listed once, with a picture.
    for (const item of items) expect(item.querySelector('.as-menu-icon svg')).toBeTruthy();
    expect(within(menu).getAllByRole('group').map((g) => g.getAttribute('aria-label'))).toEqual(['Make', 'Practise', 'This chat']);
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[3]);
    fireEvent.keyDown(menu, { key: 'ArrowUp' });
    fireEvent.keyDown(menu, { key: 'End' });
    expect(document.activeElement).toBe(items[items.length - 1]); // End: last item, the memory switch
    expect(items.at(-1)!.getAttribute('aria-checked')).toBe('true');
    // Sideways goes to the next column.
    items[0]!.focus();
    fireEvent.keyDown(menu, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(items[7]);
    fireEvent.click(items[7]!);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(box().value).toBe(actionPrompt('quiz', false));
    expect(document.activeElement).toBe(box());
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });

  it('closes + on Escape without closing Ask AI, and returns focus to +', () => {
    const onClose = vi.fn();
    render(<Assistant {...props(onClose)} />);
    const plus = screen.getByRole('button', { name: 'Study actions' });
    fireEvent.click(plus);
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(plus);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('returns to the message box after changing Use memory by keyboard', () => {
    render(<Assistant {...props()} />);
    const plus = screen.getByRole('button', { name: 'Study actions' });
    fireEvent.click(plus);
    const menu = screen.getByRole('menu', { name: 'Study actions' });
    fireEvent.keyDown(menu, { key: 'End' });
    const toggle = within(menu).getByRole('menuitemcheckbox', { name: /Use memory/ });
    expect(document.activeElement).toBe(toggle);
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    // Native button activation dispatches click after keyboard activation.
    fireEvent.click(toggle);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(box());
    fireEvent.click(plus);
    expect(screen.getByRole('menuitemcheckbox', { name: /Use memory/ }).getAttribute('aria-checked')).toBe('false');
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });

  it('attaches notes from the + menu', () => {
    render(<Assistant {...props()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Study actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Attach notes/ }));
    const sets = screen.getByRole('menu', { name: 'Attach notes' });
    fireEvent.click(within(sets).getByRole('menuitem', { name: 'Cell biology' }));
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.getByRole('list', { name: 'Sent with your message' }).textContent).toContain('Set: Cell biology');
  });

  it('lists saved notes beside sets in Attach notes, and chips the one picked', () => {
    createNote({ title: 'Photosynthesis', body: 'Plants make food from light.' });
    render(<Assistant {...props()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Study actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Attach notes/ }));
    const menu = screen.getByRole('menu', { name: 'Attach notes' });
    expect(within(menu).getByRole('menuitem', { name: 'Cell biology' })).toBeTruthy();
    fireEvent.click(within(menu).getByRole('menuitem', { name: /Photosynthesis/ }));
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.getByRole('list', { name: 'Sent with your message' }).textContent).toContain('Note: Photosynthesis');
  });

  it('opens / from the box, filters, picks with Enter, and Escape only closes the list', () => {
    const onClose = vi.fn();
    render(<Assistant {...props(onClose)} contextSetId="set1" />);
    fireEvent.change(box(), { target: { value: '/' } });
    const list = screen.getByRole('listbox', { name: 'Study actions' });
    expect(within(list).getAllByRole('option')).toHaveLength(15);
    expect(box().getAttribute('aria-controls')).toBe(list.id);
    expect(box().getAttribute('aria-activedescendant')).toBe(within(list).getAllByRole('option')[0]!.id);

    fireEvent.keyDown(box(), { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.change(box(), { target: { value: '/m' } });
    const options = within(screen.getByRole('listbox')).getAllByRole('option');
    expect(options.map((o) => o.querySelector('.as-menu-label')?.textContent)).toEqual(['Study pack', 'Flashcards', 'Quiz', 'Notes', 'Presentation', 'Memory tricks', 'Audio overview', 'Quiz me', 'Ask me why', 'Mark my answer', 'Tutor mode']);
    fireEvent.keyDown(box(), { key: 'ArrowDown' });
    fireEvent.keyDown(box(), { key: 'ArrowDown' });
    expect(box().getAttribute('aria-activedescendant')).toBe(options[2]!.id);
    fireEvent.keyDown(box(), { key: 'Enter' });
    expect(box().value).toBe(actionPrompt('makequiz', true));
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });

  it('shows a cards reply as a compact preview with a save action', () => {
    const reply = 'Here are your cards.\n\n```cards\nA | first\nB | second\nC | third\nD | fourth\nE | fifth\n```';
    localStorage.setItem(CHAT_KEY, JSON.stringify([
      { role: 'user', content: 'Make flashcards', at: 1 },
      { role: 'assistant', content: reply, at: 2 }
    ]));
    render(<Assistant {...props()} />);
    const preview = screen.getByRole('group', { name: '5 cards' });
    expect(within(preview).getAllByRole('listitem')).toHaveLength(3);
    expect(preview.textContent).toContain('+2 more');
    expect(screen.queryByText(/A \| first/)).toBeNull();
    expect(screen.getByText('Here are your cards.')).toBeTruthy();
    fireEvent.click(within(preview).getByRole('button', { name: 'Save to a set' }));
    expect(screen.queryByRole('group', { name: '5 cards' })).toBeNull();
  });

  it('keeps the empty dock to a hint line plus the picture tiles', async () => {
    await act(async () => {
      render(<Assistant {...props()} />);
    });
    const hints = document.querySelectorAll('.as-empty p');
    expect(hints).toHaveLength(1);
    expect(hints[0]!.textContent).toBe('Ask about what you study, or start with:');
    // A few labelled chips, each with its symbol, then More for the rest of the + menu.
    const tiles = within(screen.getByRole('list', { name: 'Start with' })).getAllByRole('button');
    expect(tiles.map((t) => t.textContent)).toEqual(['Study pack', 'Flashcards', 'Quiz', 'Notes', 'Explain', 'More…']);
    for (const tile of tiles.slice(0, -1)) expect(tile.querySelector('svg')).toBeTruthy();
    // More adds the rest in place, and goes away.
    tiles[tiles.length - 1]!.focus();
    fireEvent.click(tiles[tiles.length - 1]!);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Presentation' }));
    expect(within(screen.getByRole('list', { name: 'Start with' })).getAllByRole('button').map((t) => t.textContent)).toEqual([
      'Study pack', 'Flashcards', 'Quiz', 'Notes', 'Presentation', 'Explain', 'Tutor me', 'Study plan'
    ]);
    // One set of choices, not two.
    expect(screen.queryByRole('group', { name: 'Make something' })).toBeNull();
    expect(document.querySelector('.as-suggest')).toBeNull();
  });
});
