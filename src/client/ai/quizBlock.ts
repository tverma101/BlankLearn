/**
 * Reading a quiz out of an AI reply: one ```quiz block holding JSON. The
 * reader is tolerant (bare arrays, ```json fences, trailing commas, answers
 * given as a letter or as the choice text, common key aliases, and a block
 * still streaming in) but it only ever JSON.parse()s — never eval.
 */

import { parseQuestion, type QuizQuestion } from '../quizzes';
import { withExtras } from './quizExtras';
import { parseLoose } from '../visuals/json';

/** What makes choices worth asking, said the same way wherever an AI writes them. */
export const CHOICES_RULE =
  'Wrong choices are what a learner who mixed something up would pick: the same kind of thing as the right one, worded the same way and just as long. Keep the right one as short as the others, and put its extra detail in the why: a learner who picks the longest choice should not be right. Skip "all of the above".';

export const QUIZ_FORMAT =
  'Put the quiz in one ```quiz fenced block holding JSON like {"title": "...", "questions": [{"prompt": "...", "choices": ["...", "..."], "right": "...", "why": "..."}]}. ' +
  `Give 2 to 6 choices per question. ${CHOICES_RULE} "right" is the right choice copied word for word from "choices", never a number or a letter. Keep "why" to one or two short sentences. ` +
  'Prompts, choices and whys are Markdown: write math as $...$ with every backslash doubled, and code in backticks. For a question about a piece of code, add "code" and "lang" fields to it; for one about a graph or figure, add "visual": {"kind": "plot", "fns": ["x^2"]} (or another visual block\'s name and fields). No text inside the block besides the JSON. ' +
  'A prompt or why may also carry its picture as a visual fence inside the string itself (the same fences a reply can draw: mermaid, plot, vega-lite, reaction, …) when the question is about it: "read the chart: what is the value at x=3?", "which step is missing from this diagram?". Prefer the "visual" field for a picture the question refers to. Never use stats in a quiz, as a fence or a "visual": it shows the learner\'s live progress, so its answer would change, and a saved quiz has no progress to draw.';

export type ParsedQuiz = { title: string; questions: QuizQuestion[] };

type Span = { lang: string; body: string; start: number; end: number; closed: boolean };

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

/** Fenced code blocks with their offsets; an unclosed fence runs to the end of the text. */
function fenceSpans(text: string): Span[] {
  const spans: Span[] = [];
  let open: { marks: string; lang: string; start: number; bodyStart: number } | null = null;
  let at = 0;
  for (const line of text.split('\n')) {
    const m = FENCE.exec(line);
    const closes = (marks: string) =>
      Boolean(m && m[1]?.[0] === marks[0] && (m[1]?.length ?? 0) >= marks.length && !m[2]?.trim());
    if (!open) {
      if (m) {
        const lang = (m[2] ?? '').trim().split(/\s+/)[0]?.toLowerCase() ?? '';
        open = { marks: m[1] ?? '```', lang, start: at, bodyStart: at + line.length + 1 };
      }
    } else if (closes(open.marks)) {
      spans.push({ lang: open.lang, body: text.slice(open.bodyStart, at), start: open.start, end: at + line.length, closed: true });
      open = null;
    }
    at += line.length + 1;
  }
  if (open) spans.push({ lang: open.lang, body: text.slice(open.bodyStart), start: open.start, end: text.length, closed: false });
  return spans;
}

/** Drop commas that sit right before a closing bracket, outside strings. */
function stripTrailingCommas(text: string): string {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] ?? '';
    if (inString) {
      out += ch;
      if (ch === '\\') {
        out += text[i + 1] ?? '';
        i += 1;
      } else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    if (ch === ',') {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j] ?? '')) j += 1;
      if (text[j] === '}' || text[j] === ']') continue;
    }
    out += ch;
  }
  return out;
}

