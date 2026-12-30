/**
 * Tables and equations in the note editor, drawn in place of their Markdown.
 * A table is plain text until a cell is opened; that one cell then holds a
 * small editor of its own, whose every edit goes into the note's document. (A
 * box or button in every cell makes typing slow in Safari.)
 */
import { isolateHistory, redo, undo } from '@codemirror/commands';
import { Annotation, EditorState, Facet, Prec, StateField, type Extension, type Range } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, keymap, type DecorationSet } from '@codemirror/view';
import { inlineSpans } from './noteSpans';
import { hiddenRanges } from './noteStyles';
import { NEW_TABLE, addColumn, addRow, alignments, cellAt, findTables, lineOfRow, removeColumn, removeRow, rowCells, setCell, written } from './noteTables';
import { MathWidget, blocks, capital, exact, fromCell, fromOutside, replaceAll, richCell } from './richNote';

/** Told which editor has the caret: a cell's, or none of them. */
export const cellWatcher = Facet.define<() => void>();
/** A caret put on a place in the note, by a click in Read, and not moved there by a key. */
export const placed = Annotation.define<boolean>();

type Drawn = { tables: { from: number; to: number }[]; decorations: DecorationSet; whole: DecorationSet; typing: number };

/** Draw every table, and every block of maths the caret is not in. `typing` is a table still being typed by hand, left as text. */
function draw(state: EditorState, typing: number): Drawn {
  const { kinds, fenced } = state.field(blocks);
  const lines = state.doc.toString().split('\n');
  const tables: Drawn['tables'] = [];
  const out: Range<Decoration>[] = [];
  const whole: Range<Decoration>[] = [];
  for (const { first, last } of findTables(lines, kinds)) {
    const from = state.doc.line(first + 1).from;
    const to = state.doc.line(last + 1).to;
    if (typing >= from && typing <= to) continue;
    tables.push({ from, to });
    const range = Decoration.replace({ widget: new TableWidget(state.doc.sliceString(from, to)), block: true }).range(from, to);
    out.push(range);
    whole.push(range);
  }
  const { main } = state.selection;
  for (const { kind, first, last, closed } of fenced) {
    // Maths in a quote, or on an item's own line, stays as text: drawn, it would cover their marks.
    if (kind !== 'math' || !closed || !/^\s*\$/.test(lines[first])) continue;
    const from = state.doc.line(first + 1).from;
    const to = state.doc.line(last + 1).to;
    const tex = lines.slice(first + 1, last).join('\n').trim();
    if (tex && (main.to < from || main.from > to)) out.push(Decoration.replace({ widget: new MathWidget(tex, true), block: true }).range(from, to));
  }
  return { tables, decorations: Decoration.set(out, true), whole: Decoration.set(whole, true), typing };
}

const drawn = StateField.define<Drawn>({
  create: (state) => draw(state, -1),
  update(value, tr) {
    if (!tr.docChanged && !tr.selection) return value;
    const head = tr.state.selection.main.head;
    // Typing "| a | b |" and the dashes under it by hand: wait until the caret leaves before drawing it.
    const inOld = value.tables.some((t) => tr.changes.mapPos(t.from, -1) <= head && head <= tr.changes.mapPos(t.to, 1));
    const byHand = tr.docChanged && tr.isUserEvent('input.type') && !tr.annotation(fromCell) && !inOld;
    let typing = byHand ? head : value.typing === -1 ? -1 : tr.changes.mapPos(value.typing);
    if (typing !== -1 && !byHand && tr.state.doc.lineAt(typing).number !== tr.state.doc.lineAt(head).number) typing = -1;
    return draw(tr.state, typing === -1 ? -1 : head);
  },
  provide: (field) => [EditorView.decorations.from(field, (value) => value.decorations), EditorView.atomicRanges.of((view) => view.state.field(field).whole)]
});

/** Words with their styles, as the editor draws them, for a cell nobody is in. */
function drawWords(el: HTMLElement, text: string): void {
  el.textContent = '';
  const spans = inlineSpans(text);
  const hidden = hiddenRanges(spans);
  const cuts = [...new Set([0, text.length, ...spans.flatMap((s) => [s.from, s.open, s.close, s.to])])].sort((a, b) => a - b);
  for (let i = 0; i + 1 < cuts.length; i += 1) {
    const [from, to] = [cuts[i], cuts[i + 1]];
    if (hidden.some((h) => h.from <= from && to <= h.to)) continue;
    const over = spans.filter((s) => s.from <= from && to <= s.to);
    const math = over.find((s) => s.kind === 'math');
    const image = over.find((s) => s.kind === 'image');
    if (math) {
      el.append(new MathWidget(text.slice(from, to).replace(/^\$+|\$+$/g, ''), false).toDOM());
      continue;
    }
    if (image) {
      if (from !== image.from) continue;
      const chip = document.createElement('span');
      chip.className = 'rn-image is-chip';
      chip.textContent = text.slice(image.open, image.close) || 'Picture';
      el.append(chip);
      continue;
    }
    const part = document.createElement('span');
    part.className = over.map((s) => `rn-${s.kind}`).join(' ');
    part.textContent = text.slice(from, to);
    el.append(part);
  }
}

