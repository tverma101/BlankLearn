import type { StudyCard } from '../../core/facts';
import { memoryEligible } from '../games';
import { useGameSettings } from '../gameShared';
import Match from './Match';
import Memory from './Memory';

type Props = {
  cards: readonly StudyCard[];
  /** Best times for this set, in tenths of a second: the two boards are not comparable, so each keeps its own. */
  best: number | null;
  bestFaceDown: number | null;
  onFinish: (tenths: number, faceDown: boolean) => void;
  onExit?: () => void;
  random?: () => number;
};

/**
 * Match, with the one choice that makes it harder: tiles face up, or face
 * down so the pairs have to be found from memory. (These were two games,
 * Match and Memory; the old #/set/<id>/memory address opens this one face down.)
 * The choice is remembered on this device; changing it deals a new board.
 */
export default function MatchGame({ cards, best, bestFaceDown, onFinish, onExit, random }: Props) {
  const [settings, updateSettings] = useGameSettings();
  const canHide = memoryEligible(cards);
  const faceDown = settings.faceDown && canHide;
  const tiles = canHide && (
    <span className="seg-group match-tiles" role="group" aria-label="Tiles">
      {[false, true].map((down) => (
        <button
          key={String(down)}
          type="button"
          className={`seg-item${faceDown === down ? ' is-on' : ''}`}
          aria-pressed={faceDown === down}
          title={down ? 'Harder: flip two tiles at a time to find a pair' : 'Every tile shows'}
          onClick={() => updateSettings({ faceDown: down })}
        >
          {down ? 'Face down' : 'Face up'}
        </button>
      ))}
    </span>
  );
  const shared = { cards, onExit, random, tiles };
  return faceDown ? (
    <Memory {...shared} best={bestFaceDown} onFinish={(tenths) => onFinish(tenths, true)} />
  ) : (
    <Match {...shared} best={best} onFinish={(tenths) => onFinish(tenths, false)} />
  );
}
