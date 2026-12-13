/**
 * Make with AI: what the learner can make in one request (notes, flashcards,
 * a quiz, a presentation, memory tricks), the prompt for it, and the last
 * creations (kept so leaving the screen doesn't lose them). Pure apart from
 * load/save.
 */

import { clientStorage } from '../clientStorage';
import type { CardPair } from '../cardIO';
import { DECK_MAX_POINTS, DECK_SLIDE_CAPS, DECK_THEMES, MAX_DECK_SLIDES } from '../decks';
import { folderIdOf } from '../folders';
import { cardsFromReply, cardsSoFar } from './chat';
import type { ChatTurn } from './providers';
import type { SaveResult } from './conversations';
import { quizFromReply, QUIZ_FORMAT, splitAtQuiz, closeOpenJson, type ParsedQuiz } from './quizBlock';
import { parseLoose } from '../visuals/json';
import { parseSlides, type SlidesSpec } from '../visuals/artifacts/design';
import type { AiReference } from './references';

export const CREATE_KEY = 'blanklearn:create:v1';
export const CREATIONS_KEY = 'blanklearn:create:v2';
export const MAX_CREATIONS = 40;
/** About 900 K UTF-16 characters: creations are small task artifacts. */
export const MAX_CREATIONS_CHARS = 900_000;

/** The kinds saved by the old Create screen; kept so old creations still open. */
export type CreateKind = 'complete' | 'flashcards' | 'questions' | 'notes' | 'tricks';

export const KINDS: ReadonlyArray<{ id: CreateKind; label: string; hint: string; makesCards: boolean }> = [
  { id: 'complete', label: 'Complete study set', hint: 'Notes and cards checked for every mode', makesCards: false },
  { id: 'flashcards', label: 'Flashcards', hint: 'Term and definition cards', makesCards: true },
  { id: 'questions', label: 'Practice questions', hint: 'Question and answer cards', makesCards: true },
  { id: 'notes', label: 'Study notes', hint: 'Notes that become a fill-in-the-blank set', makesCards: false },
  { id: 'tricks', label: 'Memory tricks', hint: 'Mnemonics and images for hard ideas', makesCards: false }
];

/** One thing a Make request produces. */
export type MakePart = 'notes' | 'cards' | 'quiz' | 'slides' | 'tricks';

export const MAKE_PARTS: readonly MakePart[] = ['notes', 'cards', 'quiz', 'slides', 'tricks'];

export const PART_LABELS: Record<MakePart, string> = {
  notes: 'Notes',
  cards: 'Flashcards',
  quiz: 'Quiz',
  slides: 'Presentation',
  tricks: 'Memory tricks'
};

/** One-click choices in the form: tick a set of parts at once. */
export const MAKE_PRESETS: ReadonlyArray<{ id: string; label: string; parts: readonly MakePart[] }> = [
  { id: 'everything', label: 'Everything', parts: MAKE_PARTS },
  { id: 'cards', label: 'Just cards', parts: ['cards'] },
  { id: 'notes', label: 'Just notes', parts: ['notes'] },
  { id: 'quiz', label: 'Just a quiz', parts: ['quiz'] },
  { id: 'slides', label: 'Just slides', parts: ['slides'] }
];

/** The preset the ticked parts match exactly, or null for a hand-picked mix. */
export function presetForParts(parts: readonly MakePart[]): string | null {
  const wanted = [...new Set(parts.filter((p) => MAKE_PARTS.includes(p)))];
  const preset = MAKE_PRESETS.find((p) => p.parts.length === wanted.length && p.parts.every((part) => wanted.includes(part)));
  return preset?.id ?? null;
}

export const MAKE_SCHEMA_NAME = 'blanklearn_make';

const MAKE_JSON_PART_SCHEMA: Record<MakePart, Record<string, unknown>> = {
  notes: { type: 'string' },
  tricks: { type: 'string' },
  cards: {
    type: 'array',
    items: {
      type: 'object',
      additionalProperties: false,
      properties: { term: { type: 'string' }, definition: { type: 'string' } },
      required: ['term', 'definition']
    }
  },
  quiz: {
    type: 'object',
    additionalProperties: false,
    properties: {
      title: { type: 'string' },
      questions: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            prompt: { type: 'string' },
            choices: { type: 'array', items: { type: 'string' } },
            answer: { type: 'integer' },
            why: { type: 'string' }
          },
          required: ['prompt', 'choices', 'answer', 'why']
        }
      }
    },
    required: ['title', 'questions']
  },
  // Strict providers require every property of an object to be listed as required,
  // so a slide carries an empty string or array for each field it does not use.
  // "visual" is a fence string (or empty): the formats the app can draw, and
  // nothing else, because the reader refuses anything else anyway.
  slides: {
    type: 'object',
    additionalProperties: false,
    properties: {
      title: { type: 'string' },
      theme: { type: 'string', enum: [...DECK_THEMES] },
      slides: {
        // No maxItems: strict structured-output modes on some providers reject it.
        // The reader clamps to the deck store's caps instead.
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            title: { type: 'string' },
            subtitle: { type: 'string' },
            points: { type: 'array', items: { type: 'string' } },
            body: { type: 'string' },
            quote: { type: 'string' },
            by: { type: 'string' },
            big: { type: 'string' },
            visual: { type: 'string' },
            notes: { type: 'string' }
          },
          required: ['title', 'subtitle', 'points', 'body', 'quote', 'by', 'big', 'visual', 'notes']
        }
      }
    },
    required: ['title', 'theme', 'slides']
  }
};

