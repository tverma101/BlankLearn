# BlankLearn

BlankLearn turns messy Markdown/LaTeX study feedback into interactive fill-in-the-gap recall practice.

It is designed around a narrow gap found in prior art: generic cloze tools exist, but most treat input as plain text. BlankLearn preserves structured Markdown and STEM notation while using deterministic lightweight rules rather than a hosted LLM.

## Features

- Paste Markdown tutor/teacher feedback.
- Render headings, bullets, emphasis, tables, code, and LaTeX math.
- Automatically blank key terms and definitions while leaving worked examples, sample problems, explanatory asides, document front matter, and code/math intact.
- Drop a blank when the same answer is still readable elsewhere (including in examples or headings), so every gap is actually a question.
- Difficulty slider controls how many of the safe, complete terms are blanked, plus math inclusion and hints; once phrases are enabled, complete terms up to four words are eligible.
- Long single-paragraph notes are subdivided for proportional blank density; answers are unique by default, with repeats available as an explicit option.
- Typed active recall with deterministic server-side grading.
- Edit blanks: remove a blank or blank any word or phrase; answers you typed are kept.
- Open .md, .txt, .pdf or .docx files; PDF and Word text is read in the browser.
- Study sets: cards are extracted from your notes (definitions, `Term: definition`
  lists, tables and bold key terms) and studied in five modes: notes (cloze),
  flashcards, learn, practice test and a timed match game.
- Edit, add and delete cards; import from a spreadsheet, Quizlet or Anki export;
  export as .csv, tab-separated text or a set backup.
- Spaced review: missed cards come back tomorrow, known ones 2, 4, 8 and 16 days later,
  across every set.
- A library of saved sets with honest progress (due today, memorized, recent
  scores, most-missed cards).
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

Early and local-first. Notes, flashcards, learn, practice tests, match, spaced
review, card editing and import, and the library work end to end. Remaining
engine work is planned in [`docs/ROADMAP.md`](docs/ROADMAP.md), with one GitHub issue per item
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
