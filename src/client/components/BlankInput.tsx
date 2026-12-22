import type { KeyboardEvent } from 'react';
import type { BlankMetadata, GradeStatus, HintLevel } from '../../core/types';

export type BlankVisualState = 'idle' | 'correct' | 'incorrect' | 'unanswered';

export function visualStateFor(status: GradeStatus | undefined): BlankVisualState {
  if (status === 'correct') return 'correct';
  if (status === 'incorrect') return 'incorrect';
  if (status === 'unanswered') return 'unanswered';
  return 'idle';
}

type BlankInputProps = {
  blankId: string;
  /** 1-based position in the document, for labels. */
  number: number;
  metadata?: BlankMetadata;
  value: string;
  state: BlankVisualState;
  expected?: string;
  locked?: boolean;
  hintLevel: HintLevel;
  onChange: (blankId: string, value: string) => void;
  onEnterNext?: (current: HTMLInputElement) => void;
};

export default function BlankInput({
  blankId,
  number,
  metadata,
  value,
  state,
  expected,
  locked = false,
  hintLevel,
  onChange,
  onEnterNext
}: BlankInputProps) {
  const hintLength = hintLevel === 'none' ? 0 : metadata?.hint.length ?? metadata?.displayLength ?? 0;
  const chars = Math.max(hintLength || value.length || 6, 4);
  const baseCh = hintLevel === 'none' ? 12 : Math.min(Math.max(chars + 1, 7), 30);
  // With length hints shown, grow to fit longer typed text so it isn't clipped.
  // With hints off, widths stay uniform by design.
  const widthCh = hintLevel === 'none' ? baseCh : Math.min(Math.max(baseCh, value.length + 1), 30);
  // Marked empty: the answer stands beside it, so the blank only needs room to start typing.
  const width = state === 'unanswered' && !value ? 4 : widthCh;
  // Gentle shows the first letter in the blank itself (the old word bank's "A" toggle).
  const firstLetterHint = hintLevel === 'first-and-length' ? metadata?.hint.firstLetter ?? '' : '';
  const inputId = `blank-${blankId}`;
  const describedBy = expected ? `${inputId}-feedback` : undefined;
  const statusWord =
    state === 'correct' ? 'correct' : state === 'incorrect' ? 'incorrect' : state === 'unanswered' ? 'not answered' : undefined;

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const composing = event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229;
    if (event.key === 'Enter' && !composing) {
      event.preventDefault();
      onEnterNext?.(event.currentTarget);
    }
  };

  return (
    <span
      className={`blank-wrap blank-${state}`}
      data-blank-input="true"
      data-blank-id={blankId}
      data-state={state}
    >
      <span className="blank-number" aria-hidden="true">
        {number}
      </span>
      <input
        id={inputId}
        className={`blank-input is-${state}`}
        type="text"
        value={value}
        readOnly={locked}
        data-locked={locked ? 'true' : undefined}
        onChange={(event) => onChange(blankId, event.target.value)}
        onKeyDown={handleKeyDown}
        onClick={(event) => event.stopPropagation()}
        // No generic "type here": the shaded, numbered field already reads as an input,
        // and 20+ repeats were noise (and clipped in short blanks). Only real hints show.
        placeholder={state === 'correct' || !firstLetterHint ? undefined : `${firstLetterHint}…`}
        aria-label={`Blank ${number}${statusWord ? `, ${statusWord}` : ''}`}
        aria-invalid={state === 'incorrect' || state === 'unanswered' ? true : undefined}
        aria-describedby={describedBy}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        style={{ width: `${width}ch` }}
      />
      {expected && (
        <span className="blank-expected" id={`${inputId}-feedback`}>
          <span className="sr-only">{state === 'correct' ? 'Correct spelling: ' : 'Answer: '}</span>
          {expected}
        </span>
      )}
    </span>
  );
}