type Place = 'start' | 'end' | { x: number; y: number } | { at: number };
const boxes = new WeakMap<HTMLElement, TableBox>();

class TableBox {
  readonly dom = document.createElement('div');
  private lines: string[] = [];
  private cells: HTMLTableCellElement[][] = [];
  private bar: HTMLElement | null = null;
  active: { row: number; column: number; editor: EditorView } | null = null;

  constructor(readonly view: EditorView, text: string) {
    this.dom.className = 'rn-table';
    boxes.set(this.dom, this);
    this.show(text);
    this.dom.addEventListener('mousedown', (event) => {
      const td = (event.target as Element).closest<HTMLTableCellElement>('th,td');
      const row = this.cells.findIndex((r) => r.includes(td!));
      if (!td || row === -1 || event.button !== 0) return;
      const column = this.cells[row].indexOf(td);
      if (this.active?.row === row && this.active.column === column) return;
      event.preventDefault();
      this.open(row, column, { x: event.clientX, y: event.clientY });
    });
  }

  /** Bring the cells to the table's text. The open one keeps its editor. */
  show(text: string): void {
    this.lines = text.split('\n');
    const rows = [this.lines[0], ...this.lines.slice(2)].map(rowCells);
    const width = rows[0].length;
    const align = alignments(this.lines[1]);
    if (rows.length !== this.cells.length || width !== this.cells[0]?.length) {
      const open = this.active;
      this.close(true, true);
      // An undone row or column redraws the table: the caret stays in the cell it was in.
      if (open) queueMicrotask(() => { if (!this.active && this.dom.isConnected) this.open(Math.min(open.row, this.cells.length - 1), Math.min(open.column, this.cells[0].length - 1)); });
      const table = document.createElement('table');
      this.cells = rows.map((_, r) => {
        const tr = table.insertRow();
        return Array.from({ length: width }, (_x, c) => {
          const td = document.createElement(r ? 'td' : 'th');
          td.style.textAlign = align[c] ?? '';
          tr.append(td);
          return td;
        });
      });
      this.dom.replaceChildren(table);
    }
    this.cells.forEach((row, r) => row.forEach((td, c) => {
      const words = rows[r][c] ?? '';
      if (this.active?.row === r && this.active.column === c) {
        const { editor } = this.active;
        // A space just typed at the end is not in the table's text yet, and a bar can be written two ways.
        if (written(editor.state.doc.toString()) !== written(words)) editor.dispatch({ changes: replaceAll(editor.state, words), annotations: fromOutside.of(true) });
      } else if (td.dataset.words !== words) {
        td.dataset.words = words;
        drawWords(td, words);
      }
    }));
  }

  /** Where the table is in the note now. */
  span(): { from: number; to: number } {
    const from = this.view.posAtDOM(this.dom);
    return { from, to: from + this.lines.join('\n').length };
  }

  private write(lines: readonly string[], userEvent: string, alone = false): void {
    const { from, to } = this.span();
    const text = lines.join('\n');
    const change = replaceAll(EditorState.create({ doc: this.lines.join('\n') }), text) as { from: number; to: number; insert: string };
    if (to > this.view.state.doc.length) return;
    this.view.dispatch({
      changes: { from: from + change.from, to: from + change.to, insert: change.insert },
      userEvent,
      annotations: [exact.of(true), fromCell.of(true), ...(alone ? [isolateHistory.of('full')] : [])]
    });
  }

