import { describe, expect, it } from 'vitest';
import { parseRoute, routeHash, type Route } from '../../src/client/route';

describe('hash routes', () => {
  it('round-trips every screen', () => {
    const routes: Route[] = [
      { view: 'home' },
      { view: 'library' },
      { view: 'review' },
      { view: 'set', setId: 'be613332', mode: 'notes' },
      { view: 'set', setId: 'be613332', mode: 'flashcards' },
      { view: 'set', setId: '0000abcd', mode: 'match' }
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

  it('gives notes the short set address', () => {
    expect(routeHash({ view: 'set', setId: 'be613332', mode: 'notes' })).toBe('#/set/be613332');
    expect(routeHash({ view: 'set', setId: 'be613332', mode: 'test' })).toBe('#/set/be613332/test');
  });

  it('sends anything unknown or malformed to the first screen', () => {
    for (const hash of ['', '#', '#/', '#/nope', '#/library/extra', '#/set', '#/set/BE613332', '#/set/123', '#/set/be613332/quiz', '#/set/be613332/learn/x']) {
      expect(parseRoute(hash)).toEqual({ view: 'home' });
    }
  });
});