/** The JSON schema for one Make reply; only the requested parts exist, which strict schema providers require. */
export function makeJsonSchema(
  parts: readonly MakePart[],
  options: { transcript?: boolean } = {}
): { name: string; schema: Record<string, unknown> } {
  const wanted = [...new Set(parts.filter((p) => MAKE_PARTS.includes(p)))];
  const properties: Record<string, unknown> = Object.fromEntries(wanted.map((part) => [part, MAKE_JSON_PART_SCHEMA[part]]));
  const required: string[] = [...wanted];
  // An audio or video source also asks for its verbatim transcript, saved as its own editable note.
  if (options.transcript) {
    properties.transcript = { type: 'string' };
    required.push('transcript');
  }
  return {
    name: MAKE_SCHEMA_NAME,
    schema: { type: 'object', additionalProperties: false, properties, required }
  };
}

/** The parts an old single-kind creation asked for. */
export function partsForKind(kind: CreateKind): MakePart[] {
  switch (kind) {
    case 'complete':
      return ['notes', 'cards', 'quiz'];
    case 'flashcards':
    case 'questions':
      return ['cards'];
    case 'notes':
      return ['notes'];
    case 'tricks':
      return ['tricks'];
  }
}

export const COUNTS = [10, 20, 40] as const;

export function kindInfo(kind: CreateKind) {
  return KINDS.find((k) => k.id === kind) ?? (KINDS[0] as (typeof KINDS)[number]);
}

export type CreateInput = {
  count: number;
  /** What to cover: a topic, a focus within the source, or pasted text. */
  topic: string;
  /** The attached set's title, when a set is the source (its notes go in the system prompt). */
  notesTitle?: string | null;
  /** The attached note's title, when a note is the source. */
  noteTitle?: string | null;
  /** The attached quiz's title, when a quiz is the source. */
  quizTitle?: string | null;
  /** The attached presentation's title, when a presentation is the source. */
  deckTitle?: string | null;
  /** What to make; older callers may pass a kind instead. */
  parts?: readonly MakePart[];
  kind?: CreateKind;
  /** Cards the learner keeps missing in the source set (memory tricks). */
  missed?: readonly CardPair[];
  /** Explicit materials sent with this creation; ephemeral. */
  references?: readonly AiReference[];
};

function source({ topic, notesTitle, noteTitle, quizTitle, deckTitle, references }: CreateInput): string {
  const focus = topic.trim();
  const fromNotes = notesTitle
    ? `my notes "${notesTitle}"`
    : noteTitle
      ? `my note "${noteTitle}"`
      : quizTitle
        ? `my quiz "${quizTitle}"`
        : deckTitle
          ? `my presentation "${deckTitle}"`
          : null;
  if (references?.length) {
    const from = fromNotes ? `from ${fromNotes} and the attached references` : 'from the attached references';
    return focus ? `${from}, focusing on: ${focus}` : from;
  }
  if (fromNotes) return focus ? `from ${fromNotes}, focusing on: ${focus}` : `from ${fromNotes}`;
  return focus.length > 300 ? `from this text:\n\n${focus}` : `about: ${focus}`;
}

function tricksAsk(input: CreateInput, from: string): string {
  const missed = input.missed ?? [];
  if (missed.length) {
    return `I keep missing these cards. Give each one a short mnemonic, vivid image or story that makes it stick:\n${missed
      .map((c) => `- ${c.term}: ${c.definition}`)
      .join('\n')}`;
  }
  return `Pick the ideas ${from} that are hardest to remember (at most ${Math.min(input.count, 10)}) and give each a short mnemonic, vivid image or story that makes it stick.`;
}

