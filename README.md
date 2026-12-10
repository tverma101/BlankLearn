# BlankLearn

Paste your notes, get a study set. BlankLearn turns Markdown/LaTeX notes into
fill-in-the-blank practice, flashcards, learn rounds, practice tests, a match
game and spaced review, all in the browser with no account.

Generic cloze tools treat input as plain text. BlankLearn keeps headings,
tables, code and math intact and picks blanks with deterministic rules, so the
same notes always give the same set. AI is an optional extra that uses your own
key; nothing needs it.

**Website:** [tverma101.github.io/BlankLearn](https://tverma101.github.io/BlankLearn/)

## A quick tour

![Command palette: type to jump to any set, study mode, screen or setting](docs/screenshots/command-palette.png)

**⌘K / Ctrl+K** opens a command palette: type a few letters to jump to a set
in any mode ("cell fl" → Cell biology flashcards), a screen, a settings page or
an action.

![A set's home: six study modes, each named for the learning method behind it, and the set's progress](docs/screenshots/set-home.png)

Each set has a home with its six study modes, each named for the learning
method behind it, and honest progress: due today, memorized, recent scores and
the cards you miss most.

| | |
|---|---|
| ![Library with progress rings and a hover card](docs/screenshots/library-hover-card.png) | ![Dashboard with goal, streak, calendar and each set's progress](docs/screenshots/dashboard.png) |
| **Library**: a ring per set shows how much is memorized. Rest the pointer on a set for its stats and a shortcut into each mode. | **Dashboard**: today against your goal, streak, a four-week calendar, what to study next and every set's standing. |
| ![Deleting a set shows a toast with Undo](docs/screenshots/undo-toast.png) | ![Create with AI: choice cards and a searchable model picker](docs/screenshots/create-with-ai.png) |
| **Undo, not "are you sure?"**: deletes happen at once and a toast offers Undo, progress included. Tick several sets to merge, download or delete them together. | **Create with AI** (optional): pick what to make from cards that say what each is, and search your models by name. |

![Recall: type over your notes like a typing tutor, then write them from memory](docs/screenshots/recall-typing.png)

**Recall** (free recall): pick a part of your notes, read it, type over it
like a typing tutor (each letter turns solid, or red when it's wrong), then
hide it and write what you remember. Only what you left out comes back for the
next round.

![Ask AI proposing a new set: a card with the cards it will create and Create, Edit and Cancel](docs/screenshots/ask-ai-actions.png)

**Ask AI** (optional, your own key) can act on your library. Reads show as a
quiet line; anything that changes your sets waits on a card you can create,
edit or cancel, and a finished change can be undone for a minute.

On phones the destinations move to a bottom bar and the study buttons float
above it, within thumb reach. The app starts light; switch to dark from the
sidebar, or pick System in Settings to follow your device.

<p>
  <img src="docs/screenshots/phone-flashcards.png" alt="Flashcards on a phone with the sort buttons in a floating bar" width="260">
  <img src="docs/screenshots/phone-learn.png" alt="Learn mode on a phone with Continue in a floating bar" width="260">
  <img src="docs/screenshots/phone-library.png" alt="Library on a phone with two sets ticked and the bulk action bar" width="260">
</p>

![The library in the dark theme](docs/screenshots/library-dark.png)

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
  lists, tables and bold key terms) and studied in six modes, each built on a
  well-tested learning method: notes (cloze deletion), flashcards (active
  recall), learn (mastery learning), practice test (retrieval practice), a
  timed match game (speed drill) and recall (free recall: pick a part of your notes,
  read it, type over it like a typing tutor, then hide it and write what
  you remember; re-read only what you left out and rewrite until nothing is
  left; checked in the browser).
- Edit, add and delete cards; import from a spreadsheet, Quizlet or Anki export;
  export as .csv, tab-separated text or a set backup.
- Spaced review: missed cards come back tomorrow, known ones 2, 4, 8 and 16 days later,
  across every set, with sets interleaved so a sitting mixes topics.
- Optional Ask AI study actions (with your own key): make flashcards, explain
  simply, memory tricks, quiz me, teach it back (Feynman technique), ask me why
  (elaborative questioning) and a spaced study plan, from `/` or `+` in the
  composer.
- A library of saved sets with honest progress (due today, memorized, recent
  scores, most-missed cards), a progress ring per set, and a hover card with
  each set's stats and modes.
- Delete with Undo instead of confirm dialogs; tick several sets to merge them
  into one, download their notes, or delete them together.
- Anki-style cloze export.
- Dashboard: today's answers against a daily goal, study streak, a four-week
  calendar, what to study next and every set's standing, all worked out from
  saved results.
- A command palette (`⌘K` / `Ctrl+K`, or "Go to…" in the sidebar) for every
  set, study mode, screen, setting and action.
- Library search, a 25/5 focus timer in the sidebar, and every screen at its
  own address (`#/dashboard`, `#/create`, `#/settings/ai`, …).
- Phones get a bottom navigation bar, with flashcard and learn controls in a
  floating bar above it.
- Your work saves automatically in the browser (localStorage; no cookies, no
  account). Settings can download a backup of everything, restore it on another
  device, ask the browser to protect the data, or delete it all.
- Optional AI, bring your own key. Register connections in Settings → AI
  connections: OpenAI, Anthropic, Google Gemini, OpenRouter or any
  OpenAI-compatible server (Ollama, LM Studio, Groq…). Each connection can load
  its provider's model list, so you choose models from a searchable picker
  instead of typing names.
  - **Create with AI** (`#/create`): make flashcards, practice questions, study
    notes or memory tricks from a set or any topic. Cards open in an editor
    that flags terms the set already has; save them as a new set or add them
    to one. Study notes become a fill-in-the-blank set. Ask for changes
    ("shorter definitions") without starting over.
  - **Ask AI** (`⌘J` / `Ctrl+J`, on every screen): a side panel for questions
    about what you're studying. Answers can link straight to a set's
    flashcards, a test or review, and can draw: diagrams (Mermaid), charts
    (Vega-Lite), graphs of functions, and charts of your own progress taken
    from your saved data. Each visual can show its data or source, open
    large, or be saved as SVG. Flashcards have an "Explain card" button.
    With a provider that supports tools it can look at your sets, make a new
    set or add cards; each change shows as a card you approve, edit or
    cancel, and can be undone for a minute. Settings → Assistant actions can
    let chosen actions run without asking.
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

The landing page is the static `site/index.html`. The Pages workflow
(`.github/workflows/pages.yml`) publishes it with `docs/screenshots/` whenever
either changes on `main`.

## Verification

```bash
npm run typecheck
npm test
npm run quality        # deterministic cloze-quality benchmark and baseline gate
npm run build
```

The quality benchmark is documented in
[`docs/QUALITY_BENCHMARK.md`](docs/QUALITY_BENCHMARK.md).
`npm run benchmark:100k` reports generation timings for a synthetic 100 KiB
document on demand. Compare runs on the same machine when investigating
performance.

## Project status

Local-first and usable end to end: notes, flashcards, learn, practice tests,
match, spaced review, card editing and import, the library, the dashboard and
optional AI. Remaining work is tracked as
[GitHub issues](https://github.com/tverma101/BlankLearn/issues), with the plan
in the roadmap issues [#29](https://github.com/tverma101/BlankLearn/issues/29)
and [#59](https://github.com/tverma101/BlankLearn/issues/59). Known open
findings from the first review are in `docs/REVIEW_ROUND_1.md` and tracked as
REV-1.

## Self-hosting

To serve it as a website, build it and run the one Node server, which serves
both the page and the API:

```bash
npm run build
HOST=0.0.0.0 PORT=8080 npm start
```

Put it behind HTTPS, since browsers limit storage protection and some providers
to secure origins. Add rate limiting at the proxy too: the API has body-size and
complexity limits but no per-client rate limit yet (see REV-1).

### As a Worker

The API also runs as a Worker (`src/server/worker.ts`) that serves the same
routes as the Node server (one route table, `src/server/routes.ts`) and the
page from static assets. It keeps no state and needs no database, secrets or
variables. `npm run build` writes the page to `dist/` and the Worker to
`dist-worker/worker.js`; the deploy configs are
[`wrangler.jsonc`](wrangler.jsonc) and
[`freebuff-sites.json`](freebuff-sites.json). Add a rate-limiting rule in
front of it for the same reason as above.

GitHub Pages can host the landing page but not the app: it serves static files
only, and answer keys must stay on the server
([`docs/SECURITY_MODEL.md`](docs/SECURITY_MODEL.md)).

## API

- `GET /api/health`
- `POST /api/analyze`
- `POST /api/generate`
- `POST /api/grade`
- `POST /api/cards`, `POST /api/test`, `POST /api/test/grade`, `POST /api/learn/round`, `POST /api/learn/answer`

See [`docs/API.md`](docs/API.md) and the answer-exposure model in
[`docs/SECURITY_MODEL.md`](docs/SECURITY_MODEL.md).

The generate response intentionally omits correct answers. Grading replays deterministic generation server-side from the original generation input.
