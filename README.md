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

This checkout is a paused pre-publication checkpoint. See `docs/PAUSED_STATE.md` for exact verification/resume state and `docs/REVIEW_ROUND_1.md` for the consolidated first adversarial review.

## API

- `GET /api/health`
- `POST /api/analyze`
- `POST /api/generate`
- `POST /api/grade`

The generate response intentionally omits correct answers. Grading replays deterministic generation server-side from the original generation input.
