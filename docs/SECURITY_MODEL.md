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

## Bring-your-own-key AI

The AI chat (`#/chat`) is optional and off until the learner adds a key. It
never touches the cloze engine, grading or answer keys.

- **The key lives in the tab's memory only** (`src/client/ai/keyStore.ts`),
  one per provider, so switching provider never sends one company's key to
  another. It is never written to localStorage, sessionStorage, cookies, the
  URL, a backup file or BlankLearn's server, and reloading the tab forgets it.
- **The browser calls the provider directly** (`src/client/ai/providers.ts`).
  BlankLearn's server does not proxy, log or see the key, prompts or replies.
  Keys go in request headers, never in URLs. Anthropic needs its
  `anthropic-dangerous-direct-browser-access` opt-in header for browser calls;
  that is set, because the key is the learner's own, in their own tab.
- **What is sent:** the conversation (the last 20 turns) and, only when the
  learner picks a set in "notes", that set's notes. Memory tricks also send the
  terms and definitions of the set's most-missed cards. Nothing is sent until
  the learner presses Send or a tool.
- **What is kept:** the conversation is saved in this browser
  (`blanklearn:chat:v1`), like notes, and is in backups. Provider error text is
  shown with any copy of the key replaced by `[your key]`, and errors are not
  saved.
- **Replies are untrusted text.** They render through react-markdown without
  raw HTML, links open in a new tab with `noopener`, and cards read from a reply
  go through the same card import path as a pasted list.
- Tests: `tests/client/ai.test.ts` and `tests/client/screens.test.tsx` check
  that the key is never in storage, cookies, the address or any `/api/` request.

## Saved data and backups

Everything is saved in localStorage under `blanklearn:` keys, not in cookies,
which would travel to the server with every request and hold only 4 KB.
Settings → "your data" downloads all of it as one JSON backup
(`blanklearn-backup-v1`). Restoring accepts only known BlankLearn keys,
replaces this browser's data after a confirm, and puts the old data back if
storage refuses the write. Because AI keys are never stored, they are never in a
backup.

