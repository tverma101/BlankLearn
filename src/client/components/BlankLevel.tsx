/** How hard the blanks are: four named levels over the engine's 0–100 difficulty (ENG-7). */

export const LEVELS = [
  { id: 'gentle', label: 'Gentle', value: 15, hint: 'Top key terms only, first letters shown' },
  { id: 'focused', label: 'Focused', value: 35, hint: 'Key terms and definitions, lengths shown' },
  { id: 'demanding', label: 'Demanding', value: 60, hint: 'Adds numbers and quantities' },
  { id: 'expert', label: 'Expert', value: 90, hint: 'Adds math and supporting terms, no hints' }
] as const;
export type Level = (typeof LEVELS)[number];

/** The level a stored difficulty belongs to; older sets hold any number, split on the engine's level bands. */
export function levelFor(difficulty: number): Level {
  return LEVELS[difficulty < 25 ? 0 : difficulty < 45 ? 1 : difficulty < 75 ? 2 : 3];
}

type Props = { difficulty: number; disabled?: boolean; onChange: (difficulty: number) => void };

export default function BlankLevel({ difficulty, disabled, onChange }: Props) {
  const current = levelFor(difficulty);
  return (
    <div className="play-option blank-level">
      <span className="play-option-label" aria-hidden="true">
        How hard
      </span>
      <div className="play-option-values" role="radiogroup" aria-label="Difficulty">
        {LEVELS.map((level) => (
          <label key={level.id} className={level === current ? 'is-on' : undefined} title={level.hint}>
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
