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

## Error model

Errors use `application/problem+json`-style objects. Validation failures are `400`; oversized input is `413`; unsupported media type is `415`; semantic generation/override failures are `422`.
