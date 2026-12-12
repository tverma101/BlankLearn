// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import MessageJump from '../../src/client/components/MessageJump';

afterEach(cleanup);

function setup(texts: string[]) {
  const log = document.createElement('div');
  document.body.append(log);
  const logRef = createRef<HTMLDivElement | null>() as { current: HTMLDivElement | null };
  logRef.current = log;
  const offsetsRef = { current: new Map(texts.map((_, i) => [`k${i}`, i * 400])) };
  const onJump = vi.fn();
  const entries = texts.map((text, i) => ({ key: `k${i}`, text, reply: `Reply ${i + 1}` }));
  const view = render(<MessageJump entries={entries} logRef={logRef} offsetsRef={offsetsRef} onJump={onJump} />);
  return { log, onJump, view };
}

describe('the jump-to-message strip', () => {
  it('needs at least two messages', () => {
    setup(['hi']);
    expect(screen.queryByRole('navigation', { name: 'Jump back in this chat' })).toBeNull();
  });

  it('lists each message, shows it on hover and jumps to it on click', () => {
    const { onJump } = setup(['What makes ATP?', 'Quiz me on   cells\nplease', 'Thanks']);
    const nav = screen.getByRole('navigation', { name: 'Jump back in this chat' });
    const ticks = within(nav).getAllByRole('button');
    expect(ticks).toHaveLength(3);
    expect(ticks[1]!.getAttribute('aria-label')).toBe('Jump to 2 of 3: Quiz me on cells please');
    // Only the current one is a tab stop.
    expect(ticks.filter((t) => t.tabIndex === 0)).toHaveLength(1);
    fireEvent.mouseEnter(ticks[1]!);
    expect(nav.querySelector('.msg-jump-ask')!.textContent).toBe('Quiz me on cells please');
    expect(nav.querySelector('.msg-jump-reply')!.textContent).toBe('Reply 2');
    fireEvent.click(ticks[1]!);
    expect(onJump).toHaveBeenCalledWith('k1');
    expect(ticks[1]!.getAttribute('aria-current')).toBe('location');
    fireEvent.mouseLeave(nav.querySelector('ol')!);
    expect(nav.querySelector('.msg-jump-card')).toBeNull();
  });

  it('moves along the strip with the arrow keys, Home and End', () => {
    setup(['one', 'two', 'three', 'four']);
    const ticks = screen.getAllByRole('button');
    act(() => ticks[0]!.focus());
    fireEvent.keyDown(ticks[0]!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(ticks[1]);
    fireEvent.keyDown(ticks[1]!, { key: 'End' });
    expect(document.activeElement).toBe(ticks[3]);
    fireEvent.keyDown(ticks[3]!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(ticks[3]);
    fireEvent.keyDown(ticks[3]!, { key: 'Home' });
    expect(document.activeElement).toBe(ticks[0]);
  });

  it('marks the message being read as the log scrolls', async () => {
    const { log } = setup(['one', 'two', 'three']);
    Object.defineProperty(log, 'clientHeight', { value: 400, configurable: true });
    Object.defineProperty(log, 'scrollHeight', { value: 5000, configurable: true });
    log.scrollTop = 450;
    await act(async () => {
      log.dispatchEvent(new Event('scroll'));
      await new Promise((r) => requestAnimationFrame(r));
    });
    expect(screen.getAllByRole('button')[1]!.getAttribute('aria-current')).toBe('location');
  });

  it('keeps the clicked message marked when the chat ends before it can reach the top', async () => {
    const { log } = setup(['one', 'two', 'three']);
    Object.defineProperty(log, 'clientHeight', { value: 400, configurable: true });
    Object.defineProperty(log, 'scrollHeight', { value: 1300, configurable: true });
    const ticks = screen.getAllByRole('button');
    const scrollTo = (top: number) =>
      act(async () => {
        log.scrollTop = top;
        log.dispatchEvent(new Event('scroll'));
        await new Promise((r) => requestAnimationFrame(r));
      });
    fireEvent.click(ticks[1]!);
    await scrollTo(900);
    expect(ticks[1]!.getAttribute('aria-current')).toBe('location');
    // Scrolling away and back to the end forgets it.
    await scrollTo(0);
    expect(ticks[0]!.getAttribute('aria-current')).toBe('location');
    await scrollTo(900);
    expect(ticks[2]!.getAttribute('aria-current')).toBe('location');
  });
});
