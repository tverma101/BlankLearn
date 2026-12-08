# Roadmap: from cloze notes to a full study app

BlankLearn today does one thing: paste notes, get the key terms blanked in
place, type them back, check. This roadmap adds the standard study-app modes
(the set popularised by Quizlet: flashcards, learn, test, match, spaced
review) **on top of the notes**, without accounts, servers that store data, or
hosted AI.

Every issue below has a full write-up in [`docs/issues/`](issues/README.md)
and a matching GitHub issue.

## The idea in one picture

```
notes (Markdown, .md/.txt, later .pdf/.docx)
   │
   ▼  ENG-8  extract facts: term ↔ definition, key term in context, quantity, list member, table row
study set  =  notes + cards (editable, importable)          ── stored in the browser (PRD-2)
   │
   ├── Notes      cloze in place, what exists today           (ENG-1…7 decide what to hide)
   ├── Flashcards flip, know / still learning                 (PRD-6, UX-4)
   ├── Learn      adaptive rounds: choice → written → mastered (ENG-11, PRD-7, UX-6)
   ├── Test       generated paper: written, choice, true/false, matching (ENG-9, PRD-8, UX-5)
   ├── Match      timed pairs game                            (PRD-9)
   └── Review     due items across all sets, spaced            (PRD-3)
```

One engine decides **what is worth testing** (facts and key terms, ranked).
Every mode is a different way of asking about the same ranked facts, so
improving the engine improves every mode at once.

## Principles (unchanged)

- `src/core` stays deterministic and pure: same input, config and seed give
  the same output. Callers pass `now` and `seed`; core never reads the clock.
- No ML model or hosted AI. Small embedded word lists are fine.
- Never corrupt Markdown, code or math.
- No answer key in a generated paper. Grading replays the input on the server.
  Modes that must show answer text (choices, matching, flashcard backs) are
  explicit and documented in [SEC-1](issues/SEC-1-answer-exposure.md).
- Local-first: sets live in the browser; export and import are the backup and
  the way to share.
- Each action appears once. No streaks, badges or confetti.

## Milestones

| # | Milestone | Issues | Outcome |
|---|---|---|---|
| M0 | Harden | [REV-1](issues/REV-1-round-one-fixes.md), [ENG-1](issues/ENG-1-quality-benchmark.md) | Open round-one review fixes closed; a quality benchmark that every engine PR reports against. |
| M1 | Better hiding | [ENG-2](issues/ENG-2-answer-leakage.md) … [ENG-7](issues/ENG-7-difficulty-curve.md), [UX-1](issues/UX-1-manual-curation.md) | Blanks test facts, not filler; no answer visible elsewhere; learners can fix a bad blank. |
| M2 | Study sets | [ENG-8](issues/ENG-8-fact-extraction.md), [PRD-2](issues/PRD-2-library.md), [PRD-10](issues/PRD-10-set-editor.md), [UX-3](issues/UX-3-set-page.md), [PRD-1](issues/PRD-1-file-upload.md) | Notes become a saved set with cards you can edit, import and export. |
| M3 | Flashcards | [PRD-6](issues/PRD-6-flashcards.md), [UX-4](issues/UX-4-flashcards.md) | Flip cards, sort into know / still learning, keyboard first. |
| M4 | Tests | [SEC-1](issues/SEC-1-answer-exposure.md), [ENG-9](issues/ENG-9-test-generator.md), [ENG-10](issues/ENG-10-answer-matching.md), [PRD-8](issues/PRD-8-test-mode.md), [UX-5](issues/UX-5-test.md) | A generated practice test with four question types, graded on the server. |
| M5 | Learn and review | [ENG-11](issues/ENG-11-learn-scheduler.md), [PRD-7](issues/PRD-7-learn-mode.md), [UX-6](issues/UX-6-learn.md), [PRD-3](issues/PRD-3-spaced-review.md), [PRD-4](issues/PRD-4-progress.md) | Adaptive learn rounds; missed items come back on a schedule; honest progress. |
| M6 | Extras | [PRD-9](issues/PRD-9-match.md), PRD-1 phase 2 | Match game; PDF and Word upload. |

### Status (2026-12-08)

Shipped as first slices: ENG-8 (card extraction), PRD-2 / UX-3 (library and
set page with mode tabs; sets kept in localStorage), PRD-6 / UX-4
(flashcards), SEC-1 (`docs/SECURITY_MODEL.md`), ENG-9 / ENG-10 / PRD-8 / UX-5
(practice test), ENG-11 / PRD-7 / UX-6 (learn), PRD-9 (match), PRD-10 (edit,
add, delete with undo, import from paste or .csv/.tsv/.txt, export as .csv,
tab-separated text or a set backup), PRD-3 (Leitner review across all sets,
`src/core/review.ts`), PRD-4 (progress derived from stored attempts and review
boxes), UX-1 (edit blanks: remove, blank a phrase or selection, undo, reset)
and PRD-1 phase 2 (.pdf via pdf.js 6.5.438, loaded only when a PDF is opened:
444 KB / 134 KB gzip plus a 1.27 MB worker; .docx with no dependency).

