# BlankLearn architecture

BlankLearn turns raw Markdown tutor feedback into in-place cloze practice. The repository is a single TypeScript package with three layers:

1. `src/core/`: deterministic Markdown/LaTeX-aware cloze engine.
2. `src/server/`: stateless Fastify API.
3. `src/client/`: polished React study interface.

## API contract

- `GET /api/health` -> `{ status, algorithmVersion }`
- `POST /api/analyze` -> candidates and protected spans for future/manual override UX.
- `POST /api/generate` -> public exercise: deterministic `exerciseId`, `clozeMarkdown` containing placeholders, blank metadata, warnings, stats. Never include answer text.
- `POST /api/grade` -> accepts the exact generation input plus typed answers, replays deterministic generation server-side, and grades without trusting client-provided answers.

Placeholder format is `⟦BL000001⟧` inside `clozeMarkdown`; the client replaces those text fragments with inputs while rendering Markdown. Numbering is deterministic but skips placeholder-shaped literals already present in the user source, so literal text cannot become a false input. Candidate selection must avoid spans that cross Markdown inline boundaries or protected math/code spans. Visible link labels are protected because blanking only the label could leave the answer visible in the link destination. Cloze generation has no `shuffle` or `seed` options: blanks stay in source order and the input alone determines the exercise; the HTTP schema rejects those fields. Study papers and learn rounds are the modes that take a real `seed`. Persisted client sessions are tied to `ALGORITHM_VERSION`; when that version changes, the old exercise and replay input are discarded while the pasted source and difficulty are retained for a fresh generation.

## Difficulty

Difficulty is an integer 0..100. It deterministically resolves to a named level, a blank-count target, math/number inclusion, hint level, and minimum candidate score. The four levels (ENG-7) define what is tested, not only how much: Gentle (0-24) blanks top key terms with first-letter hints and never asks for more than 5 blanks per 100 words. Its ordinary blanks are single words, while the note's own complete card subjects may appear as high-evidence fill-only exceptions so a phrase-heavy guide does not become an empty exercise; Focused (25-44) adds ordinary complete multiword key terms and definition sides with length hints; Demanding (45-74) adds numbers and quantities; Expert (75-100) adds math expressions and supporting terms (the full safe pool at slider 100) with no hints. An explicit `includeMathExpressions` option still wins over the Expert gate. Once phrases are enabled (difficulty 25 and up), complete terms up to four words are eligible: the noun proof, not an arbitrary difficulty step, decides whether a span is a whole term. Blanks are chosen by ranked key-fact coverage first (definition-side seeds, then score, spread across blocks so one blank per fact area survives a trim), and the blanks-per-100-words target only caps density afterwards: after proof, answer visibility, caps, and spacing settle, `difficultyKeepCount` ramps the final count against the safe distinct pool (a per-level share in `selection-policy.ts`) so difficulty changes the quiz size instead of collapsing a short guide to a stub. The ramp runs after every refill pool, and trimming re-runs the answer-visibility fixed point because dropping a covering blank can leak a kept duplicate. When an Expert request keeps every safe term the passage admits yet still falls short of the density target, generation surfaces a `TARGET_CLAMPED` warning ("passage exhausted") instead of silently repeating the same set at a higher slider. An explicit `targetBlankCount` or a manual include opts out of the ramp. This is a transparent heuristic, not a psychometric/IRT claim.

## Engine module boundaries

Generation is a one-way pipeline of small owners rather than one orchestrator
that knows every policy:

- `request.ts` narrows untrusted request data into a canonical request and
  sanitizes parser output. It owns source coercion, option/profile shape,
  difficulty clamping, and canonical option order.
- `difficulty.ts` owns difficulty-to-density/score/hint resolution.
- `markdown.ts` owns Markdown structure and protected ranges;
  `illustrative.ts` owns example detection.