/** The first message of a Make request: everything asked for, in one reply. */
export function createPrompt(input: CreateInput, format: 'markdown' | 'json' = 'markdown'): string {
  const wanted = (input.parts?.length ? input.parts : partsForKind(input.kind ?? 'flashcards')).filter((p) =>
    MAKE_PARTS.includes(p)
  );
  const from = source(input);
  const bits: string[] = [];
  const json = format === 'json';
  // An audio or video source: its verbatim transcript rides along and is saved as its own note.
  const transcriptFrom = input.references?.find((r) => r.kind === 'audio' || r.kind === 'video-link');
  if (transcriptFrom) {
    const what = transcriptFrom.kind === 'audio' ? 'audio' : 'video';
    bits.push(
      json
        ? `In the "transcript" string, write a verbatim transcript of the attached ${what}: the words as spoken, with speaker labels or timestamps where the source has them. Do not summarize it there; base the other parts on it.`
        : `Start with a \`\`\`transcript block holding a verbatim transcript of the attached ${what}: the words as spoken, with speaker labels or timestamps where the source has them. Do not summarize it there; base the other parts on it.`
    );
  }
  if (wanted.includes('notes')) {
    bits.push(
      `${json ? 'In the "notes" string, write' : 'Write'} study notes in Markdown: a # title, ## sections, short paragraphs and bullet lists. Put each key term in **bold** where it is defined, and keep each fact in one plain sentence. Stay under 900 words.`
    );
  }
  if (wanted.includes('tricks') && wanted.includes('notes') && !json) {
    const missed = input.missed ?? [];
    bits.push(
      missed.length
        ? `Add a ## Memory tricks section: for each of these cards I keep missing, a short mnemonic, vivid image or story:\n${missed
            .map((c) => `- ${c.term}: ${c.definition}`)
            .join('\n')}`
        : 'Add a ## Memory tricks section: for the hardest ideas, a short mnemonic, vivid image or story each.'
    );
  }
  if (wanted.includes('cards')) {
    bits.push(
      json
        ? `In the "cards" array, make ${input.count} objects covering the most important terms, facts and formulas, each once, with "term" and "definition" strings. Keep each definition under 25 words.`
        : `Then a \`\`\`cards block, one card per line as \`term | definition\`: ${input.count} cards covering the most important terms, facts and formulas, each once. Keep each definition under 25 words.`
    );
  }
  if (wanted.includes('quiz')) {
    bits.push(
      json
        ? `In the "quiz" object, write ${input.count} multiple-choice questions. Each question has prompt, choices, answer and why. Prompts, choices and whys are Markdown; put any code or visual fence inside the prompt string.`
        : `Then the quiz. ${QUIZ_FORMAT} Write ${input.count} questions.`
    );
  }
  if (wanted.includes('slides')) {
    const slideAsk =
      'a short presentation of about 6 to 10 slides: the first slide is the title slide, each later slide has a short title and up to 5 short points (or a short body, a quote with by, or one big number in big with what it means in subtitle). Keep every field short. When a chart or diagram would help, put it in "visual" as a fence the app can draw (```plot with JSON like {"title": "...", "fns": ["x^2"], "x": [0, 3]}, ```mermaid with diagram code, or ```vega-lite with its JSON), or "" when there is none. "notes" is what the presenter says, not shown on the slide; use "" when there is none.';
    bits.push(
      json
        ? `In the "slides" object (title, theme and slides), write ${slideAsk}`
        : `Then a \`\`\`slides block holding one JSON object: {"title": ..., "theme": ..., "slides": [...]}, where the slides are ${slideAsk}`
    );
  }
  if (wanted.includes('tricks') && (json || !wanted.includes('notes'))) {
    const ask = tricksAsk(input, from);
    bits.push(json ? `In the "tricks" string, ${ask} Use Markdown with a ## heading per idea.` : `Then ${ask} Use Markdown with a ## heading per idea.`);
  }
  return `Make study material ${from}.\n\n${bits.join('\n')}\n\n${
    json
      ? 'Reply with only JSON matching the schema: no Markdown fence, introduction or explanation.'
      : 'Reply with only that, in that order: no introduction and no explanation outside the parts.'
  }`;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

/**
 * Notes from a reply: the text, without one outer ```markdown fence if the
 * model wrapped the whole reply in it. Code blocks inside the notes, and
 * replies that only start and end with separate code blocks, are kept as is.
 */
export function notesFromReply(reply: string): string {
  const text = reply.replace(/\r\n?/g, '\n');
  const lines = text.trim().split('\n');
  const open = FENCE.exec(lines[0] ?? '');
  const close = FENCE.exec(lines[lines.length - 1] ?? '');
  if (lines.length < 2 || !open || !close) return text.trim();
  const [, marks = '', info = ''] = open;
  const lang = info.trim().toLowerCase();
  if (lang !== '' && lang !== 'markdown' && lang !== 'md') return text.trim();
  const closes = (line: string, fence: string) => {
    const m = FENCE.exec(line);
    return Boolean(m && m[1]?.[0] === fence[0] && (m[1]?.length ?? 0) >= fence.length && !m[2]?.trim());
  };
  if (!closes(lines[lines.length - 1] ?? '', marks)) return text.trim();
  const inner = lines.slice(1, -1);
  // A bare outer fence must not close early (CommonMark). A ```markdown wrapper may
  // hold whole code blocks, as models often write, as long as they all close.
  let inside: string | null = null;
  for (const line of inner) {
    if (inside) {
      if (closes(line, inside)) inside = null;
    } else if (lang === '' ? closes(line, marks) : FENCE.test(line)) {
      if (lang === '') return text.trim();
      inside = FENCE.exec(line)?.[1] ?? null;
    }
  }
  return inside ? text.trim() : inner.join('\n').trim();
}

/** Cut to `max` UTF-16 units without splitting a surrogate pair: an emoji at the cut stays whole or goes. */
function sliceSafe(text: string, max: number): string {
  if (text.length <= max) return text;
  let cut = text.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  return cut;
}

const clampText = (v: unknown, max: number): string => (typeof v === 'string' ? sliceSafe(v, max) : '');

/** One slide, clamped field by field to the deck store's caps (the same caps the editor uses). */
function clampSlide(value: unknown): Record<string, unknown> | null {
  if (typeof value === 'string') return value.trim() ? { title: clampText(value, DECK_SLIDE_CAPS.title) } : null;
  if (!isObject(value)) return null;
  const slide: Record<string, unknown> = {};
  const put = (key: string, raw: unknown, max: number) => {
    const text = clampText(raw, max);
    if (text) slide[key] = text;
  };
  put('layout', value.layout ?? value.type, 20);
  put('title', value.title ?? value.heading ?? value.h, DECK_SLIDE_CAPS.title);
  put('subtitle', value.subtitle ?? value.sub ?? value.caption ?? value.label, DECK_SLIDE_CAPS.subtitle);
  const points = Array.isArray(value.points ?? value.bullets ?? value.items) ? ((value.points ?? value.bullets ?? value.items) as unknown[]) : [];
  const keptPoints = points.map((p) => (typeof p === 'string' ? sliceSafe(p.trim(), DECK_SLIDE_CAPS.point) : '')).filter(Boolean).slice(0, DECK_MAX_POINTS);
  if (keptPoints.length) slide.points = keptPoints;
  put('body', value.body ?? value.text ?? value.content, DECK_SLIDE_CAPS.body);
  put('quote', value.quote, DECK_SLIDE_CAPS.quote);
  put('by', value.by ?? value.author ?? value.source, DECK_SLIDE_CAPS.by);
  put('big', value.big ?? value.stat ?? value.number, DECK_SLIDE_CAPS.big);
  put('notes', value.notes ?? value.speaker ?? value.say, DECK_SLIDE_CAPS.notes);
  const visual = value.visual ?? value.chart ?? value.diagram ?? value.figure;
  if (typeof visual === 'string') {
    const text = sliceSafe(visual, DECK_SLIDE_CAPS.visual);
    if (text.trim()) slide.visual = text;
  } else if (isObject(visual)) {
    // An object visual is checked by the slide reader (kind, size, drawability);
    // past the store's cap it could never be saved whole, so drop it here.
    try {
      if (JSON.stringify(visual).length <= DECK_SLIDE_CAPS.visual) slide.visual = visual;
    } catch {
      // Circular or unstringifiable: no visual.
    }
  }
  return Object.keys(slide).length ? slide : null;
}

/** The slides value as a clamped {title, theme, slides} object, or null when there is nothing deck-shaped in it. */
function clampSlidesValue(value: unknown): Record<string, unknown> | null {
  let v: unknown = value;
  if (typeof v === 'string') {
    const text = v.replace(/^\s*(`{3,}|~{3,})[^\n]*\n/, '').replace(/\n(`{3,}|~{3,})\s*$/, '');
    v = parseLoose(text) ?? parseLoose(closeOpenJson(text));
    if (v === undefined) return null;
  }
  if (Array.isArray(v)) v = { slides: v };
  if (!isObject(v)) return null;
  const slides = (Array.isArray(v.slides ?? v.pages) ? ((v.slides ?? v.pages) as unknown[]) : [])
    .slice(0, MAX_DECK_SLIDES)
    .map(clampSlide)
    .filter((s): s is Record<string, unknown> => s !== null);
  if (!slides.length) return null;
  const out: Record<string, unknown> = { slides };
  const title = clampText(v.title, DECK_SLIDE_CAPS.title).trim();
  if (title) out.title = title;
  const theme = clampText(v.theme, 20).trim().toLowerCase();
  if (theme) out.theme = theme;
  return out;
}

/**
 * A Make reply's slides as a saved deck's spec, or null. The value is clamped
 * to the deck store's caps (slide count, points and every field, emoji-safe)
 * and then read by the same slide parser a ```slides block uses, so layouts
 * are derived from content and a visual survives only when the app can draw
 * it. Math and code text passes through untouched apart from the cut.
 */
export function slidesSpecFromMake(value: unknown): SlidesSpec | null {
  const clamped = clampSlidesValue(value);
  if (!clamped) return null;
  const read = parseSlides(JSON.stringify(clamped));
  return read.ok && read.value.slides.length ? read.value : null;
}

/** Whether every bracket outside a string closes by the end: the JSON is whole, not cut off. */
function bracketsBalanced(text: string): boolean {
  let depth = 0;
  let inString = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inString) {
      if (ch === '\\') i += 1;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === '[' || ch === '{') depth += 1;
    else if (ch === ']' || ch === '}') depth -= 1;
  }
  return !inString && depth === 0;
}

