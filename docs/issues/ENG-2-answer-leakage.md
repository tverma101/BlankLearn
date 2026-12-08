# ENG-2: Don't blank answers that remain visible on the page

**Labels:** engine, quality · **Depends on:** ENG-1

## Problem
At low difficulty **every** blank's answer is still printed elsewhere in the exercise: 9 of 9 at difficulty 0, and 17 of 17 at 20. Example: blank 6 is `Exergonic`, while the heading right above it reads "Exergonic + catabolic…" and the rule of thumb repeats "exergonic and catabolic". The learner copies instead of recalling.

The repeated-term bonus (`repeatedBonus` in `src/core/candidates.ts`) makes this worse. It *rewards* terms that appear many times, and those are exactly the ones most likely to stay visible.

## Proposal
- After selection, compute visible text (everything not blanked). Drop or replace any blank whose normalised answer appears there as a whole word or phrase, including simple inflections (plural `-s`, case).
- For a repeated key term, choose deliberately:
  - (a) blank every occurrence and grade them as one group (one answer, several inputs), or
  - (b) blank the first defining occurrence only, and mask later mentions with a non-input placeholder.

  Start with (a) for 2–3 occurrences, and skip the term when it occurs more often.
- Turn the repeated-term bonus into a *topic signal*: it should raise the term's priority for its defining sentence, not for every mention.

## Acceptance
- ENG-1 visible-answer rate is 0% on all fixtures at all difficulties.
- No safety tests regress. `ALGORITHM_VERSION` is bumped.

## Status on main 847620c (2026-12-07)

**Closed.** `npm run quality` reports `visibleAnswerRate 0.000` at all 40 fixture-by-difficulty points (8 fixtures x 0/25/50/75/100). `npx vitest run tests/core/leaks.test.ts` -> 102 passed, including an `enzyme`/`enzymes` source where only `biological catalyst` is blanked. `ALGORITHM_VERSION` is `blanklearn-cloze-v36`; full suite 801 passed. Evidence: PR #102 (merge `847620c`).
