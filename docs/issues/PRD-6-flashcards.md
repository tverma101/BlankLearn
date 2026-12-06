# PRD-6: Flashcards

**Labels:** product, client · **Milestone:** M3 · **Depends on:** ENG-8, PRD-2 · **UX:** UX-4

## Problem
Notes mode tests recall in context. Learners also want the quick drill: see a cue, think, flip, judge yourself.

## Proposal
- Cards come from the set (ENG-8 extraction plus learner edits, PRD-10).
- Flip, next, previous. Sort each card into **know** or **still learning**; at the end of a round, study the still-learning pile again.
- Options (a sub-option, like difficulty): front side (term / definition), shuffle (seeded, so a round can be resumed), starred only.
- Star a card from the flashcard or from the set's card list.
- Keyboard: Space flips, → know, ← still learning, S stars, Z undoes the last sort.
- Progress per set: cards known, saved with the set. Self-graded results feed PRD-3 at lower weight than typed answers.

## Acceptance
- Works with keyboard only and with a screen reader (the back is announced on flip).
- A round resumes after reload at the same card and order.
- Tests cover sorting, undo, starred-only and resume.
