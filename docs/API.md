# API overview

BlankLearn's API is stateless and deterministic. Correct answers are never present in generate responses. Clients keep the exact generation input and submit it with answers for grading; the server replays generation to reconstruct the key.

## Endpoints

### `GET /api/health`

Returns service liveness and the cloze algorithm version.

### `POST /api/analyze`

Accepts Markdown source and optional generation configuration. Returns scored candidates, protected spans, warnings, and statistics. Intended for manual-review and override UX.

### `POST /api/generate`

Accepts `sourceMarkdown`, `difficulty` (0–100), optional generation/normalization settings, and include/exclude overrides. The resolved `difficulty` object names the level (`gentle` 0–24, `focused` 25–44, `demanding` 45–74, `expert` 75–100) and whether numbers are included (`includeNumbers`); levels add content in order — ordinary phrases and definitions at Focused, numbers/quantities at Demanding, math and supporting terms with no hints at Expert — and Gentle never exceeds 5 blanks per 100 words. Gentle's ordinary blanks are single words; the narrow exception is a complete fact-card subject seed, which is high-evidence key-term content and may be multiword. When an Expert request exhausts the passage's safe terms below the density target, the response carries a `TARGET_CLAMPED` warning saying the passage is exhausted (counts only). A prose block written mostly in a spaceless script (Chinese, Japanese, Thai and similar) that yields no blank carries a `SPACELESS_SCRIPT` warning explaining that automatic blanking needs spaces between words; the warning never contains answer text. Automatic blanks are unique per answer by default; pass `options.allowRepeatAnswers: true` to opt into repeated surfaces. A long paragraph is capped in 60-word chunks so large single-paragraph notes still produce a proportional exercise. A manual include inside an illustrative example or a structural table header is rejected with `MANUAL_OVERRIDE_REJECTED`; a forced blank whose answer remains visible is rejected with `ANSWER_VISIBLE`. Cloze generation has no `shuffle` or `seed` option: blank order is the source reading order, and generation is already deterministic. Sending either under `options` is a `400 VALIDATION` error. `options.targetBlankCount` and `options.maxBlanksPerBlock` are limited to the core generation ceiling of 4,000; larger HTTP values are a `400 VALIDATION` error. A direct core caller may pass a larger value and receives a `TARGET_CLAMPED` warning instead, because the engine always caps selected blanks at 4,000. The study endpoints below use their own required `seed` to order papers and rounds. Returns:

- deterministic `exerciseId`
- `clozeMarkdown` with stable blank placeholders
- public blank metadata (ids, ranges, lengths, hints; no answers)
- resolved difficulty, warnings, and statistics

### `POST /api/grade`

Accepts the exact `generationInput`, optional `exerciseId`, and submitted `{ blankId, value }` answers. Replays generation server-side and returns per-blank correctness plus post-submission expected answers.

### Study modes

All study endpoints are stateless like grading: each request carries the
notes, and the server rebuilds the cards (and the paper) from them. What each
mode may send to the client is set out in [`SECURITY_MODEL.md`](SECURITY_MODEL.md).

Every study request also takes optional `edits`, the learner's card changes
kept in the browser: `{ changed?: { [cardId]: { term, definition } },
deleted?: cardId[], added?: { term, definition }[] }` (text 1–1000
characters). The server applies them after extraction: changed cards keep
their id, deleted cards are dropped, added cards get a stable id from their
text, and an added card whose normalized term or definition already exists is
skipped. Cards are deduplicated on both sides after extraction and after
edits: one card per normalized term and one per prompt/definition, first in
reading order. A definition sentence whose subject was inferred from grammar
(`A process is spontaneous…`) is ignored when that subject is on the closed
generic-subject list (`process`, `thing`, `system`, `result`, `form`, `part`,
`type`, `way`, and their plurals); an explicitly marked term (`**Process**`),
list entry or table cell is still honoured.

