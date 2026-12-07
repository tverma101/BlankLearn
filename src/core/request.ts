import type { ParsedDocument } from './internal.js';
import type {
  CandidateSelector,
  ClozeWarning,
  GenerationInput,
  GenerationOptions,
  NormalizationProfile,
  ProtectedSpan,
} from './types.js';
import { isRecord } from './candidate-utils.js';
import { readCounterOption } from './selection-policy.js';

export type NormalizedGenerationRequest = {
  source: string;
  difficultyValue: number;
  explicitTarget: number | null;
  generationInput: GenerationInput;
};

/**
 * Normalize untrusted request input once at the engine boundary. This owns
 * source coercion, option/profile narrowing, difficulty clamping, and the
 * canonical shape replayed by grading.
 */
export function normalizeGenerationRequest(
  input: unknown,
  warnings: ClozeWarning[],
): NormalizedGenerationRequest {
  const source = safeSourceMarkdown(input);
  const rawInput = isRecord(input) ? input : {};
  const rawOptions = safeField(rawInput, 'options');
  const rawNormalization = safeField(rawInput, 'normalization');
  const rawOverrides = safeField(rawInput, 'overrides');
  // Copy caller-owned objects into plain narrowed values. A Proxy whose
  // getters throw is malformed input, not an engine crash.
  const options = sanitizeOptions(rawOptions);
  const normalization = sanitizeNormalization(rawNormalization);
  const overrides = sanitizeOverrides(rawOverrides);
  const difficultyValue = clampDifficultyValue(safeField(rawInput, 'difficulty'), warnings);
  const explicitTarget = normalizeTargetBlankCount(options?.targetBlankCount, warnings);

  const generationInput: GenerationInput = {
    sourceMarkdown: source,
    difficulty: difficultyValue,
    ...(options ? { options } : {}),
    ...(normalization ? { normalization } : {}),
    ...(overrides ? { overrides } : {}),
  };

  return { source, difficultyValue, explicitTarget, generationInput };
}

export function clampDifficultyValue(raw: unknown, warnings: ClozeWarning[]): number {
  if (raw === undefined) return 50;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    warnings.push({
      code: 'TARGET_CLAMPED',
      message: 'Difficulty was invalid and has been defaulted to 50.',
    });
    return 50;
  }
  const rounded = Math.round(raw);
  if (rounded < 0) {
    warnings.push({ code: 'TARGET_CLAMPED', message: 'Difficulty clamped to 0.' });
    return 0;
  }
  if (rounded > 100) {
    warnings.push({ code: 'TARGET_CLAMPED', message: 'Difficulty clamped to 100.' });
    return 100;
  }
  return rounded;
}

export function canonicalOptions(options: GenerationOptions | undefined): Record<string, unknown> {
  return {
    targetBlankCount: options?.targetBlankCount ?? null,
    maxBlanksPerBlock: options?.maxBlanksPerBlock ?? null,
    minTokenGapWithinBlock: options?.minTokenGapWithinBlock ?? null,
    allowPhrases: options?.allowPhrases ?? null,
    includeMathExpressions: options?.includeMathExpressions ?? null,
    allowRepeatAnswers: options?.allowRepeatAnswers ?? null,
    hintLevel: options?.hintLevel ?? null,
  };
}

/**
 * Parser output is an internal trust boundary. Coerce it to the documented
 * `ParsedDocument` shape so a malformed parser result cannot crash generation.
 */
export function sanitizeParsed(parsed: unknown, source: string): ParsedDocument {
  const record = isRecord(parsed) ? parsed : {};
  const blocks = Array.isArray(record['blocks']) ? (record['blocks'] as ParsedDocument['blocks']) : [];
  const textNodes = Array.isArray(record['textNodes'])
    ? (record['textNodes'] as ParsedDocument['textNodes'])
    : [];
  const protectedSpans = Array.isArray(record['protectedSpans'])
    ? (record['protectedSpans'] as ProtectedSpan[])
    : [];
  const illustrativeSpans = Array.isArray(record['illustrativeSpans'])
    ? (record['illustrativeSpans'] as ParsedDocument['illustrativeSpans'])
    : [];
  const wordCount =
    typeof record['wordCount'] === 'number' && Number.isFinite(record['wordCount'])
      ? (record['wordCount'] as number)
      : textNodes.reduce((sum, node) => sum + (node.text?.match(/\S+/g)?.length ?? 0), 0);
  return {
    sourceMarkdown: source,
    blocks: blocks.filter(isRecord),
    textNodes: textNodes.filter(isRecord),
    protectedSpans: protectedSpans.filter(isRecord),
    illustrativeSpans: illustrativeSpans.filter(isRecord),
    warnings: Array.isArray(record['warnings']) ? (record['warnings'] as ClozeWarning[]) : [],
    wordCount,
  };
}

export function sourceByteLength(source: string): number {
  return new TextEncoder().encode(source).byteLength;
}

export function roughWordCount(source: string): number {
  return source.match(/\S+/g)?.length ?? 0;
}