Engine and tracker state:

- **Completed and closed:** ENG-1 quality benchmark, ENG-2 visible answers,
  ENG-3 duplicate answers, ENG-4 headings.
- **Partial:** ENG-5 phrase boundaries. Boundary failures are 0 and
  `final electron acceptor` is selected, but `electron transport chain` still
  has no eligible candidate and is not blanked.
- **Open:** ENG-6 key-fact recall is 89/138 (0.645) against the 0.80 target,
  with filler at 0. ENG-7 difficulty semantics still lack the named levels.
- **Partial:** ENG-8 `extractCards` is shipped, but the labelled expected-fact
  set and precision/recall acceptance are missing (6/46 key-fact coverage).
- **Open:** REV-1 only for the residual HTTP cap policy. PR #107 restored and
  CI-gated the 100 KiB budget: local medians are 358-391 ms under the 500 ms
  acceptance budget, and CI runs the same probe at a 750 ms ceiling (CI medians
  488-639 ms). The original "under 500 ms on CI hardware" wording is not met by
  the noisier runner. HTTP caps remain at 100,000 while the core clamps at
  4,000.

Not done: reordering cards in the editor, and the remaining M1 engine work
(ENG-5 … ENG-7), plus the ENG-8 acceptance harness and REV-1's cap policy.

M1 and M2 can run in parallel (engine vs client). M3 needs only M2. M4 needs
M2 and SEC-1. M5 needs M3 and M4's grading.

[PRD-5](issues/PRD-5-quiz-modes.md) (quiz modes) is superseded by PRD-6,
ENG-9 and PRD-8, which split it into flashcards and test question types.

## Engine plan: knowing what to hide, and what to ask

1. **Measure first (ENG-1).** Fixtures from real notes with labelled key facts
   and must-not-blank spans; metrics for visible-answer rate, duplicates,
   heading blanks, phrase boundaries, filler and key-fact recall.
2. **Hide better in notes (ENG-2…7).** No blank whose answer stays visible,
   one blank per answer, no headings, whole-term phrases, rarity-based
   importance, and difficulty levels defined by *what* is tested.
3. **Extract facts (ENG-8).** Deterministic patterns turn notes into ranked
   facts: `X is/means/refers to Y`, `X: Y`, `X – Y` list items, bold term plus
   its sentence, two-column tables, quantity-with-unit, headings over bullet
   lists. Each fact keeps its source range, so a card can show its context and
   be re-attached after the notes are edited.
4. **Ask in different shapes (ENG-9).** From ranked facts and a seed, build a
   paper of written, multiple-choice, true/false and matching questions.
   Distractors come from the same set and the same kind (numbers with numbers,
   terms with terms, similar length), never from outside the notes.
5. **Grade generously but honestly (ENG-10).** Existing normalisation plus
   typo tolerance, listed alternatives (`a / b`, `a; b`), ignoring
   parentheticals, and an "I was right" override that is recorded, not hidden.
6. **Adapt (ENG-11, PRD-3).** A pure mastery model per card for learn rounds
   and a Leitner schedule for long-term review.

## UX plan

Mockups (rendered from the real stylesheet) are in
[`docs/mockups/roadmap/`](mockups/roadmap/).

- **Rail:** `new quiz`, `library`, `review (n due)`, then the open set. Still
  navigation only.
- **Set page (UX-3):** title, source, mode tabs as bracket links
  `[notes] [flashcards] [learn] [test] [match]`, and the card list as dotted
  leader rows (term ····· definition, star, edit).
- **Notes (today's screen):** unchanged, plus UX-1 edit-blanks.
- **Flashcards (UX-4):** one large card, space to flip, ← still learning,
  → know, progress `12 / 40`; options (front side, shuffle, starred only) are a
  sub-option like difficulty.
- **Learn (UX-6):** one question at a time, choice first then written, a
  per-round progress rule, round summary with the terms you missed.
- **Test (UX-5):** options panel (count, question types, answer with), a
  numbered paper with dashed separators, one submit, results with each
  missed question explained and `[retake missed]`.

## Out of scope

Accounts, classes, server-side storage or sharing links, AI chat or AI
generation, image-occlusion and diagram sets, audio recording. Text-to-speech
via the browser's own speech API may come later as an option.
