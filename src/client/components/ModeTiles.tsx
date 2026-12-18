import { MODES, MODE_COLOR } from '../modeInfo';
import { GAME_MODE_IDS, STUDY_MODE_IDS, type StudyModeId } from '../modes';
import ModeArt from './ModeArt';
import '../styles/tiles.css';

/**
 * The mode tiles on a set's page and the Study page: the five study modes in
 * a row, or the games in a row of their own, each with a small picture of the
 * mode (ModeArt). One component, so a mode looks and sits the same wherever it
 * is offered.
 */
export type TileState = {
  /** Why the mode cannot run yet; null when it can. */
  shortfall: string | null;
  /** Where the learner stands: best score, cards known. */
  stat?: string | null;
  /** Replaces the mode's own line. */
  blurb?: string;
};
type Props = {
  kind: 'study' | 'game';
  stateOf: (mode: StudyModeId) => TileState;
  onOpen: (mode: StudyModeId) => void;
  /** Modes not offered here, such as the prose modes for a set made only of cards. */
  hidden?: readonly StudyModeId[];
};

export default function ModeTiles({ kind, stateOf, onOpen, hidden = [] }: Props) {
  const tile = (id: StudyModeId) => {
    const mode = MODES.find((m) => m.id === id)!;
    const { shortfall, stat, blurb } = stateOf(id);
    // "Memory needs 3 pairs…; this set has 1": the tile already names the game and the page names the set.
    const needs = shortfall && / needs /.test(shortfall) ? shortfall.replace(/^.*? needs /, 'Needs ').replace(/;.*$/, '') : null;
    return (
      <button
        key={id}
        type="button"
        className={`mode-card ${MODE_COLOR[id]}${shortfall ? ' is-disabled' : ''}`}
        disabled={shortfall !== null}
        aria-label={shortfall ? `${mode.label}: ${shortfall}` : undefined}
        title={`${mode.method}. ${mode.why}`}
        onClick={() => onOpen(id)}
      >
        <span className="mode-art" aria-hidden="true">
          <ModeArt mode={id} />
        </span>
        <span className="mode-card-text">
          <span className="mode-card-title">{mode.label}</span>
          {/* Shown above the title; left out of the button's name, which the title attribute already carries. */}
          <span className="mode-card-method" aria-hidden="true">
            {mode.method}
          </span>
          <span className="mode-card-blurb">{needs ?? blurb ?? mode.blurb}</span>
          {!shortfall && stat && <span className="mode-card-stat">{stat}</span>}
        </span>
      </button>
    );
  };
  return (
    <nav className="mode-tiles is-study" aria-label={kind === 'study' ? 'Study modes' : 'Games'}>
      {(kind === 'study' ? STUDY_MODE_IDS : GAME_MODE_IDS).filter((id) => !hidden.includes(id)).map(tile)}
    </nav>
  );
}
