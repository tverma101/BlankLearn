/**
 * The note editor's text model: a CodeMirror document that is always the
 * note's exact Markdown, drawn without its marks. Bold looks bold, a "- " is a
 * bullet, and every key works on what is seen (rules in noteStyles.ts).
 */
import { history, historyKeymap, defaultKeymap, isolateHistory, redo, redoDepth, undo, undoDepth } from '@codemirror/commands';
import { Annotation, EditorSelection, EditorState, Facet, StateEffect, StateField, Transaction, findClusterBreak, type ChangeSpec, type Extension, type Line, type Range, type SelectionRange, type Text, type TransactionSpec } from '@codemirror/state';
import { Decoration, Direction, EditorView, ViewPlugin, WidgetType, keymap, placeholder, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import katex from 'katex';
import { capitalAt } from './autoCapital';
import { mediaDataUrl, parseMediaReference } from './media';
import { inlineSpans, lineLead, noteBlocks, type Lead, type NoteBlocks, type Span } from './noteSpans';
import { BOLD, ITALIC, STRIKE, deleteRange, hiddenRanges, restingPlace, setStyle, sliceRange, step, styleAt, styleOf, typeOver, wordsOf } from './noteStyles';

export type FormatKind = 'bold' | 'italic' | 'heading' | 'list' | 'number' | 'task' | 'link' | 'code' | 'table' | 'undo' | 'redo';
/** What the formatting buttons show: which are on, how big the heading is, and what can be undone. */
export type ToolState = { on: FormatKind[]; level: number; undo: boolean; redo: boolean };

/** Text put in from outside (another device, a rejected paste): not the learner's typing, and not theirs to undo. */
export const fromOutside = Annotation.define<boolean>();
/** An edit or a caret move already worked out by the rules here. */
export const exact = Annotation.define<boolean>();
export const capital = Annotation.define<boolean>();
/** An edit made in a table's cell, which looks after its own capitals. */
export const fromCell = Annotation.define<boolean>();
/** The editor is one cell of a table: words and their styles, but no headings, lists or blocks. */
const cell = Facet.define<boolean, boolean>({ combine: (values) => values.some(Boolean) });

/** What the next letter will be, when that differs from the words around the caret. */
type Pending = { style: number; code: boolean };
const setPending = StateEffect.define<Pending | null>();
const pending = StateField.define<Pending | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(setPending)) return effect.value;
    return (tr.docChanged || tr.selection) && !tr.annotation(capital) ? null : value;
  }
});

const NO_BLOCKS: NoteBlocks = { kinds: [], fenced: [], behind: [] };
const readBlocks = (state: EditorState) => (state.facet(cell) ? NO_BLOCKS : noteBlocks(state.doc.toString().split('\n')));
export const blocks = StateField.define<NoteBlocks>({
  create: readBlocks,
  update: (value, tr) => (tr.docChanged ? readBlocks(tr.state) : value)
});

/** Past this a line is shown as it is: finding its marks on every key would be felt. */
const MAX_LINE = 5000;
export const isPlain = (state: EditorState, line: Line): boolean => Boolean(state.field(blocks).kinds[line.number - 1]) || line.length > MAX_LINE;
export const leadOf = (state: EditorState, line: Line): Lead => (state.facet(cell) || isPlain(state, line) ? { kind: 'text', quote: 0, indent: 0, from: 0, to: 0 } : lineLead(line.text));

/** The smallest change that turns a stretch of the document into `text`. */
function swap(doc: Text, from: number, to: number, text: string): { from: number; to: number; insert: string } {
  const old = doc.sliceString(from, to);
  let a = 0;
  while (a < old.length && a < text.length && old[a] === text[a]) a += 1;
  let b = 0;
  while (b < old.length - a && b < text.length - a && old[old.length - 1 - b] === text[text.length - 1 - b]) b += 1;
  return { from: from + a, to: to - b, insert: text.slice(a, text.length - b) };
}

export const replaceAll = (state: EditorState, text: string): ChangeSpec => swap(state.doc, 0, state.doc.length, text);

/** Bring the document to text that came from outside. Undo steps over it, or it would delete another device's words. */
export const bringIn = (state: EditorState, text: string): TransactionSpec => ({
  changes: replaceAll(state, text),
  annotations: [fromOutside.of(true), Transaction.addToHistory.of(false)]
});

/** A deletion that leaves no stray marks: the lines it touches, rewritten, and where the caret goes. */
function cleanDelete(state: EditorState, from: number, to: number): { from: number; to: number; text: string; at: number } {
  const a = state.doc.lineAt(from);
  const b = state.doc.lineAt(to);
  const lead = leadOf(state, a);
  const x = from - a.from;
  if (a.number === b.number) {
    const done = isPlain(state, a) ? { text: a.text.slice(0, x) + a.text.slice(to - a.from), from: x } : deleteRange(a.text, x, to - a.from, lead.to);
    return { from: a.from, to: a.to, text: done.text, at: a.from + done.from };
  }
  const left = isPlain(state, a) ? { text: a.text.slice(0, x), from: x } : deleteRange(a.text, x, a.length, lead.to);
  const y = to - b.from;
  const start = leadOf(state, b).to;
  // A whole line taken out leaves the next one as it is; joined to words, a line loses what it opened with.
  let right = b.text.slice(y);
  if (!isPlain(state, b)) {
    if (y > start) right = deleteRange(b.text, start, y, start).text.slice(start);
    else if (x > lead.to) right = b.text.slice(start);
  }
  return { from: a.from, to: b.to, text: left.text + right, at: a.from + left.from };
}

