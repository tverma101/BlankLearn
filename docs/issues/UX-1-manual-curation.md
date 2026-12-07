# UX-1: Let learners remove bad blanks and add missing ones

**Labels:** ux · **Scope:** next UX session · **Related:** ENG-2 to ENG-6

## Problem
Even a good heuristic picks some wrong pieces. Today the only fix is changing difficulty and regenerating, which reshuffles everything.

## Proposal
The engine already supports `overrides.include` and `overrides.exclude` (`src/core/types.ts`, `ManualOverrides`), and grading replays `generationInput`, overrides included.

- **Edit blanks** mode in the document:
  - Each blank gets a small "remove" control.
  - Clicking or selecting plain words blanks them.
- Each change regenerates with updated overrides, keeps answers for unchanged blanks (matched by range), and is undoable.
- Persist overrides with the session.

## Acceptance
- Removing a blank never reveals other answers.
- Grading still matches the visible exercise.
- Keyboard and screen-reader operable.
