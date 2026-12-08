# ENG-9: Generate a practice test from a set

**Labels:** engine, core · **Milestone:** M4 · **Depends on:** ENG-8, SEC-1, REV-1 (real `seed`)

## Problem
There is no way to get a mixed practice test: different question shapes, a chosen length, graded at the end.

## Proposal
`buildTest(cards, config, seed) => TestPaper` and `gradeTest(cards, config, seed, answers) => TestResult` in `src/core/test.ts`. The server exposes `POST /api/test` and `POST /api/test/grade`; grading replays the paper from the same inputs, as `/api/grade` does today.

```ts
type TestConfig = {
  count: number;                       // 1..min(cards, 50)
  types: Array<'written' | 'choice' | 'true-false' | 'matching'>;
  answerWith: 'term' | 'definition' | 'both';
};
```

- **Written:** show one side, type the other. Graded by ENG-10.
- **Choice:** 4 options. Distractors from the **same set and same kind**: numbers with numbers (same unit), terms with terms of similar length and capitalisation, definitions with definitions. Never an option equal (after normalisation) to the answer. Fewer than 4 cards → fall back to written.
- **True/false:** pair a cue with its own answer or a distractor (50/50 by seed). The statement reads naturally ("*Exergonic* — energy enters the process").
- **Matching:** up to 6 cues against shuffled answers, one group per paper.
- Question order and option order come from the seeded RNG. The paper carries no answer key (SEC-1).

## Acceptance
- Deterministic: same cards, config and seed give an identical paper.
- Property tests: every choice question has exactly one correct option, no duplicate options, and distractors of the same kind.
- A response-walking test proves the paper has no answer key.

## Status on main 847620c (2026-12-07)

**Closed; re-verified.** `buildTest` returns identical papers for the same cards/config/seed and different ids for different seeds; the paper JSON contains no answer or expected fields, and choice options are unique. `tests/core/study.test.ts` includes the SEC-1 answer-key walkthrough. Full suite 801 passed. Evidence: PR #79 (merge `07d2c53`) for the matching-paper fixes, plus the existing study tests.
