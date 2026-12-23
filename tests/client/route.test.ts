import { describe, expect, it } from 'vitest';
import { parseRoute, routeHash, type Route } from '../../src/client/route';

describe('hash routes', () => {
  it('round-trips every screen', () => {
    const routes: Route[] = [
      { view: 'home' },
      { view: 'study' },
      { view: 'games' },
      { view: 'notes' },
      { view: 'sets' },
      { view: 'sets', folderId: 'folder001' },
      { view: 'quizzes' },
      { view: 'presentations' },
      { view: 'review' },
      { view: 'set', setId: 'be613332', mode: 'overview' },
      { view: 'set', setId: 'be613332', mode: 'blanks' },
      { view: 'set', setId: 'be613332', mode: 'flashcards' },
      { view: 'set', setId: '0000abcd', mode: 'match' },
      { view: 'set', setId: '0000abcd', mode: 'match', faceDown: true },
      { view: 'set', setId: '0000abcd', mode: 'crossword' }
    ];
    for (const route of routes) expect(parseRoute(routeHash(route))).toEqual(route);
  });

  it('opens the old Library address as Notes', () => {
    expect(parseRoute('#/library')).toEqual({ view: 'notes' });
  });

  it('opens the old Memory address as Match with the tiles face down', () => {
    expect(parseRoute('#/set/be613332/memory')).toEqual({ view: 'set', setId: 'be613332', mode: 'match', faceDown: true });
    expect(parseRoute('#/set/be613332/match')).toEqual({ view: 'set', setId: 'be613332', mode: 'match' });
  });

  it('gives each settings section an address, with old and unknown ones landing safely', () => {
    for (const section of ['data', 'ai', 'about'] as const) {
      expect(parseRoute(routeHash({ view: 'settings', section }))).toEqual({ view: 'settings', section });
    }
    expect(routeHash({ view: 'settings', section: 'general' })).toBe('#/settings');
    expect(parseRoute('#/settings/general')).toEqual({ view: 'settings', section: 'general' });
    expect(parseRoute('#/settings/privacy')).toEqual({ view: 'settings', section: 'about' });
    // The daily goal and focus timer are in General now.
    expect(parseRoute('#/settings/study')).toEqual({ view: 'settings', section: 'general' });
    expect(parseRoute('#/settings/nope')).toEqual({ view: 'settings', section: 'general' });
  });

  it("gives a set's home the short address, and sends the old notes address to blanks", () => {
    expect(routeHash({ view: 'set', setId: 'be613332', mode: 'overview' })).toBe('#/set/be613332');
    expect(routeHash({ view: 'set', setId: 'be613332', mode: 'blanks' })).toBe('#/set/be613332/blanks');
    expect(routeHash({ view: 'set', setId: 'be613332', mode: 'test' })).toBe('#/set/be613332/test');
    expect(parseRoute('#/set/be613332/notes')).toEqual({ view: 'set', setId: 'be613332', mode: 'blanks' });
    for (const mode of ['quiz', 'overview']) {
      expect(parseRoute(`#/set/be613332/${mode}`), mode).toEqual({ view: 'set', setId: 'be613332', mode: 'overview' });
    }
  });

  it('opens the first screen for an empty address or an in-page anchor', () => {
    for (const hash of ['', '#', '#/', '#//', '#document-panel', '#user-content-fn-1']) {
      expect(parseRoute(hash), hash).toEqual({ view: 'home' });
    }
  });

  it('gives a shared link its own route, payload intact, with old addresses unchanged', () => {
    const payload = 'v1.sx9UrR2PQW7CMBREr_L1m0Ubp-rkGlyII';
    expect(routeHash({ view: 'shared', payload })).toBe(`#/shared/${payload}`);
    expect(parseRoute(`#/shared/${payload}`)).toEqual({ view: 'shared', payload });
    expect(parseRoute('#/shared/')).toEqual({ view: 'shared', payload: '' });
    expect(parseRoute('#/shared')).toEqual({ view: 'shared', payload: '' });
    expect(parseRoute('#/shared/a/b')).toEqual({ view: 'notfound' });
  });

  it('says "not found" for any other unknown or malformed address', () => {
    for (const hash of ['#/nope', '#/library/extra', '#/notes/extra', '#/sets/a/b', '#/set', '#/set/BE613332', '#/set/123', '#/set/be613332/learn/x', '#/note/../x']) {
      expect(parseRoute(hash), hash).toEqual({ view: 'notfound' });
    }
  });
});
