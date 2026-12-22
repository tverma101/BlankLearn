import { ROUND_SIZES, TIMER_SECONDS, type GameSettings } from '../gameShared';

/** One setting: its name, and every value it can take as a row of buttons. */
export function GameOption<T extends number | boolean | string>({
  label,
  value,
  options,
  format,
  off,
  onPick
}: {
  label: string;
  value: T;
  options: readonly T[];
  format: (option: T) => string;
  /** Values that cannot be picked now. */
  off?: (option: T) => boolean;
  onPick: (option: T) => void;
}) {
  return (
    <div className="play-option" role="group" aria-label={label}>
      <span className="play-option-label" aria-hidden="true">
        {label}
      </span>
      <span className="play-option-values">
        {options.map((option) => (
          <button key={String(option)} type="button" className={option === value ? 'is-on' : undefined} aria-pressed={option === value} disabled={off?.(option)} onClick={() => onPick(option)}>
            {format(option)}
          </button>
        ))}
      </span>
    </div>
  );
}

export const OFF_ON = [false, true] as const;
export const offOn = (on: boolean) => (on ? 'On' : 'Off');

/** The clock every game can play against: off until the learner asks for it. */
export function TimerOption({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  return <GameOption label="Timer" value={on} options={OFF_ON} format={offOn} onPick={(next) => next !== on && onChange(next)} />;
}

type Props = {
  settings: GameSettings;
  onChange: (patch: Partial<GameSettings>) => void;
  /** What one question is called in this game ("claim", "term"). */
  unit: string;
  /** A round is on: say which choices wait for the next one. */
  playing?: boolean;
};

/**
 * The choices of a game that asks questions one by one: the timer and its
 * seconds, round length and breaks. Remembered on this device for every game.
 */
export default function GameOptions({ settings, onChange, unit, playing = false }: Props) {
  return (
    <>
      <TimerOption on={settings.timer} onChange={(timer) => onChange({ timer })} />
      {/* Picking a time is asking for a timer. */}
      <GameOption label={`Seconds per ${unit}`} value={settings.timer ? settings.seconds : 0} options={TIMER_SECONDS} format={(s) => `${s}s`} onPick={(seconds) => onChange({ seconds, timer: true })} />
      <GameOption
        label={`${unit[0]!.toUpperCase()}${unit.slice(1)}s per round${playing ? ' (next round)' : ''}`}
        value={settings.roundSize}
        options={ROUND_SIZES}
        format={String}
        onPick={(roundSize) => onChange({ roundSize })}
      />
      <GameOption label="Break every 5" value={settings.breaks} options={OFF_ON} format={offOn} onPick={(breaks) => onChange({ breaks })} />
    </>
  );
}
