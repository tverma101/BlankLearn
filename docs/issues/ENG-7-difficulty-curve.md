# ENG-7: Make the difficulty slider meaningful

**Labels:** engine, quality · **Depends on:** ENG-2 to ENG-6

## Problem
- **Gentle is not gentle:** difficulty 20 yields 17 blanks (8 per 100 words), every one answerable from visible text.
- **The top saturates:** difficulty 85 and 100 produce the identical 34 blanks, because the candidate pool runs out.
- **One knob does too much:** the slider changes density, phrase length, math, hint level and minimum score at once (`resolveDifficulty` in `src/core/select.ts`), so its effect is hard to predict.

## Proposal
- Define levels by *what* is tested, not only how much:
  - Gentle: top key terms only, with first-letter hints.
  - Focused: key terms plus definitions.
  - Demanding: adds numbers and multiword terms.
  - Expert: adds math and supporting terms, with no hints.
- Choose blanks by ranked key-fact coverage, then cap density, instead of filling to a per-100-words quota.
- When the passage is exhausted, say so in the UI (`TARGET_CLAMPED` already exists) rather than silently repeating the same set.

## Acceptance
- ENG-1 monotonicity holds, and each named level differs on every fixture.
- Gentle is ≤ 5 per 100 words with 0% visible answers.

## Status on main 847620c (2026-12-07)

**Open.** Monotonicity holds (0 violations) and Gentle stays under 5 blanks per 100 words, but the named levels are only UI labels over one density slider: counts are identical at Demanding/Expert (80/95) on acid-base (8/8) and spanish-preterite (4/4), and difficulty 10 produces 0 blanks on all eight fixtures.
