# BlankLearn review round 1 synthesis

Updated: 2026-12-07, re-verified on main `847620c` (801 tests, `npm run quality` PASS).

Round 1 consisted of four read-only review lanes: core correctness, server/security, UX/accessibility, and adversarial edge cases. This document consolidates their findings and the current paused status.

Status legend:

- **Fixed/checkpointed** — implemented in the current checkout and covered by passing tests, though still subject to normal review.
- **Partial** — some layers or cases are addressed, but important paths remain open.
- **Open** — not yet implemented.
- **Decision needed** — product/threat-model choice required before implementation.

Re-verification note: the statuses below were re-checked by exercising the behavior on `847620c`, not by reading test names. The exact commands and results live in the status sections of the issue docs in `docs/issues/`; the remaining gaps are listed here and in the issue docs.

## Highest-priority unresolved items

| Priority | Status | Finding | Required direction |
|---|---|---|---|
| Critical | Fixed/checkpointed | CPU-bound generation can monopolize the Fastify event loop. Dense valid input and deeply nested emphasis can take seconds or longer. | Added parser/selection complexity budgets, candidate and blank caps, indexed range lookups, fixed-shape candidate ids, and memoized term/verb/pair verdicts. Re-verified on `847620c`: a 100 KiB dense input generates in 225/213/271 ms across three runs, and a 20,000-asterisk hostile input in 4 ms. Worker isolation and per-client rate limiting remain deployment concerns, documented in the README. |
| Critical | Partial | Manual ranges can split UTF-16 surrogate pairs, and grapheme boundaries can also be split. | Surrogate halves are now aligned outward to whole code points (`9b9409f`), so no malformed Unicode is produced, and the API returns 200 for a half-surrogate range after alignment. A manual range inside a ZWJ grapheme is still accepted: `👨‍👩‍👧‍👦` blanks as `👨`. Reject grapheme-interior boundaries in core and API and add ZWJ/combining-mark tests. |
| High | Fixed/checkpointed | Placeholder-shaped user text could corrupt core Anki export. | Core export now leaves unmatched placeholder-shaped text literal. On `847620c`, a source containing literal `⟦BL000001⟧` exports with that token unchanged (`exportAnkiCloze`, PR #85, `0b24215`). |
| High | Fixed/checkpointed | Valid HTML entities such as `&amp;` are tokenized as ordinary words, so `amp` can be blanked and the entity corrupted. | The parser protects entity spans (`3eca563`). On `847620c`, no blank overlaps `&amp;` and the entity survives in the cloze output. |
| High | Fixed/checkpointed | YAML/TOML front matter is not actually protected because front-matter parsing is not enabled or pre-scanned. | The parser emits a `frontmatter` protected span for both `---` and `+++` blocks (`3eca563`). On `847620c`, no blank overlaps the front matter. |
| High | Fixed/checkpointed | Image alt text can be blanked, but placeholders inside an `<img alt>` attribute cannot become answer inputs. | Image alt text is a protected span (`3eca563`). On `847620c`, a source containing `![photosynthesis chloroplast diagram details](pic.png)` produces no blank inside the image. |
| High | Decision needed | Answer concealment is not a real security boundary: generate exposes source ranges, the client knows the source, and grading reveals expected answers after submission. Empty submissions currently expose all answers. | Either document local self-study cheatability explicitly or redesign with server-side opaque exercise storage and completion policies. Immediate mitigation: reject empty submissions or avoid revealing untouched answers. Unchanged on `847620c`. |

## Core correctness findings

| Status | Finding | Notes |
|---|---|---|
| Fixed/checkpointed | `shuffle` and `seed` were accepted cloze options with no effect. | Removed from `GenerationOptions`; the strict HTTP schemas now reject both with `400 VALIDATION` for generate, analyze and grade. Study endpoints keep their real, required `seed`. Re-verified: `options.seed` returns 400. |
| Fixed/checkpointed | Math grading was exact about whitespace around operators: `$x+1$` accepted `x+1` but not `x + 1`. | `normalizeAnswer` now canonicalizes spacing around binary operators and common multiplication spellings, with must-accept and must-reject coverage. Re-verified over HTTP: `x + 1` grades correct, `x - 1` incorrect (PR #100, `d324a73`). |
| Fixed/checkpointed | Fraction tokenization is unreachable: `1/2` becomes `1` and `2` because the broader numeric alternative wins first. | Reordered numeric handling; on `847620c` the hostile source with `1/2 mole` and `3/4 volume` produces blanks `1/2` and `3/4` as whole candidates (PR #89, `f2b803b`). |
| Fixed/checkpointed | A single currency amount such as `$5` is treated as unclosed math and suppresses the rest of its text node. | On `847620c`, `It costs $5 and needs water today…` blanks `5` and later content words instead of suppressing the paragraph (`b9d5298`). |
| Partial | Visible link labels are protected, which prevents leakage but is over-broad when the URL does not contain the answer. | Current blanket protection is safe; the parser still emits a `link-text` protected span. Decide whether to make protection conditional on normalized destination overlap or document the quality tradeoff. |
| Fixed/checkpointed | Manual include ranges can cross structural Markdown boundaries or entities/escapes even when technically inside a text node. | Structural validation rejects prose-to-heading ranges with `Manual override range crosses Markdown structure` and refuses heading-interior ranges (`e39610e`). On `847620c`, all tested structural ranges fail with a 4xx instead of blanking. |
| Open | Difficulty 0 can produce zero blanks on short inputs even when eligible candidates exist. | All eight quality fixtures produce 0 blanks at difficulty 0 (and at 10); the sample yields 2 quantity blanks at 0. Decide whether density rounding should guarantee one blank when quality candidates exist; preserve explicit `targetBlankCount: 0`. |
| Fixed/checkpointed | Most orchestration unit tests mock parser/selector boundaries. | `tests/core/end-to-end.contract.test.ts` and `tests/server/study-guide.e2e.test.ts` now exercise unmocked parser→selector→grader and study-guide paths; the full suite is 801 tests. |

## Server/API findings

| Status | Finding | Required direction |
|---|---|---|
| Fixed/checkpointed | Server override validation uses weaker normalization than the core. Valid selectors like `300°C` vs `300 °C`, `1000` vs `1,000`, and `H2O` vs `H₂O` can be rejected before core generation. | Shared core normalization resolves all three pairs identically on `847620c`: `300°C` and `300 °C` both produce the `300 °C` blank; `1000` and `1,000` both fail with the same `OVERRIDE_FRAGMENT`; `H2O` and `H₂O` both produce the `H2O` blank. |
| Fixed/checkpointed | Invalid or unresolvable range includes can be accepted and silently ignored while generation returns 200. | An include of `{start: 0, end: 5000}` on a short source now returns `422 OVERRIDE_NOT_FOUND` with `Manual override range is outside the source`. |
| Fixed/checkpointed | Synthetic range includes can bypass candidate/text excludes because the synthetic candidate has a different id/range. | Excludes are applied to the resolved candidate: including and excluding the same term (by text or range) returns `422 OVERRIDE_CONFLICT`, including for range-synthesized includes. |
| Fixed/checkpointed | Non-UTF-8 JSON charsets were accepted while decoded as UTF-8. | The shared JSON media-type check now rejects any declared charset other than `utf-8`/`utf8`, and malformed or duplicate charset parameters, with `415` before parsing. Fastify and the Worker use the same check. Re-verified: `charset=iso-8859-1` returns 415 (PR #91, `eaaa420`). |
| Fixed/checkpointed | SPA fallback returned successful HTML for missing assets and `/api` paths; HEAD behavior was inconsistent. | Fallback now requires `GET`/`HEAD`, an HTML `Accept`, and an extensionless application path. Missing assets, asset-directory paths, non-document requests, and traversal-like paths return `404` problem+json with `Cache-Control: no-store`; HEAD matches GET without a body. Re-verified: `/missing-asset.js` returns 404 with `no-store` (PR #91, `eaaa420`). |
| Fixed/checkpointed | The global content-type hook masked routing errors. | The JSON media-type check now runs only on matched POST API routes, so unknown routes answer `404` regardless of body content type while real routes still reject non-JSON bodies with `415`. Re-verified: unknown `/api/nope` with `text/plain` returns 404; `/api/generate` with `text/plain` returns 415 (PR #91, `eaaa420`). |
| Partial | Schema caps are far too permissive (`targetBlankCount`/`maxBlanksPerBlock` up to 100,000, token gap 0). | The request schema still accepts 100,000, but the core clamps selected blanks to `MAX_BLANKS_PER_GENERATION` (4,000) with `TARGET_CLAMPED`, and the 100 KiB worst case runs in 225–304 ms. Derive the request caps from input size or reject the extreme values at the schema boundary. |
| Positive | Strict schemas reject client-supplied answer keys; unknown errors are masked; localhost-only CORS and loopback default host are sensible. | Preserve these properties. |

## UX/accessibility findings

| Status | Finding | Notes |
|---|---|---|
| Fixed/checkpointed | “Try again” after grading failure regenerated the exercise and could erase typed work. | Retry operation is now tracked and grading errors retry grading. |
| Fixed/checkpointed | The unblanked source remained visible beside the exercise. | The editor is now hidden behind an explicit **Edit feedback** disclosure after generation. |
| Fixed/checkpointed | `hintLevel: "none"` still exposed lengths through the word bank and input widths. | Client now suppresses length text/length-derived sizing for no-hint mode. The underlying public API still exposes `hint.length`, so the contract should still be clarified. |
| Fixed/checkpointed | Correct answers were disabled and removed from keyboard/focus review. | They are now read-only and focusable. |
| Fixed/checkpointed | New exercise/reset did not invalidate in-flight requests. | Requests are aborted/invalidated with an epoch guard. |
| Fixed/checkpointed | Client Anki export stripped braces and corrupted `$x^{10}$`. | Client export now preserves ordinary math braces and escapes Anki-sensitive sequences more conservatively. Core export also preserves literal placeholder-shaped text (PR #85). |
| Fixed/checkpointed | Session restore ignored algorithm-version changes. | Mismatched algorithm versions are dropped while retaining pasted source. |
| Fixed/checkpointed | Low placeholder contrast, missing logical `h1`, IME Enter handling, narrow-width overflow, and unrealistic difficulty fixture. | Addressed in the checkpoint with tests. |
| Open | Manual include/exclude repair UX is absent even though the API supports overrides. | Add an analyze-driven secondary repair flow after core override semantics are fixed. |
| Partial | Placeholder collisions require end-to-end browser verification with duplicates, code/math literals, and export. | Core export and the client renderer/exporter are covered in unit and server tests; a browser E2E pass over duplicate literals and code/math literals is still missing. |

## Adversarial inputs reproduced during review

Representative inputs that must become regression tests:

- `Use &amp; carefully in markdown text with enough additional words.`
- YAML front matter beginning with `---` followed by metadata and prose.
- `Emoji 😀 photosynthesis happens in chloroplasts during daylight hours.` with manual ranges around every neighboring UTF-16 offset.
- `![photosynthesis chloroplast diagram details](pic.png)` plus prose.
- `It costs $5 and needs water today for everyone here.`
- `The reaction uses 1/2 mole and 3/4 volume with enough other content words here.`
- `Literal token ⟦BL000001⟧ remains visible. Photosynthesis happens in chloroplasts during daylight hours.`
- Dense 25–80 KiB prose with permissive blank caps.
- Deep emphasis nesting formed by thousands of repeated `*` delimiters.

Current results on `847620c`: entities, YAML/TOML front matter and image alt text are protected; `$5` no longer suppresses the paragraph; `1/2` and `3/4` stay whole; the literal placeholder token round-trips through Anki export; 100 KiB dense input stays under 500 ms. The emoji manual-range corpus still exposes grapheme splitting: a half-surrogate range is aligned to the whole emoji, but a range inside a ZWJ family emoji blanks one scalar (`👨`).

## Positive findings that should be preserved

- Generation is deterministic across repeated calls in ordinary tested corpora.
- Public generate responses explicitly omit direct answer-key fields.
- Closed math, inline/fenced code, tables, links, Unicode prose, and normal Markdown structure generally survive replacement.
- Raw HTML is skipped in the client; tested script/image injection paths did not produce direct XSS.
- `javascript:` links were sanitized to empty hrefs by the Markdown renderer.
- Grading rejects duplicate/unknown blank IDs and strict schemas reject client-provided answer keys.
- Numeric, unit-spacing, chemistry, case, punctuation, and Unicode normalization infrastructure is substantial and well-tested in isolation.

## Recommended implementation order after resuming

1. **Safety/correctness remainder:** reject grapheme-interior manual ranges in core and API, with ZWJ/combining-mark tests.
2. **Learning quality:** raise ENG-6 key-fact recall at difficulty 50 to at least 0.80 and make the ENG-7 named levels real (ranked key-fact coverage rather than one density slider).
3. **Cap the request boundary:** reject or derive `targetBlankCount`/`maxBlanksPerBlock` limits from input size; keep the existing core clamp.
4. **Product clarity:** answer-concealment threat model, empty-submission policy, and API documentation for `hint.length`.
5. **Manual repair UX:** analyze/include/exclude workflow after the underlying override contract is trustworthy.
6. **Round 2 review** only after the above are integrated and verified.
