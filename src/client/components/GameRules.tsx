import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { clientStorage } from '../collection';
import { modeLabel } from '../modeInfo';
import { pauseGames } from './useVisibleInterval';

/**
 * A game's rules: a short numbered list in a dialog. It opens by itself
 * only the first time a learner plays a game; after that the game starts
 * straight away, and the rules are one "How to play" tap away in the bar
 * (the round's clock stops while they are open).
 */

export type RulesGameId = 'match' | 'truefalse' | 'crossword' | 'assemble';

const RULES: Record<RulesGameId, readonly ReactNode[]> = {
  match: [
    'Tap a term, then the definition that goes with it. Clear every pair.',
    'Face down is the harder way to play: flip two tiles at a time, and a wrong pair turns back over.',
    'With Timer on, try to beat your best time. Face up, a wrong pair adds one second.'
  ],
  truefalse: [
    'Each claim pairs a term with a definition. Decide if the definition really belongs to it.',
    <>
      Press <kbd>T</kbd> or <kbd>→</kbd> for true, <kbd>F</kbd> or <kbd>←</kbd> for false, tap the buttons, or swipe the claim.
    </>,
    'The timer is off by default — turn it on in Settings. Streaks add bonus points, and speed when the clock is on.',
    'A wrong answer or a time-out sends that card to Review.'
  ],
  crossword: [
    'Every clue is a definition. Type its term into the grid.',
    <>
      Click a square or a clue to pick a word. <kbd>Space</kbd> switches across and down, <kbd>Tab</kbd> jumps to the next clue.
    </>,
    'Stuck? Hint fills in one letter, Show word fills the whole word. Both cost points.',
    'A word you finish without help scores 100.'
  ],
  assemble: [
    'Read the definition, then put the pieces of its term in order. Tap, type or drag them; tap a placed piece to send it back.',
    'The last piece checks your answer. After a wrong try, the right pieces stay put.',
    'A second wrong try shows the answer and sends the card to Review.',
    'Later cards mix in pieces that do not belong. Stuck? One hint a card, for half the points.'
  ]
};

const SEEN_KEY = 'blanklearn:game-rules-seen:v1';

function seenList(): string[] {
  try {
    const parsed: unknown = JSON.parse(clientStorage.getItem(SEEN_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

export const rulesSeen = (game: RulesGameId): boolean => seenList().includes(game);

export function markRulesSeen(game: RulesGameId): void {
  if (rulesSeen(game)) return;
  try {
    clientStorage.setItem(SEEN_KEY, JSON.stringify([...seenList(), game]));
  } catch {
    // Not remembered: the rules show again next time, which is harmless.
  }
}

type DialogProps = {
  game: RulesGameId;
  /** Before a round: the button that starts it. Without it the dialog only closes. */
  onStart?: () => void;
  startLabel?: string;
  /** Without it (a round with nowhere to go back to) the dialog has no Back and ignores Escape. */
  onClose?: () => void;
  closeLabel?: string;
  /** The learner's best so far, already formatted (a score or a time). */
  best?: string | null;
  /** Round options shown under the rules (calm mode, board size). */
  children?: ReactNode;
};

export function GameRulesDialog({ game, onStart, startLabel = 'Start', onClose, closeLabel, best, children }: DialogProps) {
  const box = useRef<HTMLDivElement>(null);
  const titleId = `rules-${game}-title`;
  useEffect(() => {
    const back = document.activeElement;
    box.current?.querySelector<HTMLButtonElement>('.btn-primary')?.focus();
    // Over a round, the clock stops while the rules are read.
    if (!onStart) pauseGames(true);
    return () => {
      if (!onStart) pauseGames(false);
      if (back instanceof HTMLElement && back.isConnected) back.focus();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Keys stay in the dialog: the game underneath must not read T, F or arrows.
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose?.();
      return;
    }
    if (event.key !== 'Tab' || !box.current) return;
    const focusable = Array.from(box.current.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled])'));
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  };
  return createPortal(
    <div className="palette-backdrop rules-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose?.()}>
      <div ref={box} className="rules-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} onKeyDown={onKeyDown}>
        <p className="rules-kicker">How to play</p>
        <h2 className="rules-title" id={titleId}>
          {modeLabel(game)}
        </h2>
        <ol className="rules-list">
          {RULES[game].map((rule, i) => (
            <li key={i}>{rule}</li>
          ))}
        </ol>
        {best != null && <p className="rules-best">Best: {best}.</p>}
        {children && <div className="rules-options">{children}</div>}
        <div className="rules-foot">
          {onClose && (
            <button type="button" className="btn btn-outline" onClick={onClose}>
              {closeLabel ?? (onStart ? 'Back' : 'Close')}
            </button>
          )}
          {onStart ? (
            <button type="button" className="btn btn-primary" onClick={onStart}>
              {startLabel}
            </button>
          ) : (
            <button type="button" className="btn btn-primary" onClick={onClose}>
              Keep playing
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}

type StartProps = {
  game: RulesGameId;
  onStart: () => void;
  /** Leave the game for the Study page. Without it the rules always show before a round, with no Back. */
  onExit?: () => void;
  startLabel?: string;
  best?: string | null;
  children?: ReactNode;
};

/**
 * Before a round: the rules the first time, then straight into play. A
 * learner who has played this game before never sees this screen, unless
 * the game has no way out (no onExit): then starting straight away would
 * turn Exit into a restart, so the rules stay as the place between rounds.
 */
export function GameStart({ game, onStart, onExit, startLabel = 'Start game', best, children }: StartProps) {
  const [firstTime] = useState(() => !onExit || !rulesSeen(game));
  const started = useRef(false);
  useEffect(() => {
    if (firstTime || started.current) return;
    started.current = true;
    onStart();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!firstTime) return null;
  return (
    <GameRulesDialog
      game={game}
      startLabel={startLabel}
      best={best}
      onStart={() => {
        markRulesSeen(game);
        onStart();
      }}
      onClose={onExit}
    >
      {children}
    </GameRulesDialog>
  );
}

/** The "How to play" button for a game's bar. */
export function RulesButton({ game }: { game: RulesGameId }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="btn btn-outline btn-sm" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        How to play
      </button>
      {open && <GameRulesDialog game={game} onClose={() => setOpen(false)} />}
    </>
  );
}