/** Whether the array after `"key"` never closes in the source text: its last item may be cut in half. */
function arrayUnclosedAfter(text: string, key: string): boolean {
  const at = text.indexOf(`"${key}"`);
  if (at < 0) return false;
  const open = text.indexOf('[', at);
  if (open < 0) return false;
  let depth = 0;
  let inString = false;
  for (let i = open; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inString) {
      if (ch === '\\') i += 1;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === '[' || ch === '{') depth += 1;
    else if (ch === ']' || ch === '}') {
      depth -= 1;
      if (depth === 0) return false;
    }
  }
  return true;
}

/** Drop the last slide: the one a cut-off reply may have left half-written. Null when none remain. */
function dropLastSlide(spec: SlidesSpec | null): SlidesSpec | null {
  if (!spec || spec.slides.length <= 1) return null;
  return { ...spec, slides: spec.slides.slice(0, -1) };
}

/**
 * The slides in a cut-off block whose JSON would not repair as it stands:
 * trim the text back to an earlier closing bracket, close what is open, and
 * read that. The longest prefix that parses wins, so the slides before the
 * cut survive and the half-written one does not appear at all.
 */
function rescuedSlides(body: string): SlidesSpec | null {
  let tries = 0;
  for (let end = body.length - 1; end > 0 && tries < 40; end -= 1) {
    const ch = body[end]!;
    if (ch !== '}' && ch !== ']' && ch !== ',') continue;
    tries += 1;
    const candidate = closeOpenJson(body.slice(0, end + 1).replace(/,$/, ''));
    const spec = slidesSpecFromMake(candidate);
    if (spec) return spec;
  }
  return null;
}

