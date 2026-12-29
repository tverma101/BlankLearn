import type { ReactNode } from 'react';
import { formatTenths } from '../modes';
import type { GameSettings } from '../gameShared';
import { TimerOption } from './GameOptions';
import { GameDone, type GameReady, type Pip } from './GameFrame';

/** What both boards of Match (tiles face up, tiles face down) share around the tiles. */
export type MatchBoardProps = {
  /** Leave the game for the Study page. */
  onExit?: () => void;
  /** Called once when a round finishes, timed or not. */
  onPlayed?: () => void;
  /** The "Face up / Face down" choice (MatchGame). */
  tiles?: ReactNode;
  /** Whether the settings are open; it outlives the switch between the boards. */
  panel?: readonly [open: boolean, setOpen: (open: boolean) => void];
};

export const pairPips = (found: number, pairs: number): Pip[] => Array.from({ length: pairs }, (_, i) => (i < found ? 'done' : i === found ? 'now' : 'todo'));

export const pairCount = (found: number, pairs: number) => `${found} of ${pairs} pairs`;

export const matchReady = (cards: GameReady['cards'], pairs: number, best: number | null, onStart: () => void): Pick<GameReady, 'cards' | 'numbers' | 'onStart'> => ({
  cards,
  numbers: [[pairs, 'pairs'], best === null ? null : [formatTenths(best), 'your best']],
  onStart
});

export function MatchOptions({ tiles, settings, onChange, children }: { tiles?: ReactNode; settings: GameSettings; onChange: (patch: Partial<GameSettings>) => void; children?: ReactNode }) {
  return (
    <>
      {tiles}
      {children}
      <TimerOption on={settings.timer} onChange={(timer) => onChange({ timer })} />
    </>
  );
}

type DoneProps = {
  /** Null when the round was played without the timer. */
  tenths: number | null;
  record: boolean;
  best: number | null;
  pairs: number;
  /** How it went: "2 misses", "7 moves". */
  note: string;
  onAgain: () => void;
  onExit?: () => void;
};

export function MatchDone({ tenths, record, best, pairs, note, onAgain, onExit }: DoneProps) {
  return tenths === null ? (
    <GameDone big={`${pairs} of ${pairs}`} title="All pairs matched." marks={pairPips(pairs, pairs)} note={note} onAgain={onAgain} onExit={onExit} />
  ) : (
    <GameDone big={formatTenths(tenths)} title={record ? 'New best time.' : `Best: ${formatTenths(best ?? tenths)}`} marks={pairPips(pairs, pairs)} note={`${pairs} pairs · ${note}`} onAgain={onAgain} onExit={onExit} />
  );
}