/** Every way of deleting or typing over text ends here, so marks stay in pairs. */
const keepPairs = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || tr.annotation(exact) || tr.annotation(fromOutside)) return tr;
  if (!tr.isUserEvent('delete') && !tr.isUserEvent('input')) return tr;
  if (tr.isUserEvent('input.type.compose')) return tr;
  const edits: { from: number; to: number; insert: string }[] = [];
  tr.changes.iterChanges((from, to, _a, _b, insert) => edits.push({ from, to, insert: insert.toString() }));
  if (edits.length !== 1 || edits[0].to === edits[0].from) return tr;
  const [{ from, to, insert }] = edits;
  const done = cleanDelete(tr.startState, from, to);
  const plain = tr.startState.doc.sliceString(done.from, from) + tr.startState.doc.sliceString(to, done.to);
  if (done.text === plain) return tr;
  const at = done.at - done.from;
  const text = done.text.slice(0, at) + insert + done.text.slice(at);
  return [
    {
      changes: swap(tr.startState.doc, done.from, done.to, text),
      selection: { anchor: done.at + insert.length },
      effects: tr.effects,
      scrollIntoView: true,
      userEvent: tr.isUserEvent('delete') ? 'delete' : 'input'
    }
  ];
});

const settle = (state: EditorState, at: number): number => {
  const line = state.doc.lineAt(at);
  if (isPlain(state, line)) return at;
  return line.from + restingPlace(line.text, at - line.from, leadOf(state, line).to);
};

/** A caret never rests between a word and its hidden mark. */
const restingCaret = EditorState.transactionFilter.of((tr) => {
  if (!tr.selection || tr.docChanged || tr.annotation(exact) || !tr.isUserEvent('select')) return tr;
  const range = tr.selection.main;
  if (!range.empty) return tr;
  const at = settle(tr.startState, range.head);
  return at === range.head ? tr : [tr, { selection: EditorSelection.single(at).replaceRange(EditorSelection.cursor(at, range.assoc, undefined, range.goalColumn)), sequential: true }];
});

// ── Drawing ─────────────────────────────────────────────────────

class LeadWidget extends WidgetType {
  constructor(readonly kind: Lead['kind'], readonly label: string, readonly checked = false) {
    super();
  }
  eq(other: LeadWidget): boolean {
    return other.kind === this.kind && other.label === this.label && other.checked === this.checked;
  }
  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement('span');
    el.className = `rn-lead is-${this.kind}`;
    if (this.kind !== 'task') {
      el.textContent = this.label;
      return el;
    }
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = this.checked;
    box.tabIndex = -1;
    box.setAttribute('aria-label', this.checked ? 'Done' : 'Not done');
    box.addEventListener('mousedown', (event) => event.preventDefault());
    box.addEventListener('change', () => toggleTask(view, view.posAtDOM(el)));
    el.append(box);
    return el;
  }
  ignoreEvent(): boolean {
    return this.kind === 'task';
  }
}

/** An equation as it will look. Its source shows while the caret is in it. */
export class MathWidget extends WidgetType {
  constructor(readonly tex: string, readonly block: boolean) {
    super();
  }
  eq(other: MathWidget): boolean {
    return other.tex === this.tex && other.block === this.block;
  }
  toDOM(): HTMLElement {
    const el = document.createElement(this.block ? 'div' : 'span');
    el.className = this.block ? 'rn-equation' : 'rn-math-drawn';
    katex.render(this.tex, el, { displayMode: this.block, throwOnError: false, strict: 'ignore' });
    return el;
  }
  ignoreEvent(): boolean {
    return false;
  }
}

class ImageWidget extends WidgetType {
  constructor(readonly alt: string, readonly url: string) {
    super();
  }
  eq(other: ImageWidget): boolean {
    return other.alt === this.alt && other.url === this.url;
  }
  toDOM(view: EditorView): HTMLElement {
    // Only pictures kept on this device are drawn: one from the web loads when Read is asked to.
    const media = parseMediaReference(this.url);
    const src = media && mediaDataUrl(media.id);
    if (!src) {
      const chip = document.createElement('span');
      chip.className = 'rn-image is-chip';
      chip.textContent = this.alt ? `Picture: ${this.alt}` : 'Picture';
      return chip;
    }
    const img = document.createElement('img');
    img.className = 'rn-image';
    img.alt = this.alt;
    img.addEventListener('load', () => view.requestMeasure());
    img.src = src;
    return img;
  }
}

const hide = Decoration.replace({});
const words: Partial<Record<Span['kind'], Decoration>> = {
  bold: Decoration.mark({ class: 'rn-bold' }),
  italic: Decoration.mark({ class: 'rn-italic' }),
  strike: Decoration.mark({ class: 'rn-strike' }),
  code: Decoration.mark({ class: 'rn-code' }),
  math: Decoration.mark({ class: 'rn-math' })
};

const BULLETS = ['•', '◦', '▪'];
const depthOf = (indent: string): number => Math.min(6, Math.round(indent.replace(/\t/g, '    ').length / 2.6));

