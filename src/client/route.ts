/**
 * Hash routes, so every screen has an address: the browser's Back and Forward
 * work, a refresh stays put, and a set's mode can be bookmarked.
 *
 *   #/                      new quiz (first screen)
 *   #/study                 study hub: the five study modes for one item
 *   #/games                 every game for one item
 *   #/notes                 Notes: folders, notes, photos and presentations
 *                           (#/library, its old address, lands here too)
 *   #/presentations         presentations alone, from every folder
 *   #/sets                  every set and quiz, a page of Study
 *   #/sets/<folder id>      the sets and quizzes of one folder
 *   #/quizzes               the same page, opened on its quizzes
 *   #/review                due cards from every set
 *   #/dashboard             streak, daily goal and every set's standing
 *   #/folder/<id>           one folder of Notes
 *   #/note/<id>             one note
 *   #/quiz/<id>             one saved quiz
 *   #/deck/<id>             one saved slide deck (presentation)
 *   #/shared/<payload>      a set, note, quiz or presentation carried in the
 *                           link itself (see share.ts); the address is left
 *                           as typed, like "Page not found"
 *   #/ask                   Ask AI, as a full page (it also makes material:
 *                           one-tap quick-make choices start a study pack)
 *                           #/create (any #/create... variant) and #/chat,
 *                           old addresses, land here too
 *   #/settings              general: theme, daily goal and focus timer
 *   #/settings/<section>    data, ai or about (#/settings/privacy, an older address,
 *                           lands on about; #/settings/study, another, and
 *                           unknown sections on general)
 *   #/unlock/<code>         from another device's QR code: opens the synced AI
 *                           keys here and lands on #/settings/ai
 *   #/set/<id>              a set's own page: its notes and cards
 *   #/set/<id>/<mode>       one mode: blanks, flashcards, learn, test, recall, or a game
 *                           (match, crossword, truefalse, assemble, sort); the list is
 *                           SET_MODE_IDS in modes.ts
 *                           (#/set/<id>/notes, the old address of blanks, lands there;
 *                           #/set/<id>/memory, once a game of its own, is Match with
 *                           its tiles face down;
 *                           an unknown mode lands on the set's page)
 *   #/<anything else>       "Page not found", with a way Home; the address is
 *                           left as typed. A hash without the "/" (an in-page
 *                           anchor) still lands on the first screen.
 *
 * Hash routing needs no server rewrite rules, and the set id is a random
 * identifier, never the notes or answers themselves.
 */

import type { Mode } from './components/StudySet';
import { ID_PATTERN } from './collection';
import { SET_MODE_IDS } from './modes';

export type Route =
  | { view: 'home' }
  | { view: 'notfound' }
  | { view: 'study' }
  | { view: 'games' }
  | { view: 'notes' }
  | { view: 'sets'; folderId?: string }
  | { view: 'quizzes' }
  | { view: 'presentations' }
  | { view: 'review' }
  | { view: 'dashboard' }
  | { view: 'ask' }
  | { view: 'folder'; folderId: string }
  | { view: 'note'; noteId: string }
  | { view: 'quiz'; quizId: string }
  | { view: 'deck'; deckId: string }
  | { view: 'shared'; payload: string }
  | { view: 'settings'; section?: SettingsSection }
  | { view: 'set'; setId: string; mode: Mode; faceDown?: true };

export type SettingsSection = 'general' | 'appearance' | 'data' | 'ai' | 'about';
export const SETTINGS_SECTIONS: readonly SettingsSection[] = ['general', 'appearance', 'data', 'ai', 'about'];
export const SETTINGS_LABELS: Readonly<Record<SettingsSection, string>> = {
  general: 'General',
  appearance: 'Appearance',
  data: 'Your data',
  ai: 'AI connections',
  about: 'About & privacy'
};

const TOP_VIEWS = [
  'study',
  'games',
  'notes',
  'sets',
  'quizzes',
  'presentations',
  'review',
  'dashboard',
  'ask',
  'settings'
] as const;
const SET_MODES: readonly Mode[] = SET_MODE_IDS;

