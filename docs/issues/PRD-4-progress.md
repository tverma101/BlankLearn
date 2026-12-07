# PRD-4: Progress you can trust

**Labels:** product, client · **Depends on:** PRD-2, PRD-3

## Problem
After grading, the score disappears on the next paste. Learners can't see whether they're improving.

## Proposal
- Per material: accuracy over attempts as a small inline line, plus the terms missed most often.
- Overall: blanks due today and items mastered (box 5 or higher). No streaks, badges or confetti, which was rejected as bloat.
- Everything is derived from `attempts[]` in the library, with no separate counters that can drift.

## Acceptance
- Numbers match a recomputation from raw attempts (tested).
- Empty states say what to do next, not "No data".
