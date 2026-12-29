import { noteHeadings } from '../core/headings';

const OPENS_WITH_TITLE = /^ {0,3}#\s+\S/;

/**
 * Several items' notes, ready to be joined into one set. When any of them has
 * headings, each one that does not open with its own "# title" gets one, so
 * its terms are not read as part of the item before it.
 */
export function partsToJoin(items: ReadonlyArray<{ title: string; markdown: string }>): string[] {
  const parts = items.map((item) => item.markdown.trim());
  if (parts.length < 2 || !parts.some((part) => noteHeadings(part.split(/\r?\n/)).headings.length)) return parts;
  return parts.map((part, i) => (OPENS_WITH_TITLE.test(part) ? part : `# ${items[i]!.title.replace(/\s+/g, ' ').trim()}\n\n${part}`));
}
