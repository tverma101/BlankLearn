# ENG-5: Phrase answers must be whole terms

**Status: Partial (2026-12-08).** Phrase-boundary failures are **0** on all eight fixtures, and `final electron acceptor` is selected at difficulties 50, 75 and 100. The second acceptance bullet is not met: `electron transport chain` has no eligible phrase candidate and is never selected, including when its sentence is generated in isolation. Remaining work is noun-proof/candidate selection for that compound subject; keep this open until it is selected and boundary failures stay at zero.

**Labels:** engine, quality · **Depends on:** ENG-1

## Problem
Phrase candidates are sliding n-gram windows (`enumeratePhrases` in `src/core/candidates.ts`) with no notion of where a term ends. At difficulty 55–100 the sample produces:

- `Glycolysis splits glucose`
- `Pyruvate oxidation prepares` / `Pyruvate oxidation prepares pyruvate`
- `Krebs cycle finishes` / `Krebs cycle finishes dismantling`
- `oxygen becomes`, `OIL RIG trick`

Nobody can recall an arbitrary verb-tailed fragment, so these blanks feel random.

## Proposal (deterministic, no model)
- Phrases must not start or end on a verb, function word or adverb. Use a compact embedded lexicon of common English verbs and inflection rules (`-s`, `-es`, `-ed`, `-ing` after a noun) plus the existing stopword list.
- Prefer phrases that are:
  - (a) a whole bold or emphasis span,
  - (b) a capitalised multiword term,
  - (c) repeated verbatim in the passage, or
  - (d) followed by a definition cue (`is`, `means`, `refers to`, `:`).
- When a phrase and its head noun overlap, keep the one with better ENG-1 boundary quality, not the longest.

## Acceptance
- ENG-1 phrase-boundary failures = 0 on fixtures.
- `electron transport chain` and `final electron acceptor` are still selected.
