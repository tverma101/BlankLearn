import { useMemo, type ReactNode } from 'react';
import { MODES, MODE_COLOR } from '../modeInfo';
import { MODE_METHOD } from '../modeMethods';
import { GAME_MODE_IDS, STUDY_MODE_IDS, type StudyModeId } from '../modes';
import type { ModeStat } from '../modeStat';
import type { ModeCard } from '../games';
import { tileCards } from '../tileWords';
import { warmMode } from '../modeScreens';
import { growFrom } from '../motion';
import ModeArt from './ModeArt';
import PixelBar from './PixelBar';
import '../styles/tiles.css';

/**
 * The mode tiles on the Study page: the five study modes in
 * a row, or the games in a row of their own, each with a close-up of
 * its screen (ModeArt).
 */
export type TileState = {
  /** Why the mode cannot run yet; null when it can. */
  shortfall: string | null;
  /** Where the learner stands: best score, cards known. Words alone when it is not a share of anything (a best time). */
  stat?: ModeStat | string | null;
  /** Replaces the mode's own line. */
  blurb?: string;
};
type Props = {
  kind: 'study' | 'game';
  stateOf: (mode: StudyModeId) => TileState;
  onOpen: (mode: StudyModeId) => void;
  /** Modes not offered here, such as the prose modes for a set made only of cards. */
  hidden?: readonly StudyModeId[];
  /** What is being studied, whose words the pictures use; null while it loads. */
  cards: readonly ModeCard[] | null;
  /** Tiles across on a wide screen, the same for both rows so they line up. */
  columns?: 4 | 5;
  /** One more tile at the end of the row. */
  children?: ReactNode;
};

export default function ModeTiles({ kind, stateOf, onOpen, hidden = [], cards, columns = 5, children }: Props) {
  const words = useMemo(() => tileCards(cards ?? []), [cards]);
  const tile = (id: StudyModeId) => {
    const mode = MODES.find((m) => m.id === id)!;
    const { shortfall, stat: given, blurb } = stateOf(id);
    const stat = typeof given === 'string' ? { label: given, part: undefined } : given;
    // "Match needs 2 pairs…; this set has 1": the tile already names the game and the page names the set.
    const needs = shortfall && / needs /.test(shortfall) ? shortfall.replace(/^.*? needs /, 'Needs ').replace(/;.*$/, '') : null;
    return (
      <button
        key={id}
        type="button"
        className={`mode-card ${MODE_COLOR[id]}${shortfall ? ' is-disabled' : ''}`}
        disabled={shortfall !== null}
        aria-label={shortfall ? `${mode.label}: ${shortfall}` : undefined}
        title={MODE_METHOD[mode.id]}
        data-mode={id}
        onPointerEnter={() => warmMode(id)}
        onFocus={() => warmMode(id)}
        onClick={(event) => growFrom(event.currentTarget.querySelector('.mode-art'), () => onOpen(id))}
      >
        <span className="mode-art" aria-hidden="true">
          <ModeArt mode={id} cards={words} waiting={cards === null} />
        </span>
        <span className="mode-card-text">
          <span className="mode-card-title">{mode.label}</span>
          <span className="mode-card-blurb">{needs ?? blurb ?? mode.blurb}</span>
          {!shortfall && stat && (
            <span className="mode-card-stat">
              <span>{stat.label}</span>
              {stat.part !== undefined && <PixelBar part={stat.part} />}
            </span>
          )}
        </span>
      </button>
    );
  };
  return (
    <nav className={`mode-tiles is-study${columns === 4 ? ' is-four' : ''}`} aria-label={kind === 'study' ? 'Study modes' : 'Games'}>
      {(kind === 'study' ? STUDY_MODE_IDS : GAME_MODE_IDS).filter((id) => !hidden.includes(id)).map(tile)}
      {children}
    </nav>
  );
}

/** An empty place at the end of a row of modes: a new set, written by the learner's own AI model. */
export function MakeSetTile({ blurb, wide = false, onClick }: { blurb: string; /** On a line of its own, under full rows. */ wide?: boolean; onClick: () => void }) {
  return (
    <button type="button" className={`mode-card is-make${wide ? ' is-wide' : ''}`} onClick={onClick}>
      <span className="mode-art" aria-hidden="true">
        <svg className="mode-art-svg" viewBox="0 0 200 112" preserveAspectRatio="xMidYMid slice" focusable="false">
          <path d="M48 26h92v62H48zM60 26V16h92v62h-12" className="make-line" />
          <path d="M80 43h28v28H80z" className="make-plus" />
          <path d="M94 49.5v15M86.5 57h15" className="mp-mark" />
        </svg>
      </span>
      <span className="mode-card-text">
        <span className="mode-card-title">Make a custom set</span>
        <span className="mode-card-blurb">{blurb}</span>
      </span>
    </button>
  );
}
