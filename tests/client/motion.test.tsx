// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { Suspense } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import CountUp from '../../src/client/components/CountUp';
import Markdown from '../../src/client/components/Markdown';
import { lazyScreen, warm } from '../../src/client/lazyScreen';
import { burst, flyOff, growFrom, shrinkInto, turnOver, useMark, usePageMotion } from '../../src/client/motion';
import { parseSettings } from '../../src/client/settings';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  document.body.replaceChildren();
  delete (Element.prototype as Partial<Element>).animate;
});

const canAnimate = (reduced: boolean) => {
  const animate = vi.fn(() => ({ cancel: vi.fn() }));
  Element.prototype.animate = animate as unknown as Element['animate'];
  vi.stubGlobal('matchMedia', () => ({ matches: reduced }));
  return animate;
};

describe('motion', () => {
  it.each([
    ['without the animation API', () => undefined],
    ['under reduced motion', () => canAnimate(true)]
  ])('changes the page at once %s', (_, prepare) => {
    prepare();
    const go = vi.fn();
    const card = document.body.appendChild(document.createElement('div'));
    growFrom(card, go);
    shrinkInto('match', go);
    turnOver(card, go);
    expect(go).toHaveBeenCalledTimes(3);
    burst(card, 10);
    flyOff(card, 'left');
    expect(document.body.children).toHaveLength(1);
  });

  it('opens and leaves immediately even when native view transitions are available', async () => {
    canAnimate(false);
    vi.useFakeTimers();
    const nativeTransition = vi.fn();
    Object.defineProperty(document, 'startViewTransition', { configurable: true, value: nativeTransition });
    try {
      const source = document.body.appendChild(document.createElement('button'));
      vi.spyOn(source, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 10, 100, 100));
      const open = vi.fn();
      growFrom(source, open);
      expect(open).toHaveBeenCalledOnce();
      expect(nativeTransition).not.toHaveBeenCalled();
      expect(document.querySelector('.mode-trace')?.getAttribute('aria-hidden')).toBe('true');

      const tile = document.body.appendChild(document.createElement('div'));
      tile.className = 'mode-card';
      tile.dataset.mode = 'flashcards';
      const art = tile.appendChild(document.createElement('div'));
      art.className = 'mode-art';
      vi.spyOn(art, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 10, 100, 100));
      const leave = vi.fn();
      shrinkInto('flashcards', leave);
      expect(leave).toHaveBeenCalledOnce();
      await Promise.resolve();
      expect(document.querySelectorAll('.mode-trace')).toHaveLength(1);
      vi.advanceTimersByTime(450);
      expect(document.querySelector('.mode-trace')).toBeNull();
      expect(nativeTransition).not.toHaveBeenCalled();
    } finally {
      Reflect.deleteProperty(document, 'startViewTransition');
    }
  });

  it('turns a card over once, however early the turn is ended', () => {
    canAnimate(false);
    vi.useFakeTimers();
    const swap = vi.fn();
    turnOver(document.createElement('div'), swap)(true);
    vi.advanceTimersByTime(1000);
    expect(swap).toHaveBeenCalledTimes(1);
    const other = vi.fn();
    turnOver(document.createElement('div'), other)();
    vi.advanceTimersByTime(1000);
    expect(other).not.toHaveBeenCalled();
  });

  it('deals tiles on a page change, not on the first page, and stops', () => {
    canAnimate(false);
    vi.useFakeTimers();
    const Page = ({ at }: { at: string }) => (usePageMotion(at), null);
    const { rerender } = render(<Page at="home" />);
    expect(document.documentElement.dataset.deal).toBeUndefined();
    rerender(<Page at="study" />);
    expect(document.documentElement.dataset.deal).toBe('');
    act(() => void vi.advanceTimersByTime(2000));
    expect(document.documentElement.dataset.deal).toBeUndefined();
  });

  it('does not deal a first page that was still loading', () => {
    canAnimate(false);
    const Page = ({ at }: { at: string | null }) => (usePageMotion(at), null);
    const { rerender } = render(<Page at={null} />);
    rerender(<Page at="set/a/flashcards" />);
    expect(document.documentElement.dataset.deal).toBeUndefined();
    rerender(<Page at={null} />);
    rerender(<Page at="set/b/overview" />);
    expect(document.documentElement.dataset.deal).toBe('');
  });

  it('leaves a counted number at its value', () => {
    canAnimate(false);
    const { container, unmount } = render(<CountUp value={42} />);
    const number = container.firstElementChild!;
    unmount();
    expect(number.textContent).toBe('42');
  });
});

describe('lists of terms to read', () => {
  const html = (text: string) => render(<Markdown text={text} terms />).container;
  it('stands each term over its meaning, without the colon', () => {
    const list = html('- **Nucleus**: holds the DNA\n- **Ribosome:** builds proteins').querySelector('.md-terms')!;
    expect([...list.querySelectorAll('li')].map((li) => li.textContent?.trim())).toEqual(['Nucleusholds the DNA', 'Ribosome builds proteins']);
  });
  it('leaves any other list alone', () => {
    const page = html('- **Nucleus**: holds the DNA\n- a plain point');
    expect(page.querySelector('.md-terms')).toBeNull();
    expect(page.textContent).toContain('Nucleus: holds the DNA');
  });
});

describe('calm mode', () => {
  it('is off unless it was turned on', () => {
    expect(parseSettings(null).calm).toBeUndefined();
    expect(parseSettings('{"calm":"yes"}').calm).toBeUndefined();
    expect(parseSettings('{"calm":true}').calm).toBe(true);
  });

  it('opens pages in place and still turns cards over, until it is turned off', () => {
    const animate = canAnimate(false);
    const Page = ({ calm, page }: { calm: boolean; page: string }) => {
      useMark('calm', calm);
      usePageMotion(page);
      return null;
    };
    const card = document.body.appendChild(document.createElement('div'));
    vi.spyOn(card, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 10, 100, 100));
    const { rerender } = render(<Page calm page="home" />);
    rerender(<Page calm page="study" />);
    growFrom(card, () => undefined);
    expect(document.documentElement.dataset.deal).toBeUndefined();
    expect(document.querySelector('.mode-trace')).toBeNull();
    expect(animate).not.toHaveBeenCalled();
    turnOver(card, () => undefined);
    expect(animate).toHaveBeenCalled();

    rerender(<Page calm={false} page="study" />);
    rerender(<Page calm={false} page="notes" />);
    expect(document.documentElement.dataset.deal).toBe('');
  });

  it('draws a screen fetched ahead at once, without its loading bars', async () => {
    const load = async () => ({ default: () => <p>Ready page</p> });
    warm(load);
    await act(async () => undefined);
    const Screen = lazyScreen(load);
    const { container } = render(
      <Suspense fallback="Loading">
        <Screen />
      </Suspense>
    );
    expect(container.textContent).toBe('Ready page');
  });
});
