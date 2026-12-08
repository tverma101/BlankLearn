# ENG-10: Fair answer matching for typed answers

**Labels:** engine, core · **Milestone:** M4 · **Depends on:** ENG-8

## Problem
Typed answers in tests and learn rounds are longer and freer than cloze blanks. Exact matching after normalisation marks obvious near-misses wrong ("mitocondria", "the Krebs cycle").

## Proposal
Extend `src/core/grade.ts` with a matcher shared by cloze, test and learn:
- **Typos:** Damerau–Levenshtein ≤ 1 for answers of 5–8 letters, ≤ 2 for 9+. Never for numbers, chemical formulas, math or answers under 5 letters. Result is `correct` with `typo: true`, and the UI shows the right spelling.
- **Alternatives** written in the card: `a / b`, `a; b`, `a or b` (only when the card was written that way).
- **Ignore** leading articles and parentheticals: `(aerobic) respiration` accepts `respiration`.
- **Override:** "I was right" turns a result correct and is recorded in the attempt (`overridden: true`), so progress can count it honestly.
- No synonyms from outside the notes.

## Acceptance
- A table-driven test of at least 60 cases, including must-reject cases (`ATP` ≠ `ADP`, `2` ≠ `3`, `H2O` ≠ `H2O2`).
- Existing cloze grading tests still pass unchanged.

## Status on main 847620c (2026-12-07)

**Closed; re-verified.** `matchTypedAnswer` accepts `mitochondria`/`mitocondria`, `aerobic / anaerobic`, `(aerobic) respiration`/`respiration`, and leading-article variants, while rejecting `ATP`/`ADP`, `H2O`/`H2O2`, and `2`/`3`. The formatting matrix in `tests/core/answer-formatting.test.ts` has 23 must-accept and 17 must-reject pairs (80 directional checks), and cloze grading still passes. Full suite 801 passed. Evidence: PR #100 (merge `d324a73`) plus the existing study matcher.
