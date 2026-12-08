# ENG-1: Cloze quality benchmark and metrics

**Labels:** engine, testing · **Blocks:** ENG-2 to ENG-7

## Problem
Tests check safety (Markdown, math, no answer leakage in responses, determinism) but nothing measures whether the blanks are *good study material*. Engine tuning is guesswork.

## Proposal
- Add `tests/quality/fixtures/*.md`: about 8 real feedback passages from different subjects (biology, chemistry with units, maths with LaTeX, history, programming with code spans, language learning). Each has a sidecar listing the **key facts** a tutor would test and the **must-not-blank** spans.
- Add `src/core/quality.ts` (pure function) and `npm run quality`. It prints a table per fixture and difficulty (0/25/50/75/100):
  - **visible-answer rate**: blanks whose answer appears unblanked elsewhere (target 0%).
  - **duplicate-answer rate**: share of blanks repeating an earlier answer.
  - **heading blanks**: count of blanks inside headings.
  - **phrase-boundary failures**: phrase answers that end in a verb, function word or dangling modifier.
  - **key-fact recall**: share of labelled key facts that are blanked at difficulty ≥ 50.
  - **filler rate**: share of blanks on generic words (`means`, `process`, `released`).
  - **monotonicity**: blank count rises strictly with difficulty until the passage runs out of candidates.
- Snapshot the metrics. CI fails if a metric regresses beyond a tolerance.

## Acceptance
- `npm run quality` runs in under 2 seconds with deterministic output.
- The baseline numbers for the current engine are committed, so later issues can show deltas.

## Status on main 847620c (2026-12-07)

**Closed.** `npm run quality` -> `QUALITY GATE: PASS`, runtime 184 ms, 8 fixtures x difficulties 0/25/50/75/100, deterministic JSON across repeated reports. `tests/quality/baseline.json` is committed at `blanklearn-cloze-v36`, and CI runs the same gate. Full suite: 801 passed. Evidence: PR #95 (merge `724c6cb`).
