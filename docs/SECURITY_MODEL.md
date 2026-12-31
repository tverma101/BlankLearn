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
| Read aloud, Spell | the same card sides already shown; the browser's own speechSynthesis voices the learner's own card text in the tab | none: the typed spelling is checked in the browser for an exact spelling (case, spacing and punctuation aside; no typo allowance and accents count, since spelling is the exercise) and self-graded like a flashcard sort; BlankLearn sends no audio or text anywhere (what a browser voice itself does is the browser's own setting) |
| Match | term/definition pairs from `/api/cards` | client, by design: instant feedback is the game. With the tiles face down (the old Memory game) only the tiles being flipped are shown; no answer key is stored |
| True or false | term/definition pairs from `/api/cards` | client, by design, like Match: each claim shows a term with its own or another card's definition, unlabelled, until judged; a wrong judgement or a timeout is recorded to spaced review, and no answer key is stored |
| Crossword | term/definition pairs from `/api/cards` | client, by design, like Match: definitions are clues (with the answer, including its plural and possessive forms, masked wherever it appears in its own clue) and terms are typed into the grid and checked in the browser; no answer key is stored |
| Recall | term/definition pairs from `/api/cards` | none for the default check: the write-up is compared with the terms in the browser (`src/core/recall.ts`) and never sent to BlankLearn's server; only the score, missed card ids and whether the check was local or AI-assisted are saved. An optional AI check sends the write-up, the recalled section's notes and its cards only to the learner's own provider, after an explicit click |
| Assemble | term/definition pairs from `/api/cards` | client, by design, like Match: the definition is shown and broken into shuffled piece tiles (with decoy pieces from the card's own decoys and from other cards) for the learner to snap back into order; the answer rail is never labelled with the whole term, and no answer key is stored |
| Sort | term/definition pairs from `/api/cards` and the headings of the set's own notes, or the topics on its cards | client, by design, like Match: terms are shown without their group until placed; a wrong try is recorded to spaced review as missed |

For terms with deliberately interchangeable names, write them with an explicit `or` or semicolon. A slash between two ordinary single-word terms can be a ratio (mass / volume), so the whole expression is required. Conventional compact abbreviation/formula aliases, an element symbol beside its name (Na / sodium) and multiword names remain accepted; only a spaced lowercase `or` separates, so fight-or-flight is one name; write ambiguous aliases explicitly. This is text matching, not a synonym or algebra solver.

For typed chemistry answers, explicitly written charge is meaningful. Where an ASCII trailing hyphen could instead punctuate an acronym or a word (for example `OH-`), write the charge as a superscript, a Unicode minus, or TeX (such as `OH⁻` or `$OH^{-}$`). An ordinary learner-entered ASCII trailing hyphen on a neutral answer remains punctuation (for example `DNA-` or the pressure unit `Pa-`); an explicit charge entered instead of a neutral answer still counts as a different answer.

Rules that hold for every mode:

- Core stays deterministic: the client passes the seed, the server never reads
  the clock or randomness for generation.
- Browser storage keeps notes, difficulty, blank edits (source ranges only),
  card ids, sorting, mastery levels, review boxes and due days, graded
  attempts (counts and missed card ids), best scores and speech preferences
  (term and definition languages and autoplay). It also keeps the
  learner's own card edits and imported cards: that is text the learner typed
  or imported, like the notes, and it is sent with each study request so the
  server can rebuild the cards. Expected answers from grading are never stored.
- A set made from a quiz sends the matching questions of the learner's own quiz
  (choices, right answer and why) with each study request, like card edits, so
  the server can ask them as the quiz does. Test papers and Learn rounds still
  carry only the prompt and unlabelled choices; `/api/cards` carries the whole
  question, since it carries both sides of every card anyway.
- Spaced review checks typed card answers with `/api/learn/answer`, like learn. A due
  quiz question (#281) is instead checked in the browser against the learner's own quiz,
  whose choices and answer already live in this browser's quizzes storage; nothing new
  is sent or stored beyond that question's review box and due day.
- PDF, Word and PowerPoint files are read in the browser (pdf.js for PDF, the
  browser's own DecompressionStream and DOMParser for .docx and .pptx).
  Nothing is uploaded, no OCR, no scripts in the PDF run (pdf.js does not
  evaluate PDF JavaScript and XFA is off), and files over 50 MB or zip entries
  over 20 MB unpacked are refused.
- Add sources (`src/client/sourceFiles.ts`) reads many files, whole folders or
  a zip of them the same way, one file at a time: at most 500 files, 5 MB for
  a text or card file, and 200 MB unpacked for a zip (a zip inside a zip is
  skipped). It lists what it found, and what it could not read and why, before
  anything is saved, and it only ever adds.
- Photos and scans added there are kept in the library as notes that hold
  pictures. Each is redrawn in the browser (longest edge 1400px, under 900,000
  base64 characters), which drops EXIF and GPS details; a photo over 20 MB, with
  absurd dimensions in its header, or that the browser cannot open is refused.
  A PDF with no text layer becomes one picture per page, at most 60 pages.
  The pictures are in IndexedDB with the rest of the library, travel in its
  backup, and are removed with their note.
- Import files from other apps are read the same way, in the browser
  (`src/client/importFiles.ts`): an Anki `.apkg` (a zip holding a SQLite
  database, scanned table by table — nothing in the file is executed — with
  media files skipped and listed, never fetched or written) and an
  Obsidian/Notion Markdown-export zip (one note per Markdown file, long files split into parts, other
  files skipped and listed). The same 10 MB file and 20 MB unpacked limits
  apply, and an import only ever adds: it previews first, and anything it
  skips is listed before anything is saved.
- Tests walk the generate, test and learn responses to check that no answer
  appears outside its allowed fields (`tests/core/study.test.ts`,
  `tests/server/study.test.ts`).
- Printing and downloads (cut-out cards, paper tests with a separate answer
  sheet, notes, quiz CSV and the Anki `.apkg`) happen only on an explicit
  click, in the browser, and include only what the learner already owns on
  screen: their cards, notes and saved quizzes. A practice test's answer
  sheet prints only from a graded result already shown; an ungraded paper
  keeps its answers on the server and prints questions only. PDF output is
  the browser's own "Save as PDF", so no print content leaves the device.

## Offline and installed (PWA)

After one online visit the app shell is cached by a service worker
(`public/sw.js`, scoped to the app's base path) and BlankLearn can be
installed as an app. The worker caches only same-origin static files:
navigations fall back to the cached shell, hashed assets are cache-first,
and other statics revalidate behind the cache. `/api/*` is never
intercepted or cached, so study data and grading replies never sit in
Cache Storage. `sw.js`, `precache.json`, the manifest and `index.html` are
served with `Cache-Control: no-cache`; hashed assets are immutable, except on
Cloudflare, where they are kept for a minute (`cloudflare/_headers` says why).

Study also works with no connection. When the network call fails (or the
browser reports offline) the client sends the same request to a dedicated
Web Worker (`src/client/offline/`) that runs the server route table
(`src/server/routes.ts`) over `src/core/` in the browser. HTTP error
responses never fall back, and `/api/health` never does either on a server
deployment (it is the connectivity probe). On a static build the probe
instead reports the browser's own offline state, since the worker would
always answer ok and the indicator would claim online. The GitHub Pages and Cloudflare
(`npm run build:cloudflare`) builds have no API server, so they set
`VITE_STATIC_ENGINE` and use the same worker and route table as the primary
study engine rather than adding a hosted service. The exposure rules above hold unchanged: generate, test and learn
replies are stripped of answer keys by the same builders the server uses,
grading replays inside the worker, and only grading results carry expected
answers back — as over HTTP. The worker is stateless and stores nothing:
no answer key enters browser storage, a backup, a URL or an ordinary page
message beyond those grading replies. Bring-your-own-key AI is unaffected
and still needs a connection to the learner's own provider.

## Bring-your-own-key AI

AI is optional and off until the learner registers a connection in Settings →
AI connections. It powers Ask AI (`#/ask`, also a side panel while studying),
including making study material from the chat with its tools. It never touches the cloze engine, grading or answer keys.

- **Keys are kept on the device** (`src/client/ai/keyStore.ts`), and in the
  learner's account while they are signed in and syncing (see Account sync). One per
  connection id, so a request only carries the key given for that connection.
  They are used from the tab's memory. They are never written to the library's
  IndexedDB store, localStorage, sessionStorage, cookies, the URL or a backup file.
  Saved settings hold only non-secret connection details (name, type, a
  custom server address, chosen models, the provider's model list); parsing
  drops any other field, so a key pasted into a settings file is not kept.
- **Remembering a key (#280, decided by the owner 2026-12-10).** "Remember on
  this device" is ticked by default when adding a key; unticked, a reload
  forgets it. A remembered key is kept in IndexedDB (`src/client/ai/keyVault.ts`),
  AES-GCM encrypted with a WebCrypto key the browser won't export. That keeps
  it out of the library store and anything that copies it. It does **not** protect against
  script running on this origin, an extension, or someone using the same
  browser profile: each can use the key as the app does. So the page must keep
  refusing raw HTML and model-written code (below). **Forget key**, removing
  the connection and **Delete everything** erase it. Restoring a backup erases
  every key first: a crafted file could otherwise point a connection that has
  a saved key at someone else's server. Where IndexedDB or WebCrypto is
  missing (plain http), keys last for the tab, as before.
- **The browser calls the provider directly** (`src/client/ai/providers.ts`).
  BlankLearn's server does not proxy or log AI calls, and never sees prompts or replies.
  Keys go in request headers, never in URLs, including model-list requests
  (OpenRouter's public list is fetched without the key).
  Anthropic needs its `anthropic-dangerous-direct-browser-access` opt-in
  header for browser calls; that is set, because the key is the learner's
  own, in their own tab. Preset endpoints (OpenAI, OpenRouter, Groq,
  DeepSeek, xAI, Mistral, Together, Fireworks, Cerebras, Cohere, Requesty,
  Kilo, Pollinations) are fixed in code
  from each provider's documented OpenAI-compatible base URL: a base URL
  stored in settings is ignored for them, so a preset's key can only go to
  that preset's host. Only a `custom` or `cloudflare` connection uses a
  learner-typed address. Chat and model-list requests refuse HTTP redirects,
  so a redirected request cannot forward a prompt or key header to a
  different destination. Configure custom servers with their final URL.
- **A refused token cap is retried once, and an unended reply is marked.**
  If a compatible server refuses `max_tokens` with a 400 before any reply
  bytes, the request is retried at once with `max_completion_tokens`, and
  that endpoint and model keep the newer name for the tab session; the
  refused body is matched against only, never shown, kept or logged, and
  error text stays key-redacted as below. A streamed text reply whose body
  ends with no finish marker is kept in Ask AI with a note that it may be
  cut off; a reply cut off mid-tool-call still fails and runs no tools.
- **Cloudflare Workers AI goes through the learner's own relay.** Its API sends
  no CORS headers, so a browser can't read a reply. The learner deploys
  `cloudflare/ai-relay/` to their own Cloudflare account; the browser sends
  their API token to that Worker, which passes it to Cloudflare's fixed API host
  and stores and logs nothing. BlankLearn runs no relay and never proxies the calls.
- **Providers without a key** (Kilo, Pollinations) are only each operator's own
  documented no-account service: never shared or pooled keys. The learner still
  adds the connection themselves, nothing is sent before that, and no key or
  authorization header goes with the request. These services see the learner's
  IP address, and free models may keep prompts or train on them; the
  connection's note says so.
- **What is sent:** the request or conversation (once an Ask AI chat is long,
  the same model summarizes the older messages, and later requests send that
  summary plus the newer messages) and the notes, sets or files the learner picks or attaches. Memory
  tricks also send the terms and definitions of the set's most-missed cards.
  Ask AI also sends the frozen memory snapshot (below) at the start of a chat when memory is on.
  It does not send an inventory of saved titles and ids by default; only an
  explicitly attached set is named. A model that supports tools can request a
  library or past-chat lookup, and its result goes to the connected provider.
  By default that runs without asking: the learner chose the provider, and
  free providers carry a warning where they are connected that they may keep
  and train on what they read. Settings → AI → "When AI looks at something
  saved" → **Ask me** holds every such lookup until the learner approves it;
  declining stops further private lookups in that reply. Previously shared
  messages and successful results can still be part of the ongoing
  conversation.
- **What is kept:** Ask AI's conversations (`blanklearn:chat:v2`) are saved in
  this browser, like notes, and are in backups. Creations saved by the old
  Make screen (`blanklearn:create:v2`) are folded into conversations once, on
  the first Ask AI open after the update, and the creation keys are then
  cleared after the merged chats save; an old backup still carrying them
  restores into the same one-time fold. That includes the chat's summary and the first 6,000
  characters of a reply's thinking, which is shown to the learner and not sent
  back with later questions. (DeepSeek's API needs it back while the same reply
  is still using tools.) Asking again or editing a question keeps what it
  replaced (up to nine earlier versions of a question, with the chat that
  followed each) in the same saved chat; only the version on screen is sent to
  a model. Listen reads a reply with the browser's own voice (`speech.ts`), and
  some browser voices use the network. Provider error text is shown with any copy of the key
  replaced by `[your key]`, and errors are not saved.
- **Pictures attached to chat messages** (`src/client/ai/chatImages.ts`) are
  compacted before anything else happens: refused when the file or its pixel
  count (read from the header, before decoding) is absurd, then downscaled to
  a 1568px longest edge and re-encoded, which drops EXIF and GPS metadata.
  The bytes are stored once as blobs in a separate IndexedDB database
  (`blanklearn-chat-images`), referenced by id from the conversation — never
  as base64 in the conversation JSON, localStorage or a backup. Per-chat
  (25 MB) and overall (100 MB) budgets are enforced with a learner-visible
  refusal when full, and deleting a chat frees its pictures. They are sent
  only to models known to accept pictures (a text-only model is named before
  sending, with the offer to send without them), and only the most recent few
  image-bearing turns travel per request; older pictures are named in text.
  Backups leave the bytes out and say so by count (`chatImagesOmitted`); a
  restored chat keeps its words and picture names, and those pictures show as
  unavailable. Deleting everything frees the picture database too.
- **Audio clips attached to chat messages** (`src/client/ai/chatAudio.ts`,
  uploaded or recorded with the learner's permission) follow the same rules
  in the same database. A file over 60 MB, or one whose metadata says it is
  longer than 5 minutes, is refused before it is decoded (one whose length
  can't be read must be under 8 MB). It is decoded once at 16 kHz, mixed to
  mono and stored as 16-bit WAV (about 1.9 MB a minute), with its own
  budgets (30 MB per chat, 120 MB overall) and at most 5 minutes per
  message. Clips go only to models known to hear audio (Gemini, OpenAI's
  gpt-audio, Mistral's Voxtral, those families through aggregators); only
  the latest audio-bearing turn is re-sent and older clips are named.
  Claude never receives audio. The microphone is opened only while
  recording and released when it stops or the chat closes.
- **Sources in the references panel** (`src/client/ai/sources.ts`,
  `pdfImages.ts`, `references.ts`; #294) work the same way in Ask AI. Photos are resized and re-encoded in the browser; a
  PDF with no text layer is rendered page by page to pictures in the
  browser (pdf.js, lazy-loaded; at most 10 pages) and sent like a photo;
  a recording or audio file is checked and capped at 5 minutes per
  message as above.
- **Photos in the library as a source.** Nothing is sent when a photo is added.
  Its picture leaves the browser in three cases only, always straight to the
  learner's own provider and only to a model known to accept pictures: they
  send a question with that note attached (`notePictures.ts`, at most 10
  pictures); a reply they asked for opens the note with `read_note` (10
  pictures a call, 20 a reply); or they press **Turn into text**
  (`photoText.ts`, 4 pages a request), which names where the pictures go.
  Pictures are told apart from instructions, and are never saved in the chat.
  The text read out is added under the picture, never over anything the learner
  wrote, with Undo.
- **What a chosen model accepts.** One capability table (`modelCapabilities`) says what
  the chosen model accepts — pictures, audio, or a YouTube link — and a
  source it cannot take is refused before anything is sent, with the way
  around named. A YouTube link goes only to models that accept video
  links (native Gemini, and Gemini models routed through an aggregator);
  the browser never fetches the video or its captions, so every other
  model is told to paste a transcript instead. Media attached this way
  lives only in page memory until it is sent — never in storage or backups
  — and Ask AI detaches it after the turn it rode on. An audio or video
  reply carries its verbatim transcript in the reply text, saveable as a
  note like any other reply.
- **Long chats** (`src/client/components/Assistant.tsx`) mount only nearby
  messages (with a "Show all" option, which screen-reader and find-in-page
  users may prefer), batch streamed text to animation frames, and save chats
  debounced and at stream end. Only what is sent to the model shrinks when a
  chat is summarized; the full transcript stays on the device, scrollable.
- **Recall accuracy check (AI-14, #168).** The deterministic check stays the
  default. Only when the learner presses **Check with AI** and then **Send to
  AI** does the browser send the first 6,000 characters of the write-up (the
  pre-send panel says when the write-up is longer), the notes of the part
  being recalled (the chosen section, or the whole note when that is the
  scope) and those cards' ids, terms and definitions to their selected
  provider. The pre-send panel lists exactly that; no other set, notes,
  progress, answer key or key is included. The reply must be JSON with one known
  `accurate`/`partial`/`incorrect`/`missing` verdict and evidence for every
  card id; anything else is an error. Verdicts are shown beside the local
  result, are untrusted and advisory, and cannot change an attempt, card
  outcome or review schedule until the learner overrides as needed and presses
  **Confirm and record**. Errors and cancellation record nothing; the local
  check remains available throughout.
- **Replies are untrusted text.** They render through react-markdown without
  raw HTML. A link opens in the app only when it is an address the app would
  make itself (`internalRoute` in `src/client/ai/chat.ts`: a screen or a set's
  mode); other `#` links render as text, and outside links open in a new tab
  with `noopener`. Following a link only changes the screen. A reply's text
  saves nothing by itself: cards and quizzes in it are previewed with a Save
  button. Only a tool call the app has checked can save, as below.
- **Quizzes and choices written in a reply stay in the browser.** A ```` ```quiz ````
  block in an Ask AI reply is played inline and graded in the browser from
  that block (`InlineQuiz`). That is the learner's own provider answering the learner directly —
  the block (answers included, as the reply text itself already shows them)
  never goes through BlankLearn's server, so the "answer key: server only"
  rows above, which govern the server's own generate responses, do not apply
  to it; marking it locally leaks nothing the learner's provider did not
  already send them. The `offer_choices` tool and ```` ```choices ```` blocks
  likewise only render tappable buttons in the browser: tapping one sends a
  chat message the learner could have typed, or follows an `internalRoute`
  address already checked against saved ids. Neither saves anything by
  itself; any resulting save still goes through the checked tools above.
- **Citations are checked in code, never trusted (#295).** When the learner
  attaches notes, the model is asked to quote the exact words it relies on
  as `[[cite: …]]`. The app then verifies, locally, that the quoted text
  really occurs in the learner's saved notes or sets (whitespace-collapsed
  and insensitive to Markdown marks and math dollars, so a quote copied
  without `**` still matches). A verified quote becomes a numbered
  chip that shows the quote and opens the note with that passage highlighted;
  a quote found nowhere gets a “?” chip and “Not found in your notes”, never
  a link. The check reads
  only this browser's library and sends nothing anywhere.
- **Rubric marking is advice only, under the #168 rules above (#295).** The
  panel lists exactly what will be sent (the answer, the rubric, and the
  attached notes when present) and sends it to the learner's own provider
  only when they press Mark. Per-criterion verdicts are advisory, must
  cover exactly the rubric's criteria, and are validated strictly; the
  result states it changes no score, attempt or schedule, and errors or
  cancellation record nothing.
- **Tutor mode** asks instead of telling (#295). Missed-card context (the
  learner's own card terms and definitions, counted from local progress)
  reaches the provider only through the learner's Tutor button on a note,
  the tutor starter they send, or the existing `get_weak_spots` tool —
  never unasked, and tutor mode records nothing.
- **Audio overviews** are read aloud by the browser's `speechSynthesis`
  (#295): no server, no cost, and nothing leaves the device. A script
  generated in chat rides an ordinary learner-sent message, like any other
  reply; the on-device script built from a note sends nothing. The controls
  are hidden where the browser has no speech voice.
- **Tool calling (AI-4, #46)** runs in the browser (`src/client/ai/agent.ts`).
  Tools go only to models known to support them (`toolSupport` in
  `src/client/ai/connections.ts`; what the model list reports wins, native
  Anthropic and Gemini formats take tools, some preset families are known
  to accept them, and everything else — OpenRouter, custom servers, and
  presets without a known family — must report support). Every request,
  including tool results, goes to the learner's chosen
  provider and nowhere else. Calls in one reply run one at a time, in order;
  malformed arguments and tool failures go back to the model as errors;
  results are cut to 8,000 characters with the key removed; Stop aborts the
  whole loop; and a request stops after 24 rounds of tool use.
- **Tools and saving (AI-5 #47, AI-6 #48).** The tools
  (`src/client/ai/tools.ts`) read only what the browser already holds (saved
  sets, notes, quizzes, folders, flashcard pairs from `/api/cards`, stored
  progress) and never return test or learn answer keys. Every call is checked
  against the registry (`prepareCall`, zod) before anything runs; unknown
  tools and bad arguments go back to the model as errors.
- **AI saves straight away, and only ever adds.** Asking for notes and then
  having to approve them was the wrong trade for a study app, so by default
  tools create folders, notes, quizzes, sets and presentations, add cards,
  and other operations on material made in the same reply without asking.
  With "When AI looks at something saved" on **Ask me**, calls targeting
  previously saved items or folders, including copying and moving, also need
  an OK, because their results can reveal saved data. `create_presentation` saves
  a new deck and `read_presentation` reads one; nothing changes or removes a
  saved deck. A multi-part job can save several folders,
  notes, sets and quizzes through one checked `create_study_packs` call; its
  progress shows while it runs. Each save shows as a card in the chat with Undo,
  and Undo on a batch reverses every item that call made, newest first.
  Settings → "When AI saves something" → **Ask me** makes every write wait on
  that card instead. No tool can delete or overwrite study material in either
  setting; the one exception is memory entries, which the `memory` tool may
  add, change or remove as settings (each with Undo, each editable in
  Settings → AI → Memory), never notes, sets, quizzes, presentations or cards. The study tools (`src/client/ai/studyTools.ts`, registered from
  `tools.ts`) keep the same rule: they read a saved quiz's questions and a
  set's cards by id, list what is due, report the hardest cards and quiz
  questions, make an engine blanks set from a saved note, merge sets into a
  new set, duplicate an item as a new copy, append questions to a saved quiz
  (Undo removes only the new questions, and only while they are still the
  quiz's last ones), star cards, set
  exam-plan, difficulty and daily-goal settings, and open a screen the learner
  sees. Star, exam-plan, difficulty and daily-goal changes are settings, restored by Undo
  from the values they replaced; they never change notes or card text. Undo
  removes only an item this chat made that is still exactly as it was made,
  and restores a set's card edits only while they are exactly what the add
  left; otherwise it says it can't. A card still waiting when Ask AI closes or
  the page reloads comes back as cancelled.
- **Persistent memory (Ask AI only, `src/client/ai/memory.ts`).** Modelled on
  Hermes Agent's built-in memory (Nous Research, MIT): two small bounded
  notebooks in this browser under one key (`blanklearn:memory:v1`) — the AI's
  study notes (default 2,200 characters) and what the learner states about
  themselves such as their name, level, goals and exam dates (default 1,375;
  both budgets are configurable in Settings within sane limits). At the start
  of a chat the notebooks are frozen into the system prompt sent to the
  learner's chosen provider, and that frozen copy does not change mid-chat;
  saves made during a chat persist at once and appear from the next chat.
  Settings → AI → Memory switches memory, AI updates and past-chat search
  separately (all on by default, effective only with a connection), shows
  both stores with character meters, and lets the learner read, edit, delete
  and clear them by hand. The `memory` tool (add, replace, remove by short
  unique substring) is offered only when updates are on and this chat has not
  turned memory off (+ menu); with either **Ask me** on, each write needs approval; its response does
  not include live entries, even on failure. Nothing is dropped or auto-compacted.
  Guidance forbids saving secrets, keys, one-off details, or health
  conditions, diagnoses and other sensitive inferences unless the learner
  explicitly asks for that exact thing to be remembered, and credential-shaped
  text is refused outright. `search_past_chats` searches saved Ask AI
  conversations locally and returns short dated snippets. Memory is not sent
  to recall checks or grading, holds no keys, is included in
  backups, and is cleared by Delete everything.
- **Explainer style (Ask AI explanations only).** When a learner asks a
  question in Ask AI and the Explainer setting is on (Settings → AI, on by
  default; "stop explainer" / "explainer on" switch it for one conversation),
  the prompt adds a neutral answer-style adaptation of an open-source skill
  (MIT; vendored for provenance in `src/client/ai/skills/i-have-adhd/`, with
  the licence in the app's served `third-party-licenses.txt`). It shapes only
  that reply's prose: answer first, numbered steps, one next study action.
  It is never sent for a make/add/move turn, never shapes created cards,
  notes, quizzes or packs, and never goes to recall feedback,
  compaction or error text. Its safety rules outrank its brevity rules, and
  it never mentions or assumes any condition about the learner.
- **Prompt injection is not authority.** Notes, card text, provider errors and
  AI replies are untrusted input, and text inside a note could talk the model
  into a tool call. What that can reach is limited: a lookup's result goes only
  to the provider the learner connected, and a save can be undone. By default
  lookups are not confirmed one by one, so injected text can make the AI read
  other saved items into that same conversation; **Ask me** for lookups (above)
  adds a stop before each one. Neither setting guarantees that a provider will
  not retain or use what it received. No tool can
  delete or overwrite study material, or fetch an arbitrary URL; tool
  requests go to the learner-configured provider endpoint. A picture an AI reply, quiz, card or blanks view
  points to is shown as a link, not fetched. Saved notes render the learner's
  locally stored pictures without a network request; HTTP(S) Markdown images
  stay behind a per-image **Load external image** button when opened.
  Printing includes only external images explicitly loaded in the note's
  current read view; unloaded images print as labelled placeholders. The
  load button and any subsequent print request use no referrer, but the
  remote host receives the browser's IP address. Navigation is limited to
  `internalRoute` hash routes, so replies cannot send the browser to an
  external or `javascript:` address. Tool results are bounded and redacted
  before they go back to the provider.
- **Visuals in replies are data, not code.** Ask AI draws four kinds of
  picture (`src/client/visuals/specs.ts`, `src/client/components/visuals/`)
  and 24 interactive artifacts (`src/client/visuals/artifacts/`); any other
  block is shown as highlighted code. Quizzes, cards and notes go through the
  same checks. ```` ```mermaid ```` renders with
  `securityLevel: 'strict'`, so labels are sanitised and click handlers are
  off. ```` ```vega-lite ```` is refused if any key is `url`, `href`,
  `loader` or `baseURL`, or a mark is `image`; it may hold at most 5,000 data
  values; expressions run through `vega-interpreter` instead of generated
  code, and the loader rejects every request. ```` ```plot ```` functions are
  parsed by our own grammar into closures (arithmetic on `x` only; never
  `eval` or `new Function`, and names resolve as own properties only).
  ```` ```stats ```` carries only a view name and a set id: the numbers come
  from the learner's saved progress in this browser, never from the reply,
  and are not sent anywhere. Artifacts (simulations, molecules, circuits,
  worked steps…) are size-limited JSON read by a parser per kind into known
  fields: their formulas use the same grammar as `plot`, a code trace is a
  list of written-out steps that is never run, text goes through the same
  Markdown renderer as the reply, and none of them loads anything. A block
  that fails these checks shows why, its
  source, and an "Ask AI to fix it" button that sends a normal chat message.
- **Deploying AI over HTTPS.** A custom `http://` server on an `https://` page
  is mixed content: the browser may block it. Settings shows that warning
  (`insecureEndpointWarning` in `src/client/ai/connections.ts`) instead of
  silently downgrading; use an `https://` endpoint or a tunnel. If you set a
  CSP, put the exact provider origins in `connect-src` —
  `'self' https://api.openai.com https://api.anthropic.com
  https://generativelanguage.googleapis.com https://openrouter.ai
  https://api.groq.com https://api.deepseek.com https://api.x.ai
  https://api.mistral.ai https://api.together.ai
  https://api.fireworks.ai https://api.cerebras.ai https://api.cohere.ai
  https://router.requesty.ai https://ai-gateway.kilo.ai
  https://text.pollinations.ai` — plus any relay or
  self-hosted endpoint you intend to use, never `*`. Send
  `Referrer-Policy: strict-origin-when-cross-origin` (or `no-referrer`).
  Anthropic browser calls require its
  `anthropic-dangerous-direct-browser-access` opt-in header, which the client
  already sets because the key is the learner's own, used in their own browser.
- Tests: `tests/client/ai.test.ts` and `tests/client/screens.test.tsx` check
  that, signed out, the key is never in storage, cookies, the address or any `/api/` request.

## Google sign-in (optional, #290)

Only the Cloudflare build made with `npm run build:cloudflare:auth` has it; every other
build shows no button and never calls `/api/auth/` or `/api/sync`. Signed out, everything stays
in the browser. Signed in, the library also syncs to the account (next section). The library in
the browser belongs to the browser profile: signing out leaves it there, and "Sign out and
clear this device" removes it once the account has all of it.

- `src/server/googleAuthWorker.ts` handles `/api/auth/*`, and hands `/api/sync` to
  `accountSync.ts` once it has read the session. For sign-in it asks Google for `openid email`, with a one-time state, nonce and PKCE verifier
  sealed in an encrypted ten-minute attempt cookie (so forged or expired cookies are
  refused before calling Google's token endpoint), and checks the ID token's signature,
  issuer, audience, nonce and age. Google's own tokens are dropped after that.
- Cloudflare Workers rate limiting (`wrangler.auth.jsonc`, keyed by `CF-Connecting-IP`)
  caps per-IP traffic to `/api/auth/*` (20 requests/min on sign-in, callback and logout;
  120 requests/min on `/api/auth/session`) before any crypto or Google exchange runs.
  `/api/sync` is counted per account instead (240 requests/min), after the session is read.
- The session is an encrypted cookie holding the Google account ID and verified email for 30
  days from the last visit (renewed at most once a day), bound to a browser epoch marker. Cookies are `__Host-`, HttpOnly, Secure, SameSite=Lax.
  Starting sign-in sets a fresh epoch; logout removes the marker. A delayed callback can write
  only its own epoch's cookies and cannot replace a newer login or revive a signed-out browser. Explicit provider cancellation marks its own epoch cancelled, so a
  second callback for that same epoch cannot restore a session. Obsolete cookies are cleared on subsequent auth requests and expire automatically. Sessions
  are not kept on the server, so a copied matching marker and session can be replayed until they
  expire or the session key changes.
- Starting sign-in and signing out are POSTs that must come from the site itself. With
  any setting missing, or on an address other than `AUTH_ORIGIN`, sign-in is refused.
- The client secret and session key are Worker secrets, never in the build or Git. The
  service worker does not intercept or cache `/api/`.

Tests: `tests/server/googleAuthWorker.test.ts` and `tests/client/googleSignIn.test.tsx`.
Setup: `cloudflare/google-sign-in.md`.

## Account sync (optional, #290)

- **What syncs.** Notes, folders, sets, quizzes, presentations, study progress and the pictures
  those use, and saved AI keys with their connections. **What never does.** Chats, AI memory, other
  settings and unfinished tests: the client has a fixed list of what to send
  (`src/client/sync/core.ts`), and everything else stays.
- **AI keys (decided by the owner 2026-12-24 and 2026-12-25).** Remembered keys sync with their
  connections (`src/client/sync/keys.ts`); one added with "Remember on this device" unticked never
  leaves the tab. Unlike the rest of the library they are end-to-end encrypted
  (`src/client/sync/lock.ts`): the first device makes a random 125-bit code and locks the keys with
  AES-GCM under a key derived from it. The server stores the result, an id for the code that reveals nothing
  about it, and never the code. So the database, the Worker's secrets and whoever holds them can't
  read the keys.
  - Another device gets the code once: a QR code that carries it after the `#` of a link (which browsers
    don't send, and which the page takes out of the address at once), typed, or from a passkey. A passkey locks a
    copy of the code with a secret it gives out only to this site after Face ID, a fingerprint or a PIN (WebAuthn PRF).
  - A code from a link is used only if it opens that account's keys, so a stranger's link can't
    make a device lock keys with a code the stranger knows.
  - Each device keeps the code as it keeps the keys, encrypted in its key vault. Anyone with an unlocked device can
    show it.
  - With every device and passkey lost, nobody can open the copy. "I don't have that device any more"
    replaces it with the keys on this device, under a new code.
  - What it can't stop: this site's own code runs with the keys in reach, so someone who could change the site
    could take keys as they are used.
  - A key and the address it goes to are taken as one, so a merge can't point a saved key at another
    server. Forgetting a key forgets it on every device. A browser whose saved keys were cleared
    (restoring a backup) counts as having none yet, not as having forgotten them.
- **Where.** One Cloudflare D1 database, one row per item, under a hash of the Google account ID.
  Item contents, AI keys aside, are compressed, not end-to-end encrypted: whoever runs the site could read them.
  The email is not stored there.
- **Whose.** The account comes from the encrypted session cookie and never from the request. The
  page also names the account it thinks it is syncing (`X-Sync-Account`), and a mismatch is
  refused, so a tab left open across an account switch can't mix two libraries. Writes are POSTs
  that must come from the site itself.
- **Nothing is silently overwritten.** A write names the version it was based on, and the server
  refuses it if another device wrote since. The browser then merges against the last agreed
  version: different lines or words are combined, and two rewrites of the same words become two
  notes, the second titled "(other copy)". An edit beats a delete.
- **Missing is not deleted.** The library carries a marker naming the account it last synced with.
  Without it (cleared browser, restored backup, a new device) the two libraries are added
  together, and nothing is deleted from the account.
- **Another account's notes.** Signing in to a second account on the same browser syncs nothing
  until the learner chooses to add those notes or show the new account's.
- **Limits.** 25 MB, 20,000 item writes a day and 240 requests a minute per account; items over
  about 1.4 MB stay on the device, and the page says so.
- **Deleting.** Settings → Your data → Copy in your account removes every row at once and stops
  sync on all devices, which keep their own notes. "Delete everything" clears only this browser.

Tests: `tests/server/accountSync.test.ts`, `tests/server/aiKeySync.test.ts` and `tests/client/sync/` (including random edits on
three devices that go offline, lose answers and close midway; `SYNC_SEEDS=2000` runs more).

## Share links (#291, first step)

A set, note, quiz or presentation can be shared by link with the content
inside the URL fragment (`#/shared/<payload>`), so it never reaches any
server and needs no account. The dialog says so plainly before the link is
copied: anyone with the link can see the content, and it isn’t stored
anywhere.

- **Format (v1, `src/client/share.ts`).** The item’s content as JSON,
  deflated, checksummed (CRC-32) and base64url-encoded behind a `v1.`
  prefix. Payloads are capped at 32,000 characters — well under browser
  URL limits, short enough to survive chat and mail clients that truncate
  longer links. Anything bigger is refused in the dialog with a pointer
  to the file exports.
- **Links are untrusted input.** Opening one inflates the payload in small
  slices (aborting immediately if output exceeds 8 MB, before a deflate bomb can
  allocate) and validates it strictly against the same limits the library stores
  use (note
  and quiz text caps, at most 100 questions, at most 30 slides with their
  field caps, a set’s 100 KB source limit and blank-override ranges, and
  the known kinds, layouts and themes only). Unknown versions, tampered
  or truncated payloads, oversized payloads and invalid content each get
  a plain refusal and render nothing. Text renders through the same
  Markdown and slide views as saved items — never raw HTML — so Markdown,
  code and math spans survive intact and nothing in a link runs.
- **Saving never overwrites.** “Save to my library” copies the item under
  a fresh id (sets included) and changes nothing already saved.
- **What a link carries.** Only the item’s own content: a set’s notes,
  difficulty and blank picks; a note’s title and body; a quiz’s title and
  questions; a presentation’s title, theme and slides. A quiz link
  necessarily includes its answers and explanations, because taking the
  quiz needs them — it is the owner’s own export, like the quiz CSV, and
  the preview shows questions without marking any answer right. The
  server rows above still govern BlankLearn’s own generate responses;
  this touches none of them.
- **What a link never carries.** AI keys, chats or memory, progress,
  scores and card edits, folders, exam plans or any settings. Pictures
  kept on the sender’s device (`media:` references) are not included:
  both the dialog and the preview name this, and the preview never
  fetches them.

Tests: `tests/client/share.test.ts` (round trips, tampering, oversize,
unknown versions, validation limits, fresh-id saves) and
`tests/e2e/browser/share-link.spec.ts` (share a set, open it in a fresh
context, save and study the copy).

## Saved data and backups

Everything is saved in IndexedDB under the existing `blanklearn:` keys, not in cookies,
which would travel to the server with every request and hold only 4 KB. The first launch
migrates those keys out of localStorage only after reading the IndexedDB copy back, and a
failed migration leaves the localStorage copy in place and in use. Where IndexedDB is
unavailable the library stays in localStorage as before, and Settings → Your data says so.
Each key also carries a small committed-change counter (version and time, deletes kept as
tombstones) in a separate meta row; it is not part of a backup.
Settings → "your data" downloads all of it as one JSON backup
(`blanklearn-backup-v1`). Restoring accepts only known BlankLearn keys,
replaces this browser's data after a confirm (forgetting AI keys first), and puts the old data back if
storage refuses the write. Collection entries are validated row by row before anything is
stored: an unreadable entry is left out and named, and one with unreadable rows keeps only
the readable ones (kept as their original JSON, so newer fields on good rows survive) —
both need the same confirm, so a damaged backup element never silently
empties the library. The session, the AI chats and any not-yet-folded Make creations, per-set progress and
image payloads are validated the same way: an entry that does not parse, or that its parser
rejects entirely, is left out and named, while a readable one restores as written. A quiz
or presentation that loses a question or a slide while parsing is also named before the
confirm. If storage refuses the restore, the dialog says the saved AI keys were
forgotten (they are erased before storing, so a restored connection cannot inherit one).
AI keys are never in the library store, so they are never in a
backup.

