import type { KeyboardEvent, ReactNode } from 'react';
import '../styles/play.css';

/** How one step of the round went: a square in the bar. */
export type Pip = 'done' | 'missed' | 'now' | 'todo';

/** More squares than this would crowd the bar; the count says it alone. */
const MAX_PIPS = 25;

/** The steps of a round as a row of squares; none when there are too many to tell apart. */
export function Pips({ pips }: { pips: readonly Pip[] }) {
  if (pips.length > MAX_PIPS) return null;
  return (
    <span className={`play-pips${pips.length > 12 ? ' is-many' : ''}`} aria-hidden="true">
      {pips.map((pip, i) => (
        <i key={i} className={pip === 'todo' ? undefined : `is-${pip}`} />
      ))}
    </span>
  );
}

type Props = {
  name: string;
  nameId?: string;
  onBack?: () => void;
  backLabel: string;
  pips?: readonly Pip[];
  /** Where the round stands: "2 of 6 pairs". Phones show the numbers alone. */
  count?: string;
  onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
  /** Whatever follows the name and count. */
  children?: ReactNode;
};

/** The one bar across the top of a study mode, a game or a quiz: back and the name, then how it stands. */
export default function PlayBar({ name, nameId, onBack, backLabel, pips, count, onKeyDown, children }: Props) {
  const [, lead = '', figures = count, unit = ''] = /^(\D*?)(\S+ of \S+)(.*)$/.exec(count ?? '') ?? [];
  return (
    <header className="play-bar" onKeyDown={onKeyDown}>
      <div className="play-back">
        {onBack && (
          <button type="button" aria-label={backLabel} title={backLabel} onClick={onBack}>
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true" focusable="false">
              <path d="M20 12H5M11.5 5.5L5 12l6.5 6.5" />
            </svg>
          </button>
        )}
        <h2 id={nameId}>{name}</h2>
      </div>
      {count && (
        <p className="play-count">
          {pips && <Pips pips={pips} />}
          <span>
            {lead && <span className="play-count-unit">{lead}</span>}
            {figures}
            {unit && <span className="play-count-unit">{unit}</span>}
          </span>
        </p>
      )}
      {children}
    </header>
  );
}
