# BlankLearn

BlankLearn turns messy Markdown/LaTeX study feedback into interactive fill-in-the-gap recall practice.

It is designed around a narrow gap found in prior art: generic cloze tools exist, but most treat input as plain text. BlankLearn preserves structured Markdown and STEM notation while using deterministic lightweight rules rather than a hosted LLM.

## Features

- Paste Markdown tutor/teacher feedback.
- Render headings, bullets, emphasis, tables, code, and LaTeX math.
- Automatically blank important words and phrases.
- Difficulty slider controls blank density, phrase length, math inclusion, and hints.
- Typed active recall with deterministic server-side grading.
- Manual include/exclude candidate overrides through the API.
- Study sets: cards are extracted from your notes (definitions, `Term: definition`
  lists, tables and bold key terms) and studied in five modes: notes (cloze),
  flashcards, learn, practice test and a timed match game.
- A library of saved sets with per-set progress (stars, mastery, best scores).
- Anki-style cloze export.
- Local-first, no giant ML model, no account system.

## Development

```bash
npm install
npm run dev
```

Then open http://localhost:5173. The API runs on http://localhost:4242.

## Verification

```bash
npm run typecheck
npm test
npm run build
```

## Project status

Early and local-first. Notes, flashcards, learn, practice tests, match and the
library work end to end. Spaced review across sets, card editing and PDF/Word
upload are still planned in [`docs/ROADMAP.md`](docs/ROADMAP.md), with one GitHub issue per item
(full write-ups in [`docs/issues/`](docs/issues/README.md)). Known open
findings from the first review are in `docs/REVIEW_ROUND_1.md` and tracked as
REV-1. Run it locally only; it is not hardened for a public deployment yet.

## API

- `GET /api/health`
- `POST /api/analyze`
- `POST /api/generate`
- `POST /api/grade`
- `POST /api/cards`, `POST /api/test`, `POST /api/test/grade`, `POST /api/learn/round`, `POST /api/learn/answer`

See [`docs/API.md`](docs/API.md) and the answer-exposure model in
[`docs/SECURITY_MODEL.md`](docs/SECURITY_MODEL.md).

The generate response intentionally omits correct answers. Grading replays deterministic generation server-side from the original generation input.
