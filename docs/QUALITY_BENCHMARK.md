# Cloze quality benchmark (ENG-1)

The safety suite proves the engine does not corrupt Markdown, math or code and
that responses never contain answers. It does not measure whether the blanks
are *good study material*. This benchmark does.

```sh
npm run quality          # run the eight fixtures and enforce the committed baseline
npm run quality:update   # rewrite tests/quality/baseline.json after reviewed, intentional changes
```

The benchmark is deterministic. It calls the public `generateCloze` entry point
on committed fixtures, never reads the clock or randomness, and never calls a
model. The CLI prints one row per fixture and difficulty; a non-zero exit means
the gate failed.

## Fixtures

`tests/quality/fixtures/*.md` are eight short study guides from different
subjects: biology, chemistry with units, maths with LaTeX, history, programming
with a fenced code block, language learning, physics, and neuroscience. Each
`.md` has a same-named `.json` sidecar:

- `keyFacts`: facts a tutor would test. Each must occur verbatim in the source.
- `expectedFacts`: labelled cue/answer pairs for the ENG-8 gate. Each entry has
  `cue`, `answer`, `kind` and the exact `sentence` that contains both surfaces;
  the sentence is the allowed context, so a label cannot be satisfied by a
  matching phrase elsewhere in the fixture. `mustNotBlank` and `mustNotCard`
  are the negative examples for the same set.
- `mustNotBlank`: example/problem/code/math excerpts that must stay readable.
- `mustNotCard`: example/problem/code/math excerpts and filler narrative that
  must never become a study card. Every label must overlap an illustrative,
  protected, or `ordinaryProse` span already produced by the parser; the
  harness rejects a label that is not grounded that way.
- `ordinaryProse`: narrative sentences outside the definitions (`The lecture
  began with a map of Paris and a short timeline.`). `src/core/narrative.ts`
  treats a declarative as narrative when its first finite predicate is past
  tense and its clause subject has no proven proper name; selection removes
  those blanks after the difficulty ramp and refills the slot from
  non-narrative terms. The measured count is **0 at every fixture and
  difficulty**, so the committed baseline records 0 and any narrative blank
  fails the gate. Example and heading protection is separate and unchanged.

Every difficulty in `QUALITY_DIFFICULTIES` (0, 25, 50, 75, 100) is generated for
every fixture. Running the whole benchmark is a few hundred milliseconds; the
CLI prints its own host-dependent `Runtime:` line, not a fixed budget. The
expected-fact pass reuses the same parsed document, generated responses and
single card extraction, so it adds no second extraction pass.

## Metrics

| Metric | Definition | Gate |
|---|---|---|
| `visibleAnswerRate` | Share of blanks whose answer still appears unblanked in the preserved source. Uses the engine's own `createAnswerVisibility` matcher. | must be 0 |
| `duplicateAnswerRate` | Share of blanks whose normalized answer repeats an earlier blank in the same exercise. | must be 0 |
| `headingBlankCount` | Blanks that overlap a heading. | must be 0 |
| `phraseBoundaryFailureCount` | Multi-word blanks ending in a function word, a closed predicate form, or another incomplete noun phrase. This is a conservative closed check, not a tagger. | must be 0 |
| `fillerRate` | Share of blanks equal to the small generic-filler set (`means`, `process`, `thing`, `system`, `released`, ...). | must be 0 |
| `exampleBlankCount` | Blanks overlapping an illustrative example/sample span. | must be 0 |
| `mustNotBlankViolationCount` | Blanks overlapping a sidecar `mustNotBlank` excerpt. | must be 0 |
| `ordinaryProseBlankCount` | Blanks overlapping a sidecar `ordinaryProse` sentence. | may not exceed the baseline |
| `keyFactRecall` | Share of sidecar key facts that are blanked, measured at difficulty >= 50. | may not fall more than 0.05 below baseline |
| `cardPrecision` | Share of extracted cards whose answer range does not overlap a sidecar `mustNotCard` excerpt. Printed per fixture and in aggregate. | criterion for the zero-violation gate below |
| `mustNotCardViolationCount` | Cards whose answer range overlaps a sidecar `mustNotCard` excerpt. | must be 0 |
| `expectedCuePrecision` | Cards matching an `expectedFacts` cue/answer/kind/sentence pair, divided by all cards. Printed per fixture and in aggregate. | may not fall below the committed baseline; current 1.000 |
| `expectedCueRecall` | Expected facts with a matching card, divided by all expected facts. | may not fall below the committed baseline; current 1.000 |
| `expectedAnswerPrecision` | Blanks wholly inside an expected fact's cue or answer range, divided by scored blanks at that difficulty. Scored blanks exclude labelled ordinary prose, which has its own ceiling. | may not fall below the committed baseline; #110 floor 0.80 at default difficulty 50 |
| `expectedAnswerRecall` | Expected facts with at least one blank in their cue or answer range, divided by all expected facts. | may not fall below the committed baseline; #110 floor 0.70 at default difficulty 50 |
| `expectedFactRecall` | Expected facts where the cue matched and the answer is also reachable as a blank. | may not fall below the committed baseline; #110 floor 0.70 at default difficulty 50 |
| `expectedAnswerFalsePositiveCount` | Blanks outside every expected fact and outside labelled ordinary prose at that difficulty. | may not exceed the committed baseline |
| `blankCount` | Blanks produced at each difficulty. | may not fall below 80% of the baseline count (minimum 1) |
| `monotonicityViolations` | A decrease, or a plateau before the fixture's maximum blank count, once blanks have started. A zero count at the easiest settings is allowed when no candidate clears the score floor. | may not exceed baseline |

