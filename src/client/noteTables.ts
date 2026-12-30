/**
 * Markdown tables as rows and cells. Editing a cell rewrites only that cell,
 * so the rest of the table keeps the spacing it was typed with.
 */
import { lineLead, type blockLines } from './noteSpans';

const DIVIDER = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;

/** The stretches of a row between its bars, spaces included. A bar after a backslash is part of the words. */
function stretches(line: string): { from: number; to: number }[] {
  const start = /^[ \t]*\|?/.exec(line)![0].length;
  const out: { from: number; to: number }[] = [];
  let from = start;
  for (let i = start; i < line.length; i += 1) {
    if (line[i] === '\\') i += 1;
    else if (line[i] === '|') {
      out.push({ from, to: i });
      from = i + 1;
    }
  }
  if (line.slice(from).trim() || !out.length) out.push({ from, to: line.length });
  return out;
}

/** A row's words, cell by cell. */
export const rowCells = (line: string): string[] => stretches(line).map(({ from, to }) => line.slice(from, to).trim().replace(/\\\|/g, '|'));

const written = (text: string): string =>
  text.replace(/\s*\n\s*/g, ' ').trim().replace(/(\\*)\|/g, (bar, slashes: string) => (slashes.length % 2 ? bar : `${slashes}\\|`));
const rowOf = (cells: readonly string[]): string => `| ${cells.map(written).join(' | ')} |`;

/** The row with one cell changed; a row too short for it is filled out first. */
export function setCell(line: string, column: number, text: string): string {
  const cells = stretches(line);
  const cell = cells[column];
  if (!cell) {
    const all = rowCells(line);
    while (all.length < column) all.push('');
    return rowOf([...all, text]);
  }
  return `${line.slice(0, cell.from)} ${written(text)} ${line.slice(cell.to)}`;
}

/** The cell that a place in a table's text falls in, and how far into the cell's words it is. */
export function cellAt(lines: readonly string[], place: number): { row: number; column: number; at: number } {
  let line = 0;
  let x = place;
  while (line + 1 < lines.length && x > lines[line].length) x -= lines[line++].length + 1;
  // The dashes are no row of their own; the heads above them are the nearest words.
  if (line === 1) return { row: 0, column: 0, at: 0 };
  const cells = stretches(lines[line]).slice(0, stretches(lines[0]).length);
  const found = cells.findIndex((cell) => x <= cell.to);
  const column = found === -1 ? cells.length - 1 : found;
  const raw = lines[line].slice(cells[column].from, cells[column].to);
  const words = raw.trim();
  const into = Math.max(0, x - cells[column].from - (raw.length - raw.trimStart().length));
  return { row: line && line - 1, column, at: words.slice(0, into).replace(/\\\|/g, '|').length };
}

/** The tables among a note's lines, by first and last line. One inside a quote or a list is left as text. */
export function findTables(lines: readonly string[], blocks: ReturnType<typeof blockLines>): { first: number; last: number }[] {
  const tables: { first: number; last: number }[] = [];
  for (let i = 0; i + 1 < lines.length; i += 1) {
    if (blocks[i] || !lines[i].includes('|') || !DIVIDER.test(lines[i + 1]) || !lines[i + 1].includes('|')) continue;
    if (/^(?: {4}|\t)/.test(lines[i]) || lineLead(lines[i]).to > 0 || stretches(lines[i]).length !== stretches(lines[i + 1]).length) continue;
    let last = i + 1;
    while (last + 1 < lines.length && !blocks[last + 1] && lines[last + 1].trim() && lineLead(lines[last + 1]).to === 0) last += 1;
    tables.push({ first: i, last });
    i = last;
  }
  return tables;
}

export const NEW_TABLE = '|  |  |\n| --- | --- |\n|  |  |\n|  |  |';

/** Rows count from the heads (0); the line under them, which holds the dashes, is not one. */
export const lineOfRow = (row: number): number => (row === 0 ? 0 : row + 1);

export function addRow(lines: readonly string[], after: number): string[] {
  const at = Math.max(lineOfRow(after), 1) + 1;
  return [...lines.slice(0, at), rowOf(rowCells(lines[0]).map(() => '')), ...lines.slice(at)];
}

export const removeRow = (lines: readonly string[], row: number): string[] => lines.filter((_, i) => i !== lineOfRow(row));

/** Every row with its cells changed the same way, the dashes included. */
const eachRow = (lines: readonly string[], change: (cells: string[], divider: boolean) => string[]): string[] => {
  const width = stretches(lines[0]).length;
  return lines.map((line, i) => {
    const cells = rowCells(line);
    while (cells.length < width) cells.push('');
    return rowOf(change(cells, i === 1));
  });
};

export const addColumn = (lines: readonly string[], after: number): string[] =>
  eachRow(lines, (cells, divider) => [...cells.slice(0, after + 1), divider ? '---' : '', ...cells.slice(after + 1)]);

export const removeColumn = (lines: readonly string[], column: number): string[] => eachRow(lines, (cells) => cells.filter((_, i) => i !== column));

/** How each column lines up, from its dashes. */
export const alignments = (divider: string): ('left' | 'center' | 'right' | '')[] =>
  rowCells(divider).map((dashes) => (dashes.endsWith(':') ? (dashes.startsWith(':') ? 'center' : 'right') : dashes.startsWith(':') ? 'left' : ''));
