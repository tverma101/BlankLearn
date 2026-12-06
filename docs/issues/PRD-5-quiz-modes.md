# PRD-5: Quiz modes beyond typing every blank

> **Superseded** by [PRD-6](PRD-6-flashcards.md) (flashcards), [ENG-9](ENG-9-test-generator.md) and [PRD-8](PRD-8-test-mode.md) (choice questions in tests), and [SEC-1](SEC-1-answer-exposure.md) (the invariant question). The word bank was dropped from the UI on 2026-12-06. Kept for history.

**Labels:** product, core, security · **Depends on:** ENG-2, ENG-3

## Problem
Typing every answer is slow on phones and for long notes. Other formats help early recall.

## Proposal (in order)
1. **Flashcard / self-grade:** show the sentence with one blank, reveal on demand, and let the learner mark it right or wrong. The answer is fetched from `/api/grade` on reveal, so generate responses still carry no answers.
2. **Word bank:** pick from the exercise's own answers, shuffled with the seeded RNG. The bank lists answers *without* mapping them to blanks. This **changes the "no answers in generate" invariant**, so make it an explicit opt-in field and document the threat model in `docs/` first.
3. **Multiple choice:** three distractors from same-category terms in the same material. Same invariant change as the word bank.

## Acceptance
- Typed mode keeps its current guarantee and tests.
- Each mode that exposes answer text is opt-in, has a test proving it, and is documented.
- Deterministic: same input, config and seed give the same options in the same order.
