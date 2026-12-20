import type { ReactNode } from 'react';
import { formatTenths } from '../modes';
import type { GameSettings } from '../gameShared';
import { TimerToggle } from './GameSettingsMenu';
import { RulesButton } from './GameRules';

/** What both boards of Match (tiles face up, tiles face down) share around the tiles. */

type BarProps = {
  /** Time so far in tenths, shown while the timer is on. */
  tenths: number;
  found: number;
  pairs: number;
  /** The rest of the standing: "2 misses", "7 moves". */
  note: string | null;
  settings: GameSettings;
  onSettings: (patch: Partial<GameSettings>) => void;
  /** Tiles face up or face down. */
  tiles?: ReactNode;
  onExit?: () => void;
};

export function MatchBar({ tenths, found, pairs, note, settings, onSettings, tiles, onExit }: BarProps) {
  return (
    <div className="match-bar">
      <span className="match-standing">
        <span className="display-num match-time" aria-hidden="true">
          {settings.timer ? formatTenths(tenths) : `${found} / ${pairs}`}
        </span>
        <span className="meta">
          {settings.timer ? `${found} / ${pairs} pairs` : <><span className="sr-only">{found} / {pairs} </span>pairs</>}
          {note && ` · ${note}`}
        </span>
      </span>
      <span className="game-bar-actions">
        {tiles}
        <RulesButton game="match" />
        <TimerToggle settings={settings} onChange={onSettings} />
        {onExit && (
          <button type="button" className="btn btn-outline btn-sm match-exit" onClick={onExit}>
            Exit
          </button>
        )}
      </span>
    </div>
  );
}

type DoneProps = {
  /** Null when the round was played without the timer. */
  tenths: number | null;
  record: boolean;
  best: number | null;
  note: string;
  onAgain: () => void;
  onExit?: () => void;
  /** Choices for the next round. */
  children?: ReactNode;
};

export function MatchDone({ tenths, record, best, note, onAgain, onExit, children }: DoneProps) {
  return (
    <section className="match-intro card sheet" aria-label="Match">
      {tenths === null ? (
        <h3 className="card-title" role="status">
          All pairs matched.
        </h3>
      ) : (
        <>
          <p className="display-num" role="status">
            {formatTenths(tenths)}
          </p>
          <h3 className="card-title">{record ? 'New best time.' : `Best: ${formatTenths(best ?? tenths)}`}</h3>
        </>
      )}
      <p className="meta">{note}</p>
      {children && <div className="match-next">{children}</div>}
      <div className="card-foot">
        <button type="button" className="btn btn-primary" onClick={onAgain} autoFocus>
          Play again
        </button>
        {onExit && (
          <button type="button" className="btn btn-outline" onClick={onExit}>
            Done
          </button>
        )}
      </div>
    </section>
  );
}
