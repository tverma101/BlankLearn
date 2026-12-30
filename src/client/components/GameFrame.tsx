import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import { MODE_COLOR, modeLabel } from '../modeInfo';
import { GAME_MODE_IDS, type StudyModeId } from '../modes';
import { useBurst } from '../motion';
import type { ModeCard } from '../games';
import NavIcon from './NavIcon';
import PlayBar, { Pips, type Pip } from './PlayBar';
import StartArt from './StartArt';
import { pauseGames } from './useVisibleInterval';
import '../styles/quiz.css';
import '../styles/play.css';
import '../styles/evening-play.css';

export type GameId = 'match' | 'truefalse' | 'crossword' | 'assemble' | 'sort';

/** How each mode and game works, under its settings. */
const RULES: Record<StudyModeId, readonly ReactNode[]> = {
  blanks: [
    'Type the missing words straight into your notes, then check them all at once.',
    <>
      <kbd>Enter</kbd> moves to the next blank.
    </>,
    'Edit blanks lets you pick which words go missing.'
  ],
  flashcards: [
    <>
      Tap the card or press <kbd>Space</kbd> to turn it over, then say how well you knew it.
    </>,
    <>
      <kbd>1</kbd> to <kbd>4</kbd> rate it from Again to Easy. <kbd>←</kbd> is Again, <kbd>→</kbd> is Good.
    </>,
    <>
      <kbd>S</kbd> stars the card, <kbd>Z</kbd> takes back the last rating.
    </>,
    'Again and Hard stay in the pile you are still learning. The next pass brings them back.'
  ],
  learn: [
    'Rounds of up to seven. First you pick the answer, later you type it.',
    <>
      <kbd>1</kbd> to <kbd>4</kbd> pick an answer, <kbd>Enter</kbd> goes on.
    </>,
    'A card is learned once you have typed it right. A miss brings it back.'
  ],
  test: [
    'Answer in any order. Nothing is marked until you hand it in.',
    'You can leave and come back: an unfinished test keeps your answers.',
    'Afterwards you can retake just the ones you missed.'
  ],
  recall: [
    'Read your notes, type them out while you can see them, then hide them and write down what you remember.',
    'You then go over only what you left out, until nothing is left.',
    'While typing it out, mistakes turn red and Backspace fixes them. Symbols your keyboard lacks take any key.'
  ],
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
    'The timer is off by default. Streaks add bonus points, and so does speed when the clock is on.',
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
    'Read the definition or question, then put the pieces of its answer in order. Tap, type or drag them; tap a placed piece to send it back.',
    'The last piece checks your answer. After a wrong try, the right pieces stay put.',
    'A second wrong try shows the answer and sends the card to Review.',
    'Later cards mix in pieces that do not belong. Stuck? One hint a card, for half the points.'
  ],
  sort: [
    'The groups are headings from your notes, or the topics on your cards. Tap a term, then the group it belongs to, or drag it there.',
    <>
      The arrow keys pick a term. <kbd>1</kbd> to <kbd>4</kbd> put it in a group.
    </>,
    'Right first time scores 100, right on the second try 50.',
    'A wrong try shows what the term means and sends the card to Review.'
  ]
};

export type { Pip };

export type GameReady = {
  /** One line on what to do. */
  how: string;
  /** How many pairs, drawn as squares, then the best so far. */
  numbers: ReadonlyArray<readonly [value: string | number, label: string] | null>;
  /** The learner's own cards, for the picture beside it. */
  cards: readonly ModeCard[];
  /** Anything the learner should know before starting (cards that cannot play). */
  note?: string | null;
  /** Shown in place of Ready while the round is being made. */
  busy?: string | null;
  error?: string | null;
  onStart: () => void;
};

type Props = {
  game: StudyModeId;
  /** The region's name when it says more than the game's own. A study mode names its own board instead. */
  label?: string;
  /** Leave for the Study page. */
  onBack?: () => void;
  /** Before a round: the start screen. */
  ready?: GameReady;
  pips?: readonly Pip[];
  /** Where the round stands: "2 of 6 pairs". Phones show the numbers alone. */
  count?: string;
  /** In place of a count: the steps of the mode, and the one being done. */
  steps?: { names: readonly string[]; at: number };
  /** Small facts at the right of the bar; the first is the clock, which phones show too. */
  clock?: string | null;
  note?: string | null;
  score?: number;
  /** Time left as a share of the whole, drawn along the bar's edge. */
  timeLeft?: { part: number; label: string } | null;
  /** The mode's options, above how it works; null for a mode that has none. */
  options?: ReactNode;
  /** Whether settings are open, when something above the game must remember it. */
  panel?: readonly [open: boolean, setOpen: (open: boolean) => void];
  /** The field's colour for a moment: an answer was right or wrong, or the crossword's paper. */
  tone?: 'right' | 'wrong' | 'news' | null;
  className?: string;
  style?: CSSProperties;
  onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
  children?: ReactNode;
};

