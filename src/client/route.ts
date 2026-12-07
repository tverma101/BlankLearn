/**
 * Hash routes, so every screen has an address: the browser's Back and Forward
 * work, a refresh stays put, and a set's mode can be bookmarked.
 *
 *   #/                      new quiz (first screen)
 *   #/library               saved sets
 *   #/review                due cards from every set
 *   #/set/<id>              a set's notes
 *   #/set/<id>/<mode>       a set's flashcards, learn, test or match
 *
 * Hash routing needs no server rewrite rules, and the set id is the hash of
 * its notes (recentIdFor), never the notes or answers themselves.
 */

import type { Mode } from './components/StudySet';

export type Route =
  | { view: 'home' }
  | { view: 'library' }
  | { view: 'review' }
  | { view: 'set'; setId: string; mode: Mode };

const SET_MODES: readonly Mode[] = ['notes', 'flashcards', 'learn', 'test', 'match'];

export function parseRoute(hash: string): Route {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  if (parts[0] === 'library' && parts.length === 1) return { view: 'library' };
  if (parts[0] === 'review' && parts.length === 1) return { view: 'review' };
  if (parts[0] === 'set' && parts[1] && /^[0-9a-f]{8}$/.test(parts[1]) && parts.length <= 3) {
    const mode = (parts[2] ?? 'notes') as Mode;
    if (SET_MODES.includes(mode)) return { view: 'set', setId: parts[1], mode };
  }
  return { view: 'home' };
}

export function routeHash(route: Route): string {
  switch (route.view) {
    case 'home':
      return '#/';
    case 'library':
      return '#/library';
    case 'review':
      return '#/review';
    case 'set':
      return route.mode === 'notes' ? `#/set/${route.setId}` : `#/set/${route.setId}/${route.mode}`;
  }
}

/** The current location's route; empty hashes are the first screen. */
export function currentRoute(): Route {
  return typeof location === 'undefined' ? { view: 'home' } : parseRoute(location.hash);
}
