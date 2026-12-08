# BlankLearn review round 1 synthesis

Updated: 2026-12-08

Round 1 consisted of four read-only review lanes: core correctness, server/security, UX/accessibility, and adversarial edge cases. This document keeps those findings but records their current state on main at `b793d1b`, after the 802-test suite and the ENG-1 quality gate were re-run.

Tracker at a glance: **REV-1 is closed** against the committed CI gate; the 100 KiB budget is restored and CI-gated at an approved best-of-three 1000 ms (the local 500 ms budget remains), and the HTTP schemas match the core 4,000-blank ceiling; **ENG-1 through ENG-4 are closed**; **ENG-5 is partial**; **ENG-6's 0.80 target is met at 112/138 (0.812)**; **ENG-7 is open**; **ENG-8 is partial**.

Status legend:

- **Fixed** — implemented on main and covered by a regression test.
- **Partial** — some paths are addressed, but an acceptance condition remains unmet.
- **Open** — not yet implemented or measured.
- **Accepted tradeoff** — deliberate product/security choice, documented rather than treated as a bug.

## Highest-priority unresolved items

| Priority | Status | Finding | Current state |
|---|---|---|---|
| Critical | **Fixed; closed against the committed CI gate** | CPU-bound generation can monopolise the Fastify event loop. | Complexity budgets, candidate/blank caps, indexed range lookups and memoized term proofs are merged (PR #90), and PR #107 restored and CI-gated the 100 KiB probe: local medians are **336 ms** under the 500 ms local acceptance budget, while CI runs the same probe with a documented best-of-three 1000 ms gate (CI medians **575-588 ms**). The literal "under 500 ms on CI hardware" wording is superseded by that committed gate; the local 500 ms budget remains. Close-out probe on `fa78535`: HTTP caps return `400 VALIDATION` at 100000/4001 and `200` at 4000; a split-grapheme include returns `422 OVERRIDE_FRAGMENT`; local benchmark medians were **462/486 ms** in two runs (one 652 ms sample on a loaded host). The HTTP cap policy is fixed as of #139. |
| Critical | Fixed | Manual ranges could split UTF-16 surrogate pairs or graphemes. | Ranges are expanded outward in `src/core/ranges.ts`; core and HTTP coverage is in `tests/core/robustness.test.ts` and `tests/server/study-guide.e2e.test.ts`. |
| High | Fixed | Placeholder-shaped user text could corrupt core Anki export. | Core export resolves placeholders by matching real blank ids and leaves unmatched literals alone (`src/core/export.ts`, `tests/core/export.test.ts`). |
| High | Fixed | HTML entities were tokenized as ordinary words. | Entities are protected spans; `tests/core/markdown.test.ts` and `tests/core/candidates.test.ts` cover them. |
| High | Fixed | YAML/TOML front matter was not protected. | Metadata-shaped front matter is a protected range; prose that merely starts with `---` stays ordinary content (`tests/core/markdown.test.ts`, `tests/core/facts.test.ts`). |
| High | Fixed | Image alt text could be blanked but could not become an answer input. | Alt text is protected; the client/export tests keep it literal. |
| High | Accepted tradeoff | Answer concealment is not a real security boundary. | Documented in `docs/SECURITY_MODEL.md`: this is local self-study, not cheat-proof; the server returns expected answers only after submission. |

## Core correctness findings

| Status | Finding | Current state |
|---|---|---|
| Fixed | `shuffle` and `seed` were accepted cloze options with no effect. | Removed from `GenerationOptions`; strict HTTP schemas reject both with `400 VALIDATION` for generate, analyze and grade. Study endpoints keep their real required `seed` (`tests/server/rev1-contract.test.ts`). |
| Fixed | Math grading rejected whitespace variants such as `x+1` vs `x + 1`. | `normalizeAnswer` canonicalizes spacing around binary operators (PR #100, `tests/core/answer-formatting.test.ts`). |
| Fixed | Fraction tokenization was unreachable. | Prose fractions such as `1/2` stay one quantity token (PR #89, `tests/core/candidates.test.ts`, `tests/core/quantity.test.ts`). |
| Fixed | A lone currency amount such as `$5` was treated as unclosed math. | Currency is distinguished from unclosed math (`tests/core/markdown.test.ts`). |
| Accepted tradeoff | Visible link labels are blanket-protected. | Safe against destination leakage; may protect a label whose URL would not reveal the answer. Documented API behavior. |
| Fixed | Manual include ranges could cross structural Markdown boundaries. | Shared override validation refuses protected or structurally invalid ranges with `PROTECTED_OVERRIDE` / `OVERRIDE_NOT_FOUND` (HTTP 422); see `docs/API.md` and `tests/server/study-guide.e2e.test.ts`. |
| Open | Difficulty 0 can produce zero blanks on short inputs even when eligible candidates exist. | The quality fixtures legitimately yield zero blanks at difficulty 0; no rule guarantees one when the score floor rejects the pool. This remains a product decision, not a quality-gate failure. |
| Fixed | Most orchestration tests mocked parser/selector boundaries. | Unmocked end-to-end contracts now cover parser, selector, grader and HTTP replay (`tests/core/end-to-end.contract.test.ts`, `tests/server/study-guide.e2e.test.ts`). |

## Server/API findings

| Status | Finding | Current state |
|---|---|---|
| Fixed | Server override validation used weaker normalization than the core. | Override validation shares core normalization and selector resolution; `tests/server/study-guide.e2e.test.ts` covers normalization-equivalent includes. |
| Fixed | Invalid or unresolvable range includes were accepted and silently ignored. | Invalid selectors now fail with a visible `422` (`OVERRIDE_NOT_FOUND`, `OVERRIDE_FRAGMENT` or `PROTECTED_OVERRIDE`) instead of returning 200 with a warning. |
| Partial | Synthetic range includes could bypass candidate/text excludes. | Shared override validation now applies conflict and protected-span rules; the dedicated synthetic-range/exclude interaction has less coverage than the ordinary include/exclude paths. |
| Fixed | Non-UTF-8 JSON charsets were accepted while decoded as UTF-8. | Explicit non-UTF-8 or ambiguous charsets are `415` before parsing; unknown routes stay `404` (`tests/server/http-contract.test.ts`, `tests/server/worker.test.ts`). |
| Fixed | SPA fallback returned HTML for missing assets and `/api` paths. | Missing assets, unknown routes and non-document requests return 404 problem+json; the Worker applies the same policy (PR #91). |
| Fixed | The global content-type hook masked routing errors. | Media-type validation runs only on matched POST API routes. |
| Fixed | Schema caps were permissive (`targetBlankCount` / `maxBlanksPerBlock` up to 100,000). | HTTP schemas now cap both at the core 4,000-blank ceiling and reject larger values with `400 VALIDATION`; direct core callers still clamp with `TARGET_CLAMPED` (`tests/server/rev1-contract.test.ts`). |
| Positive | Strict schemas reject client-supplied answer keys; unknown errors are masked; CORS and default host are loopback-safe. | Preserve these properties. |

## UX/accessibility findings

| Status | Finding | Current state |
|---|---|---|
| Fixed | Grading retry regenerated the exercise and could erase typed work. | Retry now retries grading. |
| Fixed | The unblanked source remained visible beside the exercise. | Source is behind an explicit edit disclosure. |
| Fixed | No-hint mode leaked lengths through the word bank and input widths. | Client suppresses length text and length-derived sizing. |
| Fixed | Correct answers were removed from keyboard/focus review. | They are read-only and focusable. |
| Fixed | New/reset did not invalidate in-flight requests. | Requests are aborted/invalidated with an epoch guard. |
| Fixed | Client Anki export stripped braces and corrupted `$x^{10}$`. | Client export preserves ordinary math braces and escapes Anki-sensitive sequences. |
| Fixed | Session restore ignored algorithm-version changes. | Mismatched algorithm versions are dropped while source and difficulty are retained. |
| Fixed | Low placeholder contrast, missing logical `h1`, IME Enter, narrow-width overflow. | Addressed with tests. |
| Partial | Manual include/exclude repair UX is absent. | UX-1 shipped remove/add-blank curation, but there is still no analyze-driven repair flow for arbitrary bad candidates. |
| Fixed | Placeholder collisions needed end-to-end proof. | Core/client export and rendering tests cover duplicates, code/math literals, front matter, tables and alt text. |

## Adversarial inputs

Representative inputs from the original review now have regression coverage across `tests/core/markdown.test.ts`, `tests/core/candidates.test.ts`, `tests/core/export.test.ts`, `tests/core/robustness.test.ts`, `tests/core/study-corpus.test.ts` and `tests/server/study-guide.e2e.test.ts`:

- HTML entities such as `&amp;` in prose.
- YAML/TOML front matter followed by ordinary lesson content.
- Emoji and manual ranges around UTF-16 offsets.
- Image alt text and ordinary prose.
- Lone currency amounts and fractions with or without units.
- Literal `⟦BL000001⟧` tokens mixed with real blanks.
- Dense 25-100 KiB prose and deep emphasis nesting.

## Positive findings that should be preserved

- Generation is deterministic across repeated calls in ordinary tested corpora.
- Public generate responses omit direct answer-key fields.
- Closed math, inline/fenced code, tables, links, Unicode prose and normal Markdown structure generally survive replacement.
- Raw HTML is skipped in the client; tested script/image injection paths did not produce direct XSS.
- Grading rejects duplicate/unknown blank IDs and strict schemas reject client-provided answer keys.
- Numeric, unit-spacing, chemistry, case, punctuation and Unicode normalization infrastructure is substantial and tested.

## Recommended implementation order

1. **REV-1:** closed on `fa78535`; its HTTP cap policy is fixed by #139, the 100 KiB budget is CI-gated by PR #107 at a best-of-three 1000 ms, and the local 500 ms budget remains.
2. **ENG-5 recall:** prove or select compound subjects such as `electron transport chain`; ENG-6's 0.80 target is met, and the remaining misses are spacing/position-blocked rather than selector gaps.
3. **ENG-7:** replace the single difficulty scalar with named levels that differ on every fixture.
4. **ENG-8 acceptance:** add labelled expected facts and a precision/recall harness, or explicitly re-scope the acceptance.
5. **Residual hardening:** decide the difficulty-0 zero-blank rule; keep the manual repair UX as its own product issue.
