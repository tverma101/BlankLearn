import { useState, type KeyboardEvent } from 'react';
import type { StudyCard } from '../core/facts';
import type { ReviewOutcome } from '../core/review';

/**
 * What every newer game (Bonds, Crossword, Helix, True or false, Assemble)
 * gets from the set screen. Pairs are on the client by design for games
 * (docs/SECURITY_MODEL.md, game modes), as in Match and Memory.
 */
export type GameProps = {
  cards: readonly StudyCard[];
  /** Best score for this set (bigger wins), shown on the intro and done screens. */
  best: number | null;
  /** Called once per card answered, for spaced review. Games report misses ('missed'); only a game that asks for typed recall (Crossword, Helix) may also report 'correct'. */
  onAnswered?: (cardId: string, outcome: ReviewOutcome) => void;
  /** Called once when a round finishes, with the final score. */
  onFinish?: (score: number) => void;
  /** Called once when a round finishes, for the progress history. Missed holds card ids only. */
  onRoundDone?: (round: { correct: number; total: number; missed: string[] }) => void;
  /** Injected for tests; default Math.random and Date.now. */
  random?: () => number;
  now?: () => number;
};

/** Whether the learner's system asks for reduced motion (no falling pieces). */
export function prefersReducedMotion(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

/**
 * Calm mode for the games: no falling prompt, no drop or shake animation,
 * the timer shown as numbers — the same rules with the motion taken out.
 * Starts from the system setting (or the caller's override, for tests) and
 * can be switched in the game bar.
 */
export function useCalmMode(initial?: boolean): [boolean, () => void] {
  const [calm, setCalm] = useState(() => initial ?? prefersReducedMotion());
  return [calm, () => setCalm((c) => !c)];
}

/** Move focus between buttons with the arrow keys, wrapping at the ends (as Match does). */
export function moveFocus(event: KeyboardEvent<HTMLElement>, container: HTMLElement | null): void {
  const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
  if (!step || !container) return;
  const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>('button:not([disabled])'));
  const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
  // Focus outside the group (index -1, e.g. on the game bar): step in at the
  // near end instead of wrapping from a phantom position before the first.
  const nextIndex = index < 0 ? (step > 0 ? 0 : buttons.length - 1) : (index + step + buttons.length) % buttons.length;
  const next = buttons[nextIndex];
  if (next) {
    event.preventDefault();
    next.focus();
  }
}

/** True when a key press came from a text field, where game shortcuts must not fire. */
export const fromField = (event: KeyboardEvent<HTMLElement>): boolean =>
  Boolean((event.target as HTMLElement)?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"])'));
