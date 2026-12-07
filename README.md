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
- Dashboard: today's answers against a daily goal, study streak, a four-week
  calendar, what to study next and every set's standing, all worked out from
  saved results.
- Library search, a 25/5 focus timer in the sidebar, and every screen at its
  own address (`#/dashboard`, `#/create`, `#/settings/ai`, …).
- Your work saves automatically in the browser (localStorage; no cookies, no
  account). Settings can download a backup of everything, restore it on another
  device, ask the browser to protect the data, or delete it all.
- Optional AI, bring your own key. Register connections in Settings → AI
  connections: OpenAI, Anthropic, Google Gemini, OpenRouter or any
  OpenAI-compatible server (Ollama, LM Studio, Groq…). Each connection can load
  its provider's model list, so you choose models from a picker instead of
  typing names.
  - **Create with AI** (`#/create`): make flashcards, practice questions, study
    notes or memory tricks from a set or any topic. Cards open in an editor
    that flags terms the set already has; save them as a new set or add them
    to one. Study notes become a fill-in-the-blank set. Ask for changes
    ("shorter definitions") without starting over.
  - **Ask AI** (`⌘J` / `Ctrl+J`, on every screen): a side panel for questions
    about what you're studying. Answers can link straight to a set's
    flashcards, a test or review. Flashcards have an "Explain card" button.
  - Keys stay in the tab's memory only and the browser calls the provider
    directly; see
    [`docs/SECURITY_MODEL.md`](docs/SECURITY_MODEL.md#bring-your-own-key-ai).
- Local-first, no giant ML model, no account system. The cloze engine never
  uses AI; AI is an optional extra that needs your own key.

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
REV-1. 
To serve it as a website, build it and run the one Node server, which serves
both the page and the API:

```bash
npm run build
HOST=0.0.0.0 PORT=8080 npm start
```

Put it behind HTTPS, since browsers limit storage protection and some providers
to secure origins. Add rate limiting at the proxy too: the API has body-size and
complexity limits but no per-client rate limit yet (see REV-1).

## API

- `GET /api/health`
- `POST /api/analyze`
- `POST /api/generate`
- `POST /api/grade`
- `POST /api/cards`, `POST /api/test`, `POST /api/test/grade`, `POST /api/learn/round`, `POST /api/learn/answer`

See [`docs/API.md`](docs/API.md) and the answer-exposure model in
[`docs/SECURITY_MODEL.md`](docs/SECURITY_MODEL.md).

The generate response intentionally omits correct answers. Grading replays deterministic generation server-side from the original generation input.