/** The deck in a Markdown reply's ```slides block, or null. An unclosed block whose JSON is whole still counts. */
export function slidesFromReplyText(text: string): SlidesSpec | null {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let open = -1;
  let fence = '';
  for (let i = 0; i < lines.length; i += 1) {
    const m = FENCE.exec(lines[i] ?? '');
    if (m && (m[2] ?? '').trim().toLowerCase() === 'slides') {
      open = i;
      fence = m[1] ?? '';
      break;
    }
  }
  if (open < 0) return null;
  let close = -1;
  for (let i = open + 1; i < lines.length; i += 1) {
    const m = FENCE.exec(lines[i] ?? '');
    if (m && m[1]?.[0] === fence[0] && (m[1]?.length ?? 0) >= fence.length && !(m[2] ?? '').trim()) {
      close = i;
      break;
    }
  }
  const body = lines.slice(open + 1, close < 0 ? lines.length : close).join('\n');
  const spec = slidesSpecFromMake(body) ?? (close < 0 ? rescuedSlides(body) : null);
  if (!spec) return null;
  // A block still arriving (or cut off) may end mid-slide: the repaired JSON
  // would invent the rest of that slide, so it stays out until it closes.
  if (close < 0 && !bracketsBalanced(body)) return dropLastSlide(spec);
  return spec;
}

function stripSlidesBlocks(text: string): string {
  return text.replace(/\n?[ \t]{0,3}(?:```|~~~)[^\n]*\bslides\b[^\n]*\n[\s\S]*?(?:```|~~~|$)/gi, '\n');
}

/** The reply's notes, cards, quiz, slides and standalone memory tricks, each read on its own. */
export type MakeParts = {
  notes: string;
  cards: CardPair[];
  quiz: ParsedQuiz | null;
  /** The presentation, as a deck the store can save, or null when there is none. */
  slides: SlidesSpec | null;
  /** Memory tricks outside the notes; empty when they are a section inside the notes. */
  tricks: string;
  /** Verbatim transcript of an audio/video source, saved as its own editable note; empty for other sources. */
  transcript: string;
};

/** What Make with AI saved, and how to take it back (only items still exactly as saved). */
export type MadeSaved = {
  noteId: string | null;
  transcriptNoteId: string | null;
  setId: string | null;
  quizId: string | null;
  deckId: string | null;
  undo: () => boolean;
};

function stripCardsBlocks(text: string): string {
  return text.replace(/\n?[ \t]{0,3}(?:```|~~~)[^\n]*\bcards\b[^\n]*\n[\s\S]*?(?:```|~~~|$)/gi, '\n');
}