export function parseRoute(hash: string): Route {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  const top = TOP_VIEWS.find((v) => v === parts[0]);
  if (top && parts.length === 1) return { view: top };
  // Old address: the Library is Notes now; its sets and quizzes are under Study.
  if (parts[0] === 'library' && parts.length === 1) return { view: 'notes' };
  // Old addresses: #/chat and every #/create... variant are Ask AI now.
  if (parts[0] === 'chat' && parts.length === 1) return { view: 'ask' };
  if (parts[0] === 'create') return { view: 'ask' };
  if (parts[0] === 'settings' && parts.length === 2) {
    const section = parts[1] === 'privacy' ? 'about' : SETTINGS_SECTIONS.find((s) => s === parts[1]);
    return { view: 'settings', section: section ?? 'general' };
  }
  // The code itself was already taken out of the address (unlockLink.ts).
  if (parts[0] === 'unlock') return { view: 'settings', section: 'ai' };
  // A share link names no saved id: the payload is the content, checked by share.ts.
  if (parts[0] === 'shared' && parts.length <= 2) return { view: 'shared', payload: parts[1] ?? '' };
  if (parts.length === 2 && parts[1] && ID_PATTERN.test(parts[1])) {
    if (parts[0] === 'sets') return { view: 'sets', folderId: parts[1] };
    if (parts[0] === 'folder') return { view: 'folder', folderId: parts[1] };
    if (parts[0] === 'note') return { view: 'note', noteId: parts[1] };
    if (parts[0] === 'quiz') return { view: 'quiz', quizId: parts[1] };
    if (parts[0] === 'deck') return { view: 'deck', deckId: parts[1] };
  }
  if (parts[0] === 'set' && parts[1] && ID_PATTERN.test(parts[1]) && parts.length <= 3) {
    if (!parts[2]) return { view: 'set', setId: parts[1], mode: 'overview' };
    if (parts[2] === 'memory') return { view: 'set', setId: parts[1], mode: 'match', faceDown: true };
    const mode = (parts[2] === 'notes' ? 'blanks' : parts[2]) as Mode;
    // An address with an unknown mode still names the set, so open its home.
    return { view: 'set', setId: parts[1], mode: SET_MODES.includes(mode) ? mode : 'overview' };
  }
  return hash.startsWith('#/') && parts.length ? { view: 'notfound' } : { view: 'home' };
}

export function routeHash(route: Route): string {
  switch (route.view) {
    case 'home':
      return '#/';
    case 'notfound':
      // Not an address of its own (the screen keeps whatever was typed), so
      // the only link it can stand for is the way out.
      return '#/';
    case 'study':
    case 'games':
    case 'notes':
    case 'quizzes':
    case 'presentations':
    case 'review':
    case 'dashboard':
    case 'ask':
      return `#/${route.view}`;
    case 'sets':
      return route.folderId ? `#/sets/${route.folderId}` : '#/sets';
    case 'folder':
      return `#/folder/${route.folderId}`;
    case 'note':
      return `#/note/${route.noteId}`;
    case 'quiz':
      return `#/quiz/${route.quizId}`;
    case 'deck':
      return `#/deck/${route.deckId}`;
    case 'shared':
      return `#/shared/${route.payload}`;
    case 'settings':
      return route.section && route.section !== 'general' ? `#/settings/${route.section}` : '#/settings';
    case 'set':
      return route.mode === 'overview' ? `#/set/${route.setId}` : `#/set/${route.setId}/${route.faceDown ? 'memory' : route.mode}`;
  }
}

/** The app address a link names, or null when it isn't one the app would make itself. */
export function internalRoute(href: string | undefined): string | null {
  if (!href || !href.startsWith('#/')) return null;
  const hash = routeHash(parseRoute(href));
  return hash === href || `${hash}/` === href ? hash : null;
}

/** The current location's route; empty hashes are the first screen. */
export function currentRoute(): Route {
  return typeof location === 'undefined' ? { view: 'home' } : parseRoute(location.hash);
}
