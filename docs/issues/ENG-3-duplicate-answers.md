# ENG-3: One blank per answer by default

**Labels:** engine, quality · **Depends on:** ENG-1 · **Related:** ENG-2

## Problem
`allowRepeatAnswers` defaults to true (`src/core/select.ts`, `options.allowRepeatAnswers !== false`). At difficulty 55, 13 of 31 blanks repeat an earlier answer: `ATP` ×5, `respiration` ×3, `exergonic`/`endergonic` ×2 each. Later copies are free points, and they crowd out other facts.

## Proposal
- Default `allowRepeatAnswers` to false. Choose the occurrence with the best context: definition sentence > bold or emphasis > list item > plain prose.
- Let ENG-2's grouped-occurrence mode cover the case where several occurrences must all be hidden.

## Acceptance
- ENG-1 duplicate-answer rate is 0 by default, and the option still allows repeats when set explicitly.
