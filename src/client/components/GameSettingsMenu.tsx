import { useEffect, useId, useRef, useState } from 'react';
import { ROUND_SIZES, TIMER_SECONDS, type GameSettings } from '../gameShared';
import '../styles/gamesettings.css';

type Props = {
  settings: GameSettings;
  onChange: (patch: Partial<GameSettings>) => void;
  /** The game times each question, so seconds per question can be chosen. */
  perQuestion?: boolean;
  /** What one question is called in this game ("claim", "term"). */
  unit?: string;
  /** The game deals rounds of questions, so their length can be chosen. */
  rounds?: boolean;
  /** The game can pause for a break every few questions. */
  breaks?: boolean;
  /** Settings that only apply from the next round on, said in the panel. */
  nextRoundNote?: boolean;
  size?: 'sm' | 'md';
};

/** The quick switch every game shows: the timer, on or off, in plain words. */
export function TimerToggle({ settings, onChange, size = 'sm' }: Pick<Props, 'settings' | 'onChange' | 'size'>) {
  return (
    <button
      type="button"
      className={`btn btn-outline${size === 'sm' ? ' btn-sm' : ''}`}
      aria-pressed={settings.timer}
      onClick={() => onChange({ timer: !settings.timer })}
    >
      Timer: {settings.timer ? 'on' : 'off'}
    </button>
  );
}

function Choice<T extends number | boolean>({
  label,
  value,
  options,
  format,
  onPick
}: {
  label: string;
  value: T;
  options: readonly T[];
  format: (option: T) => string;
  onPick: (option: T) => void;
}) {
  return (
    <div className="gs-row" role="group" aria-label={label}>
      <span className="gs-label">{label}</span>
      <span className="gs-options">
        {options.map((option) => (
          <button
            key={String(option)}
            type="button"
            className={`gs-option${option === value ? ' is-on' : ''}`}
            aria-pressed={option === value}
            onClick={() => onPick(option)}
          >
            {format(option)}
          </button>
        ))}
      </span>
    </div>
  );
}

/**
 * Game settings: the timer and, where the game has them, seconds per
 * question, round length and breaks. One panel for every game; the choices
 * are remembered on this device and apply to every game.
 */
export default function GameSettingsMenu({ settings, onChange, perQuestion = false, unit = 'question', rounds = false, breaks = false, nextRoundNote = false, size = 'sm' }: Props) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      if (box.current && !box.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open]);
  return (
    <div
      className="gs"
      ref={box}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && open) {
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
          box.current?.querySelector<HTMLButtonElement>('.gs-open')?.focus();
        }
      }}
    >
      <button
        type="button"
        className={`btn btn-outline gs-open${size === 'sm' ? ' btn-sm' : ''}`}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((v) => !v)}
      >
        Settings
      </button>
      {open && (
        <div className="gs-panel" id={id} role="group" aria-label="Game settings">
          <Choice label="Timer" value={settings.timer} options={[false, true]} format={(on) => (on ? 'On' : 'Off')} onPick={(timer) => onChange({ timer })} />
          {perQuestion && (
            <Choice
              label={`Seconds per ${unit}`}
              value={settings.seconds}
              options={TIMER_SECONDS}
              format={(s) => `${s}s`}
              // Picking a time is asking for a timer.
              onPick={(seconds) => onChange({ seconds, timer: true })}
            />
          )}
          {rounds && (
            <Choice label={`${unit[0]!.toUpperCase()}${unit.slice(1)}s per round`} value={settings.roundSize} options={ROUND_SIZES} format={String} onPick={(roundSize) => onChange({ roundSize })} />
          )}
          {breaks && <Choice label="Break every 5" value={settings.breaks} options={[false, true]} format={(on) => (on ? 'On' : 'Off')} onPick={(b) => onChange({ breaks: b })} />}
          {nextRoundNote && rounds && <p className="meta gs-note">Round length applies from the next round.</p>}
        </div>
      )}
    </div>
  );
}