The gate also fails if the baseline's `algorithmVersion` differs from the current
engine, or if fixtures were added or removed without refreshing the baseline.
That forces an engine PR to review the metric deltas instead of silently
accepting them.

## Baseline

The committed baseline is the gate's recorded floor, not a target. The stored
key-fact values now match the live run, and the expected-fact entries are current
measurements. At the time of writing:

- key-fact recall at difficulty >= 50: **123 / 138 (0.891)**; the committed gate
  baseline records the same value, so a 3-point regression is caught
- card precision: **32 / 32 (1.000)**; no labelled must-not-card span yields a
  card
- expected facts: **8 fixtures, 32 labelled cue/answer pairs**; cue precision
  and recall are **32/32 (1.000)**; at default difficulty 50, answer precision
  is **60/60 (1.000)**, answer recall and fact recall are **32/32 (1.000)**, and
  there are **0** expected-answer false positives. No fixture has an
  ordinary-prose blank at any difficulty. The gate pins the per-fixture and
  per-difficulty measured values in the baseline; the #110 floors are 0.80
  precision and 0.70 recall at default settings, so the current run passes
  both.
- zero visible-answer, duplicate, heading, phrase-boundary, filler, example and
  must-not-blank violations
- all **8/8** fixtures monotonic
- ordinary-prose blanks: **0** at every difficulty; before the narrative rule
  the same fixtures produced 42 across the five difficulties
- blank counts at difficulties 75 and 100 fall by 1-5 per fixture because the
  removed blanks were staging sentences; no subject-matter blank disappeared —
  thermodynamics gains `catalyst` and cell-energy regains `electron transport
  chain` (the bin-by-bin diff is recorded above the determinism pins in
  `tests/core/cloze-determinism.test.ts`)
- named difficulty levels (ENG-7, v42): Gentle/Focused/Demanding/Expert now
  differ as blank sets on every fixture at representative sliders
  12/35/60/90, Gentle stays within 5 blanks per 100 words with 0% visible
  answers, and an exhausted Expert pool surfaces `TARGET_CLAMPED`. The
  recorded delta is the Demanding share trim at difficulty 25/50. Counts
  fall by 1-2 on six fixtures at 25. Difficulty-25 key-fact recall falls
  acid-base 1.000 -> 0.800, cell-energy 0.8333 -> 0.6667 and
  spanish-preterite 0.6667 -> 0.500 because the thinner set keeps fewer of
  the paired subject/object facts. Spanish@50 key-fact recall also falls
  0.8333 -> 0.6667 because any five-blank Demanding set omits one of the
  paired `completed actions`/`habitual past actions` key facts, while its
  cue still covers the fact so expected-fact recall at 50 stays 1.000;
  neural-synapse gains a key fact at 50 and aggregate key-fact recall at
  >= 50 stays 123/138. Monotonicity stays 8/8 with zero violations.
- Gentle key-term evidence (v43): fact-seed validation now applies the same
  structural noun proof directly instead of depending on extractor phrase rows
  that Gentle never emits. Ordinary extractor and object phrases still unlock
  at Focused, but complete fact-card subjects may use that proof as fill-only
  late candidates at Gentle, so phrase-heavy notes no longer produce an empty
  easiest exercise. Difficulty-0 blank counts rise from 0-1 to 2 across the
  fixtures
  (thermodynamics was already 2), difficulty-0 answer recall reaches 0.5 on
  every fixture, and answer precision stays 1.000 with zero false positives,
  visible-answer, duplicate, heading, phrase-boundary, filler, example or
  must-not-blank violations. Blank surfaces at difficulties 25/50/75/100 are
  unchanged; aggregate key-fact recall at >= 50 stays 123/138 and
  monotonicity stays 8/8.

The key-fact number is intentionally reported as-is. Some definitions are
paraphrased by the engine (for example, it may blank a related noun phrase
instead of the exact sidecar wording), and the fixture set is small. Future
engine work should move this number, and every PR should report the delta.

## Adversarial precision stress set

`tests/quality/adversarial/worked-examples.md` is a separate fixture, not part
of `tests/quality/fixtures` or the committed quality baseline. It contains
four ordinary definition cards (including a subject followed by a `when`
clause with an `is` inside that dependant clause, and a multi-word subject
whose head is the singular noun `apparatus`) plus an example section
full of content a naive extractor would card: bolded terms, colon definitions,
nested list examples, inline code and math, a fenced block with
`term: definition` lines, an explanatory footnote, a citation footnote, a
reference list, an Example table column, and image/link captions.

