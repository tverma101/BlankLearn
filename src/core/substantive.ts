import type { TermToken } from './term-proof.js';

/**
 * Closed grammatical class of forms that introduce or restate a definition
 * (`P means photosynthesis`, `this is called osmosis`). The cue is not the
 * concept being defined, wherever it sits inside a candidate.
 */
const DEFINITION_CUE_FORMS = new Set(
  (
    'mean means meant denote denotes denoted represent represents represented ' +
    'describe describes described refer refers referred stand stands stood ' +
    'called known defined check sign'
  ).split(' '),
);

/** `check` and `sign` are cue words but not definition boundaries: a word
 * before them must stay part of its larger span (`control check`). */
const NON_BOUNDARY_CUE_FORMS = new Set(['check', 'sign']);

/** Only the forms that introduce the defined concept create a fresh nominal
 * boundary; the rest of the cue class inherits the boundary role. */
const DEFINITION_BOUNDARY_FORMS = new Set(
  [...DEFINITION_CUE_FORMS].filter((form) => !NON_BOUNDARY_CUE_FORMS.has(form)),
);

export type SubstantiveEvidence = {
  /** The candidate sits in a heading: navigation, never recall content. */
  inHeading: boolean;
  /** A determiner precedes the candidate, so a cue form is acting as a noun
   * (`a means of transport`). */
  determinerLed: boolean;
};

/** The cue predicate is shared by candidate substantiveness and the noun
 * proof, which must let the remainder of a cue-led definition start a term. */
export function isDefinitionCueToken(tok: TermToken | undefined): boolean {
  return tok?.cls === 'word' && DEFINITION_CUE_FORMS.has(tok.normalized);
}

/** The subset of cue forms after which a new term can begin. */
export function isDefinitionCueBoundary(tok: TermToken | undefined): boolean {
  return tok?.cls === 'word' && DEFINITION_BOUNDARY_FORMS.has(tok.normalized);
}

/** True when any token in the inclusive span is a definition cue. */
export function hasDefinitionCue(
  toks: readonly TermToken[],
  from: number,
  to: number,
): boolean {
  for (let i = from; i <= to; i += 1) {
    if (isDefinitionCueToken(toks[i])) return true;
  }
  return false;
}

/**
 * The single owner of "is this a study term?": a heading label or a
 * definition cue anywhere in the span is not the concept being studied.
 *
 * Bare verbs, adverbs, fragments and truncated compounds are grammatical
 * completeness problems and live in the noun proof. Attached quantities are
 * rejected with their unit span at extraction.
 */
export function nonSubstantiveReason(
  toks: readonly TermToken[],
  from: number,
  to: number,
  evidence: SubstantiveEvidence,
): string | null {
  if (evidence.inHeading) return 'section-title';
  if (from < 0 || to < from) return null;
  for (let i = from; i <= to; i += 1) {
    if (i === from && evidence.determinerLed) continue;
    if (isDefinitionCueToken(toks[i])) return 'definition-cue';
  }
  return null;
}
