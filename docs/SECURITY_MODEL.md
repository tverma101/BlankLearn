# Answer-exposure model (SEC-1)

The learner owns the notes, so BlankLearn does not try to stop a determined
cheat. It does try to never show an answer **by accident**: in the page, in
DevTools responses, in the accessibility tree, in the page title or in the
saved library. A learner who peeks should have to go looking.

| Mode | What the client receives | Answer key |
|---|---|---|
| Notes (cloze) | the passage with placeholders, blank metadata (ids, lengths, hints) | server only; `/api/grade` replays generation |
| Test: written | the prompt | server only; `/api/test/grade` rebuilds the paper from notes, config and seed |
| Test: choice, true/false, matching | prompt and options, unlabelled and seeded-shuffled | server only; the paper never says which option is right |
| Learn | one round of questions (prompt, and options for choice) | server only; `/api/learn/answer` checks each answer |
| Flashcards | both sides of every card (`/api/cards`) | none: self-graded |
| Match | term/definition pairs from `/api/cards` | client, by design: instant feedback is the game |

Rules that hold for every mode:

- Core stays deterministic: the client passes the seed, the server never reads
  the clock or randomness for generation.
- Browser storage keeps only notes, difficulty, card ids, sorting, mastery
  levels and best scores, never expected answers.
- Tests walk the generate, test and learn responses to check that no answer
  appears outside its allowed fields (`tests/core/study.test.ts`,
  `tests/server/study.test.ts`).
