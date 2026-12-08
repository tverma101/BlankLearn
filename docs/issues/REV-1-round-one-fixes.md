# REV-1: Close the open round-one review findings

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

## Status on main 847620c (2026-12-07)

**Open.** Every REV-1 bullet except Unicode boundaries is now demonstrated: entities, YAML/TOML front matter and image alt text are protected (`3eca563`); placeholder-shaped text round-trips through Anki export (`0b24215`, PR #85); fractions and math whitespace work (`d324a73`, PR #100; quantity/fraction candidates in `f2b803b`, PR #89) and lone currency no longer suppresses its text node (`b9d5298`); structural manual ranges are rejected (`e39610e`); invalid ranges return 422; `shuffle`/`seed` are rejected with 400; SPA fallback, 404s and 415s are fixed (PR #91); and a 100 KiB worst-case input generates in 225-304 ms. Remaining: a manual range inside a ZWJ grapheme is aligned to code points but accepted rather than rejected, so `👨‍👩‍👧‍👦` can be blanked as `👨`.