/**
 * What every study mode and game is played in: the whole window in its colour, one bar
 * across the top (back, how the round stands, settings), and the board under
 * it. Before a round it shows the start screen: the name, one line, Ready and
 * Settings. While settings are open over a round, its clock stops.
 */
export default function GameFrame({ game, label, onBack, ready, pips, count, steps, clock, note, score, timeLeft, options, panel, tone, className, style, onKeyDown, children }: Props) {
  const own = useState(false);
  const [open, setOpen] = panel ?? own;
  const gear = useRef<HTMLButtonElement>(null);
  const board = useRef<HTMLDivElement>(null);
  const name = modeLabel(game);
  const isGame = GAME_MODE_IDS.includes(game);
  const over = open && !ready;
  useBurst(tone === 'right', board, '.learn-pick.is-right, .tf-btn.is-picked, .tf-claim, .assemble-rail, .play-input');
  // Open from the first render: Match switched boards under its settings, so everything stays as it was.
  const kept = useRef(open);
  const wasOpen = useRef(open).current;
  if (!open) kept.current = false;

  useEffect(() => {
    if (!over) return;
    pauseGames(true);
    return () => {
      pauseGames(false);
      // Back to typing the answer, when that is what the settings were opened over.
      // Crossword keeps its keyboard on the active cell (or its hidden phone input).
      board.current?.querySelector<HTMLElement>('.play-input:not([readonly]), .crossword-cell.is-active, .crossword-input')?.focus();
    };
  }, [over]);

  const close = () => {
    setOpen(false);
    gear.current?.focus();
  };
  const settings = open && options !== undefined && <GamePanel game={game} options={options} kept={kept.current} onClose={close} />;

  return (
    <section className={`play ${MODE_COLOR[game]}${tone ? ` is-${tone}` : ''}${wasOpen ? ' is-kept' : ''}${className ? ` ${className}` : ''}`} style={style} aria-label={label ?? (isGame ? name : undefined)}>
      <PlayBar
        name={name}
        nameId="exercise-heading"
        backLabel="Back to Study"
        onBack={
          onBack &&
          (() => {
            setOpen(false);
            onBack();
          })
        }
        pips={pips}
        count={count}
        onKeyDown={!ready && !over ? onKeyDown : undefined}
      >
        {steps && (
          <ol className="play-count play-steps">
            {steps.names.map((step, i) => (
              <li key={step} className={i === steps.at ? 'is-on' : undefined} aria-current={i === steps.at ? 'step' : undefined}>
                {i + 1} {step}
              </li>
            ))}
          </ol>
        )}
        <div className="play-side">
          {note && <span className="play-note">{note}</span>}
          {Boolean(score) && (
            <span className="play-score" key={score} aria-label={`Score ${score}`}>
              {score}
            </span>
          )}
          {clock && <span className="play-clock">{clock}</span>}
          {!ready && options !== undefined && (
            <button type="button" ref={gear} aria-label="Settings" title="Settings" aria-expanded={open} onClick={() => setOpen(!open)}>
              <NavIcon name="settings" />
            </button>
          )}
        </div>
        {timeLeft && (
          <div className="play-time" role="progressbar" aria-label={timeLeft.label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(timeLeft.part * 100)}>
            <span style={{ width: `${timeLeft.part * 100}%` }} />
          </div>
        )}
      </PlayBar>
      {ready ? (
        <div className={`play-start is-split${settings ? ' has-settings' : ''}`}>
          <div className="quiz-hello">
            <p className="play-title">{name}</p>
            <p className="play-how">{ready.how}</p>
            <StartNumbers numbers={ready.numbers} />
            {ready.note && <p className="play-how is-small">{ready.note}</p>}
            {ready.error && (
              <p className="play-how is-small" role="alert">
                {ready.error}
              </p>
            )}
            <div className="quiz-hello-actions">
              <button
                type="button"
                className="btn quiz-ready"
                autoFocus={!open}
                disabled={Boolean(ready.busy)}
                onClick={() => {
                  setOpen(false);
                  ready.onStart();
                }}
              >
                {ready.busy || 'Ready'}
              </button>
              <button type="button" ref={gear} className="btn quiz-settings-button" aria-expanded={open} onClick={() => setOpen(!open)}>
                Settings
              </button>
            </div>
          </div>
          {settings || <StartArt mode={game} cards={ready.cards} />}
        </div>
      ) : (
        <>
          <div ref={board} className="play-board" inert={over} onKeyDown={onKeyDown}>
            {children}
          </div>
          {settings && (
            <div className="play-over">
              <div className="play-scrim" onClick={close} />
              {settings}
            </div>
          )}
        </>
      )}
    </section>
  );
}

