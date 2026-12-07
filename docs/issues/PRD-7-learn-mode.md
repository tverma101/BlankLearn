# PRD-7: Learn mode

**Labels:** product, client · **Milestone:** M5 · **Depends on:** ENG-11 · **UX:** UX-6

## Problem
Flashcards rely on honest self-grading and tests are one-shot. Learners need a guided path that starts easy and ends with typed recall of every card.

## Proposal
- Rounds of 7 questions from ENG-11: choice for new cards, written once recognised.
- Immediate feedback after each answer: the right answer, the card's context sentence from the notes, `[I was right]` for typed answers (ENG-10).
- Round summary: progress through the four mastery levels and the terms missed this round. `[continue]` starts the next round.
- Learn state is saved with the set; leaving and returning resumes.

## Acceptance
- A set can be learned to completion with only the keyboard.
- Feedback never shows an answer before the learner submits (SEC-1).
