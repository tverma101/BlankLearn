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

describe('Cloudflare site', () => {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { scripts: Record<string, string> };
  // Comments in the config are whole lines.
  const config = JSON.parse(readFileSync('wrangler.jsonc', 'utf8').replace(/^\s*\/\/.*$/gm, '')) as Record<string, unknown>;

  it('is static files only, with the study engine in the browser', () => {
    // A `main` script would put card building under the free plan's 10 ms CPU limit.
    expect(config).not.toHaveProperty('main');
    expect(config.assets).toEqual({ directory: './dist-cloudflare', not_found_handling: '404-page' });
    expect(pkg.scripts['build:cloudflare']).toContain('cloudflare/404.html');
    expect(pkg.scripts['build:cloudflare']).toContain('VITE_STATIC_ENGINE=true');
    expect(pkg.scripts['build:cloudflare']).toContain('--outDir dist-cloudflare');
  });

  it('serves the shell files that must stay fresh with Cache-Control: no-cache', () => {
    // http-policy.ts gives the server the same rules; the Cloudflare file
    // claims to match it, so sw.js, precache.json and the shell cannot be
    // left to a shared cache there either.
    const lines = readFileSync(join('cloudflare', '_headers'), 'utf8')
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map((line) => line.trim());
    for (const path of ['/', '/index.html', '/sw.js', '/precache.json', '/manifest.webmanifest', '/favicon.ico']) {
      const at = lines.indexOf(path);
      expect(at, path).toBeGreaterThanOrEqual(0);
      expect(lines[at + 1], path).toBe('Cache-Control: no-cache');
    }
  });
});
