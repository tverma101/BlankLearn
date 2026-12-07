import type { TermToken } from './term-proof.js';

/**
 * Closed grammatical class of forms that introduce or restate a definition
 * (`P means photosynthesis`, `this is called osmosis`). A candidate led by one
 * of these is the cue, not the concept being defined.
 */
const DEFINITION_CUE_FORMS = new Set(
  (
    'mean means meant denote denotes denoted represent represents represented ' +
    'describe describes described refer refers referred stand stands stood'
  ).split(' '),
);

export type SubstantiveEvidence = {
  /** The candidate sits in a heading: navigation, never recall content. */
  inHeading: boolean;
  /** A determiner precedes the candidate, so a cue form is acting as a noun
   * (`a means of transport`). */
  determinerLed: boolean;
};

/**
 * The single owner of "is this a study term?": a heading label or a
 * definition cue is not the concept being studied.
 *
 * Bare verbs, adverbs, fragments and truncated compounds are grammatical
 * completeness problems and live in the noun proof. Attached quantities are
 * rejected with their unit span at extraction.
 */
export function nonSubstantiveReason(
  first: TermToken | undefined,
  evidence: SubstantiveEvidence,
): string | null {
  if (evidence.inHeading) return 'section-title';
  if (first === undefined) return null;
  if (!evidence.determinerLed && DEFINITION_CUE_FORMS.has(first.normalized)) {
    return 'definition-cue';
  }
  return null;
}
