/**
 * Hash routes, so every screen has an address: the browser's Back and Forward
 * work, a refresh stays put, and a set's mode can be bookmarked.
 *
 *   #/                      new quiz (first screen)
 *   #/library               saved sets
 *   #/review                due cards from every set
 *   #/dashboard             streak, daily goal and every set's standing
 *   #/chat                  bring-your-own-key AI chat
 *   #/settings              preferences, backups and AI setup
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
  | { view: 'dashboard' }
  | { view: 'chat' }
  | { view: 'settings' }
  | { view: 'set'; setId: string; mode: Mode };

const TOP_VIEWS = ['library', 'review', 'dashboard', 'chat', 'settings'] as const;
const SET_MODES: readonly Mode[] = ['notes', 'flashcards', 'learn', 'test', 'match'];

export function parseRoute(hash: string): Route {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  const top = TOP_VIEWS.find((v) => v === parts[0]);
  if (top && parts.length === 1) return { view: top };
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
    case 'review':
    case 'dashboard':
    case 'chat':
    case 'settings':
      return `#/${route.view}`;
    case 'set':
      return route.mode === 'notes' ? `#/set/${route.setId}` : `#/set/${route.setId}/${route.mode}`;
  }
}

/** The current location's route; empty hashes are the first screen. */
export function currentRoute(): Route {
  return typeof location === 'undefined' ? { view: 'home' } : parseRoute(location.hash);
}