const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const own = (value: Record<string, unknown>, key: string): boolean => Object.prototype.hasOwnProperty.call(value, key);

/** Exact JSON decodes `\frac` as a form feed and `\beta` as a backspace; in study text those are broken LaTeX commands, never useful control characters. */
function restoreControlEscapes(value: unknown): unknown {
  if (typeof value === 'string') return value.replace(/[\b\f]/g, (ch) => (ch === '\b' ? '\\b' : '\\f'));
  if (Array.isArray(value)) return value.map(restoreControlEscapes);
  if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([key, row]) => [key, restoreControlEscapes(row)]));
  return value;
}

/** Read a cut-off object. A cut inside a key (`,"ca`) leaves a member with no value; drop it rather than the whole reply. */
function parsePartial(text: string): unknown {
  const value = parseLoose(closeOpenJson(text));
  if (isObject(value)) return value;
  return parseLoose(closeOpenJson(text.replace(/([,{])\s*"(?:[^"\\]|\\.)*"?\s*:?\s*$/, (_all, open: string) => (open === '{' ? '{' : ''))));
}

/** Whether the last card row is unproven: the source JSON neither closed the cards array nor the last card object (brackets inside strings do not count). */
function lastCardCut(text: string): boolean {
  const key = text.indexOf('"cards"');
  if (key < 0) return false;
  const open = text.indexOf('[', key);
  if (open < 0) return false;
  let depth = 0;
  let inString = false;
  let objectOpen = false;
  let lastObjectClosed = true;
  for (let i = open; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inString) {
      if (ch === '\\') i += 1;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === '[' || ch === '{') {
      if (ch === '{' && depth === 1) {
        objectOpen = true;
        lastObjectClosed = false;
      }
      depth += 1;
    } else if (ch === ']' || ch === '}') {
      depth -= 1;
      if (depth === 1 && ch === '}') {
        lastObjectClosed = true;
        objectOpen = false;
      }
      if (depth === 0) return false;
    }
  }
  return objectOpen && !lastObjectClosed;
}

/** A provider-schema reply, whole or still streaming, as the same parts the Markdown reader returns. */
function structuredMake(text: string, streaming: boolean, parts?: readonly MakePart[]): MakeParts | null {
  // Models that are only asked for JSON often wrap it in one ```json fence.
  const trimmed = text
    .trim()
    .replace(/^```(?:json)?[ \t]*\n/i, '')
    // The closing fence may still be arriving. JSON strings never hold a raw newline, so this cannot cut one.
    .replace(/\n`{1,3}\s*$/, '')
    .trim();
  const fenced = trimmed !== text.trim();
  if (!trimmed.startsWith('{')) return null;
  let exact: unknown;
  try {
    exact = JSON.parse(trimmed);
  } catch {
    exact = undefined;
  }
  const complete = exact !== undefined;
  // Exact JSON is already unambiguous: its `\t` is a tab, not the start of
  // a LaTeX command. Only a broken/partial reply needs the loose reader.
  const value = exact === undefined ? parsePartial(trimmed) : restoreControlEscapes(exact);
  if (!isObject(value)) return null;
  if (!['notes', 'tricks', 'cards', 'quiz', 'slides', 'transcript'].some((key) => own(value, key))) return null;
  // A fenced object with any other key is a JSON example inside Markdown notes,
  // which the Markdown reader keeps whole. Missing parts are fine: the reply may
  // still be streaming, or stopped, or the learner may have ticked another part.
  if (fenced && Object.keys(value).some((key) => !['notes', 'tricks', 'cards', 'quiz', 'slides', 'transcript'].includes(key))) return null;
  const wanted = (part: MakePart) => !parts || parts.includes(part);
  const rows = wanted('cards') && Array.isArray(value.cards) ? value.cards : [];
  const cards = rows.flatMap((row, index): CardPair[] => {
    // A repair closes the last object early. Keep the row hidden until the
    // cards array has closed in the source, which proves its fields were
    // complete — a reply that stopped mid-array is cut in half there too.
    if (index === rows.length - 1 && lastCardCut(trimmed)) return [];
    if (!isObject(row)) return [];
    const rawTerm = row.term ?? row.front ?? row.question;
    const rawDefinition = row.definition ?? row.back ?? row.answer;
    if (typeof rawTerm !== 'string' || typeof rawDefinition !== 'string') return [];
    const term = rawTerm.trim();
    const definition = rawDefinition.trim();
    return term && definition ? [{ term, definition }] : [];
  });
  const quiz = wanted('quiz') && value.quiz !== undefined ? quizFromReply(JSON.stringify(value.quiz)) : null;
  let slides = wanted('slides') ? slidesSpecFromMake(value.slides) : null;
  // A reply cut inside the slides array leaves its last slide half-written
  // (the repair invents the closing brackets): like the last cut card, it
  // waits until the array closes. A whole reply keeps every slide.
  if (slides && exact === undefined && arrayUnclosedAfter(trimmed, 'slides')) slides = dropLastSlide(slides);
  return {
    notes: wanted('notes') && typeof value.notes === 'string' ? value.notes.trim() : '',
    cards,
    quiz,
    slides,
    tricks: wanted('tricks') && typeof value.tricks === 'string' ? value.tricks.trim() : '',
    transcript: typeof value.transcript === 'string' ? value.transcript.trim() : ''
  };
}

/** A reply's ```transcript block (audio/video sources), lifted out so it never lands in the study notes. */
function takeTranscriptBlock(text: string): { text: string; transcript: string } {
  const block = /(?:```|~~~)transcript[^\n]*\n([\s\S]*?)(?:```|~~~|$)/i;
  const at = block.exec(text);
  if (!at) return { text, transcript: '' };
  return { text: `${text.slice(0, at.index)}\n${text.slice(at.index + at[0].length)}`, transcript: (at[1] ?? '').trim() };
}

/**
 * Split a Make reply into its parts. Notes are whatever prose remains once the
 * cards, quiz and slides blocks are lifted out; memory tricks asked for
 * without notes are the prose after the quiz block (or the whole prose of an
 * old tricks reply).
 */
export function parseMakeReply(text: string, streaming = false, parts?: readonly MakePart[]): MakeParts {
  const structured = structuredMake(text, streaming, parts);
  if (structured) return structured;
  const cards = streaming ? cardsSoFar(text) : cardsFromReply(text);
  const quiz = quizFromReply(text);
  const wantSlides = parts?.includes('slides') ?? false;
  const slides = wantSlides ? slidesFromReplyText(text) : null;
  const { text: withoutTranscript, transcript } = takeTranscriptBlock(text);
  const { before, after } = splitAtQuiz(withoutTranscript);
  const clean = (part: string) => (wantSlides ? stripSlidesBlocks(part) : part);
  let notes = notesFromReply(clean(stripCardsBlocks(before)));
  const wantNotes = !parts || parts.includes('notes');
  const wantTricks = parts?.includes('tricks') ?? false;
  let tricks = '';
  if (wantTricks && !wantNotes) {
    tricks = clean(quiz ? after : notes).trim();
    notes = '';
  } else if (!wantNotes) {
    notes = '';
  }
  return { notes, cards, quiz, slides, tricks, transcript };
}

export type CreateState = {
  /** Kept for saves written by the old screen; new creations set it from their parts. */
  kind: CreateKind;
  count: number;
  topic: string;
  setId: string | null;
  /** The note this creation starts from, if any. */
  noteId?: string | null;
  /** The quiz this creation starts from, if any. */
  quizId?: string | null;
  /** The presentation this creation starts from, if any. */
  deckId?: string | null;
  /** What was asked for; absent in older saves, where the kind says it. */
  parts?: MakePart[];
  folderId?: string | null;
  /** The title the learner gave the result, when they changed it. */
  title?: string;
  /** The creation's conversation: the request, the result, then any refinements. */
  turns: ChatTurn[];
};

/** The parts a state asks for, falling back to its kind for older saves. */
export function partsOf(state: Pick<CreateState, 'parts' | 'kind'>): MakePart[] {
  const parts = (state.parts ?? []).filter((p) => MAKE_PARTS.includes(p));
  return parts.length ? [...new Set(parts)] : partsForKind(state.kind);
}

export const EMPTY_CREATE: CreateState = {
  kind: 'complete',
  count: 20,
  topic: '',
  setId: null,
  noteId: null,
  quizId: null,
  deckId: null,
  parts: ['notes', 'cards', 'quiz', 'slides'],
  folderId: null,
  title: '',
  turns: []
};

const MAX_TURNS = 20;
const MAX_CHARS = 60_000;

export function parseCreate(raw: string | null): CreateState {
  try {
    const v: unknown = raw ? JSON.parse(raw) : null;
    if (!v || typeof v !== 'object' || Array.isArray(v)) return { ...EMPTY_CREATE };
    const r = v as Record<string, unknown>;
    const kind = KINDS.some((k) => k.id === r.kind) ? (r.kind as CreateKind) : EMPTY_CREATE.kind;
    const count = COUNTS.includes(r.count as (typeof COUNTS)[number]) ? (r.count as number) : EMPTY_CREATE.count;
    const turns = Array.isArray(r.turns)
      ? r.turns
          .filter(
            (t): t is ChatTurn =>
              Boolean(t) && typeof t === 'object' && (t.role === 'user' || t.role === 'assistant') && typeof t.content === 'string'
          )
          .map((t) => ({ role: t.role, content: t.content.slice(0, MAX_CHARS) }))
          .slice(-MAX_TURNS)
      : [];
    // Older saves carry modes and no parts; the kind alone says what was asked for.
    const savedParts = Array.isArray(r.parts) ? r.parts.filter((p): p is MakePart => MAKE_PARTS.includes(p as MakePart)) : [];
    return {
      kind,
      count,
      topic: typeof r.topic === 'string' ? r.topic.slice(0, 20_000) : '',
      setId: folderIdOf(r.setId),
      noteId: folderIdOf(r.noteId),
      quizId: folderIdOf(r.quizId),
      deckId: folderIdOf(r.deckId),
      parts: savedParts.length ? savedParts : partsForKind(kind),
      folderId: folderIdOf(r.folderId),
      title: typeof r.title === 'string' ? r.title.slice(0, 120) : '',
      turns
    };
  } catch {
    return { ...EMPTY_CREATE };
  }
}

export function loadCreate(): CreateState {
  try {
    return parseCreate(clientStorage.getItem(CREATE_KEY) ?? null);
  } catch {
    return { ...EMPTY_CREATE };
  }
}

export function saveCreate(state: CreateState): void {
  try {
    clientStorage.setItem(CREATE_KEY, JSON.stringify(state));
  } catch {
    // Storage full or blocked: the creation lasts for this visit.
  }
}

/** One creation in the recent list, with the state needed to reopen it. */
export type Creation = {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  state: CreateState;
};

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function storage(): Store | null {
  return clientStorage;
}

const isId = (v: unknown): v is string => typeof v === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/i.test(v);

export function creationTitle(state: CreateState): string {
  const topic = state.topic.trim().split('\n')[0]?.replace(/\s+/g, ' ').slice(0, 60) ?? '';
  if (topic) return topic;
  const parts = partsOf(state).map((p) => PART_LABELS[p]);
  return parts.length ? parts.join(', ') : kindInfo(state.kind).label;
}

export function newCreation(state: CreateState, input: { id?: string; now?: number } = {}): Creation {
  const now = input.now ?? Date.now();
  return {
    id: input.id ?? `k${now.toString(36)}${Math.floor(Math.random() * 36 ** 6).toString(36).padStart(6, '0')}`,
    title: creationTitle(state),
    createdAt: now,
    updatedAt: now,
    state
  };
}

function parseCreation(value: unknown): Creation | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (!isId(v.id) || typeof v.title !== 'string' || typeof v.createdAt !== 'number' || typeof v.updatedAt !== 'number') return null;
  const state = parseCreate(JSON.stringify(v.state ?? null));
  return {
    id: v.id,
    title: v.title.replace(/\s+/g, ' ').trim().slice(0, 80) || creationTitle(state),
    createdAt: v.createdAt,
    updatedAt: v.updatedAt,
    state
  };
}