  open(row: number, column: number, place: Place = 'end'): void {
    if (this.active?.row === row && this.active.column === column) return this.active.editor.focus();
    this.close(false);
    const td = this.cells[row]?.[column];
    if (!td) return;
    const words = td.dataset.words ?? '';
    td.textContent = '';
    delete td.dataset.words;
    const editor = new EditorView({
      parent: td,
      state: EditorState.create({
        doc: words,
        selection: { anchor: place === 'start' ? 0 : words.length },
        extensions: [
          Prec.highest(keymap.of([
            { key: 'Tab', run: () => this.step(1), shift: () => this.step(-1) },
            { key: 'Enter', run: () => this.vertical(1), shift: () => this.vertical(-1) },
            { key: 'Escape', run: () => this.leave(true) },
            { key: 'ArrowDown', run: (v) => this.atEdge(v, true) && this.vertical(1) },
            { key: 'ArrowUp', run: (v) => this.atEdge(v, false) && this.vertical(-1) },
            { key: 'ArrowRight', run: (v) => v.state.selection.main.empty && v.state.selection.main.head === v.state.doc.length && this.step(1, 'start', false) },
            { key: 'ArrowLeft', run: (v) => v.state.selection.main.empty && v.state.selection.main.head === 0 && this.step(-1, 'end', false) },
            { key: 'Mod-z', run: () => this.history(undo), shift: () => this.history(redo), preventDefault: true },
            { key: 'Mod-y', run: () => this.history(redo), preventDefault: true }
          ])),
          richCell(),
          EditorView.contentAttributes.of({ 'aria-label': `${row ? `Row ${row}` : 'Heading'}, column ${column + 1}`, spellcheck: 'false' }),
          EditorView.updateListener.of((update) => {
            const mine = update.transactions.filter((tr) => tr.docChanged && !tr.annotation(fromOutside));
            if (mine.length && this.active?.editor === update.view) {
              const at = lineOfRow(row);
              const next = setCell(this.lines[at], column, update.state.doc.toString());
              if (next !== this.lines[at]) this.write(this.lines.map((line, i) => (i === at ? next : line)), mine[0].isUserEvent('delete') ? 'delete' : 'input.type', mine.some((tr) => tr.annotation(capital)));
            }
            if (this.active?.editor === update.view) this.tell();
          }),
          EditorView.domEventHandlers({
            blur: () => void setTimeout(() => {
              // Pressing a button or filling in a link's address is still work on this cell.
              const now = document.activeElement;
              const host = this.dom.closest('.note-desk');
              if (this.active?.editor === editor && (now === this.view.contentDOM || !host?.contains(now))) this.close();
            })
          })
        ]
      })
    });
    this.active = { row, column, editor };
    td.classList.add('is-open');
    editor.focus();
    if (typeof place === 'object') {
      const at = 'at' in place ? Math.min(place.at, words.length) : editor.posAtCoords(place);
      if (at !== null) editor.dispatch({ selection: { anchor: at }, userEvent: 'select' });
    }
    this.showBar();
    this.tell();
  }

  /** Open the cell that a place in the note's text falls in, with the caret there. */
  openAt(place: number): void {
    const { row, column, at } = cellAt(this.lines, place - this.span().from);
    this.open(row, column, { at });
  }

  /** Where that cell is on screen. */
  topAt(place: number): number | null {
    const { row, column } = cellAt(this.lines, place - this.span().from);
    return this.cells[row]?.[column]?.getBoundingClientRect().top ?? null;
  }

  /** `redrawing` is set while the note itself is changing, when the cell can't write to it. */
  close(tell = true, redrawing = false): void {
    if (!this.active) return;
    const { row, column, editor } = this.active;
    // Leaving the cell finishes its last word, which may still get its capital.
    if (!redrawing) editor.contentDOM.blur();
    if (this.active?.editor !== editor) return;
    this.active = null;
    editor.destroy();
    const td = this.cells[row]?.[column];
    if (td) {
      td.classList.remove('is-open');
      td.dataset.words = rowCells(this.lines[lineOfRow(row)] ?? '')[column] ?? '';
      drawWords(td, td.dataset.words);
    }
    this.bar?.remove();
    this.bar = null;
    if (tell) this.tell();
  }

  private tell(): void {
    for (const watch of this.view.state.facet(cellWatcher)) watch();
  }

  /** Undo works on the whole note. When it takes the table away, the note has the caret again. */
  private history(go: typeof undo): true {
    go(this.view);
    if (!this.dom.isConnected) this.view.focus();
    return true;
  }

  private atEdge(editor: EditorView, down: boolean): boolean {
    const { main } = editor.state.selection;
    return main.empty && [main.head, down ? editor.state.doc.length : 0].includes(editor.moveVertically(main, down).head);
  }

  /** The next cell along, onto the next row at a row's end. Past the last one, Tab makes a new row. */
  private step(by: number, place: Place = 'end', grow = true): boolean {
    if (!this.active) return false;
    const width = this.cells[0].length;
    const next = this.active.row * width + this.active.column + by;
    if (next < 0) return this.leave(false);
    if (next >= width * this.cells.length) {
      if (!grow) return this.leave(true);
      this.write(addRow(this.lines, this.cells.length - 1), 'input');
    }
    this.open(Math.floor(next / width), next % width, place);
    return true;
  }

