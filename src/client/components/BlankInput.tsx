import type { KeyboardEvent } from 'react';
import type { BlankMetadata, GradeStatus } from '../../core/types';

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
  disabled?: boolean;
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
  disabled = false,
  onChange,
  onEnterNext
}: BlankInputProps) {
  const hintLength = metadata?.hint.length ?? metadata?.displayLength ?? 0;
  const chars = Math.max(hintLength || value.length || 6, 4);
  const widthCh = Math.min(Math.max(chars + 1, 7), 30);
  const inputId = `blank-${blankId}`;
  const describedBy = expected ? `${inputId}-feedback` : undefined;
  const statusWord =
    state === 'correct' ? 'correct' : state === 'incorrect' ? 'incorrect' : state === 'unanswered' ? 'not answered' : undefined;

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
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
        disabled={disabled}
        onChange={(event) => onChange(blankId, event.target.value)}
        onKeyDown={handleKeyDown}
        onClick={(event) => event.stopPropagation()}
        placeholder={state === 'correct' ? '' : 'type here'}
        aria-label={`Blank ${number}${statusWord ? `, ${statusWord}` : ''}`}
        aria-invalid={state === 'incorrect' || state === 'unanswered' ? true : undefined}
        aria-describedby={describedBy}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        style={{ width: `${widthCh}ch` }}
      />
      {state === 'correct' && (
        <span className="blank-mark" aria-hidden="true">
          ✓
        </span>
      )}
      {expected && (state === 'incorrect' || state === 'unanswered') && (
        <span className="blank-expected" id={`${inputId}-feedback`}>
          <span className="sr-only">Answer: </span>
          <span aria-hidden="true">→</span>
          {expected}
        </span>
      )}
    </span>
  );
}
