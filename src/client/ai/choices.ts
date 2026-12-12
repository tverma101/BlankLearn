/**
 * Tappable choices an AI reply can offer ("Make 10 flashcards", "Start the
 * quiz"): a ```choices block of JSON, or the offer_choices tool. Tapping a
 * choice sends its text as the learner's next message; a choice with an
 * in-app address opens that screen instead. Pure parsing only — rendering
 * and sending live in the chat components.
 */

export type ChoiceOption = {
  /** The button label. */
  label: string;
  /** What tapping sends as the learner's message. Defaults to the label. */
  send?: string;
  /** An in-app address (#/...) that tapping opens. Wins over send. */
  href?: string;
};

export const MAX_CHOICES = 5;
const MAX_LABEL = 80;
const MAX_SEND = 300;

/** In-app addresses a choice may open: the same shapes open_screen allows. */
const HREF_PATTERN =
  /^#\/(?:library|review|dashboard|ask|create|settings(?:\/(?:general|study|data|ai|about))?|folder\/[a-z0-9]{1,40}|note\/[a-z0-9]{1,40}|quiz\/[a-z0-9]{1,40}|deck\/[a-z0-9]{1,40}|set\/[0-9a-z]{1,40}(?:\/(?:blanks|flashcards|learn|test|match|memory|arcade|blocks|recall))?)?$/;

export const isChoiceHref = (v: unknown): v is string => typeof v === 'string' && HREF_PATTERN.test(v.trim());

const clean = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** One raw choice (a string, or {label/text, send/message, href}) or null. */
export function parseChoice(value: unknown): ChoiceOption | null {
  if (typeof value === 'string') {
    const label = clean(value, MAX_LABEL);
    return label ? { label } : null;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const label = clean(v.label ?? v.text ?? v.title ?? v.send ?? v.message, MAX_LABEL);
  if (!label) return null;
  const send = clean(v.send ?? v.message, MAX_SEND);
  const rawHref = v.href ?? v.open ?? v.destination;
  const href = isChoiceHref(rawHref) ? (rawHref as string).trim() : undefined;
  return { label, ...(href ? { href } : {}), ...(send && send !== label ? { send } : {}) };
}

/** A choices value (array, or {choices: [...]}) as options; at most MAX_CHOICES, de-duplicated by label. */
export function parseChoices(value: unknown): ChoiceOption[] {
  const list = Array.isArray(value)
    ? value
    : value && typeof value === 'object' && Array.isArray((value as { choices?: unknown }).choices)
      ? ((value as { choices: unknown[] }).choices)
      : [];
  const seen = new Set<string>();
  const out: ChoiceOption[] = [];
  for (const raw of list) {
    const choice = parseChoice(raw);
    if (!choice || seen.has(choice.label.toLowerCase())) continue;
    seen.add(choice.label.toLowerCase());
    out.push(choice);
    if (out.length >= MAX_CHOICES) break;
  }
  return out;
}

type Span = { body: string; start: number; end: number; closed: boolean };
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

/** The first ```choices fence in the text, mirroring quizBlock's span scan. */
function choicesSpan(text: string): Span | null {
  let open: { marks: string; bodyStart: number; start: number } | null = null;
  let at = 0;
  for (const line of text.split('\n')) {
    const m = FENCE.exec(line);
    if (!open) {
      if (m && (m[2] ?? '').trim().split(/\s+/)[0]?.toLowerCase() === 'choices') {
        open = { marks: m[1] ?? '```', bodyStart: at + line.length + 1, start: at };
      }
    } else if (m && m[1]?.[0] === open.marks[0] && (m[1]?.length ?? 0) >= open.marks.length && !m[2]?.trim()) {
      return { body: text.slice(open.bodyStart, at), start: open.start, end: at + line.length, closed: true };
    }
    at += line.length + 1;
  }
  return open ? { body: text.slice(open.bodyStart), start: open.start, end: text.length, closed: false } : null;
}

const parseJson = (body: string): unknown => {
  try {
    return JSON.parse(body.trim());
  } catch {
    return null;
  }
};

/** The choices in a reply's ```choices block, or [] when there is none (or it does not parse yet). */
export function choicesFromReply(text: string): ChoiceOption[] {
  const span = choicesSpan(text);
  return span ? parseChoices(parseJson(span.body)) : [];
}

/** The text around the first ```choices block; later ones are dropped from the after text. */
export function splitAtChoices(text: string): { before: string; after: string } {
  const span = choicesSpan(text);
  if (!span) return { before: text.trim(), after: '' };
  let after = span.closed ? text.slice(span.end) : '';
  // Drop any further choices blocks from what follows.
  for (;;) {
    const next = choicesSpan(after);
    if (!next) break;
    after = `${after.slice(0, next.start)}${after.slice(next.end)}`;
    if (!next.closed) break;
  }
  return { before: text.slice(0, span.start).trim(), after: after.trim() };
}

/** Saved choices on a message, checked field by field. */
export function parseSavedChoices(value: unknown): ChoiceOption[] | undefined {
  const out = parseChoices(value);
  return out.length ? out : undefined;
}