  private vertical(by: number): boolean {
    if (!this.active) return false;
    const row = this.active.row + by;
    if (row < 0 || row >= this.cells.length) return this.leave(by > 0);
    this.open(row, this.active.column);
    return true;
  }

  /** Back to the note's own words, on the line after the table or before it; one is made when there is none. */
  leave(after: boolean): boolean {
    const { from, to } = this.span();
    const { view } = this;
    this.close();
    const edge = after ? to === view.state.doc.length : from === 0;
    const at = after ? to + 1 : edge ? 0 : from - 1;
    view.dispatch({
      changes: edge ? { from: after ? to : 0, insert: '\n' } : [],
      selection: { anchor: at },
      scrollIntoView: true,
      userEvent: edge ? 'input' : 'select',
      annotations: exact.of(true)
    });
    view.focus();
    return true;
  }

  /** Add and remove rows and columns, under the table while one of its cells is open. */
  private showBar(): void {
    this.bar?.remove();
    const bar = document.createElement('div');
    bar.className = 'rn-table-bar';
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', 'Table');
    const add = (label: string, name: string, enabled: boolean, run: () => void) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.setAttribute('aria-label', name);
      button.title = name;
      button.disabled = !enabled;
      button.addEventListener('mousedown', (event) => event.preventDefault());
      button.addEventListener('click', run);
      bar.append(button);
    };
    const text = (words: string) => {
      const el = document.createElement('span');
      el.textContent = words;
      bar.append(el);
    };
    const { row, column } = this.active!;
    const change = (lines: string[], toRow: number, toColumn: number) => {
      this.write(lines, 'input', true);
      this.open(Math.min(toRow, this.cells.length - 1), Math.min(toColumn, this.cells[0].length - 1));
    };
    text('Row');
    add('+', 'Add a row below', true, () => change(addRow(this.lines, row), row + 1, column));
    add('−', 'Remove this row', row > 0, () => change(removeRow(this.lines, row), row, column));
    text('Column');
    add('+', 'Add a column to the right', true, () => change(addColumn(this.lines, column), row, column + 1));
    add('−', 'Remove this column', this.cells[0].length > 1, () => change(removeColumn(this.lines, column), row, column));
    add('Delete table', 'Delete table', true, () => {
      const { from, to } = this.span();
      const { view } = this;
      this.close();
      view.dispatch({ changes: { from, to }, selection: { anchor: from }, userEvent: 'delete', annotations: [exact.of(true), isolateHistory.of('full')] });
      view.focus();
    });
    this.bar = bar;
    this.dom.append(bar);
  }
}

class TableWidget extends WidgetType {
  constructor(readonly text: string) {
    super();
  }
  eq(other: TableWidget): boolean {
    return other.text === this.text;
  }
  toDOM(view: EditorView): HTMLElement {
    return new TableBox(view, this.text).dom;
  }
  updateDOM(dom: HTMLElement): boolean {
    const box = boxes.get(dom);
    box?.show(this.text);
    return Boolean(box);
  }
  destroy(dom: HTMLElement): void {
    boxes.get(dom)?.close(true, true);
  }
  get estimatedHeight(): number {
    return (this.text.split('\n').length - 1) * 36;
  }
  ignoreEvent(): boolean {
    return true;
  }
}

const boxesIn = (view: EditorView): TableBox[] => [...view.contentDOM.querySelectorAll<HTMLElement>('.rn-table')].flatMap((dom) => boxes.get(dom) ?? []);

/** The cell being written in, if one is. */
export const openCell = (view: EditorView): EditorView | null => boxesIn(view).find((box) => box.active)?.active?.editor ?? null;

const tableAt = (state: EditorState, at: number) => state.field(drawn).tables.find((t) => t.from <= at && at <= t.to);

/** The table that starts at `from`. An editor just opened has drawn only its first lines until it is made to measure. */
function boxAt(view: EditorView, from: number): TableBox | undefined {
  const find = () => boxesIn(view).find((box) => box.span().from === from);
  return find() ?? (view.coordsAtPos(from), find());
}

/** Where the cell holding a place in the note is on screen; null when the place is in no table. */
export const cellTop = (view: EditorView, at: number): number | null => {
  const table = tableAt(view.state, at);
  return (table && boxAt(view, table.from)?.topAt(at)) ?? null;
};

const enterTable = (view: EditorView, from: number, last: boolean): void => {
  const box = boxAt(view, from);
  const rows = box?.dom.querySelectorAll('tr').length ?? 1;
  box?.open(last ? rows - 1 : 0, 0, last ? 'end' : 'start');
};