The fixture measured **4/4 cards (precision 1.000)**, zero must-not-card
violations, and zero example/must-not-blank violations at every difficulty.
Together with the eight baseline fixtures the enlarged precision set is
**36/36**. It is pinned by `tests/core/card-precision.test.ts`, which also
removes the worked-example heading and grounds the labels as ordinary prose to
simulate a lost example boundary; that naive extraction yields cards from the
labelled spans and makes `qualityGateIssues` report `mustNotCardViolationCount`.
The committed quality baseline, its recall and its 32/32 precision are
untouched because this fixture is loaded only by that focused test.

The current number includes fact-card seeds: after normal selection and
backfill, `fact-seeds.ts` offers the answer-side ranges of the cards extracted
from the same parsed document as fill-only late candidates, marked with a
typed `fact-seed` origin. Card terms are the
notes' own answer side (`Glycolysis`, `electron transport chain`,
`Stem-changing verbs`), so this covers compounds the noun-phrase prover
deliberately rejects without re-parsing the document. Seeds never displace a
normally selected blank; each is still subject to the same visible-answer,
duplicate, heading, example, spacing and cap checks as every other candidate.
`object-seeds.ts` then covers the other side of the same definition
sentences: the direct object of an explanatory present-tense predicate (`hydrogen ion
concentration`, `concavity`, `ADP`, `habitual past actions`), plus the
complement of a copula (`is`, `was`, `became`) whose clause subject is a card
term. The copula path reads through a prepositional phrase and coordinated
object, so `was the representative assembly of the three estates` yields
`representative assembly` and `three estates`, and `was a period of
revolutionary tribunals and mass executions` yields `revolutionary tribunals`
and `mass executions`. A vague head that is only complete with its phrase
(`period`, `system`) is not emitted. Position is the proof — the term must
start after a predicate and end at a real clause or phrase boundary — so a
predicate phrase (`packages proteins`) or an interior tail (`actions in the
past`, the tail of `completed actions in the past`) is never emitted. Object
seeds refill with the other pools before the difficulty ramp (and again
into slots the ramp frees, never above the level share) and only when card
seeds exist, so they never displace a selected blank and add no cost to a
non-study document. A
definition's subject term and its direct object may both be blanked when the
only visible token between them is the predicate itself (`preterite tense
describes completed actions`), because that verb reveals neither answer; the
rule also covers `protons` in cell-energy and `activation energy` in
thermodynamics. The
remaining misses are structurally blocked by spacing or position: `spontaneous`
sits one word before `constant temperature`; `catalyst` sits one word before
`activation energy`; `third-person forms` is inside a prepositional phrase.
The 0.80 target is met at this baseline.

## CI strategy

The expected-fact gate rides inside `npm run quality`; it does not add a CI
step or a second full extraction pass. On the acceptance host the CLI's median
runtime was 165 ms before the harness and 163 ms after it (three runs each),
because the same `extractCardFacts` call now supplies both cards and their term
ranges instead of extracting twice. The benchmark is not part of `npm test`, so the default suite
count and runtime are unchanged; a focused `tests/core/expected-facts.test.ts`
and `tests/core/card-precision.test.ts` pin the labels and the failing gate
inside the default suite. CI runs `npm run quality` as one separate step after
`npm test`. The whole benchmark is only a few hundred milliseconds and reads
committed fixtures, so it keeps the verify job small while still failing the
build when a metric regresses. `npm run quality:update` is never run in CI.

## Metric lineage

These are product-specific deterministic counts, not model-based QG scores, but
their names follow established question-generation evaluation vocabulary:

- **Coverage / key-fact recall** and **non-redundancy / duplicate answers** are
  two of the four dimensions in AURA-QG, an unsupervised document-grounded
  question-set assessment (answerability, non-redundancy, coverage, structural
  entropy): [AURA-QG (IJCNLP-AACL 2025)](https://aclanthology.org/2025.ijcnlp-long.159/).
- **Answerability / visible answers** follows QGEval's answerability dimension
  ("whether the question can be distinctly answered based on the passage") and
  its relevance dimension ("asks for key information from the passage"):
  [QGEval (EMNLP 2024)](https://aclanthology.org/2024.emnlp-main.658/).
- **Phrase-boundary failures** are a narrow fluency/well-formedness check in the
  same spirit as QGEval's fluency dimension; this benchmark does not attempt a
  learned fluency score.
- RQUGE's central point, that answerability matters more than surface n-gram
  overlap, is why this benchmark measures whether the answer is recoverable
  rather than comparing generated text to a reference:
  [RQUGE (Findings of ACL 2023)](https://aclanthology.org/2023.findings-acl.428/).

AURA-QG explicitly targets factoid/informational questions and does not claim to
evaluate inference-heavy prompts; BlankLearn's benchmark makes the same narrow
claim for automatic cloze selection.
