# BlankLearn review round 1 synthesis

Updated: 2026-12-06 17:23 EST

Round 1 consisted of four read-only review lanes: core correctness, server/security, UX/accessibility, and adversarial edge cases. This document consolidates their findings and the current paused status.

Status legend:

- **Fixed/checkpointed** — implemented in the current checkout and covered by passing tests, though still subject to normal review.
- **Partial** — some layers or cases are addressed, but important paths remain open.
- **Open** — not yet implemented.
- **Decision needed** — product/threat-model choice required before implementation.

## Highest-priority unresolved items

| Priority | Status | Finding | Required direction |
|---|---|---|---|
| Critical | Fixed/checkpointed | CPU-bound generation can monopolize the Fastify event loop. Dense valid input and deeply nested emphasis can take seconds or longer. | Added parser/selection complexity budgets, candidate and blank caps, indexed range lookups, fixed-shape candidate ids, and memoized term/verb/pair verdicts. The acceptance probe first measured 531 ms; clean six-run samples improved from a 379 ms median on `ef229bc` to 235 ms on the rebased `f2b803b` tree, with every clean run under 500 ms. Worker isolation and per-client rate limiting remain deployment concerns, documented in the README. |
| Critical | Open | Manual ranges can split UTF-16 surrogate pairs and create malformed Unicode. Grapheme boundaries can also be split. | Reject invalid range boundaries in core and API; add well-formedness defenses and Unicode tests. |
| High | Partial | Placeholder-shaped user text can still corrupt **core** Anki export. Generation skips colliding numbers and the client renderer/exporter now leave unmatched tokens literal, but core export still reasons textually/numerically. | Make export occurrence-aware or fail closed on unmatched placeholder-shaped text; test duplicate literals and literals in code/math. |
| High | Open | Valid HTML entities such as `&amp;` are tokenized as ordinary words, so `amp` can be blanked and the entity corrupted. | Protect valid named/numeric character reference spans before candidate extraction. |
| High | Open | YAML/TOML front matter is not actually protected because front-matter parsing is not enabled or pre-scanned. Metadata can be blanked across structural lines. | Enable `remark-frontmatter` or pre-scan/protect front matter; consider rejecting phrase candidates across newlines. |
| High | Open | Image alt text can be blanked, but placeholders inside an `<img alt>` attribute cannot become answer inputs. | Protect image alt text in v1, or design a visible caption-based editing surface. |
| High | Decision needed | Answer concealment is not a real security boundary: generate exposes source ranges, the client knows the source, and grading reveals expected answers after submission. Empty submissions currently expose all answers. | Either document local self-study cheatability explicitly or redesign with server-side opaque exercise storage and completion policies. Immediate mitigation: reject empty submissions or avoid revealing untouched answers. |

## Core correctness findings

| Status | Finding | Notes |
|---|---|---|
| Fixed/checkpointed | `shuffle` and `seed` were accepted cloze options with no effect. | Removed from `GenerationOptions`; the strict HTTP schemas now reject both with `400 VALIDATION` for generate, analyze and grade. Study endpoints keep their real, required `seed`. |
| Fixed/checkpointed | Math grading was exact about whitespace around operators: `$x+1$` accepted `x+1` but not `x + 1`. | `normalizeAnswer` now canonicalizes spacing around binary operators and common multiplication spellings, with must-accept and must-reject coverage. Fraction/decimal equivalence remains out of scope because no documented rule makes it safe. |
| Open | Fraction tokenization is unreachable: `1/2` becomes `1` and `2` because the broader numeric alternative wins first. | Reorder/restructure the numeric regex; test fractions, dates, ratios, and grading expectations. |
| Open | A single currency amount such as `$5` is treated as unclosed math and suppresses the rest of its text node. | Extend the currency heuristic before unclosed-math fallback. |
| Partial | Visible link labels are protected, which prevents leakage but is over-broad when the URL does not contain the answer. | Current blanket protection is safe. Decide whether to make protection conditional on normalized destination overlap or document the quality tradeoff. |
| Open | Manual include ranges can cross structural Markdown boundaries or entities/escapes even when technically inside a text node. | Add structural boundary validation beyond surrogate safety. |
| Open | Difficulty 0 can produce zero blanks on short inputs even when eligible candidates exist. | Decide whether density rounding should guarantee one blank when quality candidates exist; preserve explicit `targetBlankCount: 0`. |
| Open | Most orchestration unit tests mock parser/selector boundaries. | Add more unmocked end-to-end contract tests for cross-layer offset/protection/normalization behavior. |

## Server/API findings

