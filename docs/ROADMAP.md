# Full-site plan: beat Quizlet

Goal: everything a learner can do in Quizlet or its main competitors, they can
do in BlankLearn, free, without being forced into one way of working.
Tracking issue: [#29](https://github.com/tverma101/BlankLearn/issues/29).

## Principles

1. **Nothing is forced.** Notes, sets, quizzes and folders stand alone. You can
   write a note and never make a set, or have AI make everything at once.
2. **AI can do all of it, and nothing needs it.** Whatever a screen can make,
   Ask AI can make too. The app still works fully with no key.
3. **No nagging.** No token counts, no spending prompts. Save, then offer Undo.
4. **The safe parts stay safe.** The rules in [`AGENTS.md`](../AGENTS.md) and
   [`SECURITY_MODEL.md`](SECURITY_MODEL.md) hold unless the owner changes them.

## Every feature, and where it stands

**Have** works today. **#n** is the issue that adds it. **Can't copy** says why.

### Making and keeping material

| Feature | Who has it | BlankLearn |
|---|---|---|
| Flashcard sets, edit, merge | Quizlet, Anki, Knowt, Brainscape | Have |
| Notes you can write and keep | Knowt, RemNote | Have |
| Notes become cards and blanks with no AI | nobody does this well | Have |
| Folders inside folders | Quizlet, Anki | Have |
| Saved multiple-choice quizzes | Quizlet, Kahoot | Have |
| PDF, Word, Markdown files | Quizlet, Knowt | Have |
| Math, code, tables, diagrams | RemNote | Have |
| Import `.apkg`, Notion, Obsidian, better Quizlet paste | Knowt, RemNote | Have; Anki media is skipped and listed |
| Images on cards, image occlusion, diagram labelling | Anki, Quizlet, RemNote | [#286](https://github.com/tverma101/BlankLearn/issues/286) |
| Print and export (worksheets, cards, quizzes) | Quizlet, Anki | Have |

### Studying

| Feature | Who has it | BlankLearn |
|---|---|---|
| Flashcards | all | Have |
| Learn (adaptive rounds) | Quizlet, Knowt | Have |
| Practice test (written, choice, true/false, matching) | Quizlet, Knowt | Have |
| Match, with tiles face up or face down | Quizlet | Have |
| Fill in the blanks from your own notes | Anki (by hand) | Have, automatic |
| Write it from memory (free recall) | none of these | Have |
| Spaced review across every set | Anki, RemNote | Have; FSRS and exam dates: [#284](https://github.com/tverma101/BlankLearn/issues/284) |
| Missed quiz questions come back | Quizlet | Have |
| Audio, read aloud, spelling | Quizlet, Anki | Have |
| Solo games (true or false, crossword, assemble, sort) | Quizlet, Blooket, Gizmo | Have; Arcade, Blocks, Bond Lab and Helix were retired as more game than study |
| Streaks, goals, calendar | Quizlet, Gizmo | Have |
| Finding every way to study, without hunting through a set page | Quizlet | Have: one Study page with every mode and game, for one item, several picked together or a whole folder, with every set and quiz listed beneath |

### AI

| Feature | Who has it | BlankLearn |
|---|---|---|
| Notes, cards and quiz from a topic or file | Quizlet, Knowt, Gizmo | Have |
| Chat that makes and files things for you | Knowt | Have |
| Persistent memory across chats | Hermes Agent | Have; Settings → AI → Memory |
| Pick any AI (OpenAI, Claude, Gemini, OpenRouter, local) | none of these | Have |
| Big documents in one go | NotebookLM | Multi-part jobs finish; a single prompt is still bounded by the provider's context |
| Replies that can't come back broken or cut off | | [#278](https://github.com/tverma101/BlankLearn/issues/278) |
| Lecture recordings, YouTube, photos of notes | Knowt, Quizlet, Turbo | Have; photos and scanned PDFs kept in folders as sources, with their text read out by image models, recordings to audio models with the transcript saved as a note, YouTube links to Gemini (others paste a transcript) |
| Tutor and answers that cite your notes, podcasts | NotebookLM, Quizlet | Have; quotes checked against your notes, Tutor me, rubric marking as advice, audio overviews |

### Other people

| Feature | Who has it | BlankLearn |
|---|---|---|
| Accounts and sync across devices | all | Google sign-in and library sync; public library of sets next, [#290](https://github.com/tverma101/BlankLearn/issues/290) |
| Share links | Quizlet, Anki, Knowt | Have by URL, no account or server; public library stays [#291](https://github.com/tverma101/BlankLearn/issues/291) |
| Classes and assignments | Quizlet, Knowt | Not planned ([#292](https://github.com/tverma101/BlankLearn/issues/292)) |
| Live games | Quizlet Live, Kahoot, Blooket, Gimkit | Not planned ([#293](https://github.com/tverma101/BlankLearn/issues/293)) |
| Works offline, installs like an app | Quizlet, Anki | Have after one online visit; AI still needs its provider |
| Browser extension, phone apps, Canvas and Google Classroom | Knowt, Quizlet | Not planned ([#296](https://github.com/tverma101/BlankLearn/issues/296)); the site installs like an app |
| Millions of ready-made sets | Quizlet | Can't copy; other people's work. Import plus #291 is the answer |
| Textbook solutions | Quizlet | Can't copy; licensed. #295 explains a problem you paste instead |

## Order of work

| Phase | What you get | Issues |
|---|---|---|
| 1. Solid base | Room for large libraries, safer saves, real browser tests | #275, #276, #277, #282 (#275, #276 done) |
| 2. AI that never fumbles | Reliable replies, big files, missed questions come back | #278, #279, #281 (#280 done) |
| 3. Best solo study tool | Imports, FSRS, audio, images, games, printing, offline | #283 to #289 |
| 4. Smarter sources | Recordings, YouTube, photos, cited tutor | Done (#294, #295) |
| 5. Together | Accounts and sync, then a public library of shared sets | #290, #291 |

Phases 2 and 3 can run side by side now that #275 and #276 have landed.
Accounts and sync (#290) are built on stable set ids (#276) and the IndexedDB
library (#275). Share-by-link (the first step of #291) needs no account and
has shipped; the public library builds on accounts.

## Decisions made (2026-12-10)

- **[#280](https://github.com/tverma101/BlankLearn/issues/280): remember the AI
  key. Yes, done.** Encrypted on the device; see
  [`SECURITY_MODEL.md`](SECURITY_MODEL.md).
- **[#290](https://github.com/tverma101/BlankLearn/issues/290): accounts. Yes, now
  (updated 2026-12-12).** Individual accounts only: no classes, schools or
  shared workspaces.
  They stay optional: everything that works today keeps working signed out.
  - Runs on the existing Worker with a D1 database, so there is no new server.
  - First version: sign in, sync the library, sign out, download my data,
    delete my account. Sharing, classes and live games build on it.
  - Both devices keep their edits: a merge never silently drops one.
  - Saved AI keys sync too (changed by the owner 2026-12-24; they used to stay on the
    device), locked so that only the learner's own devices can open them. Signed out, they never leave the device.
  - Sign in with Google. No passwords. (Passkeys and email links were
    considered; Google sign-in shipped first.)
  - Synced: notes, folders, sets, quizzes, presentations, study progress and
    the pictures they use, and saved AI keys. Chats, AI memory, settings and unfinished tests
    stay on the device. How it works: [`SECURITY_MODEL.md`](SECURITY_MODEL.md).
- **Not planned (2026-12-11 and 2026-12-12):** classes and assignments
  ([#292](https://github.com/tverma101/BlankLearn/issues/292)), live class games
  ([#293](https://github.com/tverma101/BlankLearn/issues/293)), and the browser
  extension, phone apps and school systems such as Canvas and Google Classroom
  ([#296](https://github.com/tverma101/BlankLearn/issues/296)).
