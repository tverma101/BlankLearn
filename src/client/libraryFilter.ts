import { clientStorage } from './clientStorage';

/** The library's type filter: everything, or one kind of item. `deck` is a presentation here, as everywhere in the library. */
export type LibraryFilter = 'all' | 'note' | 'set' | 'quiz' | 'deck';

export const LIBRARY_FILTER_KEY = 'blanklearn:library-filter';

export const LIBRARY_FILTERS: readonly LibraryFilter[] = ['all', 'note', 'set', 'quiz', 'deck'];

/** The remembered library filter, or "all". Nothing sensitive: a view preference only. */
export function readLibraryFilter(): LibraryFilter {
  try {
    const value = clientStorage.getItem(LIBRARY_FILTER_KEY);
    return (LIBRARY_FILTERS as readonly string[]).includes(value ?? '') ? (value as LibraryFilter) : 'all';
  } catch {
    return 'all';
  }
}
