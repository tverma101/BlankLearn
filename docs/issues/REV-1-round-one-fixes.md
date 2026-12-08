# REV-1: Close the open round-one review findings

**Status: Open (2026-12-08, `b793d1b`).** Most checklist items now have regression tests on main: surrogate ranges, entities/front matter/image alt text, removal of cloze `shuffle`/`seed`, fractions/currency/math whitespace, shared override normalization and visible 4xx refusals, SPA/charset handling, and unmocked end-to-end contracts. The 100 KiB acceptance budget is restored and CI-gated by PR #107: local `npm run benchmark:100k` medians are 358-391 ms under the 500 ms budget, and CI runs the same probe with a 750 ms ceiling (CI medians 488-639 ms). The original wording "under 500 ms on CI hardware" is not met by the noisier runner; the local 500 ms acceptance is. The HTTP schemas still accept `targetBlankCount`/`maxBlanksPerBlock` up to 100,000 even though the core caps selected blanks at 4,000. Keep REV-1 open only for that cap policy and for deciding whether the CI ceiling should be documented as the CI acceptance.

**Labels:** engine, server, security · **Milestone:** M0 · **Source:** [`docs/REVIEW_ROUND_1.md`](../REVIEW_ROUND_1.md)

## Problem
The first adversarial review left findings open. Two are critical, and new modes (tests, learn, review) will send more and larger requests through the same code.

## Must fix before M4
- **Critical:** CPU-bound generation can monopolise the Fastify event loop (dense input, deeply nested emphasis). Add complexity budgets, tighten caps, and derive `targetBlankCount` / `maxBlanksPerBlock` limits from input size.
- **Critical:** manual ranges can split UTF-16 surrogate pairs or graphemes. Reject invalid boundaries in core and API.
- **High:** HTML entities (`&amp;`) are tokenised as words; YAML/TOML front matter is not protected; image alt text can be blanked but not answered.

## Should fix
- `shuffle` and `seed` change `exerciseId` but not output: implement or remove (ENG-9 needs a real seed).
- Fractions (`1/2`), lone currency (`$5`), and math whitespace (`x + 1`) grading.
- Server override validation should reuse core normalisation; invalid range includes should fail visibly (400/422), not be ignored.
- SPA fallback and content-type hook masking 404s; non-UTF-8 JSON charsets.
- More unmocked end-to-end contract tests across parser, selector and grader.

## Acceptance
- Each item has a regression test, and `docs/REVIEW_ROUND_1.md` marks it fixed with the commit.
- A 100 KB worst-case input generates in under 500 ms on CI hardware.
