export type SourceRange = {
  /** UTF-16 offset into the original Markdown, inclusive. */
  start: number;
  /** UTF-16 offset into the original Markdown, exclusive. */
  end: number;
};

export type HintLevel = 'none' | 'length' | 'first-and-length';

export type WarningCode =
  | 'UNCLOSED_MATH'
  | 'UNCLOSED_CODE'
  | 'TARGET_CLAMPED'
  | 'ADJACENT_BLANKS'
  | 'NO_CANDIDATES_IN_BLOCK'
  | 'MANUAL_OVERRIDE_APPLIED'
  | 'MANUAL_OVERRIDE_REJECTED'
  | 'ANSWER_VISIBLE'
  | 'UNSUPPORTED_MARKDOWN_SKIPPED'
  | 'SOURCE_TOO_LARGE'
  | 'INPUT_LIMIT_REACHED'
  | 'NO_USABLE_BLANKS';

export type ClozeWarning = {
  code: WarningCode;
  message: string;
  range?: SourceRange;
};

export type GenerationOptions = {
  targetBlankCount?: number | null;
  maxBlanksPerBlock?: number;
  minTokenGapWithinBlock?: number;
  allowPhrases?: boolean;
  includeMathExpressions?: boolean;
  allowRepeatAnswers?: boolean;
  hintLevel?: 'auto' | HintLevel;
};

export type NormalizationProfile = {
  caseFold?: boolean;
  stripDiacritics?: boolean;
  stripTrailingPunctuation?: boolean;
  numericEquivalence?: boolean;
  unitSpacingEquivalence?: boolean;
  chemistryEquivalence?: boolean;
  typoTolerance?: 'none' | 'conservative';
};

export type CandidateSelector =
  | { candidateId: string }
  | { text: string; occurrence?: number }
  | { range: SourceRange };

export type ManualOverrides = {
  include?: Array<CandidateSelector & { acceptedAnswers?: string[] }>;
  exclude?: CandidateSelector[];
};

export type GenerationInput = {
  sourceMarkdown: string;
  locale?: string;
  difficulty: number;
  options?: GenerationOptions;
  normalization?: NormalizationProfile;
  overrides?: ManualOverrides;
};

export type AnalyzeRequest = Omit<GenerationInput, 'difficulty'> & {
  difficulty?: number;
};

export type CandidateKind =
  | 'word'
  | 'phrase'
  | 'number'
  | 'unit'
  | 'chemistry'
  | 'math'
  | 'explicit';

/** Where a candidate came from, when that changes how selection may use it.
 * Seed origins are fill-only, so consumers ask `isFillOnlySeed` instead of
 * reading selection bookkeeping strings. */
export type CandidateOrigin = 'fact-seed' | 'object-seed';

export type Candidate = {
  candidateId: string;
  surface: string;
  normalizedSurface: string;
  kind: CandidateKind;
  range: SourceRange;
  blockId: string;
  score: number;
  reasons: string[];
  eligible: boolean;
  ineligibleReasons: string[];
  occurrence: number;
  origin?: CandidateOrigin;
};

export type ProtectedSpanKind =
  | 'inline-code'
  | 'code-block'
  | 'inline-math'
  | 'display-math'
  | 'link-destination'
  | 'link-text'
  | 'link-definition'
  | 'image-alt'
  | 'frontmatter'
  | 'html'
  | 'url'
  | 'citation';

export type ProtectedSpan = {
  kind: ProtectedSpanKind;
  raw: string;
  range: SourceRange;
  blockId?: string;
};

export type AnalyzeResponse = {
  algorithmVersion: string;
  candidates: Candidate[];
  protectedSpans: ProtectedSpan[];
  warnings: ClozeWarning[];
  stats: {
    wordCount: number;
    candidateCount: number;
    eligibleCandidateCount: number;
    protectedSpanCount: number;
  };
};

/**
 * Named difficulty levels (ENG-7). The 0..100 slider stays the wire format;
 * the level names what is tested, not only how much:
 * - `gentle` (0-24): top key terms only, first-letter hints. Ordinary
 *   blanks are single words; complete card-subject seeds are the one
 *   high-evidence multiword exception.
 * - `focused` (25-44): key terms plus the definition sides of card facts.
 * - `demanding` (45-74): adds numbers/units and the wider multiword pool.
 * - `expert` (75-100): adds math and supporting terms, no hints.
 */
export type DifficultyLevel = 'gentle' | 'focused' | 'demanding' | 'expert';

export type DifficultyResolution = {
  slider: number;
  level: DifficultyLevel;
  blanksPer100Words: number;
  /** Cap for ordinary extractor/backfill phrases; fact-subject seeds have their own evidence gate. */
  phraseMaxWords: number;
  includeMathExpressions: boolean;
  includeNumbers: boolean;
  hintLevel: HintLevel;
  minCandidateScore: number;
};

export type BlankHint = {
  length: number;
  firstLetter?: string;
};

export type BlankMetadata = {
  blankId: string;
  candidateId: string;
  blockId: string;
  range: SourceRange;
  displayLength: number;
  hint: BlankHint;
};

export type GenerateResponse = {
  exerciseId: string;
  algorithmVersion: string;
  difficulty: DifficultyResolution;
  clozeMarkdown: string;
  blanks: BlankMetadata[];
  warnings: ClozeWarning[];
  stats: {
    wordCount: number;
    candidateCount: number;
    selectedCount: number;
    protectedSpanCount: number;
  };
};

export type SubmittedAnswer = {
  blankId: string;
  value: string;
};

export type GradeRequest = {
  generationInput: GenerationInput;
  exerciseId?: string;
  answers: SubmittedAnswer[];
};

export type GradeStatus = 'correct' | 'incorrect' | 'unanswered';

export type GradeResult = {
  blankId: string;
  status: GradeStatus;
  /** True when the answer was credited as close (an accent omitted or a small typo), so the exact spelling is worth showing. Absent for exact matches. */
  close?: boolean;
  submitted: string | null;
  normalizedSubmitted: string | null;
  expected: string;
  normalizedExpected: string;
  matchedAlias: string | null;
};

export type GradeResponse = {
  exerciseId: string;
  score: {
    correct: number;
    incorrect: number;
    unanswered: number;
    total: number;
    ratio: number;
  };
  results: GradeResult[];
  warnings: ClozeWarning[];
};

export type InternalBlank = BlankMetadata & {
  answer: string;
  normalizedAnswer: string;
  acceptedAnswers: string[];
  score: number;
  kind: CandidateKind;
  source: 'auto' | 'override';
};

export type EngineResult = {
  exerciseId: string;
  algorithmVersion: string;
  difficulty: DifficultyResolution;
  clozeMarkdown: string;
  blanks: InternalBlank[];
  warnings: ClozeWarning[];
  stats: GenerateResponse['stats'];
};

export type ProblemDetails = {
  type: string;
  title: string;
  status: number;
  code: string;
  detail?: string;
  instance?: string;
  errors?: unknown[];
};
