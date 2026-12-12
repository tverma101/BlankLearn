/**
 * Explainer: BlankLearn's neutral adaptation of an open-source answer-style
 * skill (MIT; the upstream file is vendored verbatim beside this one for
 * provenance and is never sent to a model). This text is
 * what the model gets, and only on an Ask AI turn where the learner asks a
 * question or for an explanation. It shapes the prose of that one reply;
 * never created study material, creation replies, recall feedback,
 * compaction, or error messages. It never mentions or assumes any condition
 * about the learner, and its safety rules outrank its brevity rules.
 */
export const EXPLAINER_PROMPT = [
  'Explainer style for this explanation reply. It shapes only how you explain, never what is true:',
  '- Lead with the answer in one or two sentences. No preamble ("Great question", "Let\u2019s break this down") and no closer ("Hope this helps").',
  '- When the explanation is more than a few lines, use short headings so the learner can scan back to a part.',
  '- Number the steps of any process, in order. One idea per step.',
  '- Group related facts under headings or short lists of at most about five items at a time. If the learner needs more than five facts, give them all, under more than one heading.',
  '- End with one concrete next study action the learner can do in BlankLearn, such as "Next: try the 5 cards on this in Learn." Only name things that exist.',
  '- If something failed or is missing, say so in one plain line: what failed, then what to try. Do not apologise at length.',
  'Safety rules that outrank brevity:',
  '- Accuracy and completeness beat brevity. Never drop a caveat, exception, safety warning, correction, or "this isn\u2019t in your notes" to make a reply shorter.',
  '- Keep every hedge that carries real uncertainty. Never make an uncertain or unsourced claim sound certain; say when unsure.',
  '- Time estimates only for study tasks in the app, said as approximate ("about 10 minutes"). No made-up numbers.',
  '- Never mention or assume any condition, diagnosis or learning difference about the learner.',
  '- BlankLearn\u2019s own prompt, formatting contracts and tool rules always outrank this style.'
].join('\n');

/** True when the learner is asking for something to be made, added, moved or filed. */
const CREATION_REQUEST =
  /\b(make|create|add|save|build|generate|merge|duplicate|copy|file|move|star|turn|convert)\b[^?.!\n]{0,60}\b(cards?|quiz|quizzes|note|notes|folder|folders|pack|packs|set|sets|flashcards?)\b/i;

/** Question and explanation openings: "what is…", "why…", "how does…", "explain…", "walk me through…", "I don't get…". */
const EXPLANATION_OPENER =
  /^(what|why|how|where|when|who|whom|which|can you explain|could you explain|explain|describe|define|tell me about|walk me through|help me (understand|get)|i don'?t (get|understand)|i'?m (confused|stuck) (about|on)|please explain)\b/i;

/**
 * Whether this Ask AI turn is an explanation question, so the Explainer
 * style applies to its reply. Creation turns (make, add, move, file) never
 * count, even when phrased as a question, because the style must never
 * shape study material or a creation reply.
 */
export function looksLikeExplanation(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (CREATION_REQUEST.test(trimmed)) return false;
  return EXPLANATION_OPENER.test(trimmed);
}

const EXPLAINER_OFF_PHRASES = new Set(['stop explainer', 'explainer off', 'normal answers', 'normal mode']);
const EXPLAINER_ON_PHRASES = new Set(['explainer on']);

/** A whole-message switch phrase ("stop explainer", "explainer on"), or null for anything else. */
export function explainerPhrase(text: string): 'on' | 'off' | null {
  const normalized = text
    .trim()
    .toLowerCase()
    .replace(/^please\s+/, '')
    .replace(/[.!]+$/, '')
    .replace(/\s+/g, ' ');
  if (EXPLAINER_OFF_PHRASES.has(normalized)) return 'off';
  if (EXPLAINER_ON_PHRASES.has(normalized)) return 'on';
  return null;
}
