# PRD-3: Spaced review of missed blanks and cards

> **Scope widened (roadmap M5):** review items are facts (ENG-8), so missed cards from flashcards, learn and tests are scheduled alongside missed blanks. Self-graded flashcard results count at lower weight than typed answers. A due count appears in the rail as `review (n)`.

**Labels:** product, core · **Depends on:** PRD-2, ENG-3

## Problem
"Retry incorrect" only works inside one sitting. Nothing brings a missed term back tomorrow.

## Proposal
- Track a review item per *answer*, not per `blankId`. Blank ids change when the algorithm or difficulty changes. Key on material id plus normalised answer plus source range, and re-attach by range after regeneration.
- Schedule with a small deterministic Leitner scheduler (boxes 1, 2, 4, 8, 16 days) in `src/core` as a pure function `(history, now) => dueAt`. The caller passes `now`, so core stays free of wall-clock time.
- "Review" builds an exercise from due items across materials. It reuses `overrides.include`, so grading still replays an exact `generationInput`.

## Acceptance
- The scheduler is pure and unit-tested with fixed dates.
- A missed blank is due the next day, and a correct one moves up a box.
- Regenerating a material keeps the review history for answers that survive.
