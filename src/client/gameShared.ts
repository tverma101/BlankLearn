import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { CardTopic } from '../core/card-topics';
import type { StudyCard } from '../core/facts';
import type { ReviewOutcome } from '../core/review';
import { clientStorage } from './collection';

/**
 * What every scored game (Crossword, True or false, Assemble)
 * gets from the set screen. Pairs are on the client by design for games
 * (docs/SECURITY_MODEL.md, game modes), as in Match.
 */
export type GameProps = {
  cards: readonly StudyCard[];
  /** The set's own notes, whose headings are Sort's groups. */
  notes?: string;
  /** Keep topics with the set's cards, for Sort to group a set without headings by. */
  onTopics?: (topics: CardTopic[]) => void;
  /** Have the learner's AI choose those topics; absent when none is connected. */
  onAskTopics?: () => void;
  /** Best score for this set (bigger wins), shown on the intro and done screens. */
  best: number | null;
  /** Called once per card answered, for spaced review. Games report misses ('missed'); only a game that asks for typed recall (Crossword) may also report 'correct'. */
  onAnswered?: (cardId: string, outcome: ReviewOutcome) => void;
  /** Called once when a round finishes, with the final score. */
  onFinish?: (score: number) => void;
  /** Called once when a round finishes, for the progress history. Missed holds card ids only. */
  onRoundDone?: (round: { correct: number; total: number; missed: string[] }) => void;
  /** Leave the game for the Study page (Exit, Done, or Back on the first-time rules). */
  onExit?: () => void;
  /** Injected for tests; default Math.random and Date.now. */
  random?: () => number;
  now?: () => number;
};

export { prefersReducedMotion } from './motion';

const GAME_SETTINGS_KEY = 'blanklearn:game-settings:v1';
const LEGACY_CALM_MODE_KEY = 'blanklearn:calm-mode:v1';

/** One set of game preferences, shared by every game and remembered on this device. */
export type GameSettings = {
  /** Count time at all: off means no clock, no countdown and no time bonus. */
  timer: boolean;
  /** Seconds to answer one question, for games that time each question. */
  seconds: number;
  /** Questions in one round. */
  roundSize: number;
  /** A short break screen every few questions, with a streak shout-out. */
  breaks: boolean;
  /** Match deals its tiles face down, so pairs are found from memory. */
  faceDown: boolean;
};

export const TIMER_SECONDS = [5, 7, 10, 15, 20] as const;
export const ROUND_SIZES = [5, 10, 16, 25] as const;
export const DEFAULT_GAME_SETTINGS: GameSettings = { timer: false, seconds: 7, roundSize: 16, breaks: true, faceDown: false };

const listeners = new Set<(next: GameSettings) => void>();

function readSaved(): Partial<GameSettings> | null {
  try {
    const out: Partial<GameSettings> = {};
    const raw = clientStorage.getItem(GAME_SETTINGS_KEY);
    if (raw) {
      const v = JSON.parse(raw) as Record<string, unknown>;
      if (typeof v.timer === 'boolean') out.timer = v.timer;
      if (typeof v.seconds === 'number' && (TIMER_SECONDS as readonly number[]).includes(v.seconds)) out.seconds = v.seconds;
      if (typeof v.roundSize === 'number' && (ROUND_SIZES as readonly number[]).includes(v.roundSize)) out.roundSize = v.roundSize;
      if (typeof v.breaks === 'boolean') out.breaks = v.breaks;
      if (typeof v.faceDown === 'boolean') out.faceDown = v.faceDown;
    }
    // Before the combined settings key, calm mode was stored separately
    // (on = timer off, off = timed). Carry an explicit choice forward.
    if (out.timer === undefined) {
      const calm = clientStorage.getItem(LEGACY_CALM_MODE_KEY);
      if (calm === 'on' || calm === 'off') out.timer = calm === 'off';
    }
    return Object.keys(out).length ? out : null;
  } catch {
    return null;
  }
}

function saveSettings(next: GameSettings): void {
  try {
    clientStorage.setItem(GAME_SETTINGS_KEY, JSON.stringify(next));
  } catch {
    // The change still applies to the games on screen when persistence is unavailable.
  }
  for (const listener of listeners) listener(next);
}

/** Open Match with its tiles face down: what the old Memory address asks for (route.ts). */
export function chooseFaceDown(): void {
  const saved = readSaved();
  if (!saved?.faceDown) saveSettings({ ...DEFAULT_GAME_SETTINGS, ...saved, faceDown: true });
}

/**
 * The learner's game settings, kept in step across every game on screen.
 * Without a saved choice the timer is off; a test or caller may pass
 * `initialCalm` (false = timed) to start differently.
 */
export function useGameSettings(initialCalm?: boolean): [GameSettings, (patch: Partial<GameSettings>) => void] {
  const [settings, setSettings] = useState<GameSettings>(() => {
    const saved = readSaved();
    const timer = saved?.timer ?? (initialCalm === undefined ? DEFAULT_GAME_SETTINGS.timer : !initialCalm);
    return { ...DEFAULT_GAME_SETTINGS, ...saved, timer };
  });
  useEffect(() => {
    listeners.add(setSettings);
    return () => {
      listeners.delete(setSettings);
    };
  }, []);
  const latest = useRef(settings);
  latest.current = settings;
  const update = useCallback((patch: Partial<GameSettings>) => {
    const next = { ...latest.current, ...patch };
    latest.current = next;
    saveSettings(next);
    if (!listeners.has(setSettings)) setSettings(next);
  }, []);
  return [settings, update];
}

/** Calm = no timer. Kept for the games that only need the on/off switch. */
export function useCalmMode(initial?: boolean): [boolean, () => void] {
  const [settings, update] = useGameSettings(initial);
  return [!settings.timer, () => update({ timer: !settings.timer })];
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

/**
 * A ref that stops touch drags starting on `selector` from counting as a page flick. When a dragged piece is let go
 * while the finger still moves, Chromium seems to read a flick and can then drop the click of the next tap (#670).
 * With `sideways`, a drag up or down still scrolls the page.
 * Added by hand: React's own touchmove listeners are passive, so they cannot stop a scroll.
 * Call it once outside the component, so the ref stays the same between renders.
 */
export const keepDragsFromFlicking =
  (selector: string, { sideways = false } = {}) =>
  (node: HTMLElement | null): void => {
    let start: Touch | undefined;
    node?.addEventListener('touchstart', (event) => void (start = event.touches[0]), { passive: true });
    node?.addEventListener(
      'touchmove',
      (event) => {
        if (!event.cancelable || !(event.target as Element).closest(selector)) return;
        const at = event.touches[0];
        if (sideways && !(start && at && Math.abs(at.clientX - start.clientX) > Math.abs(at.clientY - start.clientY))) return;
        event.preventDefault();
      },
      { passive: false }
    );
  };
