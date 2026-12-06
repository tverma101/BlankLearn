# PRD-8: Practice test

**Labels:** product, client · **Milestone:** M4 · **Depends on:** ENG-9, ENG-10, SEC-1 · **UX:** UX-5

## Problem
There is no exam-style check: a fixed set of mixed questions, answered without feedback, scored at the end.

## Proposal
- Options before starting: number of questions, question types, answer with term / definition / both. Sensible default: 20 or all cards, all types, answer with term.
- One paper, answered in any order, one submit. No feedback until submit.
- Results: score, time taken, each question marked with the right answer and the source sentence; `[retake missed]` builds a new paper from the missed cards only; `[new test]` re-seeds.
- Printable: a print stylesheet renders the paper and, separately, an answer sheet.
- Attempts saved with the set for PRD-4.

## Acceptance
- Submitting with blanks asks once ("4 unanswered — submit anyway?").
- Retake-missed contains exactly the missed cards.
- Print preview of a 20-question paper fits on A4/Letter without cut-off questions.