- `POST /api/cards` `{ sourceMarkdown, edits? }` → `{ cards }`. When the notes
  produce more cards than the 200-card cap keeps, the reply also carries
  `totalCards` (how many cards extraction produces before the cap) and
  `truncated: true`, so the client can show the first 200 of the total instead
  of stopping silently. Each card has `id`,
  `kind` (`definition` or `cloze`), `term`, `definition`, `context` and `line`.
  When the notes ran the next sentence into a definition, `definition` and
  `context` leave it out and `fullDefinition` holds the whole text; the `id`
  does not change.
  Both sides are included because flashcards and match show them. Cards
  inferred from prose come only from outside the parser's protected spans and
  illustrative spans: front matter, code, math, links, raw HTML, worked
  examples and sample problems never become inferred cards. An explicit
  `**term**: definition` card is author-supplied, whether it is a paragraph, a
  flat-list item or a nested-list item; it keeps its protected Markdown and
  example-section placement. Fact seeds re-check both span sets, so an
  explicit card never makes the cloze engine blank protected or example
  content. `422 NO_ELIGIBLE_CANDIDATES` when the notes (with edits) give no
  cards.
- `POST /api/test` `{ sourceMarkdown, config: { count, types, answerWith }, seed, cardIds? }`
  → `{ testId, questions, warnings }`. Types are `written`, `choice`,
  `true-false` and `matching`. `count` is the target number of questions
  (1 to the deck cap, 200 cards). A matching question combines three or four cards with distinct
  answer surfaces. When the paper also requests single types, matching keeps
  one disjoint group whenever three distinct cues exist; it uses four cues
  when the deck can spare distinct cards, otherwise three. The other
  `count - 1` slots use the requested single types. If the deck is too small
  to supply the group and every single question from distinct cards, the
  matching cards are also used as singles so `count` is still exact; the
  matching group itself remains disjoint. Those reused cards keep the same
  prompt, so a cue can appear once in the matching group and once as a single;
  single prompts and matching cues remain unique within their own modes. With
  `count: 1`, a possible matching group takes the only slot. When three
  distinct cues cannot be formed,
  matching is omitted and `warnings` contains `MATCHING_UNAVAILABLE` while the
  other requested types fill the paper. A matching-only paper builds disjoint groups
  until `count` is reached. Its hard maximum is
  `floor(distinct matching cues / 3)`: when fewer than three new cues remain,
  it returns fewer questions rather than repeating a cue or emitting an
  ambiguous match and reports `MATCHING_SHORTFALL`. Test and learn generation
  also deduplicate direct card input, so two cards sharing a prompt can never
  become two questions with identical prompts and competing correct options.
  No answer key: options are unlabelled and seeded-shuffled. `cardIds`
  restricts the paper (retake missed). `testId` is content-addressed: it covers
  `STUDY_VERSION`, the seed,
  the config, and every card's kind/term/definition (and quiz question, below) in source order. Editing a
  graded card changes the id even though the card id survives for progress.
  This is a contract change: ids from the old card-id-only scheme are invalid.
- `POST /api/test/grade` the same fields plus `testId` and `answers` (keyed by
  question id) → `{ correct, total, results }` with expected answers and the
  source sentence. Matching answers are arrays of option indexes in cue order;
  `-1` marks a cue the learner has not answered. Each result also carries
  `cardResults` (`{ cardId, correct }[]`, one entry per card in `cardIds`
  order): for matching, each pair is graded on its own, so a partly wrong
  group gives mixed entries and an unanswered pair counts as missed; for
  every other question type, the single entry repeats the question outcome.
  Typo and definition-paraphrase
  tolerance never accepts another card's real answer on the same side, so
  near-identical terms cannot mark the wrong card correct. `409
  EXERCISE_MISMATCH` when the replayed paper differs.
- `POST /api/learn/round` `{ sourceMarkdown, mastery, seed }` → up to seven
  questions (choice for new cards, written after) and the mastery counts.
- `POST /api/learn/answer` `{ sourceMarkdown, mastery, cardId, type, response, override? }`
  → `{ correct, close, expected, context, state }`. `override` is "I was right".
- Cards, test and learn requests also take `quiz?`: `{ prompt, choices, answer, why }[]`
  (up to 200), the learner's own quiz questions the set was made from. A card
  whose term is a `prompt` and whose definition starts with its right choice
  gets that question back: `/api/cards` adds `quiz: { choices, answer, why }`,
  and tests and Learn offer the quiz's own choices, take the choice alone as the
  answer, and return `why` as the context. Card ids and text do not change.
- A card whose term is a question (from a quiz, or ending in a question mark) is
  always asked as the question, in tests and Learn, whatever `answerWith` says.

## Manual overrides