| Status | Finding | Required direction |
|---|---|---|
| Open | Server override validation uses weaker normalization than the core. Valid selectors like `300°C` vs `300 °C`, `1000` vs `1,000`, and `H2O` vs `H₂O` can be rejected before core generation. | Use one shared core normalization/selector-resolution implementation; add unmocked server integration tests. |
| Open | Invalid or unresolvable range includes can be accepted and silently ignored while generation returns 200. | Validate bounds and synthesizability; return visible 400/422 semantic failures rather than warnings only. |
| Open | Synthetic range includes can bypass candidate/text excludes because the synthetic candidate has a different id/range. | Resolve synthetic candidates before conflict validation and apply excludes by overlap as well as id. |
| Fixed/checkpointed | Non-UTF-8 JSON charsets were accepted while decoded as UTF-8. | The shared JSON media-type check now rejects any declared charset other than `utf-8`/`utf8`, and malformed or duplicate charset parameters, with `415` before parsing. Fastify and the Worker use the same check. |
| Fixed/checkpointed | SPA fallback returned successful HTML for missing assets and `/api` paths; HEAD behavior was inconsistent. | Fallback now requires `GET`/`HEAD`, an HTML `Accept`, and an extensionless application path. Missing assets, asset-directory paths, non-document requests, and traversal-like paths return `404` problem+json with `Cache-Control: no-store`; HEAD matches GET without a body. The Worker enforces the same policy around `ASSETS`. |
| Fixed/checkpointed | The global content-type hook masked routing errors. | The JSON media-type check now runs only on matched POST API routes, so unknown routes answer `404` regardless of body content type while real routes still reject non-JSON bodies with `415`. |
| Open | Schema caps are far too permissive (`targetBlankCount`/`maxBlanksPerBlock` up to 100,000, token gap 0). | Derive caps from input size/word count and enforce a maximum selected blank count. |
| Positive | Strict schemas reject client-supplied answer keys; unknown errors are masked; localhost-only CORS and loopback default host are sensible. | Preserve these properties. |

## UX/accessibility findings

| Status | Finding | Notes |
|---|---|---|
| Fixed/checkpointed | “Try again” after grading failure regenerated the exercise and could erase typed work. | Retry operation is now tracked and grading errors retry grading. |
| Fixed/checkpointed | The unblanked source remained visible beside the exercise. | The editor is now hidden behind an explicit **Edit feedback** disclosure after generation. |
| Fixed/checkpointed | `hintLevel: "none"` still exposed lengths through the word bank and input widths. | Client now suppresses length text/length-derived sizing for no-hint mode. The underlying public API still exposes `hint.length`, so the contract should still be clarified. |
| Fixed/checkpointed | Correct answers were disabled and removed from keyboard/focus review. | They are now read-only and focusable. |
| Fixed/checkpointed | New exercise/reset did not invalidate in-flight requests. | Requests are aborted/invalidated with an epoch guard. |
| Fixed/checkpointed | Client Anki export stripped braces and corrupted `$x^{10}$`. | Client export now preserves ordinary math braces and escapes Anki-sensitive sequences more conservatively. Core export still needs review. |
| Fixed/checkpointed | Session restore ignored algorithm-version changes. | Mismatched algorithm versions are dropped while retaining pasted source. |
| Fixed/checkpointed | Low placeholder contrast, missing logical `h1`, IME Enter handling, narrow-width overflow, and unrealistic difficulty fixture. | Addressed in the checkpoint with tests. |
| Open | Manual include/exclude repair UX is absent even though the API supports overrides. | Add an analyze-driven secondary repair flow after core override semantics are fixed. |
| Open | Placeholder collisions require end-to-end browser verification with duplicates, code/math literals, and export. | Some unit coverage exists, but integration coverage remains incomplete. |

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

## Positive findings that should be preserved

- Generation is deterministic across repeated calls in ordinary tested corpora.
- Public generate responses explicitly omit direct answer-key fields.
- Closed math, inline/fenced code, tables, links, Unicode prose, and normal Markdown structure generally survive replacement.
- Raw HTML is skipped in the client; tested script/image injection paths did not produce direct XSS.
- `javascript:` links were sanitized to empty hrefs by the Markdown renderer.
- Grading rejects duplicate/unknown blank IDs and strict schemas reject client-provided answer keys.
- Numeric, unit-spacing, chemistry, case, punctuation, and Unicode normalization infrastructure is substantial and well-tested in isolation.

## Recommended implementation order after resuming

1. **Safety/correctness first:** Unicode boundaries, entities, front matter, image alt text, literal-placeholder core export behavior.
2. **Override contract:** shared normalization, range validation, exclude precedence, semantic error visibility.
3. **Performance:** input complexity limits, caps, indexed overlap/protected-span checks, worker/rate-limit decision.
4. **Learning quality:** math whitespace grading, fractions, currency, short-input density policy, link-label quality tradeoff.
5. **Product clarity:** answer-concealment threat model and API documentation.
6. **Manual repair UX:** analyze/include/exclude workflow after the underlying override contract is trustworthy.
7. **Round 2 review** only after the above are integrated and verified.