/** Close a half-written JSON text: end an open string, then close open brackets. */
export function closeOpenJson(text: string): string {
  const stack: string[] = [];
  let inString = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] ?? '';
    if (inString) {
      if (ch === '\\') i += 1;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{' || ch === '[') stack.push(ch);
    else if (ch === '}' || ch === ']') stack.pop();
  }
  let body = text;
  // A lone trailing backslash would escape the quote we are about to add.
  if (inString && /(?<!\\)\\$/.test(body)) body = body.slice(0, -1);
  if (inString) body += '"';
  while (stack.length) body += stack.pop() === '{' ? '}' : ']';
  return body;
}

const tryParse = (text: string): unknown => parseLoose(text) ?? null;

const asText = (v: unknown): string =>
  typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '';

/** Choice text without the marks and spacing an AI drops when it copies a choice out. */
const bare = (text: string): string => text.replace(/[*_`$\s]+/g, ' ').trim().toLowerCase();

/**
 * Where the right choice is, from its text. Models copy text reliably but
 * miscount positions, which marks a wrong answer as right, so they are asked
 * for the text. Null when it names no choice, or more than one.
 */
export function rightChoice(raw: unknown, choices: readonly string[]): number | null {
  const text = (typeof raw === 'boolean' ? String(raw) : asText(raw)).trim();
  if (!text) return null;
  const exact = choices.findIndex((c) => c.trim() === text);
  if (exact >= 0) return exact;
  const same = choices.flatMap((c, i) => (bare(c) === bare(text) ? [i] : []));
  if (same.length) return same.length === 1 ? (same[0] as number) : null;
  // Only then a letter: with choices N, C, O the answer "c" is carbon, not the third.
  const at = (/^\(?([a-f])[).:]?$/i.exec(text)?.[1] ?? '').toUpperCase().charCodeAt(0) - 65;
  return at < choices.length ? at : null;
}

function answerIndex(raw: unknown, choices: string[]): number | null {
  if (typeof raw === 'boolean') {
    const want = raw ? 'true' : 'false';
    const at = choices.findIndex((c) => c.trim().toLowerCase() === want);
    return at >= 0 ? at : null;
  }
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 && raw < choices.length) return raw;
  if (typeof raw !== 'string') return null;
  const t = raw.trim();
  // The choice's own text comes first: with choices 4, 8, 2 the answer "2" is the third.
  const exact = choices.findIndex((c) => c.trim() === t);
  if (exact >= 0) return exact;
  const letter = /^\(?([a-fA-F])(?:[).:]|$)/.exec(t);
  if (letter) {
    const at = (letter[1] as string).toUpperCase().charCodeAt(0) - 65;
    return at < choices.length ? at : null;
  }
  if (/^\d+$/.test(t)) {
    const at = Number(t);
    return at < choices.length ? at : null;
  }
  const lower = t.toLowerCase();
  const folded = choices.findIndex((c) => c.trim().toLowerCase() === lower);
  return folded >= 0 ? folded : null;
}

/** Choices without their own "A) ", "B) "…: the app adds letters, after shuffling. */
function unlettered(choices: string[]): string[] {
  const own = choices.map((c, i) => new RegExp(`^\\s*\\(?${String.fromCharCode(65 + i)}[).:]\\s+(?=\\S)`, 'i').exec(c));
  return choices.length > 1 && own.every(Boolean) ? choices.map((c, i) => c.slice(own[i]?.[0].length ?? 0)) : choices;
}

/** One raw question object (with any of the usual key aliases) as a QuizQuestion, or null. */
function normalizeQuestion(value: unknown): QuizQuestion | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const prompt = withExtras(asText(v.prompt ?? v.question ?? v.q), v);
  const rawChoices = v.choices ?? v.options ?? v.answers;
  const given = Array.isArray(rawChoices) ? rawChoices.map(asText) : [];
  const choices = unlettered(given);
  const raw = v.answer ?? v.correct ?? v.answerIndex;
  const answer = rightChoice(v.right, choices) ?? rightChoice(v.right, given) ?? answerIndex(raw, choices) ?? answerIndex(raw, given);
  if (answer === null) return null;
  return parseQuestion({ prompt, choices, answer, why: asText(v.why ?? v.explanation ?? v.reason) });
}

function quizFromValue(value: unknown): ParsedQuiz | null {
  if (Array.isArray(value)) {
    const questions = value.map(normalizeQuestion).filter((q): q is QuizQuestion => q !== null);
    return questions.length ? { title: 'Quiz', questions } : null;
  }
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  const list = Array.isArray(v.questions) ? v.questions : v.prompt !== undefined || v.question !== undefined ? [v] : null;
  if (!list) return null;
  const questions = list.map(normalizeQuestion).filter((q): q is QuizQuestion => q !== null);
  if (!questions.length) return null;
  const title = asText(v.title ?? v.name).trim();
  return { title: title || 'Quiz', questions };
}

/** Every balanced {...} in the text, in the order they start: the finished questions of a half-streamed block. */
function completeObjects(text: string): string[] {
  const out: Array<{ at: number; part: string }> = [];
  const starts: number[] = [];
  let inString = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] ?? '';
    if (inString) {
      if (ch === '\\') i += 1;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') starts.push(i);
    else if (ch === '}' && starts.length) {
      const at = starts.pop() ?? i;
      out.push({ at, part: text.slice(at, i + 1) });
    }
  }
  return out.sort((a, b) => a.at - b.at).map((o) => o.part);
}

function salvagedTitle(text: string): string {
  const m = /"title"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(text);
  if (!m) return 'Quiz';
  const parsed = tryParse(`"${m[1] ?? ''}"`);
  return typeof parsed === 'string' && parsed.trim() ? parsed.trim() : 'Quiz';
}

/** A quiz from one JSON text: whole, repaired at the tail, or the questions finished so far. */
function quizFromJsonText(body: string): ParsedQuiz | null {
  const whole = quizFromValue(tryParse(stripTrailingCommas(body.trim())));
  if (whole) return whole;
  const repaired = quizFromValue(tryParse(stripTrailingCommas(closeOpenJson(body))));
  if (repaired) return repaired;
  const questions = completeObjects(body)
    .map((part) => normalizeQuestion(tryParse(stripTrailingCommas(part))))
    .filter((q): q is QuizQuestion => q !== null);
  // The outer object, when it closes, is no question itself and drops out below.
  const seen = new Set<string>();
  const unique = questions.filter((q) => {
    const key = `${q.prompt}\n${q.choices.join('\n')}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return unique.length ? { title: salvagedTitle(body), questions: unique } : null;
}

/**
 * The quiz in a reply, or null when there is none. Looks in ```quiz fences
 * first, then ```json fences that hold a quiz, then bare JSON in the text.
 * A block still streaming in gives back the questions finished so far.
 */
export function quizFromReply(text: string): ParsedQuiz | null {
  const spans = fenceSpans(text);
  for (const lang of ['quiz', 'json']) {
    for (const span of spans.filter((s) => s.lang === lang)) {
      const quiz = quizFromJsonText(span.body);
      if (quiz) return quiz;
    }
  }
  // Nothing that even looks like a question: don't go reading every bracket of a long reply.
  if (!/"(?:prompt|question|q)"\s*:/.test(text)) return null;
  // Other blocks (an interactive ```check, a ```js example) hold JSON of their own.
  for (const span of spans.reverse()) if (span.lang !== 'quiz' && span.lang !== 'json') text = `${text.slice(0, span.start)}\n${text.slice(span.end)}`;
  const whole = quizFromJsonText(text.trim());
  if (whole) return whole;
  // Bare JSON mixed into prose: try from each opening bracket.
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] !== '{' && text[i] !== '[') continue;
    const quiz = quizFromJsonText(text.slice(i));
    if (quiz) return quiz;
  }
  return null;
}

function stripQuizSpans(text: string): string {
  const spans = fenceSpans(text).filter(
    (s) => s.lang === 'quiz' || (s.lang === 'json' && quizFromJsonText(s.body) !== null)
  );
  let out = text;
  for (const span of [...spans].sort((a, b) => b.start - a.start)) {
    out = `${out.slice(0, span.start)}${out.slice(span.end)}`;
  }
  return out;
}

/** The text around the first quiz block (a ```quiz fence, or a ```json fence holding a quiz). */
export function splitAtQuiz(text: string): { before: string; after: string } {
  const span = fenceSpans(text).find(
    (s) => s.lang === 'quiz' || (s.lang === 'json' && quizFromJsonText(s.body) !== null)
  );
  if (!span) return { before: text.trim(), after: '' };
  const after = span.closed ? stripQuizSpans(text.slice(span.end)) : '';
  return { before: text.slice(0, span.start).trim(), after: after.trim() };
}