- `term-proof.ts` owns the structural boundary proof that decides whether a
  span is a complete noun phrase. It has no tagger or model dependency;
  unproven spans are rejected rather than blanked. One pair verdict owns "is
  this a verb-headed predicate?": a base-form word after a plural subject is
  a predicate (`Cells generate glucose`, `Cells release energy`), while the
  same spelling after a singular head is a noun compound (`lactate
  dehydrogenase`, `kinase activity`). The object after a clause boundary is a
  fresh noun phrase, so the quiz keeps `glucose` or `energy` instead of
  shadowing it with the verb. Adjective evidence is one closed lexicon: a
  suffix-less adjective such as `amino` proves `amino acids` nominal and keeps
  the preceding 3sg verb finite. A possessive (`the cell's membrane`) and a
  name compound (`Krebs cycle produces`, `Nernst equation calculates`) do not
  make the next noun a base predicate; the phrase proof also consumes the
  clause-predicate verdict, so a pair such as `produces ATP` cannot re-enter as
  a term through the per-token fallback. The name-compound verdict recognizes
  capitalized compounds by shape rather than by a study-head list: multiword
  names (`Hardy Weinberg principle`, `Le Chatelier principle`), coordinated
  names (`Watson and Crick model`) and names with lowercase particles (`Van der
  Waals force`, `De la Cruz model`) are recognized directly, while a single
  capitalized word must be spelled as a name rather than an ordinary chemistry,
  verb or noun form (`Zeta potential`, but the name verdict does not claim
  `Sodium pump`, `Lactate dehydrogenase` or `Facilitated diffusion`; their
  phrase proof is separate). A lowercase particle is never a blank edge: the
  run is shadowed whole if the name cannot be proven. The same verdict is
  consumed by candidate shadowing, so an ambiguous predicate with a two-word
  complement does not silence a proven name subject (`Zeta potential measures
  surface charge`, `Nernst equation measures membrane potential`). The name
  span is the unit for fragments whether its head is singular or plural: a
  proper sub-span is never blankable, and the whole run is a content blank
  when its predicate has no proven object (`de la Cruz model works well`,
  `Van der Waals interactions are weak`). A plural head that lacks positive
  noun morphology is accepted only when the following word proves its
  predicate (`Van der Waals forces functions`, `Hardy Weinberg principles
  describe allele frequencies`); otherwise the name ends at its last
  capitalized word, so `Van der Waals forces in water` cannot expose the
  particle fragment `Van der`. The ambiguity shadow is scoped to the proven
  name run: an ordinary plural such as `Gap junctions connect cells` is not a
  name compound and keeps its object blank (`cells`), never the subject. When
  a real object follows, the run may yield that object instead (`Van der Waals
  force explains adhesion` -> `adhesion`, `Van der Waals interactions mediate
  adhesion` -> `adhesion`), but never a particle fragment. The established
  object-first eponyms (`Ames test detects mutations`, `Krebs cycle produces
  ATP`) keep their object; newly recognized
  single-word name subjects remain eligible when the predicate has a proven
  object (`Calvin cycle fixes carbon`, `Golgi apparatus modifies proteins`),
  though a longer proven object can still win selection (`Calvin cycle fixes
  carbon dioxide` -> `carbon dioxide`). Adverbs such as `well` and short
  non-nominal words are never objects or standalone blanks. This rule shipped
  in `blanklearn-cloze-v36`; `npm run quality` and `GET /api/health` are the
  source of truth for the current engine version (they printed
  `blanklearn-cloze-v40` in the 2026-12-08 acceptance run). The word proof
  consumes the finite-verb verdict too, so a bare predicate can never be a
  standalone blank.
- `substantive.ts` owns whether a candidate is study content: a heading or a
  definition cue anywhere in the span is ineligible, and the noun proof uses
  the same cue predicate as a boundary so the concept beside the cue
  (`Oxidation` in `Oxidation means ...`) can still be blanked.
- `candidates.ts` owns extraction and scoring.
- `overrides.ts` owns include/exclude selector semantics. `generate.ts`
  resolves overrides once and then selects with overrides stripped, so an
  include is never applied twice.
- `select.ts` owns automatic quality, density, spacing, and per-block caps.
  A bare infinitive after `to` or a modal is a predicate, not a study term:
  `selection-policy.ts` removes it from the pool before automatic selection
  and backfill, so a sentence such as `... allowing glycolysis to continue`
  blanks `glycolysis` rather than the verb. The closed verb lexicon is the
  same one illustrative detection uses; nouns after `to` outside that closed
  lexicon remain eligible.
- `selection-policy.ts` owns the cap/spacing defaults, the bare-infinitive
  filter, and the safe-pool difficulty share.
- `final-selection.ts` owns forced candidates, explicit targets, supplied
  caps, the answer-visibility pruning invariant, and application of the
  difficulty ramp after the safe pool is known.
- `output.ts` owns placeholder ids, hidden blank records, and source
  replacement. `warnings.ts` owns warning sanitation, shaping, and caps.
