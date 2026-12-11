/**
 * Browser printing for the paper layouts in `components/PrintSheets.tsx`.
 *
 * The sheets are rendered into a `.print-area` portal on `document.body`
 * (see `styles/print.css`): hidden on screen, and the only thing left when
 * the browser prints. Saving as PDF is the browser's own "Save as PDF"
 * destination in the same dialog, so no PDF library is bundled.
 *
 * Nothing here touches the server: printing shows only data the learner
 * already has on screen (their cards, notes and saved quizzes, plus — for a
 * practice test — the answer sheet built from the graded result they are
 * already looking at).
 */

/** Cut-out cards per printed sheet: two columns of four on A4/Letter. */
export const CARDS_PER_SHEET = 8;
export const CARDS_COLUMNS = 2;

/** Split a list into consecutive pages of `size`, for duplex card sheets. */
export function chunk<T>(items: readonly T[], size: number): T[][] {
  const pages: T[][] = [];
  for (let i = 0; i < items.length; i += size) pages.push(items.slice(i, i + size));
  return pages;
}

/**
 * The order card backs must print in so each back lands behind its front on
 * a duplex sheet flipped on the long edge: every row of two mirrors, so
 * position 2 prints behind position 1, position 1 behind position 2, and so
 * on down the sheet.
 */
export function backOrder<T>(sheet: readonly T[], columns = 2): T[] {
  const out: T[] = [];
  for (let row = 0; row < sheet.length; row += columns) {
    const line = sheet.slice(row, row + columns);
    for (let i = line.length - 1; i >= 0; i -= 1) out.push(line[i] as T);
  }
  return out;
}

/**
 * Print the mounted print area under `title` (the browser uses it as the
 * suggested file name for "Save as PDF"), then call `onDone` once printing
 * finishes so the caller can unmount the sheets. The previous document
 * title is restored either way.
 */
export function printViaBrowser(title: string, onDone?: () => void): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    onDone?.();
    return;
  }
  const previous = document.title;
  document.title = title;
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    document.title = previous;
    window.removeEventListener('afterprint', finish);
    onDone?.();
  };
  window.addEventListener('afterprint', finish);
  try {
    if (typeof window.print === 'function') window.print();
    else finish();
  } catch {
    finish();
  }
}
