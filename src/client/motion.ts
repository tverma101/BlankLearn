import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import './styles/motion.css';

/**
 * The movement CSS cannot do alone (the rest is styles/motion.css). All of it
 * is decoration over a page that has already changed: nothing waits for it,
 * and none of it runs when the learner asks for reduced motion, in a hidden
 * tab or in a browser without the animation API.
 */

const GROW = 'cubic-bezier(0.3, 0.7, 0.1, 1)';

/** Whether the learner's system asks for reduced motion (no falling pieces). */
export function prefersReducedMotion(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

export const canMove = (): boolean =>
  typeof Element !== 'undefined' && typeof Element.prototype.animate === 'function' && document.visibilityState !== 'hidden' && !prefersReducedMotion();

/* ── Going from page to page ── */

/** Tiles are dealt for this long after a page change; whatever loads later is simply there. */
const DEAL_MS = 1400;
/** The page being shown was uncovered by a mode closing, so its tiles are already in place. */
let uncovered = false;

/** Deals the new page's tiles in (motion.css) whenever `page` changes, but not on the first load. Null is a page still loading. */
export function usePageMotion(page: string | null): void {
  const shown = useRef(page);
  useLayoutEffect(() => {
    if (page === null || shown.current === page) return;
    const first = shown.current === null;
    shown.current = page;
    if (first || uncovered || !canMove()) return;
    const root = document.documentElement;
    root.dataset.deal = '';
    const timer = setTimeout(() => delete root.dataset.deal, DEAL_MS);
    return () => {
      clearTimeout(timer);
      delete root.dataset.deal;
    };
  }, [page]);
}

const inset = (r: DOMRect) =>
  `inset(${[r.top, innerWidth - r.right, innerHeight - r.bottom, r.left].map((side) => `${Math.max(0, Math.round(side))}px`).join(' ')})`;
const onScreen = (r: DOMRect) => r.width > 0 && r.bottom > 0 && r.top < innerHeight;

/** Resolves true once the page holds `selector`, false when it takes too long to be worth holding the old one for. */
const arrives = (selector: string, ms: number) =>
  new Promise<boolean>((resolve) => {
    if (document.querySelector(selector)) return resolve(true);
    const end = (found: boolean) => {
      clearTimeout(timer);
      watch.disconnect();
      resolve(found);
    };
    const watch = new MutationObserver(() => document.querySelector(selector) && end(true));
    const timer = setTimeout(() => end(false), ms);
    watch.observe(document.body, { childList: true, subtree: true });
  });

let moving = false;
/** The old page stays as a picture while `go` changes it; `move` then moves one picture over the other, or gives null when it has nothing to move. */
function between(kind: 'in' | 'out', go: () => void, selector: string, move: () => Animation | null): void {
  if (moving || !canMove() || typeof document.startViewTransition !== 'function') {
    go();
    return;
  }
  moving = true;
  uncovered = kind === 'out';
  const root = document.documentElement;
  root.dataset.grow = kind;
  let found = false;
  let picture: Animation | null = null;
  const change = document.startViewTransition(async () => {
    go();
    found = await arrives(selector, 350);
  });
  change.ready
    .then(() => {
      picture = found ? move() : null;
      if (!picture) change.skipTransition();
    })
    .catch(() => undefined);
  change.finished
    .catch(() => undefined)
    .then(() => {
      // It stays on the root otherwise, and would blank the picture of the next change.
      picture?.cancel();
      moving = uncovered = false;
      delete root.dataset.grow;
    });
}

/** Opens a study mode out of what was pressed: its picture grows until it is the whole window. */
export function growFrom(from: Element | null, go: () => void): void {
  const start = from?.getBoundingClientRect();
  if (!from || !start || !onScreen(start)) {
    go();
    return;
  }
  // The card drawn on the Flashcards tile becomes the card on the page.
  const drawn = from.querySelector('.is-front-card')?.getBoundingClientRect();
  between('in', go, '.play', () => {
    const timing = { duration: 420, easing: GROW };
    const picture = document.documentElement.animate({ clipPath: [inset(start), 'inset(0px)'] }, { ...timing, pseudoElement: '::view-transition-new(root)' });
    const field = document.querySelector<HTMLElement>('.play');
    if (field) {
      // In the dark theme the tile is bright and the page deep.
      const { backgroundColor } = getComputedStyle(field);
      field.animate({ backgroundColor: [getComputedStyle(field).getPropertyValue('--c').trim() || backgroundColor, backgroundColor] }, timing);
    }
    const card = drawn && document.querySelector<HTMLElement>('.flash-paper');
    if (card) {
      const to = card.getBoundingClientRect();
      const x = drawn.left + drawn.width / 2 - to.left - to.width / 2;
      const y = drawn.top + drawn.height / 2 - to.top - to.height / 2;
      card.animate({ transform: [`translate(${x}px, ${y}px) scale(${drawn.width / to.width}, ${drawn.height / to.height})`, 'none'], opacity: [1, 1] }, timing);
    }
    return picture;
  });
}

/** Leaves a mode for the Study page: the window shrinks back into that mode's tile. */
export function shrinkInto(mode: string, go: () => void): void {
  between('out', go, '.mode-card', () => {
    const tile = document.querySelector(`.mode-card[data-mode='${mode}'] .mode-art`)?.getBoundingClientRect();
    if (!tile || !onScreen(tile)) return null;
    return document.documentElement.animate(
      { clipPath: ['inset(0px)', inset(tile)], opacity: [1, 1, 0], offset: [0, 0.75, 1] } as PropertyIndexedKeyframes,
      { duration: 320, easing: GROW, fill: 'forwards', pseudoElement: '::view-transition-old(root)' }
    );
  });
}

/** Where each sliding block last was, so it slides on from there when its bar is drawn again on the next page. */
const blocks = new Map<string, { box: readonly [x: number, y: number, w: number, h: number]; goneAt: number | null }>();

/** The block behind the place you are in slides over from the one you left. The block is that item's ::before. */
export function useSlidingBlock<T extends HTMLElement>(name: string, place: unknown): RefObject<T | null> {
  const bar = useRef<T>(null);
  useLayoutEffect(() => {
    const on = bar.current?.querySelector<HTMLElement>('.is-active, .is-on, [aria-current]');
    const was = blocks.get(name);
    if (!on) {
      blocks.delete(name);
      return;
    }
    const box = [on.offsetLeft, on.offsetTop, on.offsetWidth, on.offsetHeight] as const;
    blocks.set(name, { box, goneAt: null });
    if (!was || (was.goneAt !== null && performance.now() - was.goneAt > 800)) return;
    const [x, y, w, h] = was.box;
    if ((x === box[0] && y === box[1]) || !box[2] || !box[3] || !canMove()) return;
    on.animate(
      { transform: [`translate(${x - box[0]}px, ${y - box[1]}px) scale(${w / box[2]}, ${h / box[3]})`, 'none'] },
      { duration: 320, easing: 'cubic-bezier(0.3, 1.25, 0.5, 1)', pseudoElement: '::before' }
    );
  }, [name, place]);
  useEffect(
    () => () => {
      const last = blocks.get(name);
      if (last) blocks.set(name, { ...last, goneAt: performance.now() });
    },
    [name]
  );
  return bar;
}

/** Buttons that go down when pressed. Not the bars, whose blocks slide, nor plain links. */
const PRESSED =
  '.btn:not(.btn-link), .mode-card, .home-tile, .home-folder, .home-acts button, .home-today button, .home-starts button, .prog-act .is-main, .flash-sort button, .learn-pick, .match-tile, .tf-btn, .quiz-choice, .q-opt, .recall-section, .seg-item, .play-option-values button';

/** One listener for every button in the app. */
export function usePressMotion(): void {
  useEffect(() => {
    const press = (event: PointerEvent) => {
      const button = event.button === 0 && event.target instanceof Element ? event.target.closest<HTMLButtonElement>(PRESSED) : null;
      if (!button || button.disabled || !canMove()) return;
      button.animate({ translate: ['0 0', '0 4px', '0 0'] }, { duration: 200, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' });
    };
    document.addEventListener('pointerdown', press);
    return () => document.removeEventListener('pointerdown', press);
  }, []);
}

/* ── While studying ── */

const BIT_COLORS = ['#fff', 'var(--lime)', 'var(--amber)', 'var(--on-mode)'];

/** Square bits fly out from behind something that went right. */
export function burst(from: Element | null | undefined, count: number): void {
  const at = from?.getBoundingClientRect();
  if (!at || !at.width || !canMove()) return;
  const bits = document.createElement('div');
  bits.className = 'bits';
  bits.setAttribute('aria-hidden', 'true');
  bits.style.cssText = `left:${at.left + at.width / 2}px;top:${at.top + at.height / 2}px`;
  document.body.append(bits);
  for (let i = 0; i < count; i++) {
    const bit = document.createElement('i');
    bit.style.background = BIT_COLORS[i % BIT_COLORS.length]!;
    bits.append(bit);
    const angle = (i / count) * Math.PI * 2;
    const far = 80 + ((i * 37) % 70) + Math.min(120, at.width / 6);
    bit.animate(
      { transform: ['none', `translate(${Math.cos(angle) * far * 1.6}px, ${Math.sin(angle) * far}px) rotate(180deg) scale(0.2)`], opacity: [1, 0] },
      { duration: 560, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)', fill: 'forwards' }
    );
  }
  setTimeout(() => bits.remove(), 600);
}

/** The card just rated leaves sideways: a picture of it, over the next card, which is already there to study. */
export function flyOff(card: HTMLElement | null, side: 'left' | 'right'): void {
  const face = card?.querySelector<HTMLElement>('.flash-face');
  if (!card || !face || !canMove()) return;
  const at = card.getBoundingClientRect();
  const { font, letterSpacing, textAlign } = getComputedStyle(face);
  const ghost = document.createElement('div');
  ghost.className = 'flash-ghost';
  ghost.setAttribute('aria-hidden', 'true');
  ghost.style.cssText = `left:${at.left}px;top:${at.top}px;width:${at.width}px;height:${at.height}px`;
  const words = document.createElement('div');
  Object.assign(words.style, { font, letterSpacing, textAlign });
  words.append(...[...face.childNodes].map((node) => node.cloneNode(true)));
  for (const named of words.querySelectorAll('[id]')) named.removeAttribute('id');
  ghost.append(words);
  (card.closest('.play') ?? document.body).append(ghost);
  const way = side === 'left' ? -1 : 1;
  ghost.animate({ transform: ['none', `translateX(${115 * way}%) rotate(${9 * way}deg)`] }, { duration: 280, easing: 'cubic-bezier(0.5, 0, 0.8, 0.6)', fill: 'forwards' });
  setTimeout(() => ghost.remove(), 280);
}

/**
 * Turns a card over: `swap` puts the other side on while it stands edge on. The
 * returned function ends a turn that has not got there yet, with or without the swap.
 */
export function turnOver(card: HTMLElement | null, swap: () => void): (swapNow?: boolean) => void {
  if (!card || !canMove()) {
    swap();
    return () => undefined;
  }
  const edge = (deg: number) => `perspective(1400px) rotateX(${deg}deg) scale(1.03)`;
  const flat = 'perspective(1400px) rotateX(0deg)';
  const away = card.animate({ transform: [flat, edge(90)] }, { duration: 130, easing: 'ease-in', fill: 'forwards' });
  let there = false;
  const timer = setTimeout(() => {
    there = true;
    swap();
    away.cancel();
    card.animate({ transform: [edge(-90), flat] }, { duration: 260, easing: 'cubic-bezier(0.3, 1.4, 0.5, 1)' });
  }, 130);
  return (swapNow = false) => {
    if (there) return;
    there = true;
    clearTimeout(timer);
    away.cancel();
    if (swapNow) swap();
  };
}

/** A number that counts up to where it stands. */
export function useCountUp(value: number): RefObject<HTMLSpanElement | null> {
  const number = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = number.current;
    if (!el || !value || !canMove()) return;
    const from = performance.now();
    let frame = 0;
    const step = (now: number) => {
      const part = Math.min(1, Math.max(0, (now - from) / 600));
      el.textContent = String(Math.round(value * (1 - (1 - part) ** 3)));
      if (part < 1) frame = requestAnimationFrame(step);
    };
    step(from);
    return () => {
      cancelAnimationFrame(frame);
      el.textContent = String(value);
    };
  }, [value]);
  return number;
}

/** Bits fly the moment something turns right: `from` finds it inside `box`. */
export function useBurst(right: boolean, box: RefObject<HTMLElement | null>, from: string, count = 14): void {
  useEffect(() => {
    if (right) burst(box.current?.querySelector(from), count);
  }, [right, box, from, count]);
}