- `generate.ts` only orchestrates those stages and shapes the public response;
  `analyze.ts` reuses the request/warning boundary for candidate inspection.

All imports flow along that pipeline. Selection/policy modules do not import
HTTP, React, or rendering code, and the client only sees the server API.

## Card extraction modules

`facts.ts` is the stable public facade for cards. The implementation is split
by concern so definition rules, source offsets, admission policy, and card
identity can change independently:

- `card-model.ts` owns the public `StudyCard`/`CardEdits` shapes, stable ids,
  deduplication, answer-visibility on edited/added cards, and edit application.
- `card-units.ts` owns source-to-unit adaptation: mapped prose units, two-column
  tables, sentence ranges, and table/list/blockquote prefixes. It knows parser
  structure and offsets, not what a definition is.
- `card-definitions.ts` owns term confidence and definition recognition for
  sentences, list entries, bold runs and tables. It has no admission policy.
- `card-extraction.ts` owns source-context admission (`definitionAllowed`),
  protected/illustrative checks, cloze-key-term selection, and the public
  `extractCards` / `extractFactTermRanges` entry points.
- `card-text.ts` owns the shared plain-text normalization used by the model and
  definition rules.

Data flows one way: parser blocks -> `card-units.ts` -> `card-definitions.ts`
-> `card-extraction.ts`; `card-model.ts` is the shape used by extraction and
public callers. None of these modules imports the server, client, or a renderer.

## Spaced review and exam planning

The FSRS work is split by ownership:

- `fsrs.ts` owns the FSRS-6 model: weights, stability/difficulty transitions,
  retrievability, intervals, and memory-state transitions. It has no saved
  review shape and no exam-plan result.
- `review.ts` owns `ReviewItem`, the compatibility box label, migration of
  saved Leitner boxes, stored-state validation/hydration, outcome-to-rating
  mapping, and the review-only two-day repeat-success policy. `fsrs` is the
  source of truth for the due day; top-level `due` is a projection for existing
  UI code, while `box` is a display/mastery label.
- `exam-plan.ts` owns the deterministic exam simulation and its result
  contract: exact average, required peak capacity, supplied capacity,
  unscheduled work, and the derived `achievable`/`reason`.
- `studyStore.ts` and `quizzes.ts` parse and persist storage, then call
  `hydrateReviewItem`; they do not compute review timing. The UI reads
  `ReviewItem` and calls `scheduleReview`.

Data flows one way: saved JSON -> store parser -> `hydrateReviewItem` -> a
`ReviewItem` carrying `fsrs` -> `scheduleReview` -> `reviewFsrs`. Exam planning
reads `FsrsState[]` -> `planExam`; it does not read React, storage, or review
item shapes.

## File ownership for parallel implementation

- Core request/difficulty: `src/core/request.ts`, `src/core/difficulty.ts`, `src/core/selection-policy.ts`, related tests.
- Core parsing/selection: `src/core/markdown.ts`, `src/core/illustrative.ts`, `src/core/term-proof.ts`, `src/core/candidates.ts`, `src/core/overrides.ts`, `src/core/select.ts`, `src/core/final-selection.ts`, `src/core/output.ts`, `src/core/fact-seeds.ts`, `src/core/object-seeds.ts`, `src/core/generate.ts`, related tests.
- Card extraction: `src/core/facts.ts` (public facade), `src/core/card-model.ts`, `src/core/card-units.ts`, `src/core/card-definitions.ts`, `src/core/card-extraction.ts`, `src/core/card-text.ts`, related tests.
- Core spaced review: `src/core/fsrs.ts`, `src/core/review.ts`, `src/core/exam-plan.ts`, related tests.
- Core grading/export/utilities: `src/core/normalize.ts`, `src/core/grade.ts`, `src/core/export.ts`, `src/core/hash.ts`, `src/core/candidate-utils.ts`, `src/core/ranges.ts`, `src/core/leaks.ts`, `src/core/warnings.ts`, related tests.
- Quality benchmark: `src/core/quality.ts` (pure metrics and gate), `src/cli/quality.ts` (I/O), `tests/quality/*`, `docs/QUALITY_BENCHMARK.md`.
- API: `src/server/*`, `tests/server/*`.
- UX: `src/client/*`, `tests/client/*`.

Agents must not edit `src/core/types.ts`, package files, or files outside their assigned ownership unless explicitly asked during integration.

