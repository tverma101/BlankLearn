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

  it('makes the hosted app the primary action while keeping self-hosting accessible', () => {
    const ctas = [...html.matchAll(/<a class="btn btn-cta" href="([^"]+)">([^<]+)</g)];
    expect(ctas.map(([, href, label]) => [href, label!.trim()])).toEqual(Array(3).fill(['app/', 'Open BlankLearn']));
    // The note sits with the hero's buttons, right after them.
    expect(html).toMatch(/Open BlankLearn[^]*?Self-host[^]*?<\/div>\s*<p class="cta-note">No account, terminal or AI key needed\./);
    expect(html.indexOf('class="cta-note"')).toBeLessThan(html.indexOf('class="paper"'));
    expect(html).toContain('id="run"');
  });

  it('deploys the app to GitHub Pages with the local static engine', () => {
    const workflow = readFileSync(join('.github', 'workflows', 'pages.yml'), 'utf8');
    expect(workflow).toContain('--base=/BlankLearn/app/');
    expect(workflow).toContain('--outDir _site/app');
    expect(workflow).toContain("VITE_STATIC_ENGINE: 'true'");
  });

  it('links only to sections that exist', () => {
    for (const [, id] of html.matchAll(/href="#([^"]+)"/g)) expect(html).toContain(`id="${id}"`);
  });
});