function drawLine(state: EditorState, line: Line, focused: boolean, out: Range<Decoration>[], hidden: Range<Decoration>[]): void {
  const block = state.field(blocks).kinds[line.number - 1];
  if (block) {
    const edge = state.field(blocks).fenced.some((b) => b.first === line.number - 1 || (b.closed && b.last === line.number - 1)) && /^[ \t>]*(`{3,}|~{3,}|\${2,})/.exec(line.text);
    out.push(Decoration.line({ class: `rn-block${edge ? ' is-edge' : ''}` }).range(line.from));
    // The marks that open and close a block show only while the caret is on their line.
    const { from, to } = state.selection.main;
    if (edge && (to < line.from || from > line.to)) out.push(hide.range(line.from, line.from + edge[0].length));
    return;
  }
  if (line.length > MAX_LINE) return;
  const lead = leadOf(state, line);
  const gone = (from: number, to: number, decoration: Decoration) => {
    const range = decoration.range(line.from + from, line.from + to);
    out.push(range);
    hidden.push(range);
  };
  const classes = [lead.quote ? 'rn-quote' : '', lead.kind === 'heading' ? `rn-h${lead.level}` : '', ['bullet', 'number', 'task'].includes(lead.kind) ? 'rn-item' : ''].filter(Boolean);
  const depth = depthOf(line.text.slice(lead.quote, lead.quote + lead.indent));
  if (classes.length) out.push(Decoration.line({ class: classes.join(' '), attributes: { style: `--depth: ${depth}` } }).range(line.from));
  if (lead.to > 0) {
    const label = lead.kind === 'bullet' ? BULLETS[depth % 3] : lead.kind === 'number' ? lead.mark! : '';
    const seen = lead.kind === 'bullet' || lead.kind === 'number' || lead.kind === 'task' || lead.kind === 'rule';
    gone(0, lead.to, seen ? Decoration.replace({ widget: new LeadWidget(lead.kind, label, lead.checked) }) : hide);
  }
  if (lead.kind === 'rule') return;
  const spans = inlineSpans(line.text, lead.to);
  for (const span of spans) {
    if (span.kind === 'image') gone(span.from, span.to, Decoration.replace({ widget: new ImageWidget(line.text.slice(span.open, span.close), span.url ?? '') }));
    else if (span.kind === 'math' && !(focused && state.selection.main.from <= line.from + span.to && state.selection.main.to >= line.from + span.from)) {
      const tex = line.text.slice(span.from, span.to).replace(/^\$+|\$+$/g, '');
      out.push(Decoration.replace({ widget: new MathWidget(tex, false) }).range(line.from + span.from, line.from + span.to));
    } else if (span.close > span.open && span.kind !== 'escape') {
      const mark = span.kind === 'link' ? Decoration.mark({ class: 'rn-link', attributes: { title: span.url ?? '' } }) : words[span.kind]!;
      out.push(mark.range(line.from + span.open, line.from + span.close));
    }
  }
  for (const range of hiddenRanges(spans)) gone(range.from, range.to, hide);
}

const drawing = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet = Decoration.none;
    hidden: DecorationSet = Decoration.none;
    constructor(view: EditorView) {
      this.draw(view);
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged || update.selectionSet || update.focusChanged) this.draw(update.view);
    }
    draw(view: EditorView) {
      const out: Range<Decoration>[] = [];
      const hidden: Range<Decoration>[] = [];
      let done = 0;
      for (const { from, to } of view.visibleRanges) {
        for (let at = from; at <= to; ) {
          const line = view.state.doc.lineAt(at);
          if (line.number > done) drawLine(view.state, line, view.hasFocus, out, hidden);
          done = Math.max(done, line.number);
          at = line.to + 1;
        }
      }
      this.decorations = Decoration.set(out, true);
      this.hidden = Decoration.set(hidden, true);
    }
  },
  {
    decorations: (plugin) => plugin.decorations,
    provide: (plugin) => EditorView.atomicRanges.of((view) => view.plugin(plugin)?.hidden ?? Decoration.none)
  }
);

// ── Keys ────────────────────────────────────────────────────────

/** Put an edit in as worked out. */
function apply(view: EditorView, spec: TransactionSpec, userEvent = 'input'): true {
  view.dispatch({ scrollIntoView: true, userEvent, ...spec, annotations: exact.of(true) });
  return true;
}

/** Letters that can make Markdown are typed as they are, so writing it by hand still works. */
const MARKS = /[*_~`[\]()!\\$<>|#\n]/;

const typing = EditorView.inputHandler.of((view, from, to, text) => {
  const { state } = view;
  const waiting = state.field(pending);
  if (view.composing && !waiting) return false;
  const line = state.doc.lineAt(from);
  const lead = leadOf(state, line).to;
  if (!text || to > line.to || isPlain(state, line) || from - line.from < lead || state.selection.ranges.length > 1) return false;
  const a = from - line.from;
  const b = to - line.from;
  // Enter already opened this item; a learner who types the "- " again gets one bullet, not one inside another.
  if (text === ' ' && a === b && b === line.length && lead) {
    const words = line.text.slice(lead);
    const its = leadOf(state, line);
    if (/^(?:[-*+]|\d{1,9}[.)])$/.test(words) && (its.kind === 'bullet' || its.kind === 'number' || its.kind === 'task')) {
      const start = line.from + its.quote + its.indent;
      return apply(view, { changes: { from: start, to: line.to, insert: `${words} ` }, selection: { anchor: start + words.length + 1 } }, 'input.type');
    }
  }
  if (waiting?.code && text.trim() && !text.includes('`')) {
    const cleared = a === b ? { text: line.text, from: a } : deleteRange(line.text, a, b, lead);
    const at = cleared.from + 1 + text.length;
    return apply(view, { changes: swap(state.doc, line.from, line.to, `${cleared.text.slice(0, cleared.from)}\`${text}\`${cleared.text.slice(cleared.from)}`), selection: { anchor: line.from + at } }, 'input.type');
  }
  if (MARKS.test(text)) return false;
  const style = waiting?.style ?? (a === b ? styleAt(line.text, a, lead) : (styleOf(line.text, a, b, lead) ?? 0));
  const done = typeOver(line.text, a, b, text, style, lead);
  if (!done) return false;
  return apply(view, {
    changes: swap(state.doc, line.from, line.to, done.text),
    selection: { anchor: line.from + done.to },
    effects: done.held ? setPending.of({ style, code: false }) : []
  }, 'input.type');
});

const cut = (view: EditorView, from: number, to: number, userEvent: string): true => {
  const done = cleanDelete(view.state, from, to);
  return apply(view, { changes: swap(view.state.doc, done.from, done.to, done.text), selection: { anchor: done.at } }, userEvent);
};

/** Take off what a line opens with: its bullet, its heading, then its quote bar. */
const dropLead = (view: EditorView, line: Line, lead: Lead, userEvent: string): true => {
  const from = lead.to > lead.quote ? lead.quote : 0;
  return apply(view, { changes: { from: line.from + from, to: line.from + lead.to }, selection: { anchor: line.from + from } }, userEvent);
};

const cluster = (forward: boolean) => (text: string, at: number) => findClusterBreak(text, at, forward);

function erase(view: EditorView, forward: boolean): boolean {
  const { state } = view;
  const range = state.selection.main;
  if (state.readOnly || state.selection.ranges.length > 1) return false;
  const event = forward ? 'delete.forward' : 'delete.backward';
  if (!range.empty) return cut(view, range.from, range.to, 'delete.selection');
  const line = state.doc.lineAt(range.head);
  const at = range.head - line.from;
  const lead = leadOf(state, line);
  if (!forward && lead.to && at <= lead.to) return dropLead(view, line, lead, event);
  if (lead.kind === 'rule') return apply(view, { changes: { from: line.from, to: line.to } }, event);
  const next = isPlain(state, line) ? (forward ? at >= line.length : at <= 0) ? -1 : findClusterBreak(line.text, at, forward) : step(line.text, at, forward, cluster(forward), lead.to);
  if (next !== -1) return cut(view, line.from + Math.min(at, next), line.from + Math.max(at, next), event);
  if (forward) {
    if (line.number === state.doc.lines) return true;
    const below = state.doc.line(line.number + 1);
    return cut(view, line.to, below.from + (line.length > lead.to ? leadOf(state, below).to : 0), event);
  }
  if (line.number === 1) return true;
  const above = state.doc.line(line.number - 1);
  if (leadOf(state, above).kind === 'rule') return apply(view, { changes: { from: above.from, to: line.from } }, event);
  return apply(view, { changes: { from: above.to, to: line.from } }, event);
}

/** The list lines after `line` at its level, numbered on from `n`. */
function renumber(state: EditorState, line: Line, lead: Lead, n: number): ChangeSpec[] {
  const changes: ChangeSpec[] = [];
  for (let i = line.number + 1; i <= state.doc.lines; i += 1) {
    const next = state.doc.line(i);
    const its = leadOf(state, next);
    if (its.quote !== lead.quote || its.indent < lead.indent || !['bullet', 'number', 'task'].includes(its.kind)) break;
    if (its.indent > lead.indent) continue;
    if (its.number === undefined) break;
    const from = next.from + its.quote + its.indent;
    if (its.number !== n) changes.push({ from, to: from + its.mark!.length - 1, insert: String(n) });
    n += 1;
  }
  return changes;
}

function enter(view: EditorView): boolean {
  if (view.state.readOnly || view.state.selection.ranges.length > 1) return false;
  if (!view.state.selection.main.empty) cut(view, view.state.selection.main.from, view.state.selection.main.to, 'delete.selection');
  const { state } = view;
  const { head } = state.selection.main;
  const line = state.doc.lineAt(head);
  const at = head - line.from;
  const text = line.text;
  if (isPlain(state, line)) {
    // A new line of code stays in the quote or list item its block is in.
    const behind = state.field(blocks).behind[line.number - 1] ?? '';
    const indent = (behind + /^[ \t]*/.exec(text.slice(behind.length))![0]).slice(0, at);
    return apply(view, { changes: { from: head, insert: `\n${indent}` }, selection: { anchor: head + 1 + indent.length } }, 'input');
  }
  const lead = leadOf(state, line);
  const item = lead.kind === 'bullet' || lead.kind === 'number' || lead.kind === 'task';
  if (lead.kind === 'rule' || !lead.to) {
    const cutLine = lead.kind === 'rule' || at >= text.length ? null : split(text, at, 0);
    if (!cutLine) return apply(view, { changes: { from: lead.kind === 'rule' ? line.to : head, insert: '\n' }, selection: { anchor: (lead.kind === 'rule' ? line.to : head) + 1 } }, 'input.type');
    return apply(view, { changes: swap(state.doc, line.from, line.to, cutLine.join('\n')), selection: { anchor: line.from + cutLine[0].length + 1 } }, 'input.type');
  }
  if (!text.slice(lead.to).trim()) {
    // Enter on an empty item steps out of the list, one level at a time.
    if (item && lead.indent) return shift(view, false) || dropLead(view, line, lead, 'input');
    return dropLead(view, line, lead, 'input');
  }
  const quote = text.slice(0, lead.quote);
  const mark = !item ? '' : lead.number === undefined ? lead.mark! : lead.mark!.replace(/^\d+/, String(lead.number + 1));
  const opens = item ? `${quote}${text.slice(lead.quote, lead.quote + lead.indent)}${mark} ${lead.kind === 'task' ? '[ ] ' : ''}` : quote;
  const after = lead.number === undefined ? [] : renumber(state, line, lead, lead.number + 2);
  if (at <= lead.to) {
    // At the start of the words, they move down and an empty line opens above.
    const above = item ? text.slice(0, lead.to).replace(/\[[xX]\]/, '[ ]') : quote;
    const below = item ? opens.replace('[ ]', lead.checked ? '[x]' : '[ ]') : text.slice(0, lead.to);
    return apply(view, { changes: [{ from: line.from, to: line.from + lead.to, insert: `${above}\n${below}` }, ...after], selection: { anchor: line.from + above.length + 1 + below.length } }, 'input.type');
  }
  const [left, right] = split(text, at, lead.to);
  return apply(view, {
    changes: [swap(state.doc, line.from, line.to, `${left}\n${opens}${right}`), ...after],
    selection: { anchor: line.from + left.length + 1 + opens.length }
  }, 'input.type');
}

/** One line's words cut in two, each half with whole marks. */
const split = (text: string, at: number, lead: number): [string, string] => [
  deleteRange(text, at, text.length, lead).text,
  deleteRange(text, lead, at, lead).text.slice(lead)
];

/** Move list items a level in or out. False when none can, so Tab still leaves the editor. */
export function shift(view: EditorView, inward: boolean): boolean {
  const { state } = view;
  const { from, to } = state.selection.main;
  const changes: ChangeSpec[] = [];
  for (let n = state.doc.lineAt(from).number; n <= state.doc.lineAt(to).number; n += 1) {
    const line = state.doc.line(n);
    const lead = leadOf(state, line);
    if (lead.kind !== 'bullet' && lead.kind !== 'number' && lead.kind !== 'task') continue;
    const at = line.from + lead.quote;
    // An item nests under the one before it, by the width of that one's mark.
    let above: Lead | null = null;
    for (let i = n - 1; i > 0 && !above; i -= 1) {
      const its = leadOf(state, state.doc.line(i));
      if (!['bullet', 'number', 'task'].includes(its.kind) || its.quote !== lead.quote) break;
      if (inward ? its.indent <= lead.indent : its.indent < lead.indent) above = its;
    }
    if (inward && above && above.indent === lead.indent) changes.push({ from: at, insert: ' '.repeat(above.mark!.length + 1) });
    if (!inward && lead.indent) changes.push({ from: at, to: at + lead.indent - (above?.indent ?? 0) });
  }
  if (!changes.length) return false;
  const set = state.changes(changes);
  const { anchor, head } = state.selection.main;
  return apply(view, { changes: set, selection: { anchor: set.mapPos(anchor, 1), head: set.mapPos(head, 1) } }, inward ? 'input.indent' : 'delete.dedent');
}

function toggleTask(view: EditorView, at: number): boolean {
  const line = view.state.doc.lineAt(at);
  const lead = leadOf(view.state, line);
  if (lead.kind !== 'task') return false;
  const box = line.from + line.text.indexOf('[', lead.quote + lead.indent) + 1;
  view.dispatch({ changes: { from: box, to: box + 1, insert: lead.checked ? ' ' : 'x' }, userEvent: 'input', annotations: exact.of(true) });
  return true;
}

function move(view: EditorView, left: boolean, extend: boolean): boolean {
  const { state } = view;
  const range = state.selection.main;
  if (state.selection.ranges.length > 1) return false;
  const forward = (view.textDirectionAt(range.head) === Direction.LTR) !== left;
  let to: number;
  if (!range.empty && !extend) to = settle(state, forward ? range.to : range.from);
  else {
    const line = state.doc.lineAt(range.head);
    const at = range.head - line.from;
    const next = isPlain(state, line) ? (forward ? at >= line.length : at <= 0) ? -1 : findClusterBreak(line.text, at, forward) : step(line.text, at, forward, cluster(forward), leadOf(state, line).to);
    if (next !== -1) to = settle(state, line.from + next);
    else if (forward) to = line.number < state.doc.lines ? settle(state, line.to + 1) : range.head;
    else to = line.number > 1 ? settle(state, line.from - 1) : range.head;
  }
  view.dispatch({ selection: extend ? EditorSelection.range(range.anchor, to) : EditorSelection.cursor(to), scrollIntoView: true, userEvent: 'select', annotations: exact.of(true) });
  return true;
}

// ── The formatting buttons ──────────────────────────────────────

/** The part of each selected line that holds words. */
function pickedLines(state: EditorState, range: SelectionRange): { line: Line; lead: Lead; from: number; to: number }[] {
  const picked = [];
  const last = state.doc.lineAt(range.to);
  for (let n = state.doc.lineAt(range.from).number; n <= last.number; n += 1) {
    const line = state.doc.line(n);
    // A selection ending at a line's start does not reach into that line.
    if (n === last.number && range.to === line.from && !range.empty && range.from < line.from) break;
    const lead = leadOf(state, line);
    picked.push({ line, lead, from: Math.max(range.from - line.from, lead.to), to: Math.min(range.to - line.from, line.length) });
  }
  return picked;
}

const spanAt = (state: EditorState, kind: Span['kind'], range = state.selection.main): { line: Line; span: Span } | null => {
  const line = state.doc.lineAt(range.from);
  if (isPlain(state, line) || range.to > line.to) return null;
  const span = inlineSpans(line.text, leadOf(state, line).to).find((s) => s.kind === kind && s.open <= range.from - line.from && range.to - line.from <= s.close);
  return span ? { line, span } : null;
};

function toggleStyle(view: EditorView, bit: number): void {
  const { state } = view;
  const range = state.selection.main;
  if (range.empty) {
    const line = state.doc.lineAt(range.head);
    if (isPlain(state, line)) return;
    const now = state.field(pending) ?? { style: styleAt(line.text, range.head - line.from, leadOf(state, line).to), code: false };
    view.dispatch({ effects: setPending.of({ ...now, style: now.style ^ bit }) });
    return;
  }
  const picked = pickedLines(state, range).filter((p) => p.from < p.to && !isPlain(state, p.line));
  const on = !picked.every((p) => { const style = styleOf(p.line.text, p.from, p.to, p.lead.to); return style === null || style & bit; });
  const done = picked.flatMap((p) => {
    const next = setStyle(p.line.text, p.from, p.to, bit, on, p.lead.to);
    return next ? [{ line: p.line, next }] : [];
  });
  if (!done.length) return;
  const set = state.changes(done.map(({ line, next }) => swap(state.doc, line.from, line.to, next.text)));
  const first = done[0];
  const last = done[done.length - 1];
  const grown = set.newLength - state.doc.length;
  const lastGrown = last.next.text.length - last.line.length;
  apply(view, { changes: set, selection: { anchor: first.line.from + first.next.from, head: last.line.from + grown - lastGrown + last.next.to } });
}

function toggleCode(view: EditorView): void {
  const { state } = view;
  const range = state.selection.main;
  const line = state.doc.lineAt(range.from);
  const last = state.doc.lineAt(range.to);
  const { kinds, fenced } = state.field(blocks);
  if (kinds[line.number - 1] === 'code') {
    // Inside a block of code: its two fence lines go, the code stays.
    const block = fenced.find((b) => b.first < line.number && line.number <= b.last + 1);
    if (!block?.closed) return;
    const [top, end] = [state.doc.line(block.first + 1), state.doc.line(block.last + 1)];
    // A fence on an item's own line can't go without the item.
    if (!/^[ \t>]*[`~]/.test(top.text)) return;
    apply(view, { changes: [{ from: top.from, to: top.to + 1 }, { from: end.from - 1, to: end.to }] });
    return;
  }
  if (line.number !== last.number) {
    apply(view, { changes: [{ from: line.from, insert: '```\n' }, { from: last.to, insert: '\n```' }], selection: { anchor: range.from + 4, head: range.to + 4 } });
    return;
  }
  if (isPlain(state, line)) return;
  const inside = spanAt(state, 'code');
  if (inside) {
    const { span } = inside;
    if (range.empty) {
      view.dispatch({ selection: { anchor: line.from + span.to }, annotations: exact.of(true) });
      return;
    }
    const size = span.open - span.from;
    apply(view, { changes: [{ from: line.from + span.from, to: line.from + span.open }, { from: line.from + span.close, to: line.from + span.to }], selection: { anchor: line.from + span.open - size, head: line.from + span.close - size } });
    return;
  }
  if (range.empty) {
    const now = state.field(pending);
    view.dispatch({ effects: setPending.of(now?.code ? null : { style: 0, code: true }) });
    return;
  }
  const [picked] = pickedLines(state, range);
  const code = wordsOf(line.text, picked.from, picked.to, picked.lead.to);
  if (!code.trim() || code.includes('`')) return;
  const cleared = deleteRange(line.text, picked.from, picked.to, picked.lead.to);
  const text = `${cleared.text.slice(0, cleared.from)}\`${code}\`${cleared.text.slice(cleared.from)}`;
  const at = line.from + cleared.from + 1;
  apply(view, { changes: swap(state.doc, line.from, line.to, text), selection: { anchor: at, head: at + code.length } });
}

type LeadKind = 'heading' | 'bullet' | 'number' | 'task';

/** Give the selected lines a heading's size or a list's mark, or make them plain again when they all have it. */
export function setLead(view: EditorView, kind: LeadKind, level?: number): void {
  const { state } = view;
  if (state.facet(cell)) return;
  const range = state.selection.main;
  const all = pickedLines(state, range).filter((p) => !isPlain(state, p.line) && p.lead.kind !== 'rule');
  const picked = all.length > 1 ? all.filter((p) => p.line.text.trim()) : all;
  if (!picked.length) return;
  const same = picked.every((p) => p.lead.kind === kind);
  // The heading button goes round the sizes: large, medium, small, none.
  const size = level ?? (same ? ((picked[0].lead.level ?? 0) + 1) % 4 : 1);
  const on = kind === 'heading' ? size > 0 : !same;
  let n = 0;
  const set = state.changes(picked.map(({ line, lead }) => {
    n += 1;
    const mark = !on ? '' : kind === 'heading' ? `${'#'.repeat(size)} ` : kind === 'bullet' ? '- ' : kind === 'task' ? '- [ ] ' : `${n}. `;
    // A nested item keeps its place when only its mark changes.
    const from = line.from + lead.quote + (kind !== 'heading' && on ? lead.indent : 0);
    return { from, to: line.from + lead.to, insert: mark };
  }));
  apply(view, { changes: set, selection: { anchor: set.mapPos(range.anchor, 1), head: set.mapPos(range.head, 1) } });
}

const LEADS: Partial<Record<FormatKind, LeadKind>> = { heading: 'heading', list: 'bullet', number: 'number', task: 'task' };

export function formatNote(view: EditorView, kind: Exclude<FormatKind, 'link' | 'table'>): void {
  if (kind === 'bold') toggleStyle(view, BOLD);
  else if (kind === 'italic') toggleStyle(view, ITALIC);
  else if (kind === 'code') toggleCode(view);
  else if (kind === 'undo') undo(view);
  else if (kind === 'redo') redo(view);
  else setLead(view, LEADS[kind]!);
}

/** Which buttons are on where the caret is. */
export function activeFormats(state: EditorState): FormatKind[] {
  const range = state.selection.main;
  const line = state.doc.lineAt(range.from);
  if (state.field(blocks).kinds[line.number - 1] === 'code') return ['code'];
  if (isPlain(state, line)) return [];
  const lead = leadOf(state, line);
  const waiting = state.field(pending);
  const style = waiting?.style ?? (range.empty ? styleAt(line.text, range.head - line.from, lead.to) : pickedLines(state, range).reduce((all, p) => all & (p.from < p.to ? (styleOf(p.line.text, p.from, p.to, p.lead.to) ?? ~0) : ~0), BOLD | ITALIC | STRIKE));
  const on: FormatKind[] = [];
  if (style & BOLD) on.push('bold');
  if (style & ITALIC) on.push('italic');
  if (lead.kind === 'heading') on.push('heading');
  if (lead.kind === 'bullet') on.push('list');
  if (lead.kind === 'number' || lead.kind === 'task') on.push(lead.kind);
  if (spanAt(state, 'link')) on.push('link');
  if (waiting?.code || spanAt(state, 'code')) on.push('code');
  return on;
}

/** The heading size at the caret, 0 for none. */
const levelAt = (state: EditorState): number => leadOf(state, state.doc.lineAt(state.selection.main.from)).level ?? 0;

/** `words` is the editor with the caret in it: the note's own, or one of its cells. */
export const toolState = (note: EditorState, words: EditorState): ToolState => ({
  on: activeFormats(words),
  level: levelAt(words),
  undo: undoDepth(note) > 0,
  redo: redoDepth(note) > 0
});

// ── Links ───────────────────────────────────────────────────────

/** The words a link would go on, or the link the caret is in. */
export type LinkSpot = { from: number; to: number; label: string; url: string; exists: boolean };

export function linkSpot(state: EditorState): LinkSpot | null {
  const range = state.selection.main;
  const line = state.doc.lineAt(range.from);
  if (isPlain(state, line)) return null;
  const inside = spanAt(state, 'link');
  if (inside) {
    const { span } = inside;
    return { from: line.from + span.from, to: line.from + span.to, label: line.text.slice(span.open, span.close), url: span.url ?? '', exists: true };
  }
  const [{ lead, from, to }] = pickedLines(state, range);
  const at = Math.max(from, lead.to);
  if (range.empty) return { from: line.from + at, to: line.from + at, label: '', url: '', exists: false };
  const has = inlineSpans(line.text, lead.to).some((s) => s.kind === 'link' && s.to > from && s.from < to);
  return has ? null : { from: line.from + from, to: line.from + to, label: sliceRange(line.text, from, to, lead.to), url: '', exists: false };
}

/** An address as typed, made safe to stand in a Markdown link. Empty when it is not one. */
export function cleanAddress(typed: string): string {
  const text = typed.trim().replace(/[<>\n]/g, '');
  if (!text) return '';
  const full = /^(?:[a-z][a-z\d+.-]*:|[#/])/i.test(text) ? text : `https://${text}`;
  return /[\s()]/.test(full) ? `<${full}>` : full;
}

/** Point the words at an address; an empty one takes the link off and leaves the words. */
export function setLink(view: EditorView, spot: LinkSpot, typed: string): void {
  const url = cleanAddress(typed);
  const { state } = view;
  if (!url && !spot.exists) return;
  const label = spot.label || typed.trim().replace(/^https?:\/\//, '').replace(/[[\]\\]/g, '\\$&');
  const text = url ? `[${label}](${url})` : label;
  const line = state.doc.lineAt(spot.from);
  if (spot.exists || spot.from === spot.to) {
    apply(view, { changes: { from: spot.from, to: spot.to, insert: text }, selection: { anchor: spot.from + text.length } });
    return;
  }
  const cleared = deleteRange(line.text, spot.from - line.from, spot.to - line.from, leadOf(state, line).to);
  const at = line.from + cleared.from + text.length;
  apply(view, { changes: swap(state.doc, line.from, line.to, cleared.text.slice(0, cleared.from) + text + cleared.text.slice(cleared.from)), selection: { anchor: at } });
}

// ── Capitals ────────────────────────────────────────────────────

/** Sentence capitals as in every other field here; one undo takes back only the capital. */
function capitals(): Extension {
  const done = new Set<string>();
  let typed = false;
  const capitalise = (view: EditorView, text: string, caret: number) => {
    const at = capitalAt(text, caret);
    if (at === -1 || isPlain(view.state, view.state.doc.lineAt(at))) return;
    const key = `${at}:${/^[\p{L}'’-]*/u.exec(text.slice(at))![0]}`;
    if (done.has(key)) return;
    done.add(key);
    view.dispatch({ changes: { from: at, to: at + 1, insert: text[at].toUpperCase() }, annotations: [capital.of(true), exact.of(true), isolateHistory.of('full')], userEvent: 'input' });
  };
  return [
    EditorView.updateListener.of((update) => {
      const tr = update.transactions.at(-1);
      if (!tr?.docChanged || tr.annotation(capital) || tr.annotation(fromCell)) return;
      if (!update.state.doc.length) done.clear();
      typed = tr.isUserEvent('input.type') && !tr.isUserEvent('input.type.compose');
      if (!typed) return;
      const { head } = update.state.selection.main;
      const line = update.state.doc.lineAt(head);
      const lead = leadOf(update.state, line);
      // After Enter the caret is past the new line's bullet; the word that ended is above it.
      const caret = head === line.from + lead.to && line.number > 1 ? line.from : head;
      const text = update.state.doc.toString();
      if (!/\s/.test(text[caret - 1] ?? '')) return;
      queueMicrotask(() => { if (update.view.state === update.state) capitalise(update.view, text, caret); });
    }),
    EditorView.domEventHandlers({
      blur: (_event, view) => {
        const { head } = view.state.selection.main;
        if (!typed || /^\S/.test(view.state.sliceDoc(head, head + 1))) return;
        typed = false;
        capitalise(view, `${view.state.sliceDoc(0, head)} `, head + 1);
      }
    })
  ];
}

/** Copied words carry whole marks, so they paste as they looked. */
const copying = EditorView.clipboardOutputFilter.of((text, state) => {
  const range = state.selection.main;
  if (range.empty || state.selection.ranges.length > 1) return text;
  const a = state.doc.lineAt(range.from);
  const b = state.doc.lineAt(range.to);
  const part = (line: Line, from: number, to: number) => (isPlain(state, line) ? line.text.slice(from, to) : sliceRange(line.text, from, to, leadOf(state, line).to));
  if (a.number === b.number) return part(a, range.from - a.from, range.to - a.from);
  return `${part(a, range.from - a.from, a.length)}${state.sliceDoc(a.to, b.from)}${part(b, 0, range.to - b.from)}`;
});

/** What words need, in the note and in a table's cell alike. */
const wordKeys = [
  { key: 'Mod-b', run: (view: EditorView) => (toggleStyle(view, BOLD), true), preventDefault: true },
  { key: 'Mod-i', run: (view: EditorView) => (toggleStyle(view, ITALIC), true), preventDefault: true },
  { key: 'Mod-e', run: (view: EditorView) => (toggleCode(view), true), preventDefault: true },
  { key: 'Backspace', run: (view: EditorView) => erase(view, false), shift: (view: EditorView) => erase(view, false) },
  { key: 'Delete', run: (view: EditorView) => erase(view, true) },
  { key: 'ArrowLeft', run: (view: EditorView) => move(view, true, false), shift: (view: EditorView) => move(view, true, true) },
  { key: 'ArrowRight', run: (view: EditorView) => move(view, false, false), shift: (view: EditorView) => move(view, false, true) }
];
const wordRules = (): Extension => [blocks, pending, keepPairs, restingCaret, drawing, typing, copying, capitals(), EditorView.lineWrapping];
const taken = new Set(['Mod-Enter', 'Mod-i']);

export const richNote = (): Extension => [
  wordRules(),
  history(),
  placeholder('Start writing…'),
  keymap.of([
    ...wordKeys,
    { key: 'Enter', run: enter, shift: enter },
    { key: 'Mod-Enter', run: (view) => toggleTask(view, view.state.selection.main.head) },
    { key: 'Tab', run: (view) => shift(view, true), shift: (view) => shift(view, false) },
    // The same keys as Google Docs.
    ...[0, 1, 2, 3].map((level) => ({ key: `Mod-Alt-${level}`, run: (view: EditorView) => (setLead(view, 'heading', level), true), preventDefault: true })),
    ...(['number', 'bullet', 'task'] as const).map((kind, i) => ({ key: `Mod-Shift-${7 + i}`, run: (view: EditorView) => (setLead(view, kind), true), preventDefault: true })),
    ...historyKeymap,
    ...defaultKeymap.filter((binding) => !taken.has(binding.key ?? ''))
  ])
];

/** One cell of a table. Its line breaks become spaces: a table's row is one line. */
export const richCell = (): Extension => [
  cell.of(true),
  wordRules(),
  EditorState.transactionFilter.of((tr) => {
    if (!tr.docChanged || tr.newDoc.lines === 1) return tr;
    const text = tr.newDoc.toString();
    return [{ changes: replaceAll(tr.startState, text.replace(/\n/g, ' ')), selection: { anchor: tr.newSelection.main.head }, userEvent: 'input.paste', annotations: exact.of(true) }];
  }),
  keymap.of([...wordKeys, ...defaultKeymap.filter((binding) => !taken.has(binding.key ?? '') && binding.key !== 'Enter')])
];
