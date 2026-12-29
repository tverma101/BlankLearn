import { useState } from 'react';
import type { StudyCard } from '../../core/facts';
import { memoryEligible } from '../games';
import { useGameSettings } from '../gameShared';
import Match from './Match';
import Memory from './Memory';
import OptionPair, { pic } from './OptionPair';

/** Six tiles: showing what is on them, or with two of them turned over. */
const board = (down: boolean) =>
  pic(
    [0, 1, 2, 3, 4, 5].map((i) => {
      const x = 27 + (i % 3) * 23;
      const y = 8 + Math.floor(i / 3) * 20;
      const up = !down || i === 1 || i === 3;
      return (
        <g key={i}>
          <rect x={x} y={y} width="20" height="17" className={`mp-edge ${up ? 'mp-paper' : 'mp-ink'}`} />
          {up && <path d={`M${x + 4} ${y + 6.5}h12M${x + 4} ${y + 11}h8`} className="mp-mark" />}
        </g>
      );
    })
  );
const FACE_UP = board(false);
const FACE_DOWN = board(true);

type Props = {
  cards: readonly StudyCard[];
  /** Best times for this set, in tenths of a second: the two boards are not comparable, so each keeps its own. */
  best: number | null;
  bestFaceDown: number | null;
  onFinish: (tenths: number, faceDown: boolean) => void;
  onExit?: () => void;
  /** Called once when a round finishes, timed or not. */
  onPlayed?: () => void;
  random?: () => number;
};

/**
 * Match, with the one choice that makes it harder: tiles face up, or face
 * down so the pairs have to be found from memory. (These were two games,
 * Match and Memory; the old #/set/<id>/memory address opens this one face down.)
 * The choice is in the game's settings, remembered on this device; changing it
 * goes back to the start screen, so the settings stay open across the switch.
 */
export default function MatchGame({ cards, best, bestFaceDown, onFinish, onExit, onPlayed, random }: Props) {
  const [settings, updateSettings] = useGameSettings();
  const canHide = memoryEligible(cards);
  const faceDown = settings.faceDown && canHide;
  const panel = useState(false);
  const tiles = canHide && (
    <OptionPair
      legend="Tiles"
      options={[
        { on: !faceDown, pick: () => updateSettings({ faceDown: false }), title: 'Face up', hint: 'Every tile shows', picture: FACE_UP },
        { on: faceDown, pick: () => updateSettings({ faceDown: true }), title: 'Face down', hint: 'Find the pairs from memory', picture: FACE_DOWN }
      ]}
    />
  );
  const shared = { cards, onExit, onPlayed, random, tiles, panel };
  return faceDown ? (
    <Memory {...shared} best={bestFaceDown} onFinish={(tenths) => onFinish(tenths, true)} />
  ) : (
    <Match {...shared} best={best} onFinish={(tenths) => onFinish(tenths, false)} />
  );
}
