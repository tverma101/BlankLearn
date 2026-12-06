import type { BlankMetadata, GradeResult, HintLevel } from '../../core/types';

type WordBankProps = {
  blanks: readonly BlankMetadata[];
  gradeByBlankId: ReadonlyMap<string, GradeResult>;
  hintLevel: HintLevel;
  revealedHints: ReadonlySet<string>;
  onToggleHint: (blankId: string) => void;
  onFocusBlank: (blankId: string) => void;
  /** Fill a missed blank from the post-grading word bank (explicit click only). */
  onFillBlank?: (blankId: string, value: string) => void;
};

function hintText(blank: BlankMetadata, revealed: boolean, hintLevel: HintLevel): string {
  if (hintLevel === 'none') return '';
  const length = blank.hint.length || blank.displayLength;
  const parts: string[] = [];
  if (length > 0) parts.push(`${length} ${length === 1 ? 'character' : 'characters'}`);
  if (hintLevel === 'first-and-length' && revealed && blank.hint.firstLetter) {
    parts.push(`starts with “${blank.hint.firstLetter}”`);
  }
  return parts.join(' · ');
}

/**
 * Word bank & hints, driven purely by public blank metadata:
 * - before grading: jump-to-blank list with length (and optional first-letter) hints
 * - after grading: missed answers become tappable word-bank chips for retry
 * No answer is ever shown before the server has graded.
 */
export default function WordBank({
  blanks,
  gradeByBlankId,
  hintLevel,
  revealedHints,
  onToggleHint,
  onFocusBlank,
  onFillBlank
}: WordBankProps) {
  if (blanks.length === 0) return null;
  const missed = blanks
    .map((blank, i) => ({ blank, number: i + 1, result: gradeByBlankId.get(blank.blankId) }))
    .filter((entry) => entry.result && entry.result.status !== 'correct');

  return (
    <section className="wordbank" aria-labelledby="wordbank-heading">
      <h2 id="wordbank-heading">Word bank &amp; hints</h2>
      <p className="wordbank-intro">
        {missed.length > 0
          ? 'Tap a missed answer to place it, or jump back to a blank.'
          : 'Jump to any blank, or reveal its hint.'}
      </p>

      {missed.length > 0 && onFillBlank && (
        <div className="wordbank-chips" aria-label="Missed answers">
          {missed.map(({ blank, number, result }) => (
            <button
              key={blank.blankId}
              type="button"
              className="wordbank-chip"
              onClick={() => onFillBlank(blank.blankId, result!.expected)}
              aria-label={`Place “${result!.expected}” in blank ${number}`}
            >
              {result!.expected}
            </button>
          ))}
        </div>
      )}

      <ol className="wordbank-list">
        {blanks.map((blank, i) => {
          const number = i + 1;
          const result = gradeByBlankId.get(blank.blankId);
          const revealed = revealedHints.has(blank.blankId);
          const hasFirstLetter = hintLevel === 'first-and-length' && Boolean(blank.hint.firstLetter);
          return (
            <li key={blank.blankId} className={`wordbank-item is-${result?.status ?? 'pending'}`}>
              <button
                type="button"
                className="wordbank-jump"
                onClick={() => onFocusBlank(blank.blankId)}
                aria-label={`Go to blank ${number}`}
              >
                <span className="wordbank-number" aria-hidden="true">
                  {number}
                </span>
                <span className="wordbank-meta">
                  {result ? (result.status === 'correct' ? 'Correct' : result.status === 'incorrect' ? 'Incorrect' : 'Unanswered') : `Blank ${number}`}
                  {hintText(blank, revealed, hintLevel) && <span className="wordbank-hint"> · {hintText(blank, revealed, hintLevel)}</span>}
                </span>
              </button>
              {hasFirstLetter && (
                <button
                  type="button"
                  className="wordbank-hint-btn"
                  onClick={() => onToggleHint(blank.blankId)}
                  aria-pressed={revealed}
                  aria-label={`${revealed ? 'Hide' : 'Reveal'} first-letter hint for blank ${number}`}
                >
                  {revealed ? 'Hide hint' : 'Hint'}
                </button>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