/** Read a v2 creation list; with no v2 key, a v1 creation becomes the first entry. */
export function parseCreations(raw: string | null, legacyRaw: string | null = null): Creation[] {
  if (raw !== null) {
    try {
      const value: unknown = JSON.parse(raw);
      if (!Array.isArray(value)) return [];
      return value
        .map(parseCreation)
        .filter((c): c is Creation => Boolean(c))
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, MAX_CREATIONS);
    } catch {
      return [];
    }
  }
  if (!legacyRaw) return [];
  const state = parseCreate(legacyRaw);
  if (!state.turns.length && !state.topic.trim() && !state.setId && !state.noteId) return [];
  const at = Date.now();
  return [{ id: 'legacy', title: creationTitle(state), createdAt: at, updatedAt: at, state }];
}

export function loadCreations(store: Store | null = storage()): Creation[] {
  try {
    const raw = store?.getItem(CREATIONS_KEY) ?? null;
    const creations = parseCreations(raw, raw === null ? (store?.getItem(CREATE_KEY) ?? null) : null);
    if (raw === null && creations.length) {
      const saved = saveCreations(creations, store);
      if (saved.ok) store?.removeItem(CREATE_KEY);
    }
    return creations;
  } catch {
    return [];
  }
}

export function saveCreations(creations: readonly Creation[], store: Store | null = storage()): SaveResult {
  const text = JSON.stringify(creations);
  const bytes = text.length * 2;
  if (text.length > MAX_CREATIONS_CHARS) {
    return {
      ok: false,
      bytes,
      error: `This would use about ${formatBytes(bytes)}, more than the ${formatBytes(MAX_CREATIONS_CHARS * 2)} creation limit. Delete an old creation.`
    };
  }
  try {
    if (!store) throw new Error('no storage');
    store.setItem(CREATIONS_KEY, text);
    return { ok: true, bytes };
  } catch {
    return { ok: false, bytes, error: `The browser could not save about ${formatBytes(bytes)} of creations. Delete an old creation.` };
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
