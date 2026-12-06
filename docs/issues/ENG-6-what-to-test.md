# ENG-6: Blank the facts, not the filler

**Labels:** engine, quality · **Depends on:** ENG-1

## Problem
Generic words score as content words:

- `means` is blanked twice ("it means ▢ photosynthesis", "The plus sign ▢").
- `process`, `released` and `molecules` are blanked twice each.

Meanwhile the fact being taught is missed. In "makes about **2 ATP**" the engine blanks `ATP` (already visible everywhere) instead of `2`, because single-digit numbers get −2 (`src/core/candidates.ts`, number scoring).

## Proposal
- **Generic-word list:** add an academic-filler list (`means`, `process`, `result`, `form`, `part`, `type`, `way`, `released`, `enters`…) that scores like stopwords unless bold or defined.
- **Rarity:** embed a small English frequency list (top ~10k words, a few KB gzipped). Score common words down and domain terms up. This replaces "long word" as the proxy for importance.
- **Facts:** treat bold/emphasis spans as whole answers. Quantity-plus-unit pairs (`2 ATP`, `32–34 ATP`, `5 mL`) blank the **number** when the unit is a visible repeated term. In definition patterns (`X means Y`, `X is the Y`, `X: Y`), blank X or Y and never the cue word.

## Acceptance
- ENG-1 filler rate ≤ 5%, and key-fact recall ≥ 80% at difficulty 50 across fixtures.
