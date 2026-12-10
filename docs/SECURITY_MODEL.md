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
| Recall | term/definition pairs from `/api/cards` | none for the default check: the write-up is compared with the terms in the browser (`src/core/recall.ts`) and never sent to BlankLearn's server; only the score, missed card ids and whether the check was local or AI-assisted are saved. An optional AI check sends the write-up, the recalled section's notes and its cards only to the learner's own provider, after an explicit click |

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

AI is optional and off until the learner registers a connection in Settings →
AI connections. It powers Create with AI (`#/create`) and the Ask AI panel. It
never touches the cloze engine, grading or answer keys.

- **Keys live in the tab's memory only** (`src/client/ai/keyStore.ts`), one
  per connection id, so a request only carries the key given for that
  connection. They are never written to localStorage, sessionStorage, cookies,
  the URL, a backup file or BlankLearn's server, and reloading the tab forgets
  them. Saved settings hold only non-secret connection details (name, type,
  server address, chosen models, the provider's model list); parsing drops any
  other field, so a key pasted into a settings file is not kept.
- **The browser calls the provider directly** (`src/client/ai/providers.ts`).
  BlankLearn's server does not proxy, log or see the key, prompts or replies.
  Keys go in request headers, never in URLs, including model-list requests
  (OpenRouter's public list is fetched without the key). Anthropic needs its
  `anthropic-dangerous-direct-browser-access` opt-in header for browser calls;
  that is set, because the key is the learner's own, in their own tab.
- **What is sent:** the request or conversation (Ask AI sends the last 20
  turns) and, only when the learner picks a set, that set's notes. Memory
  tricks also send the terms and definitions of the set's most-missed cards.
  Ask AI also sends the titles and ids of the learner's sets (never their
  notes), so answers can link to them. Nothing is sent until the learner
  presses a button or Enter.
- **What is kept:** Ask AI's conversation (`blanklearn:chat:v1`) and the last
  creation (`blanklearn:create:v1`) are saved in this browser, like notes, and
  are in backups. Provider error text is shown with any copy of the key
  replaced by `[your key]`, and errors are not saved.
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
  with `noopener`. Following a link only changes the screen. Nothing is saved
  or changed until the learner presses a button: cards from a reply go through
  an editor and the same card import path as a pasted list.
- **Tool calling (AI-4, #46)** runs in the browser (`src/client/ai/agent.ts`).
  Tools go only to models known to support them (`toolSupport` in
  `src/client/ai/connections.ts`; OpenRouter and custom servers must report
  it). Every request, including tool results, goes to the learner's chosen
  provider and nowhere else. Calls in one reply run one at a time, in order;
  malformed arguments and tool failures go back to the model as errors;
  results are cut to 8,000 characters with the key removed; Stop aborts the
  whole loop; and a request stops after six rounds of tool use.
- **Tools and confirmation (AI-5 #47, AI-6 #48).** The tools
  (`src/client/ai/tools.ts`) read only what the browser already holds (saved
  sets, notes, flashcard pairs from `/api/cards`, stored progress) and never
  return test or learn answer keys. Every call is checked against the registry
  (`prepareCall`, zod) before anything runs; unknown tools and bad arguments go
  back to the model as errors. Notes, cards and replies stay untrusted (prompt
  injection), so every write is an action card in the chat
  (`src/client/components/ActionCard.tsx`) and runs only when the learner
  presses Create/Add, after editing or retargeting the cards if they like; the
  confirmed input is checked against the registry again. Cancelling tells the
  model not to retry. Per-tool auto-approve (Settings → AI → Assistant
  actions) is stored as plain settings, is off for every tool by default, and
  only covers creating a set or adding cards: nothing that deletes or
  overwrites data can run without a card. Creating a set and adding cards
  offer Undo for a minute: Undo removes only a set this chat just created that
  has no study attempts, and restores a set's card edits only while they are
  exactly what the add left; otherwise it says it can't. A card still waiting
  when the panel closes or the page reloads comes back as cancelled.
- **Prompt injection is not authority.** Notes, card text, provider errors and
  AI replies are untrusted input. Tool arguments are data, not permission:
  every write is an action card unless the learner enabled that exact tool's
  auto-approve, and delete or overwrite operations are never auto-approved.
  No tool may fetch an arbitrary URL; the only outbound requests are the
  learner-configured provider endpoints. Navigation is limited to
  `internalRoute` hash routes, so replies cannot send the browser to an
  external or `javascript:` address. Tool results are bounded and redacted
  before they go back to the provider.
- **Visuals in replies are data, not code.** Ask AI draws four fenced blocks
  (`src/client/visuals/specs.ts`, `src/client/components/visuals/`); any
  other block stays text. ```` ```mermaid ```` renders with
  `securityLevel: 'strict'`, so labels are sanitised and click handlers are
  off. ```` ```vega-lite ```` is refused if any key is `url`, `href`,
  `loader` or `baseURL`, or a mark is `image`; it may hold at most 5,000 data
  values; expressions run through `vega-interpreter` instead of generated
  code, and the loader rejects every request. ```` ```plot ```` functions are
  parsed by our own grammar into closures (arithmetic on `x` only; never
  `eval` or `new Function`, and names resolve as own properties only).
  ```` ```stats ```` carries only a view name and a set id: the numbers come
  from the learner's saved progress in this browser, never from the reply,
  and are not sent anywhere. A block that fails these checks shows why, its
  source, and an "Ask AI to fix it" button that sends a normal chat message.
- **Deploying AI over HTTPS.** A custom `http://` server on an `https://` page
  is mixed content: the browser may block it. Settings shows that warning
  (`insecureEndpointWarning` in `src/client/ai/connections.ts`) instead of
  silently downgrading; use an `https://` endpoint or a tunnel. If you set a
  CSP, put the exact provider origins in `connect-src` —
  `'self' https://api.openai.com https://api.anthropic.com
  https://generativelanguage.googleapis.com https://openrouter.ai` — plus any
  self-hosted endpoint you intend to use, never `*`. Send
  `Referrer-Policy: strict-origin-when-cross-origin` (or `no-referrer`).
  Anthropic browser calls require its
  `anthropic-dangerous-direct-browser-access` opt-in header, which the client
  already sets because the key is the learner's own and stays in their tab.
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

