# UX-6: Learn screen

**Labels:** ux · **Milestone:** M5 · **Depends on:** PRD-7 · **Mockup:** `docs/mockups/roadmap/learn.png`

## Proposal
- One question in the column at a time, the prompt large, the answer area below (choice rows or a single input).
- Top: a four-segment rule showing how many cards are new / recognised / recalled / mastered, with counts. No per-question timer.
- After answering: a feedback strip under the question (green "right", or red with the answer and its context sentence), and `continue` (Enter). Typed answers get `[I was right]`.
- Round summary: what moved up, what was missed, `continue`.

## Acceptance
- The feedback strip is announced to screen readers (live region) and Enter always continues.
- Works on a 390px phone without horizontal scrolling.