/** The caret never sits on a drawn table: put on some words it goes into their cell, else into the first or last row, from whichever side it came. */
const intoCells = EditorView.updateListener.of((update) => {
  if (!update.selectionSet || !update.view.hasFocus || !update.state.selection.main.empty) return;
  if (update.transactions.some((tr) => tr.annotation(fromCell) || tr.annotation(fromOutside))) return;
  const { head } = update.state.selection.main;
  const table = tableAt(update.state, head);
  if (!table) return;
  const before = update.startState.selection.main.head;
  const onWords = (head > table.from && head < table.to) || update.transactions.some((tr) => tr.annotation(placed));
  queueMicrotask(() => {
    if (update.view.state !== update.state) return;
    if (onWords) boxAt(update.view, table.from)?.openAt(head);
    else enterTable(update.view, table.from, before > table.from);
  });
});

/**
 * Markdown reads any words right under a table as one more row of it. Words
 * put on the empty line there get a blank line before them, unless they are a
 * row being written by hand.
 */
const clearOfTable = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || !tr.isUserEvent('input') || tr.annotation(fromCell) || tr.annotation(fromOutside)) return tr;
  let at = -1;
  tr.changes.iterChanges((from, to, _a, _b, insert) => {
    const line = tr.startState.doc.lineAt(from);
    if (from === line.from && to === line.to && insert.length && !/^[|\n]/.test(insert.toString()) && tableAt(tr.startState, from - 1)) at = from;
  });
  return at === -1 ? tr : [tr, { changes: { from: at, insert: '\n' }, sequential: true }];
});

/** Backspace and Delete next to a table go into it, or take away the empty line between, and never glue words to it. */
const besideTable = (forward: boolean) => (view: EditorView): boolean => {
  const { main } = view.state.selection;
  const line = view.state.doc.lineAt(main.head);
  if (!main.empty || main.head !== (forward ? line.to : line.from)) return false;
  const { doc } = view.state;
  const beyond = forward ? line.number + 1 : line.number - 1;
  if (beyond < 1 || beyond > doc.lines) return false;
  // The blank line that keeps words from becoming a row of the table stays.
  if (!forward && line.length && !doc.line(beyond).length && beyond > 1) {
    const over = tableAt(view.state, doc.line(beyond - 1).to);
    if (over) enterTable(view, over.from, true);
    return Boolean(over);
  }
  if (forward && !line.length && doc.line(beyond).length && line.number > 1 && tableAt(view.state, line.from - 1) && !tableAt(view.state, line.to + 1)) return true;
  const table = tableAt(view.state, forward ? line.to + 1 : line.from - 1);
  if (!table) return false;
  if (!line.length && (forward || line.number === doc.lines || !doc.line(line.number + 1).length)) {
    const changes = forward ? { from: line.from, to: line.to + 1 } : { from: line.from - 1, to: line.to };
    view.dispatch({ changes, userEvent: 'delete', annotations: [exact.of(true), fromCell.of(true)] });
  }
  enterTable(view, forward && !line.length ? line.from : table.from, !forward);
  return true;
};

/** Put a new table where the caret is, ready to fill in. */
export function insertTable(view: EditorView): void {
  const { state } = view;
  const line = state.doc.lineAt(state.selection.main.head);
  const empty = !line.text.trim();
  const from = empty ? line.from : line.to;
  const gap = empty ? (line.number > 1 && state.doc.line(line.number - 1).text.trim() ? '\n' : '') : '\n\n';
  const at = from + gap.length;
  view.dispatch({ changes: { from, to: line.to, insert: `${gap}${NEW_TABLE}\n` }, selection: { anchor: at + NEW_TABLE.length + 1 }, userEvent: 'input', annotations: [exact.of(true), isolateHistory.of('full')] });
  enterTable(view, at, false);
}

export const richTables: Extension = [
  drawn,
  intoCells,
  clearOfTable,
  Prec.high(keymap.of([{ key: 'Backspace', run: besideTable(false) }, { key: 'Delete', run: besideTable(true) }])),
  EditorView.domEventHandlers({
    // A note that ends in a table still has somewhere to click to write on.
    mousedown: (event, view) => {
      const last = view.state.field(drawn).tables.at(-1);
      if (last?.to !== view.state.doc.length || event.clientY < view.documentTop + view.lineBlockAt(last.to).bottom) return false;
      view.dispatch({ changes: { from: last.to, insert: '\n' }, selection: { anchor: last.to + 1 }, userEvent: 'input', annotations: exact.of(true) });
      view.focus();
      return true;
    }
  })
];
