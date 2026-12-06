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

Placeholder format is `⟦BL000001⟧` inside `clozeMarkdown`; the client replaces those text fragments with inputs while rendering Markdown. Numbering is deterministic but skips placeholder-shaped literals already present in the user source, so literal text cannot become a false input. Candidate selection must avoid spans that cross Markdown inline boundaries or protected math/code spans. Visible link labels are protected because blanking only the label could leave the answer visible in the link destination.

## Difficulty

Difficulty is an integer 0..100. It deterministically resolves to blank density, maximum phrase length, math inclusion, hint level, and minimum candidate score. It is a transparent heuristic, not a psychometric/IRT claim.

## File ownership for parallel implementation

- Core parsing/selection: `src/core/markdown.ts`, `src/core/candidates.ts`, `src/core/select.ts`, `src/core/generate.ts`, related tests.
- Core grading/export/utilities: `src/core/normalize.ts`, `src/core/grade.ts`, `src/core/export.ts`, `src/core/hash.ts`, related tests.
- API: `src/server/*`, `tests/server/*`.
- UX: `src/client/*`, `tests/client/*`.

Agents must not edit `src/core/types.ts`, package files, or files outside their assigned ownership unless explicitly asked during integration.

## Internal pipeline contract

`parseMarkdownDocument(sourceMarkdown): ParsedDocument` in `markdown.ts` returns structural blocks, prose text nodes with absolute source ranges, protected spans, warnings, and word count.

`extractCandidates(parsed, input): CandidateExtraction` in `candidates.ts` scores word/phrase/math/chemistry candidates. Candidates must lie wholly inside one prose text node and must not overlap protected spans unless they are atomic math candidates explicitly enabled by difficulty/options.

`resolveDifficulty(difficulty, options)` and `selectCandidates(extraction, parsed, input)` in `select.ts` implement deterministic density/overlap/spacing selection.

`generateClozeInternal(input): EngineResult` in `generate.ts` orchestrates parse -> extract -> select -> right-to-left replacement with stable placeholders. Public `generateCloze(input): GenerateResponse` strips answer data.

`gradeAnswers(request): GradeResponse` in `grade.ts` replays `generateClozeInternal` and compares normalized submissions against hidden answers and aliases.
