// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { actionPrompt, CHAT_KEY, matchActions, splitAtCards } from '../../src/client/ai/chat';
import { newConnection, type AiSettings } from '../../src/client/ai/connections';
import { forgetAllKeys, setApiKey } from '../../src/client/ai/keyStore';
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
    onCreate: () => {},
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
    expect(matchActions('').map((a) => a.id)).toEqual(['flashcards', 'explain', 'tricks', 'quiz', 'teach', 'why', 'plan', 'notes']);
    expect(matchActions('te').map((a) => a.id)).toEqual(['teach']);
    expect(matchActions('why').map((a) => a.id)).toEqual(['why']);
    expect(matchActions('qu').map((a) => a.id)).toEqual(['quiz']);
    expect(matchActions('tr').map((a) => a.id)).toEqual(['tricks']);
    expect(matchActions('NOTES').map((a) => a.id)).toEqual(['notes']);
    expect(matchActions('zzz')).toEqual([]);
  });

  it('writes an editable request, ending where the topic goes when no notes are attached', () => {
    expect(actionPrompt('flashcards', true)).toBe('Make 10 flashcards from my notes.');
    expect(actionPrompt('flashcards', false)).toBe('Make 10 flashcards about ');
    expect(actionPrompt('quiz', false).endsWith('about ')).toBe(true);
    expect(actionPrompt('teach', true).endsWith('My explanation: ')).toBe(true);
    expect(actionPrompt('why', false).endsWith('about ')).toBe(true);
    expect(actionPrompt('plan', true)).toMatch(/recall, review\)\. My exam is in $/);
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
    const items = within(menu).getAllByRole('menuitem');
    expect(items.map((i) => i.querySelector('.as-menu-label')?.textContent)).toEqual(['Make flashcards', 'Explain simply', 'Memory tricks', 'Quiz me', 'Teach it back', 'Ask me why', 'Study plan', 'Attach notes']);
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[3]);
    fireEvent.keyDown(menu, { key: 'ArrowUp' });
    fireEvent.keyDown(menu, { key: 'End' });
    expect(document.activeElement).toBe(items[7]);
    fireEvent.click(items[3]!);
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

  it('attaches notes from the + menu', () => {
    render(<Assistant {...props()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Study actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Attach notes/ }));
    const sets = screen.getByRole('menu', { name: 'Attach notes' });
    fireEvent.click(within(sets).getByRole('menuitem', { name: 'Cell biology' }));
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.getByRole('list', { name: 'Sent with your message' }).textContent).toContain('Notes: Cell biology');
  });

  it('opens / from the box, filters, picks with Enter, and Escape only closes the list', () => {
    const onClose = vi.fn();
    render(<Assistant {...props(onClose)} contextSetId="set1" />);
    fireEvent.change(box(), { target: { value: '/' } });
    const list = screen.getByRole('listbox', { name: 'Study actions' });
    expect(within(list).getAllByRole('option')).toHaveLength(8);
    expect(box().getAttribute('aria-controls')).toBe(list.id);
    expect(box().getAttribute('aria-activedescendant')).toBe(within(list).getAllByRole('option')[0]!.id);

    fireEvent.keyDown(box(), { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.change(box(), { target: { value: '/m' } });
    const options = within(screen.getByRole('listbox')).getAllByRole('option');
    expect(options.map((o) => o.querySelector('.as-menu-label')?.textContent)).toEqual(['Make flashcards', 'Memory tricks', 'Quiz me', 'Ask me why']);
    fireEvent.keyDown(box(), { key: 'ArrowDown' });
    expect(box().getAttribute('aria-activedescendant')).toBe(options[1]!.id);
    fireEvent.keyDown(box(), { key: 'Enter' });
    expect(box().value).toBe(actionPrompt('tricks', true));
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

  it('keeps the empty state to one line with no suggestion buttons', async () => {
    await act(async () => {
      render(<Assistant {...props()} />);
    });
    const hints = document.querySelectorAll('.as-empty p');
    expect(hints).toHaveLength(1);
    expect(hints[0]!.textContent).toBe('Ask about what you study, type / for study actions, or create a set.');
    expect(document.querySelector('.as-suggest')).toBeNull();
  });
});
