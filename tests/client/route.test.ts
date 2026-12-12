import { describe, expect, it } from 'vitest';
import { parseRoute, routeHash, type Route } from '../../src/client/route';

describe('hash routes', () => {
  it('round-trips every screen', () => {
    const routes: Route[] = [
      { view: 'home' },
      { view: 'library' },
      { view: 'review' },
      { view: 'set', setId: 'be613332', mode: 'overview' },
      { view: 'set', setId: 'be613332', mode: 'blanks' },
      { view: 'set', setId: 'be613332', mode: 'flashcards' },
      { view: 'set', setId: '0000abcd', mode: 'match' },
      { view: 'set', setId: '0000abcd', mode: 'arcade' },
      { view: 'set', setId: '0000abcd', mode: 'blocks' }
    ];
    for (const route of routes) expect(parseRoute(routeHash(route))).toEqual(route);
  });

  it('gives each settings section an address, with old and unknown ones landing safely', () => {
    for (const section of ['study', 'data', 'ai', 'about'] as const) {
      expect(parseRoute(routeHash({ view: 'settings', section }))).toEqual({ view: 'settings', section });
    }
    expect(routeHash({ view: 'settings', section: 'general' })).toBe('#/settings');
    expect(parseRoute('#/settings/general')).toEqual({ view: 'settings', section: 'general' });
    expect(parseRoute('#/settings/privacy')).toEqual({ view: 'settings', section: 'about' });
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

  it('sends anything unknown or malformed to the first screen', () => {
    for (const hash of ['', '#', '#/', '#/nope', '#/library/extra', '#/set', '#/set/BE613332', '#/set/123', '#/set/be613332/learn/x']) {
      expect(parseRoute(hash)).toEqual({ view: 'home' });
    }
  });
});
