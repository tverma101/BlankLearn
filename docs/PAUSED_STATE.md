# BlankLearn paused state

> **Historical (2026-12-06).** Work resumed the same day: the UX was rebuilt and the repo was published. Current plan: the roadmap issues [#29](https://github.com/tverma101/BlankLearn/issues/29) and [#59](https://github.com/tverma101/BlankLearn/issues/59).

Updated: 2026-12-06 17:23 EST

## Current status (2026-12-08)

The checklist below is the 2026-12-06 pause snapshot, not the current backlog. On main (2026-12-08): ENG-1 through ENG-4 are closed; ENG-5 is partial (phrase-boundary failures are 0, and `electron transport chain` is blanked through a fact-card seed but has no eligible noun-phrase candidate); ENG-6's 0.80 target is met at 123/138 key-fact recall (0.891), with the remaining misses spacing/position-blocked; ENG-7 is open because named difficulty levels are not implemented; ENG-8's expected-fact acceptance is now measured — every ENG-1 fixture has committed cue/answer labels, and `npm run quality` reports 32/32 cue matches, 61/61 answer precision (1.000), 32/32 answer/fact recall (1.000), and 0 expected-answer false positives at default difficulty 50, with the #110 0.80/0.70 floors enforced; narrative prose is no longer blanked (0 ordinary-prose blanks at every fixture and difficulty, baseline 42 before the rule); card precision remains 32/32 baseline cards, 4/4 adversarial, and 36/36 combined with zero must-not-card violations; and REV-1 is open only for its literal 500 ms CI wording. PR #107 restored and CI-gated the 100 KiB budget (local 500 ms acceptance; CI best-of-three attempts against 1000 ms), and #139 capped `targetBlankCount` / `maxBlanksPerBlock` at the core 4,000-blank ceiling. The local probe is under its 500 ms budget: a 2026-12-08 run printed 327 ms and 337 ms medians on a 10-core host at load 2.7/2.3, while CI uses its 1000 ms best-of-three gate. Host speed varies; `npm run benchmark:100k` is authoritative. The other round-one hardening items listed below have tests on main. Use [`REVIEW_ROUND_1.md`](REVIEW_ROUND_1.md) and the open GitHub issues for current status.

## Pause status

Work is intentionally paused by user request. No implementation or review agents are active. The two round-one fix agents were cancelled after partial client work had already landed in the shared checkout; that partial work was verified and committed as a checkpoint.

The public GitHub repository has **not** been created yet. Nothing has been pushed.

## Current checkout

- Path: the repository root
- Branch: `main`
- Implementation checkpoint: `6f2a060 Checkpoint paused UX hardening`
- This state synthesis is committed after that checkpoint
- Working tree: clean at the final paused checkpoint
- Local preview servers: stopped

Commit sequence:

1. `a614adc Build BlankLearn end-to-end cloze learning app`
2. `fd39b2a Resolve dependency security findings`
3. `3722a32 Close cloze placeholder and link leakage edges`
4. `79179a8 Document cloze safety invariants`
5. `6f2a060 Checkpoint paused UX hardening`

## Verification evidence

At the paused checkpoint:

- `npm run typecheck`: passes
- `npm test`: **18/18 files, 259/259 tests passing**
- `npm run build`: passes; client and server builds complete
- `npm audit`: previously reported **0 vulnerabilities** after `fd39b2a`; no dependency files changed afterward
- Production browser smoke test before round-one UX hardening: the biology sample generated 26 blanks, math/Markdown rendered, one typed answer graded correctly, and retry/export controls appeared

The client bundle still emits a Vite size warning (~692 kB minified, ~210 kB gzip). This is a performance/code-splitting concern, not a build failure.

## Implemented product baseline

- Deterministic Markdown/LaTeX-aware cloze generation without a large ML model
- Protected inline/display math, inline/fenced code, URLs/link destinations, HTML, and visible link labels
- Difficulty-driven density, phrase length, math inclusion, score threshold, and hint behavior
- In-passage typed recall in rendered Markdown/KaTeX
- Stateless server-side grading by replaying the exact generation input
- Retry incorrect/unanswered flow
- Anki-style cloze export
- Local-first session persistence
- Fastify API with strict validation and RFC 9457-style errors
- Manual include/exclude overrides in the API/core, though not yet exposed as a repair UX

## Round-one hardening already committed

### Core/document safety

- Visible link labels are protected so link destinations cannot leak blanked answers.
- Generated placeholder numbers skip literal `⟦BLnnnnnn⟧` tokens already present in user text.
- The client does not ordinal-map unmatched numeric placeholder-like text, so literal sentinel-shaped user text remains literal in rendering.

### Client UX/accessibility checkpoint

- Grading retry retries grading rather than regenerating and erasing typed answers.
- The source editor is concealed behind an explicit edit disclosure after generation.
- `hintLevel: "none"` suppresses visible length hints and fixed answer-length sizing in the client.
- Correct answers use read-only rather than disabled inputs so they remain focusable/reviewable.
- New/reset flows invalidate in-flight generation and grading requests.
- Client Anki export preserves ordinary math braces such as `$x^{10}$` and leaves unmatched literal placeholder-shaped text unchanged.
- Saved sessions are dropped when their `algorithmVersion` no longer matches.
- Placeholder contrast, logical heading structure, IME Enter handling, narrow-width blank sizing, and difficulty fixtures were improved.

These changes are tested but should still receive normal review because the implementing agent was interrupted before producing its final report.

## Review round status

- Round 1 review: completed (core, server, UX, adversarial edge reviews)
- Round 1 fixing: partially complete and paused
- Round 2 review: not started
- Round 3 review: not started
- Public GitHub publication: not started

See `docs/REVIEW_ROUND_1.md` for the synthesized findings matrix and recommended resume order.

## Immediate resume checklist

When work resumes, do not start round 2 yet. First finish round 1:

1. Re-verify the checkpoint: `npm run typecheck && npm test && npm run build`.
2. Review the committed client checkpoint for completeness and regressions.
3. Fix the unresolved core correctness issues, especially entities, YAML front matter, Unicode range boundaries, image alt text, fractions, currency, math whitespace grading, and `shuffle`/`seed` semantics.
4. Fix exporter placeholder collisions in the **core** exporter and re-check client export behavior end to end.
5. Fix server/core override normalization consistency and override error semantics.
6. Add practical parser/selection complexity limits and decide whether generation needs a worker pool.
7. Explicitly document or redesign the answer-concealment threat model.
8. Only then run review round 2, fix it, run review round 3, fix it, publish the public repository, and verify CI/public visibility.

## Important unresolved product decision

BlankLearn currently prevents accidental display of answers in the generated exercise, but it is **not cheat-proof**. The learner/client necessarily knows the original source, public blank ranges can be sliced against that source, and grading currently returns expected answers after submission. For a local self-study tool this may be acceptable, but it must be documented clearly. True concealment would require server-side opaque exercise storage and a different grading contract.

## Agent/provider note

The original Tinsel implementation lane became unavailable because the free provider quota was exhausted; the alternate Vercel-gateway Tinsel route required a credit card. Review/fix agents were therefore run through the available Devin/SWE lane as directed. Delegated tasks report model `swe-2-1-medium` with maximum thought settings inherited from the parent.