/** How long a round is, as the squares it will fill, and the best so far. */
export function StartNumbers({ numbers }: { numbers: GameReady['numbers'] }) {
  const length = numbers[0]?.[0];
  return (
    <div className="start-numbers">
      {typeof length === 'number' && <Pips pips={Array.from({ length }, () => 'todo')} />}
      <p className="quiz-meta">
        {numbers.map(
          (n) =>
            n && (
              <span key={n[1]}>
                <b>{n[0]}</b> {n[1]}
              </span>
            )
        )}
      </p>
    </div>
  );
}

/** The mode's settings, on a sheet of paper: its options, then how it works, closed until asked for. With no options it is only the second. */
function GamePanel({ game, options, kept, onClose }: { game: StudyModeId; options: ReactNode; kept: boolean; onClose: () => void }) {
  const rulesId = useId();
  const isGame = GAME_MODE_IDS.includes(game);
  const howTo = isGame ? 'How to play' : 'How it works';
  const [rules, setRules] = useState(options === null);
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    const picked = kept ? box.current?.querySelector<HTMLElement>('input:checked') : null;
    (picked ?? box.current)?.focus({ preventScroll: true });
    // Only as it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <section
      ref={box}
      className={`quiz-paper is-settings play-panel${kept ? ' is-kept' : ''}`}
      aria-label={isGame ? 'Game settings' : 'Settings'}
      tabIndex={-1}
      onKeyDown={(event) => {
        // The game underneath must not read these keys.
        event.stopPropagation();
        if (event.key !== 'Escape') return;
        event.preventDefault();
        onClose();
      }}
    >
      <div className="quiz-panel-head">
        <h3>{options === null ? howTo : 'Settings'}</h3>
        <button type="button" className="btn btn-primary btn-sm" onClick={onClose}>
          Done
        </button>
      </div>
      {options !== null && (
        <>
          <div className="play-options">{options}</div>
          <button type="button" className="quiz-panel-row" aria-expanded={rules} aria-controls={rulesId} onClick={() => setRules(!rules)}>
            {howTo}
            <svg className="quiz-panel-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
              <path d="M6 9l6 6 6-6" />
            </svg>
          </button>
        </>
      )}
      <div id={rulesId} className={`quiz-more${rules ? ' is-open' : ''}`} inert={!rules} aria-hidden={!rules}>
        <div className="quiz-more-body">
          <ol className="play-rules">
            {RULES[game].map((rule, i) => (
              <li key={i}>{rule}</li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  );
}

type DoneProps = {
  /** The round's result, large. */
  big: string | number;
  title: string;
  note?: string;
  /** Play again, unless the mode offers its own next steps in `actions`. */
  onAgain?: () => void;
  onExit?: () => void;
  actions?: ReactNode;
  /** How each step went, as squares under the result. */
  marks?: readonly Pip[];
  /** Whether it went well enough to cheer; read from `marks` when there are some. */
  well?: boolean;
  /** The heading, for a mode that moves focus to it. */
  titleRef?: Ref<HTMLHeadingElement>;
  titleId?: string;
  /** What to look at again, on paper under the result. */
  children?: ReactNode;
};

/** The end of a round, in any mode or game. */
export function GameDone({ big, title, note, onAgain, onExit, actions, marks, well = !marks || marks.filter((mark) => mark === 'done').length * 2 >= marks.length, titleRef, titleId, children }: DoneProps) {
  const box = useRef<HTMLDivElement>(null);
  useBurst(well, box, '.play-title', 18);
  return (
    <div className="play-done" ref={box}>
      <div className="quiz-hello">
        <p className="play-title" role="status">
          {big}
        </p>
        <h3 className="play-done-title" id={titleId} ref={titleRef} tabIndex={titleRef ? -1 : undefined}>
          {title}
        </h3>
        {note && <p className="play-how is-small">{note}</p>}
        {marks && <Pips pips={marks} />}
        <div className="quiz-hello-actions">
          {actions}
          {onAgain && (
            <button type="button" className="btn quiz-ready" onClick={onAgain} autoFocus>
              Play again
            </button>
          )}
          {onExit && (
            <button type="button" className="btn quiz-settings-button" onClick={onExit}>
              Done
            </button>
          )}
        </div>
      </div>
      {children && <div className="play-sheet">{children}</div>}
    </div>
  );
}

/** The terms a round missed, with their meanings. */
export function MissedList({ title, items }: { title: string; items: ReadonlyArray<{ id: string; term: ReactNode; definition: ReactNode }> }) {
  return (
    <>
      <h4 className="play-missed-title">{title}</h4>
      <ul className="play-missed">
        {items.map((item) => (
          <li key={item.id}>
            <strong>{item.term}</strong>
            <span>{item.definition}</span>
          </li>
        ))}
      </ul>
    </>
  );
}

/** A mode that cannot be studied, or not yet: why, in its own frame. */
export function GameMessage({ game, onBack, children }: { game: StudyModeId; onBack?: () => void; children: ReactNode }) {
  return (
    <GameFrame game={game} onBack={onBack}>
      <div className="play-sheet play-message">{children}</div>
    </GameFrame>
  );
}