## Internal pipeline contract

`parseMarkdownDocument(sourceMarkdown): ParsedDocument` in `markdown.ts` returns structural blocks, prose text nodes with absolute source ranges, protected spans, warnings, word count, and `illustrativeSpans`. YAML/TOML front matter is recognized only when a leading delimiter pair encloses a metadata-shaped body; an ambiguous `---` pair delimiting lesson prose stays ordinary content.

`illustrative.ts` detects content that must not be blanked automatically: example/sample section headings, blocks labelled `Example:`/`Sample problem:`/`For example`, and sentences or clauses introduced by `for example`, `for instance`, `e.g.`, `such as`, or `examples include`. Reference sections protect their whole body when the heading is exactly `References`, `Bibliography`, `Works cited`, `Further reading`, `Citations`, `Sources` or `Literature cited`; footnote definitions with a citation marker (`[^1]: Smith, J. ...`) are protected too, while narrative footnotes stay ordinary prose. Table header cells named `Example`/`Sample` protect their own column's cells only, not later blocks. Detection is deterministic and errs toward preserving content when a context is ambiguous. Extraction marks overlapping candidates `illustrative-example`; the selector never accepts them automatically. All section headings are marked `section-title` and skipped by automatic blanking, as are table header labels, instructional imperatives such as "Calculate" or "Explain", and phrases that cross a predicate. A manual include override can still target a heading, but an include that overlaps an illustrative span or targets a structural table header is rejected with a `MANUAL_OVERRIDE_REJECTED` warning instead of altering protected content.

`narrative.ts` owns what is not a question at all. A declarative whose first finite predicate is past tense and whose clause subject carries no proven proper name is narrative: `The lecture began with a map of Paris` and `The readings were recorded every thirty seconds` are staging, while `The Estates-General was` (named subject) and `A catalyst lowers` (present tense) are definitions. It reads the parsed prose nodes one sentence at a time, skips headings, table headers and protected spans, and returns one range index. `generate.ts` builds that index once and passes it to `final-selection.ts`. Automatic pools exclude narrative ranges before refills and the difficulty ramp, so the ramp ranks and caps the real safe pool instead of filler that would only be removed later; a late safety pass still removes any narrative blank that slipped through (for example a forced-adjacent refill) and refills its exact slot from non-narrative terms. A manual include stays user-controlled. Card-evidence terms also take the one-token definition gap that object seeds use, so `A catalyst lowers activation energy` and `The electron transport chain pumps protons` can test both sides of one definition without a two-token spacing veto.

`extractCandidates(parsed, input): CandidateExtraction` in `candidates.ts` scores word/phrase/math/chemistry candidates. A number is a standalone candidate only when no unit, percent, formula or hyphenated multiplier owns the quantity; `-70 mV`, `95 degrees` and `10-fold` are single quantity spans. Candidates must lie wholly inside one prose text node and must not overlap protected spans unless they are atomic math candidates explicitly enabled by difficulty/options. Protected spans include inline/fenced code, math, YAML/TOML front matter, link reference definitions, citation footnotes, link destinations and labels, image alt text, HTML entities, and raw HTML. A lone dollar amount such as `$5` is treated as currency rather than an unclosed math delimiter.

`resolveDifficulty(difficulty, options)` in `difficulty.ts` and `selectCandidates(extraction, parsed, input)` in `select.ts` implement deterministic density/overlap/spacing selection. `override-validation.ts` is the single owner of include safety (complete-noun-phrase, function-word, phrase-shadow, token alignment, protected spans, conflicts); the public engine throws its first refusal with a documented problem code, and the HTTP layer only maps that code. An include of a single object word after a sentence-initial term subject (`glucose` in `Facilitated diffusion moves glucose`) is refused with `OVERRIDE_FRAGMENT`; this is canonical on `4c98cf4` as well, so it is behavior to preserve rather than a regression to restore. `overrides.ts` resolves the validated selector intent; `generate.ts` resolves it before calling the selector so the same include is not applied twice. Automatic selection uses one blank per normalized answer by default; `allowRepeatAnswers: true` is the explicit opt-in for repeated surfaces. Long paragraph blocks are capped in 60-word virtual chunks (three blanks per chunk by default) so a large single-paragraph paste cannot collapse to three blanks; an explicit `maxBlanksPerBlock` remains a cap for the real block. `selection-policy.ts` is the single source of those defaults and of `difficultyKeepCount`, which ramps the final count against the safe distinct pool (see the Difficulty section).

