import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// The Pages workflow copies docs/screenshots/*.png to screenshots/ next to site/index.html.
const html = readFileSync(join('site', 'index.html'), 'utf8');

describe('landing page', () => {
  it('only references screenshots that exist', () => {
    const shots = [...html.matchAll(/src="screenshots\/([^"]+)"/g)].map((m) => m[1]);
    expect(shots.length).toBeGreaterThan(0);
    for (const name of shots) expect(existsSync(join('docs', 'screenshots', name)), name).toBe(true);
  });

  it('gives every image alt text and loads no scripts', () => {
    for (const img of html.match(/<img\b[^>]*>/g) ?? []) expect(img).toMatch(/\balt="[^"]+"/);
    expect(html).not.toMatch(/<script\b/i);
  });

  it('links only to sections that exist', () => {
    for (const [, id] of html.matchAll(/href="#([^"]+)"/g)) expect(html).toContain(`id="${id}"`);
  });
});