`overrides.include` and `overrides.exclude` accept a `candidateId`, a verbatim `text` plus optional `occurrence`, or an exact `range`. An include may also carry `acceptedAnswers`; those aliases stay attached to the included blank through canonicalization, target selection, and backfill, and grading reports the matched alias.

- **Text selectors resolve against the source, not only the candidate catalogue.** A phrase that appears verbatim in prose but was never extracted is still a valid selector. An include becomes an explicit candidate at that occurrence; an exclude removes every candidate overlapping the containing phrase.
- **Excludes remove the containing phrase.** Excluding `protein` from `the protein quality control system` excludes the whole phrase rather than leaving `quality control system` exposed.
- **Includes must name a complete noun phrase.** The rule is identical for `text`, `range` and `candidateId` selectors, and the engine itself enforces it: an unsafe selector refuses the request with `OVERRIDE_FRAGMENT` (HTTP 422) instead of returning an exercise with the selector silently dropped. A proper prefix of a longer nominal run is upgraded to the complete eligible term (`Ribosomal protein` -> `Ribosomal protein gene`); a tail or interior slice, a shadowed phrase head, a bare function word or a phrase made only of function words, and a range that does not cover whole tokens are refused. A bare function word - preposition, coordinator, subordinator, determiner, pronoun, auxiliary/modal, or single-word adverb - is never includable, even when a candidate exists for it; whole terms that merely contain a function word (`part of the universe`, `number of accessible microstates`) remain valid. The same error refuses a selector that crosses a predicate or clause boundary (`open together`, `sodium pump exports`), so a verb form or clause is never emitted as a blank. On `Ames test detects mutations.`, the include `detects mutations` is refused because it names the predicate; a verb form is not a term even when its object is quizzed automatically. A lowercase noun-ending phrase that is not a fragment of a proven term still resolves verbatim, so uncatalogued terms such as `protein quality control` remain includable.
- **Ranges must exist in prose.** A range outside the source is `OVERRIDE_NOT_FOUND`; a range that crosses protected or inline Markdown structure is `PROTECTED_OVERRIDE`. A range that lies in one prose span but spans a predicate is rejected with `OVERRIDE_FRAGMENT` rather than silently ignored. Valid ranges still become explicit candidates, or upgrade to a complete term.
- **Unknown selectors are still errors.** A text selector with no occurrence in prose is `OVERRIDE_NOT_FOUND`; a selector covering protected Markdown is `PROTECTED_OVERRIDE`; the same candidate in both lists is `OVERRIDE_CONFLICT`.

## Transport and fallback

Every `POST` route requires `Content-Type: application/json`. An explicit charset must be UTF-8 (`utf-8` or `utf8`); a declared non-UTF-8 or ambiguous charset is `415 UNSUPPORTED_MEDIA_TYPE`, not a silently mojibaked body. Routing is resolved before body media-type validation, so an unknown route is `404` even when its body is `text/plain` or form-encoded; a real route still rejects that content type with `415`.

On the Node server, `GET` and `HEAD` requests for extensionless application paths may fall back to `index.html` when they accept HTML. Missing assets (any file extension or an `/assets/...` path), non-document requests, `/api` paths, and malformed or traversal-like paths return `404` `application/problem+json`; these errors carry `Cache-Control: no-store`, and `HEAD` returns the same status and content type without a body. The Worker applies the same document-only policy around the `ASSETS` binding, so an SPA rewrite cannot turn a missing script into a successful HTML page.

## Error model

Errors use `application/problem+json`-style objects. Validation failures are `400`; oversized input is `413`; unsupported media type or charset is `415`; semantic generation/override failures are `422`. `OVERRIDE_FRAGMENT` means an include named a sub-span of a longer phrase or a span crossing a predicate/clause boundary, and no complete noun term was available to upgrade it. `OVERRIDE_NOT_FOUND` includes a range outside the source. `PROTECTED_OVERRIDE` includes a range crossing protected or inline Markdown structure. These invalid-selector cases fail with `422` instead of returning a 200 with an ignored-override warning. The same rule is enforced inside the core: direct `generateCloze` / `gradeAnswers` calls throw `OverrideRefusalError` carrying the same code, so a caller cannot bypass include safety by skipping the HTTP layer. When generation selects no usable blanks, the `422` carries the most specific engine warning in `detail` and the full warning list, including `NO_USABLE_BLANKS`, instead of a bare message.