`generateClozeInternal(input): EngineResult` in `generate.ts` orchestrates request normalization -> parse -> extract -> resolve overrides -> select -> add fact-card seeds as late fill -> final safety -> placeholder replacement. `object-seeds.ts` owns the other side of definition sentences: a present-tense predicate's direct object, and the complement of a copula whose clause subject is a card term, typed with an `object-seed` origin. Position is its proof (start after a predicate, end at a real clause or phrase boundary), it reads through a prepositional phrase or coordinated object so each complete nominal part is available, it removes interior object tails from the backfill pool, and it runs only after the difficulty ramp and only when card seeds exist. Both seed sources are fill-only: they never displace a selected or backfilled blank. `fact-seeds.ts` is the single owner of seed construction and validity: it takes the answer-side ranges returned by `extractFactTermRanges(parsed)`, reuses the generator's parsed document and tokenization, and marks each candidate with a typed `fact-seed` origin so `generate.ts` and `select.ts` never inspect bookkeeping strings. Seeds are offered only after normal selection and backfill cannot reach the target, so they never displace a normally selected blank. At Gentle they are also the one multiword exception: ordinary extractor and object phrases wait for Focused, but a complete card subject is the note's own top-key-term evidence, so it can fill an otherwise empty or underspecified Gentle exercise. Each seed must be a complete subject term. Exact extractor acceptance or the same direct noun proof is the strongest evidence; otherwise the fallback subject-then-predicate heuristic applies. A trailing-`s` sentence-initial head may not use direct proof to override the plural subject/predicate ambiguity guard. Every seed remains subject to visibility, example, heading, spacing and cap checks. This gives cloze and card mode one definition of what is worth testing, and covers fact-card compounds the noun-phrase prover rejects. `request.ts` copies caller options, normalization, and overrides into plain narrowed values through guarded reads, so a Proxy or throwing getter is malformed input rather than an engine crash. `final-selection.ts` runs the answer-visibility check (`leaks.ts`): a blank survives only when every occurrence of its answer surface is covered by another selected blank. The matcher compares exact text plus a closed set of English inflectional variants (plural and possessive forms, regular `-ed`/`-ing` verbs, a curated irregular-plural map, and hyphen/space variants) without derivational stemming, so `cell` still does not hide behind `cellular` or `cellulose`. Card prompts use the same matcher within the prompt they show, so a card cannot leave its answer visible in another inflection. A duplicate in preserved prose, an illustrative example, a heading, front matter, or code removes the blank; pruning iterates to a fixed point because one removal can expose another. A forced include is subject to the same check: if its answer remains visible, it is removed with an `ANSWER_VISIBLE` warning. Examples are never blanked to satisfy this rule, so a short source can legitimately produce fewer blanks. If the final set is empty, generation emits `NO_USABLE_BLANKS` rather than silently returning an unexplained result. Public `generateCloze(input): GenerateResponse` strips answer data.

`gradeAnswers(request): GradeResponse` in `grade.ts` replays `generateClozeInternal` and compares normalized submissions against hidden answers and aliases.

## Complexity and failure budgets

- Sources above `MAX_SOURCE_BYTES` (100 KiB) return the source unchanged with a `SOURCE_TOO_LARGE` warning from the core; the server rejects them with 413 before the engine runs.
- Candidate extraction stops at 120,000 candidates and reports `INPUT_LIMIT_REACHED`; selected blanks are capped at 4,000 per exercise with `TARGET_CLAMPED`.
- Protected/illustrative span and text-node lookups use sorted range indexes rather than per-candidate scans, so dense 100 KiB documents stay linear-ish instead of quadratic. Candidate ids use a deterministic non-cryptographic 96-bit hash; exercise ids remain SHA-256.
- `npm run benchmark:100k` reports wall-clock timings on demand for a deterministic 102,400-byte source that produces 400 blanks. It measures parsing, proof, selection, answer-visibility pruning and replacement. The timings are diagnostic and have no fixed threshold.
- Answer-visibility pruning skips generated inflection variants whose words do not occur in the source, and range indexes merge already-sorted normalized intervals instead of sorting them twice.
- Manual ranges are normalized against the source and expanded outward across UTF-16 surrogate pairs, so a range never emits half a Unicode code point.
