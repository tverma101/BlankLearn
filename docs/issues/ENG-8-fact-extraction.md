# ENG-8: Extract facts and cards from notes

**Status: Partial (2026-12-08).** `extractCards` is shipped and deterministic, and it honors protected spans: code-only, math-only and front-matter-only inputs produce no cards. The acceptance measurement is missing. Using the quality fixtures' `keyFacts` as the only labels, it covers 6/46 key facts (0.13), returns zero cards on 4/8 fixtures, and has no precision figure; the required precision >= 0.8 and recall >= 0.7 are unmet. Remaining work is the labelled expected-fact set plus a precision/recall harness, or an explicit re-scope of this acceptance.

**Labels:** engine, core · **Milestone:** M2 · **Depends on:** ENG-1 · **Blocks:** PRD-6, ENG-9, ENG-11

## Problem
The engine only knows *spans to blank*. Flashcards, tests and learn rounds need **facts**: a cue and an answer, with enough context to stand on their own away from the page.

## Proposal (deterministic, no model)
`extractFacts(markdown, options) => Fact[]` in `src/core/facts.ts`:

```ts
type Fact = {
  id: string;                 // stable hash of kind + normalised cue + answer
  kind: 'definition' | 'key-term' | 'quantity' | 'list-item' | 'table-row';
  cue: string;                // "Exergonic" / "Glycolysis yields ___ ATP"
  answer: string;             // "energy is released" / "2"
  context: string;            // the source sentence, Markdown-safe
  sourceRange: SourceRange;   // to show and re-attach after edits
  score: number;              // shared ranking with cloze selection (ENG-6)
};
```

Patterns, in priority order:
1. **Definition sentences:** `X is/are/means/refers to/is called Y`, `X: Y`, `X — Y`, `X = Y` (prose, not math).
2. **Bold or emphasised term** plus the rest of its sentence.
3. **Two-column tables:** column 1 → column 2, header row as the relation name.
4. **Heading over a bullet list:** "Stages of respiration" → each item (also a list-order fact).
5. **Quantity with unit:** `about 2 ATP`, `37 °C`: cue is the sentence with the number hidden.
6. **Key term in context:** fallback from cloze selection (ENG-6) when no pattern fits.

- Facts are de-duplicated by normalised answer (ENG-3 rules).
- Cards = facts as `{ front: cue, back: answer, context }`, editable by the learner (PRD-10). Edited cards keep `sourceRange` so they can be re-attached.

## Acceptance
- ENG-1 fixtures get labelled expected facts; precision ≥ 0.8 and recall ≥ 0.7 at default settings.
- Never emits a fact whose answer sits inside code, math, a URL, or front matter.
- Same input gives byte-identical output; `ALGORITHM_VERSION` covers facts too.
