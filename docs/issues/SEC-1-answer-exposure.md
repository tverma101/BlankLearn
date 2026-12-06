# SEC-1: Answer-exposure model for every mode

**Labels:** security, core, docs · **Milestone:** M4 · **Blocks:** ENG-9, PRD-8, PRD-9 · **Supersedes:** the invariant question in PRD-5

## Problem
The rule "never include correct answers in generate responses" was written for one mode: typing into blanks. New modes have to show answer text: choices, matching columns, flashcard backs. Without a written model each PR will bend the rule differently.

## Threat model (honest version)
The learner owns the notes, so this is not about stopping a determined cheat. It is about **not making the answer visible by accident**: in DevTools, the accessibility tree, autofill, the page title, or a recent-quizzes list. A learner who peeks should have to go looking.

## Proposal: one rule per mode
| Mode | What the client may receive | Answer key |
|---|---|---|
| Notes (cloze) | the passage with blanks, hint metadata | server only (today) |
| Test: written | the prompt | server only |
| Test: choice / true-false / matching | prompt and options, **unlabelled** and seeded-shuffled | server only; the paper never says which option is right |
| Learn | same as test, one question at a time | server only |
| Flashcards | both sides (the learner flips them) | n/a, self-graded |
| Match | pairs, needed for instant feedback | client; documented as a game mode |

- Add `docs/SECURITY_MODEL.md` with this table and the reasoning.
- Each generate endpoint gets a test that walks the JSON response and fails if any field equals an answer outside the allowed fields for its mode.

## Acceptance
- The document exists and is linked from `AGENTS.md` and the README.
- Response-walking tests exist for notes, test and learn.
