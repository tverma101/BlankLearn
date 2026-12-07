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
- Browser storage keeps notes, difficulty, blank edits (source ranges only),
  card ids, sorting, mastery levels, review boxes and due days, graded
  attempts (counts and missed card ids) and best scores. It also keeps the
  learner's own card edits and imported cards: that is text the learner typed
  or imported, like the notes, and it is sent with each study request so the
  server can rebuild the cards. Expected answers from grading are never stored.
- Spaced review checks typed answers with `/api/learn/answer`, like learn.
- PDF and Word files are read in the browser (pdf.js for PDF, the browser's
  own DecompressionStream and DOMParser for .docx). Nothing is uploaded, no
  OCR, no scripts in the PDF run (pdf.js does not evaluate PDF JavaScript and
  XFA is off), and files over 10 MB or zip entries over 20 MB unpacked are
  refused.
- Tests walk the generate, test and learn responses to check that no answer
  appears outside its allowed fields (`tests/core/study.test.ts`,
  `tests/server/study.test.ts`).
