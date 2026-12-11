/** How hard the blanks are: three plain choices over the engine's 0–100 difficulty. */

export const LEVELS = [
  { id: 'easy', label: 'Easy', value: 25, hint: 'Fewer blanks, first letters shown' },
  { id: 'medium', label: 'Medium', value: 45, hint: 'Key terms, lengths shown' },
  { id: 'hard', label: 'Hard', value: 80, hint: 'More blanks, no hints' }
] as const;
export type Level = (typeof LEVELS)[number];

export const DEFAULT_DIFFICULTY = 45;

/** The level a stored difficulty belongs to; older sets hold any number, split where the engine's hints change. */
export function levelFor(difficulty: number): Level {
  return LEVELS[difficulty <= 33 ? 0 : difficulty <= 66 ? 1 : 2];
}

type Props = { difficulty: number; disabled?: boolean; onChange: (difficulty: number) => void };

export default function BlankLevel({ difficulty, disabled, onChange }: Props) {
  const current = levelFor(difficulty);
  return (
    <div className="blank-level">
      <div className="seg-group" role="radiogroup" aria-label="Difficulty">
        {LEVELS.map((level) => (
          <label key={level.id} className={`seg-item${level === current ? ' is-on' : ''}`} title={level.hint}>
            <input
              type="radio"
              name="blank-level"
              className="sr-only"
              checked={level === current}
              // Stays focusable while the new blanks load, so arrow keys keep working.
              aria-disabled={disabled || undefined}
              onChange={() => {
                if (!disabled) onChange(level.value);
              }}
            />
            {level.label}
          </label>
        ))}
      </div>
      <span className="meta blank-level-hint">{current.hint}</span>
    </div>
  );
}
