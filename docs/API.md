# API overview

BlankLearn's API is stateless and deterministic. Correct answers are never present in generate responses. Clients keep the exact generation input and submit it with answers for grading; the server replays generation to reconstruct the key.

## Endpoints

### `GET /api/health`

Returns service liveness and the cloze algorithm version.

### `POST /api/analyze`

Accepts Markdown source and optional generation configuration. Returns scored candidates, protected spans, warnings, and statistics. Intended for manual-review and override UX.

### `POST /api/generate`

Accepts `sourceMarkdown`, `difficulty` (0–100), optional generation/normalization settings, and include/exclude overrides. Returns:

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
text, and an added card whose term already exists is skipped.

- `POST /api/cards` `{ sourceMarkdown, edits? }` → `{ cards }`. Each card has `id`,
  `kind` (`definition` or `cloze`), `term`, `definition`, `context` and `line`.
  Both sides are included because flashcards and match show them. `422
  NO_ELIGIBLE_CANDIDATES` when the notes (with edits) give no cards.
- `POST /api/test` `{ sourceMarkdown, config: { count, types, answerWith }, seed, cardIds? }`
  → `{ testId, questions }`. Types are `written`, `choice`, `true-false` and
  `matching`. No answer key: options are unlabelled and seeded-shuffled.
  `cardIds` restricts the paper (retake missed).
- `POST /api/test/grade` the same fields plus `testId` and `answers` (keyed by
  question id) → `{ correct, total, results }` with expected answers and the
  source sentence. `409 EXERCISE_MISMATCH` when the replayed paper differs.
- `POST /api/learn/round` `{ sourceMarkdown, mastery, seed }` → up to seven
  questions (choice for new cards, written after) and the mastery counts.
- `POST /api/learn/answer` `{ sourceMarkdown, mastery, cardId, type, response, override? }`
  → `{ correct, close, expected, context, state }`. `override` is "I was right".

## Error model

Errors use `application/problem+json`-style objects. Validation failures are `400`; oversized input is `413`; unsupported media type is `415`; semantic generation/override failures are `422`.
