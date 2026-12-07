# PRD-2: A library of saved materials

**Labels:** product, client, storage · **Related:** PRD-3, UX-2

## Problem
`src/client/storage.ts` keeps exactly one session under `blanklearn:v1`. Pasting new notes discards the last quiz, so nothing can be revisited.

## Proposal
- Store many materials: `{ id, title, sourceMarkdown, createdAt, difficulty, generationInput, exercise, attempts[] }`. Use IndexedDB because localStorage is about 5 MB and synchronous. Keep the same validate-or-drop parsing as `parsePersistedSession`.
- Migrate an existing `blanklearn:v1` session into the library once, then remove the key.
- Library view: title, source (pasted or file name), blank count, last score, and actions to study, rename and delete. Delete asks for confirmation.
- Export and import the library as JSON so local-only data can be backed up.
- If `ALGORITHM_VERSION` changed since save, regenerate on open and say so instead of silently dropping the exercise.

## Acceptance
- Ten materials survive a reload. The old single session migrates and is not lost.
- Corrupt records are skipped and the rest still load.
- No server storage. Everything stays in the browser.
