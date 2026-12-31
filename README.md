# BlankLearn

**[Open BlankLearn](https://blanklearn.blanklearn.workers.dev/)**

BlankLearn turns your notes into practice. Paste them, drop in a PDF or snap a
photo, and the key terms become blanks, flashcards, tests and games that come
back just before you'd forget them. It's free and open source, and your notes
stay in your browser unless you sign in to sync them between your devices.

[![The BlankLearn film: 27 seconds](site/film.jpg)](https://tverma101.github.io/BlankLearn/blanklearn.mp4)

Generic cloze tools treat input as plain text. BlankLearn keeps headings,
tables, code and math intact and picks blanks with deterministic rules, so the
same notes always give the same set. AI is an optional extra that uses your own
key; nothing needs it.

## A quick tour

![Command palette: type to jump to any set, study mode, screen or setting](docs/screenshots/command-palette.png)

**⌘K / Ctrl+K** opens a command palette: type a few letters to jump to a set
in any mode ("cell fl" → Cell biology flashcards), a screen, a settings page or
an action.

![The Study page: study modes and games, each pictured by a close-up of its own screen, with the set's scores](docs/screenshots/study-page.png)

**Notes** keeps your notes, photos and presentations, in folders. **Study** has
your sets and quizzes and everything you do with them: take a quiz, or pick a set
or a note and its ten study modes and games are on one page, with honest progress once you
have started: due today, memorized, recent scores and the cards you miss most.

![Match with the tiles face down: two pairs found](docs/screenshots/memory-game.png)

**Match**: pair each term with its definition, with the tiles face up or face
down. Face down is the memory version: flip two at a time and find all the
pairs in as few moves as you can. Arrow keys move between tiles, and the timer
is off until you turn it on.

| | |
|---|---|
| ![Sets and quizzes with progress rings and a hover card](docs/screenshots/library-hover-card.png) | ![Dashboard with goal, streak, calendar and each set's progress](docs/screenshots/dashboard.png) |
| **Sets and quizzes**: a ring per set shows how much is memorized. Rest the pointer on a set for its stats and a button to study it. | **Dashboard**: today against your goal, streak, a four-week calendar, what to study next and every set's standing. |
| ![Deleting a set shows a toast with Undo](docs/screenshots/undo-toast.png) | ![Ask AI: picture tiles to start a study pack, flashcards, a quiz, notes or slides](docs/screenshots/create-with-ai.png) |
| **Undo, not "are you sure?"**: deletes happen at once and a toast offers Undo, progress included. Tick several sets to merge, download or delete them together. | **Ask AI makes** (optional): one tap in Ask AI makes notes, flashcards, a quiz, a presentation and memory tricks, saved through tools alongside the thing you started from. |

![Recall: type over your notes like a typing tutor, then write them from memory](docs/screenshots/recall-typing.png)

**Recall** (free recall): pick a part of your notes, read it, type over it
like a typing tutor (each letter turns solid, or red when it's wrong), then
hide it and write what you remember. Only what you left out comes back for the
next round.

![Ask AI: its work log, then a quiz to answer right in the chat](docs/screenshots/ask-ai-chat.png)

**Ask AI** (optional, your own key) is a full page, with past chats behind
History and in Search. It shows what it's doing as it works (thinking, then each tool it
used) and can quiz you right in the chat, or offer choices you tap so it makes
the thing you picked. It can make notes, flashcards, quizzes, presentations
and folders for you, including multi-chapter jobs in one batch. It saves as it
goes, every change can be undone together, and it can't delete anything.

| | |
|---|---|
| ![Ask AI after making a note and a quiz, each with Open and Undo](docs/screenshots/ask-ai-actions.png) | ![Slides drawn in the chat, ready to present, print or save](docs/screenshots/ask-ai-slides.png) |
| **Every change has Open and Undo**, so nothing the AI makes is a surprise. | **Slides, posters and concept maps** drawn in the chat. Present full screen, print, or save a deck to Notes. |

![A saved presentation: rename it, file it in a folder, pick its colours, present or print it](docs/screenshots/presentation.png)

**Presentations** sit under your notes, in the same folders. Rename
one, move it to a folder, change its colours, present it full screen, print it
or save it as a PDF, download it as a PowerPoint file, or ask the AI to improve
it or quiz you on it. In PowerPoint the text, tables and simple charts stay
editable; diagrams and graphs become pictures. **Make a presentation** on a
note's page turns its headings into slides, on this device and with no AI.

On phones the destinations move to a bottom bar. A study mode or game takes the
whole screen instead, with its buttons within thumb reach and a menu at the top
right for everything else. The app starts light; switch to dark from the
gear at the top right (or More on a phone), or pick System in Settings to follow your device.

<p>
  <img src="docs/screenshots/phone-flashcards.png" alt="Flashcards on a phone: the answer, with Again, Hard, Good and Easy under it" width="260">
  <img src="docs/screenshots/phone-learn.png" alt="Learn on a phone after a miss: the right answer in green, and Continue" width="260">
  <img src="docs/screenshots/phone-library.png" alt="Sets and quizzes on a phone with two sets ticked and the bulk action bar" width="260">
</p>

![Notes in the dark theme: folders, then notes as cards, then presentations](docs/screenshots/library-dark.png)

## Features

- Paste Markdown tutor/teacher feedback.
- Render headings, bullets, emphasis, tables, code, and LaTeX math.
- Automatically blank key terms and definitions while leaving worked examples, sample problems, explanatory asides, document front matter, and code/math intact.
- Drop a blank when the same answer is still readable elsewhere (including in examples or headings), so every gap is actually a question.
- Easy, Medium and Hard control how many of the safe, complete terms are blanked, plus math inclusion and hints; once phrases are enabled, complete terms up to four words are eligible.
- Long single-paragraph notes are subdivided for proportional blank density; answers are unique by default, with repeats available as an explicit option.
- Typed active recall with deterministic server-side grading.
- Edit blanks: remove a blank or blank any word or phrase; answers you typed are kept.
- **Add sources**: give it everything at once. Drop files, whole folders or a
  zip on Home, Study or Notes, or pick them: .pdf, .docx, .pptx, .md, .txt,
  photos and screenshots, card lists (.csv, .tsv) and Anki decks. Folders are
  kept, a document too long for one set is split at its headings, and it is all
  read in the browser.
- Photos and scanned PDFs sit in a folder like any other source. Ask AI can look
  at them there, and **Turn into text** has your own AI model write the words
  under each picture, so every study mode and game works from them.
- Study sets: cards are extracted from your notes (definitions, `Term: definition`
  lists, tables and bold key terms) and studied in five modes, each built on a
  well-tested learning method: notes (cloze deletion), flashcards (active
  recall), learn (mastery learning), practice test (retrieval practice) and
  recall (free recall: pick a part of your notes, read it, type over it like a
  typing tutor, then hide it and write what you remember; re-read only what
  you left out and rewrite until nothing is left; checked in the browser).
- Five games on the same cards, full width: match (tiles face up or face
  down, with an optional timer), true or false, a crossword (with Hint and Show
  word), assemble (put a definition's pieces back in order) and sort (put each
  term under the heading it came from, when your notes have two or more). Misses feed Review. Each
  game shows its short rules the first time you play it; after that it starts
  straight away, with the rules one "How to play" tap away (the clock stops
  while they are open).
- One Study page for every mode and game: pick what to study (one note, set
  or presentation, several notes and sets ticked together, or a whole folder with its
  subfolders), and the modes and games follow it. Ticked notes and folders
  become one saved set, reused the next time you pick the same things. With
  an AI model connected, a box there asks it to write a clean set from the
  same pick.
- Edit, add and delete cards; import from a spreadsheet, Quizlet Export text
  (separators detected), an Anki `.apkg` deck (one set per deck, in folders),
  or an Obsidian/Notion Markdown zip (one note per file, long files split into parts, folders kept — a
  Google Doc comes in as a downloaded `.docx`); export as .csv,
  tab-separated text, an Anki `.apkg` deck or a set backup.
- Print cut-out cards (double-sided, lined up front to back), notes, and
  paper quizzes or practice tests with a separate answer sheet; save as PDF
  from the browser's print dialog. Quizzes also download as .csv.
- Spaced review: missed cards and missed quiz questions come back tomorrow, known ones
  2, 4, 8 and 16 days later, across every set and quiz, interleaved so a sitting mixes topics.
- Optional Ask AI study actions (with your own key): make flashcards, explain
  simply, memory tricks, quiz me, teach it back (Feynman technique), ask me why
  (elaborative questioning) and a spaced study plan, from `/` or `+` in the
  composer.
- Folders (and folders inside them) for notes, sets and quizzes. Write a plain
  note without making a set, or turn it into one later.
- Multiple-choice quizzes you can take, retake and edit.
- Presentations: save slides from Ask AI (or have it make them) into
  Notes, in folders like everything else. Present full screen, see speaker
  notes, print or save as PDF, download as PowerPoint, change their colours —
  or make one from a saved note, with no AI needed.
- Notes and study material kept apart: notes, photos and presentations on
  Notes; sets and quizzes on Study, with honest progress (due today, memorized,
  recent scores, most-missed cards), a progress ring per set, and a hover card
  with each set's stats.
- Delete with Undo instead of confirm dialogs; tick several sets to merge them
  into one, download their notes, or delete them together.
- Anki-style cloze export.
- Dashboard: today's answers against a daily goal, study streak, a four-week
  calendar, what to study next and every set's standing, all worked out from
  saved results.
- A command palette (`⌘K` / `Ctrl+K`, or Search in the top bar): what you
  used last and your folders, then by typing every
  set, study mode, screen, setting and action.
- Search on every list, a 25/5 focus timer (start it from the gear), and every screen at its
  own address (`#/dashboard`, `#/ask`, `#/settings/ai`, …).
- Phones get a bottom navigation bar, with flashcard and learn controls in a
  floating bar above it.
- Your work saves automatically in the browser (IndexedDB; no cookies, no
  account). Settings can download a backup of everything, restore it on another
  device, ask the browser to protect the data, or delete it all.
- Optional AI, bring your own key. Register connections in Settings → AI
  connections. Each one can load its provider's model list, so you choose
  models from a searchable picker instead of typing names.
  - No key needed: Kilo's free models, and Pollinations for short questions.
  - Free with your own key: Google Gemini, OpenRouter, Groq, Cohere, Requesty
    and Cloudflare Workers AI. Cloudflare doesn't allow direct browser
    requests, so it needs a small relay on your own Cloudflare account:
    [`cloudflare/ai-relay`](cloudflare/ai-relay/README.md).
  - Paid: OpenAI, Anthropic, DeepSeek, xAI, Mistral, Together, Fireworks and
    Cerebras.
  - On your computer: Ollama, LM Studio or any OpenAI-compatible server.

  Free tiers change, and some keep or train on what you send. Each connection
  says so.
  - **Ask AI** (`#/ask`, or `⌘J` / `Ctrl+J` beside what you're studying): the one
    AI place. One-tap chips (Everything, Flashcards, Quiz, Notes, Presentation
    and Memory tricks) make study material from a topic, pasted text, files, or
    an attached note, set, quiz, presentation or folder — the same choices wait
    on those pages as Make more buttons — and the agent saves it with its tools.
    Without a connection, the flow shows how to connect one. Answers can link
    straight to a set's flashcards, a test or review, and can
    draw: diagrams (Mermaid), charts (Vega-Lite), graphs of functions, charts
    of your own progress taken from your saved data, and things to play with:
    physics simulations, forces and circuits, molecules, balanced equations
    and a periodic table, geometry, matrices and probability, genetics, code
    traced line by line, logic tables, and worked steps, timelines and quick
    checks for any subject. Quizzes and cards can hold them too, along with
    code and math. It can also design slides, posters and concept maps. With
    a provider that supports tools it can search your library, read your cards
    and quizzes, find your weak spots, make notes, sets, quizzes,
    presentations and folders, add questions to a quiz, turn a quiz into
    flashcards, and move things; it can star cards and set your exam date,
    difficulty or daily goal, each with Undo. Prefer to approve each one?
    Settings → AI → "When AI saves something" → Ask me. The setting under it
    does the same for looking at what you saved.
  - In the chat: a work log (thinking, then each step), quizzes you answer in
    place and can save, choices you tap, and pictures or audio clips to attach
    or record for models that can see or hear them. Long chats are compacted
    so they stay fast, and your recent chats are in Search with everything else you used last.
  - **Memory** (Settings → AI → Memory): the AI can keep short notes about you
    and your studying across chats, and search past chats. Every entry can be
    edited or removed there, each AI change has Undo, and memory can be turned
    off for a single chat.
  - Your key is remembered on this device, encrypted (untick to forget it on
    reload), and syncs to your other devices if you sign in, locked so only they can open it. The browser calls
    the provider directly; see
    [`docs/SECURITY_MODEL.md`](docs/SECURITY_MODEL.md#bring-your-own-key-ai).
- Local-first, no giant ML model, no account system. The cloze engine never
  uses AI; AI is an optional extra you connect yourself.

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
in [`docs/ROADMAP.md`](docs/ROADMAP.md). Known open
findings from the first review are in `docs/REVIEW_ROUND_1.md` and tracked as
REV-1.

## Self-hosting

To serve it as a website, build it and run the one Node server, which serves
both the page and the API:

```bash
npm run build
HOST=0.0.0.0 PORT=8080 npm start
```

Put it behind HTTPS, since browsers limit storage protection, remembered AI keys
and some providers to secure origins (`localhost` counts as secure). Add rate limiting at the proxy too: the API has body-size and
complexity limits but no per-client rate limit yet (see REV-1).

### On Cloudflare (free)

`npm run build:cloudflare` writes a static site to `dist-cloudflare/` with the
study engine running in the visitor's browser. Cloudflare serves static files
free with no request limit, and notes are never sent to a BlankLearn server.

```bash
npx wrangler@4 login         # once
npm run preview:cloudflare   # optional: try it locally in Cloudflare's runtime
npm run deploy:cloudflare    # publishes to blanklearn.<your-subdomain>.workers.dev
```

To deploy on every push instead, connect the repository in the Cloudflare
dashboard (Workers & Pages → Create → Import a repository) with build command
`npm run build:cloudflare` and deploy command `npx wrangler deploy`. No
secrets, variables or database are needed. The config is
[`wrangler.jsonc`](wrangler.jsonc), and the response headers are in
[`cloudflare/_headers`](cloudflare/_headers).

Notes live in each visitor's browser for that exact address, so choose the
final domain before sharing the link: moving to another one later means
restoring from a backup file.

For optional Google sign-in on the Cloudflare build, see the
[Google sign-in setup](cloudflare/google-sign-in.md).

### As a Worker

The API also runs as a Worker (`src/server/worker.ts`) that serves the same
routes as the Node server (one route table, `src/server/routes.ts`) and the
page from static assets. It keeps no state and needs no database, secrets or
variables. `npm run build` writes the page to `dist/` and the Worker to
`dist-worker/worker.js`; the deploy configs are
[`wrangler.worker.jsonc`](wrangler.worker.jsonc) and
[`freebuff-sites.json`](freebuff-sites.json). Add a rate-limiting rule in
front of it for the same reason as above. On Cloudflare this needs the paid
Workers plan: building cards takes more than the free plan's 10 ms of CPU.

## API

- `GET /api/health`
- `POST /api/analyze`
- `POST /api/generate`
- `POST /api/grade`
- `POST /api/cards`, `POST /api/test`, `POST /api/test/grade`, `POST /api/learn/round`, `POST /api/learn/answer`

See [`docs/API.md`](docs/API.md) and the answer-exposure model in
[`docs/SECURITY_MODEL.md`](docs/SECURITY_MODEL.md).

The generate response intentionally omits correct answers. Grading replays deterministic generation server-side from the original generation input.
