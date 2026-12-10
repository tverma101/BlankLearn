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

  it('labels the calls to action as self-hosting and says there is no hosted app', () => {
    expect(html).not.toContain('Get started');
    const ctas = [...html.matchAll(/<a class="btn btn-cta" href="([^"]+)">([^<]+)</g)];
    expect(ctas.map(([, href, label]) => [href, label!.trim()])).toEqual(Array(3).fill(['#run', 'Self-host BlankLearn']));
    // The note sits with the hero's buttons, right after them.
    expect(html).toMatch(/Self-host BlankLearn[^]*?View source[^]*?<\/div>\s*<p class="cta-note">There's no hosted app yet\. BlankLearn runs on your own computer with a few commands\.<\/p>/);
    expect(html.indexOf('class="cta-note"')).toBeLessThan(html.indexOf('class="paper"'));
  });

  it('links only to sections that exist', () => {
    for (const [, id] of html.matchAll(/href="#([^"]+)"/g)) expect(html).toContain(`id="${id}"`);
  });
});
