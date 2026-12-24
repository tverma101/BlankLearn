import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MODES } from '../src/client/modeInfo';
import { SAMPLE_ID } from '../src/client/sample';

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
    const preview = /og:image" content="https:\/\/tverma101\.github\.io\/BlankLearn\/([^"]+)"/.exec(html);
    expect(existsSync(join('site', preview![1]!))).toBe(true);
  });

  it('makes the hosted app the primary action while keeping self-hosting accessible', () => {
    const ctas = [...html.matchAll(/<a class="open" href="([^"]+)">[^]*?<span class="btn-cta">([^<]+)</g)];
    expect(ctas.map(([, href, label]) => [href, label])).toEqual(Array(2).fill(['app/', 'Open BlankLearn']));
    expect(html).toContain('No account.');
    expect(html).toMatch(/<a class="link" href="#run">Self-host</);
    expect(html).toContain('id="run"');
  });

  it("shows exactly the app's modes, each opening the sample in that mode", () => {
    const tiles = [...html.matchAll(/href="app\/#\/set\/([^/"]+)\/([^"]+)"><span>([^<]+)</g)].map(([, set, id, label]) => [set, id, label]);
    expect(tiles).toEqual(MODES.map((mode) => [SAMPLE_ID, mode.id, mode.label]));
  });

  it('checks the typed blanks without a script', () => {
    const accepts = (label: RegExp) => {
      const input = [...html.matchAll(/<input class="blank"[^>]*>/g)].map(([tag]) => tag).find((tag) => label.test(tag))!;
      expect(input).toContain(' required ');
      return new RegExp(`^(?:${/pattern="([^"]+)"/.exec(input)![1]})$`, 'v');
    };
    const headline = accepts(/missing word/);
    for (const right of ['quizzed', 'Quizzed', ' quizzed. ']) expect(right).toMatch(headline);
    for (const wrong of ['', 'qu', 'quizzes', 'quizzed!']) expect(wrong).not.toMatch(headline);
    const kinetic = accepts(/Blank 1/);
    const potential = accepts(/Blank 2/);
    for (const right of ['kinetic energy', 'KINETIC ENERGY', ' Kinetic  Energy ']) expect(right).toMatch(kinetic);
    for (const right of ['potential energy', 'POTENTIAL ENERGY', ' Potential  Energy ']) expect(right).toMatch(potential);
    expect('kinetic electricity').not.toMatch(kinetic);
    expect('potential electricity').not.toMatch(potential);
    expect(html).not.toContain('Blank 1, answered');
    expect(html.match(/<span class="blank-status" role="status">✓ Correct<\/span>/g)).toHaveLength(3);
    expect(html).toContain('.blank:valid + .blank-status { visibility: visible; }');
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
