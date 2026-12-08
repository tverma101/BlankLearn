# Backlog: engine, UX and product

Each file here is the full write-up of a GitHub issue with the same ID in its
title. The plan that orders them is [`docs/ROADMAP.md`](../ROADMAP.md).

Historical baseline: `src/client/sample.ts`, `generateCloze`, algorithm at commit `ddfef25`. Current quality is measured by `npm run quality`: **89/138 key-fact recall (0.645)**, zero target violations, 8/8 monotonic fixtures, about 0.3 s.

Status on main `b793d1b` (2026-12-08): ENG-1 through ENG-4 completed; ENG-5 partial; ENG-6 and ENG-7 open; ENG-8 partial; REV-1 open only for the HTTP cap policy after PR #107 restored and CI-gated the 100 KiB budget.

| Difficulty | Blanks | Per 100 words | In headings | Answer visible elsewhere | Repeated answers |
|---:|---:|---:|---:|---:|---:|
| 0 | 9 | 4 | 3 | **9 of 9** | 4 |
| 20 | 17 | 8 | 3 | **17 of 17** | 9 |
| 45 | 26 | 12 | 4 | 18 | 13 |
| 55 | 31 | 14 | 4 | 19 | 13 |
| 85 | 34 | 19 | 5 | 22 | 13 |
| 100 | 34 | 22 | 5 | 22 | 13 |

"Answer visible elsewhere" counts blanks whose expected answer still appears,
as a whole word, in the unblanked text of the same exercise. Those blanks can
be answered by scanning the page rather than from memory.

## Order of work

1. [ENG-1](ENG-1-quality-benchmark.md): quality benchmark and metrics. **Done.**
2. [ENG-2](ENG-2-answer-leakage.md): don't blank answers that stay visible. **Done.**
3. [ENG-3](ENG-3-duplicate-answers.md): one blank per answer. **Done.**
4. [ENG-4](ENG-4-headings.md): stop blanking headings. **Done.**
5. [ENG-5](ENG-5-phrase-boundaries.md): phrase boundaries. **Partial:** boundary failures are zero, but `electron transport chain` is not selected.
6. [ENG-6](ENG-6-what-to-test.md): blank the facts, not the filler. **Open:** 89/138 recall against 0.80.
7. [ENG-7](ENG-7-difficulty-curve.md): difficulty curve. **Open:** named levels are not implemented.
8. [UX-1](UX-1-manual-curation.md): let learners remove and add blanks. **Done.**
9. [ENG-8](ENG-8-fact-extraction.md): extract facts and cards. **Partial:** cards ship, acceptance harness missing.

## Product and UX by milestone

| Milestone | Engine | Product | UX |
|---|---|---|---|
| M0 Harden | [REV-1](REV-1-round-one-fixes.md), [ENG-1](ENG-1-quality-benchmark.md) | | |
| M1 Better hiding | ENG-2 … ENG-7 | | [UX-1](UX-1-manual-curation.md) |
| M2 Study sets | [ENG-8](ENG-8-fact-extraction.md) | [PRD-1](PRD-1-file-upload.md), [PRD-2](PRD-2-library.md), [PRD-10](PRD-10-set-editor.md) | [UX-2](UX-2-first-screen.md) (done), [UX-3](UX-3-set-page.md) |
| M3 Flashcards | | [PRD-6](PRD-6-flashcards.md) | [UX-4](UX-4-flashcards.md) |
| M4 Tests | [SEC-1](SEC-1-answer-exposure.md), [ENG-9](ENG-9-test-generator.md), [ENG-10](ENG-10-answer-matching.md) | [PRD-8](PRD-8-test-mode.md) | [UX-5](UX-5-test.md) |
| M5 Learn and review | [ENG-11](ENG-11-learn-scheduler.md) | [PRD-7](PRD-7-learn-mode.md), [PRD-3](PRD-3-spaced-review.md), [PRD-4](PRD-4-progress.md) | [UX-6](UX-6-learn.md) |
| M6 Extras | | [PRD-9](PRD-9-match.md), PRD-1 phase 2 | |

[PRD-5](PRD-5-quiz-modes.md) is superseded by PRD-6, ENG-9, PRD-8 and SEC-1.

## Rules for every engine change

- Keep `src/core` deterministic, with no ML model or hosted AI. Small embedded word lists are fine.
- Bump `ALGORITHM_VERSION` whenever selection changes. Saved sessions replay `generationInput`, so grading must stay consistent with the exercise the learner sees.
- Never leak answers in generate responses. Never corrupt Markdown, code or math.
- Report ENG-1 metrics before and after each change in the PR.