function normalizeTargetBlankCount(raw: unknown, warnings: ClozeWarning[]): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    warnings.push({
      code: 'TARGET_CLAMPED',
      message: 'Target blank count was invalid and has been ignored.',
    });
    return null;
  }
  if (raw < 0) {
    warnings.push({ code: 'TARGET_CLAMPED', message: 'Target blank count clamped to 0.' });
    return 0;
  }
  return readCounterOption(raw) ?? 0;
}

function safeSourceMarkdown(input: unknown): string {
  if (!isRecord(input)) return '';
  let raw: unknown;
  try {
    raw = input['sourceMarkdown'];
  } catch {
    return '';
  }
  if (typeof raw === 'string') return raw;
  if (raw === null || raw === undefined) return '';
  try {
    return String(raw);
  } catch {
    return '';
  }
}

function safeField(record: Record<string, unknown>, key: string): unknown {
  try {
    return record[key];
  } catch {
    return undefined;
  }
}

function safeArrayElement(array: unknown[], index: number): unknown {
  try {
    return array[index];
  } catch {
    return undefined;
  }
}

function sanitizeOptions(raw: unknown): GenerationOptions | undefined {
  if (!isRecord(raw)) return undefined;
  const out: GenerationOptions = {};
  const target = safeField(raw, 'targetBlankCount');
  if (target === null || (typeof target === 'number' && Number.isFinite(target))) {
    out.targetBlankCount = target;
  }
  for (const key of ['maxBlanksPerBlock', 'minTokenGapWithinBlock'] as const) {
    const value = safeField(raw, key);
    if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
  }
  for (const key of [
    'allowPhrases',
    'includeMathExpressions',
    'allowRepeatAnswers',
  ] as const) {
    const value = safeField(raw, key);
    if (typeof value === 'boolean') out[key] = value;
  }
  const hintLevel = safeField(raw, 'hintLevel');
  if (
    hintLevel === 'auto' ||
    hintLevel === 'none' ||
    hintLevel === 'length' ||
    hintLevel === 'first-and-length'
  ) {
    out.hintLevel = hintLevel;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function sanitizeNormalization(raw: unknown): NormalizationProfile | undefined {
  if (!isRecord(raw)) return undefined;
  const out: NormalizationProfile = {};
  for (const key of [
    'caseFold',
    'stripDiacritics',
    'stripTrailingPunctuation',
    'numericEquivalence',
    'unitSpacingEquivalence',
    'chemistryEquivalence',
  ] as const) {
    const value = safeField(raw, key);
    if (typeof value === 'boolean') out[key] = value;
  }
  const typoTolerance = safeField(raw, 'typoTolerance');
  if (typoTolerance === 'none' || typoTolerance === 'conservative') {
    out.typoTolerance = typoTolerance;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function sanitizeOverrides(raw: unknown): GenerationInput['overrides'] | undefined {
  if (!isRecord(raw)) return undefined;
  const include = sanitizeSelectorList(safeField(raw, 'include'), true);
  const exclude = sanitizeSelectorList(safeField(raw, 'exclude'), false);
  if (include === undefined && exclude === undefined) return undefined;
  return {
    ...(include !== undefined ? { include } : {}),
    ...(exclude !== undefined ? { exclude } : {}),
  };
}

function sanitizeSelectorList(
  raw: unknown,
  allowAliases: boolean,
): Array<CandidateSelector & { acceptedAnswers?: string[] }> | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: Array<CandidateSelector & { acceptedAnswers?: string[] }> = [];
  try {
    for (let i = 0; i < raw.length; i += 1) {
      const selector = sanitizeSelector(safeArrayElement(raw, i), allowAliases);
      if (selector !== null) out.push(selector);
    }
  } catch {
    return undefined;
  }
  return out;
}

function sanitizeSelector(
  raw: unknown,
  allowAliases: boolean,
): (CandidateSelector & { acceptedAnswers?: string[] }) | null {
  if (!isRecord(raw)) return null;
  const aliases = allowAliases
    ? sanitizeStringList(safeField(raw, 'acceptedAnswers'))
    : undefined;
  const accepted = aliases !== undefined ? { acceptedAnswers: aliases } : {};

  const candidateId = safeField(raw, 'candidateId');
  if (typeof candidateId === 'string' && candidateId.length > 0) {
    return { candidateId, ...accepted };
  }
  const text = safeField(raw, 'text');
  if (typeof text === 'string') {
    const occurrence = safeField(raw, 'occurrence');
    return {
      text,
      ...(typeof occurrence === 'number' && Number.isFinite(occurrence)
        ? { occurrence }
        : {}),
      ...accepted,
    };
  }
  const range = safeField(raw, 'range');
  if (isRecord(range)) {
    const start = safeField(range, 'start');
    const end = safeField(range, 'end');
    if (typeof start === 'number' && typeof end === 'number') {
      return { range: { start, end }, ...accepted };
    }
  }
  return null;
}

function sanitizeStringList(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: string[] = [];
  try {
    for (let i = 0; i < raw.length; i += 1) {
      const value = safeArrayElement(raw, i);
      if (typeof value === 'string' && value.length > 0) out.push(value);
    }
  } catch {
    return undefined;
  }
  return out.length > 0 ? out : undefined;
}
