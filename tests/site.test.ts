import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MODES } from '../src/client/modeInfo';
import { SAMPLE_ID } from '../src/client/sample';

// build:cloudflare puts site/ at /welcome/, with the screenshots it uses beside it (vite.config.ts).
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
    const preview = /og:image" content="https:\/\/blanklearn\.blanklearn\.workers\.dev\/welcome\/([^"]+)"/.exec(html);
    expect(existsSync(join('site', preview![1]!))).toBe(true);
  });

  it('makes the hosted app the primary action while keeping self-hosting accessible', () => {
    const ctas = [...html.matchAll(/<a class="open" href="([^"]+)">[^]*?<span class="btn-cta">([^<]+)</g)];
    expect(ctas.map(([, href, label]) => [href, label])).toEqual(Array(2).fill(['/#/', 'Open BlankLearn']));
    // The logo opens the app's Home too.
    expect(html).toContain('<a class="brand" href="/#/">');
    expect(html).toContain('No account needed.');
    expect(html).toMatch(/<a class="link self-host" href="#run">Self-host</);
    expect(html).toContain('id="run"');
  });

  it("shows exactly the app's modes, each opening the sample in that mode", () => {
    const tiles = [...html.matchAll(/href="\/#\/set\/([^/"]+)\/([^"]+)"><span>([^<]+)</g)].map(([, set, id, label]) => [set, id, label]);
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
    expect(html).toContain('.blank:valid ~ .blank-status { visibility: visible; }');
  });

  it('shows faintly the word each blank wants, and that word is right', () => {
    const blanks = [...html.matchAll(/<span class="blank-wrap" data-word="([^"]+)"><input class="blank"[^>]* pattern="([^"]+)" placeholder=" "/g)];
    expect(blanks.map(([, word]) => word)).toEqual(['quizzed', 'Potential energy']);
    for (const [, word, pattern] of blanks) expect(word).toMatch(new RegExp(`^(?:${pattern})$`, 'v'));
  });

  it('offers Google sign-in in a block a build without it leaves out', () => {
    const block = / *<!-- sign-in:[^]*?<!-- \/sign-in -->\n/;
    expect(block.exec(html)![0]).toContain('<form action="/api/auth/google" method="post">');
    expect(existsSync(join('public', 'icons', 'sign-in-with-google.png'))).toBe(true);
    expect(html.replace(block, '')).not.toContain('/api/auth/');
  });

  it('keeps the film and the old address on GitHub Pages', () => {
    const film = /<video\b[^>]* poster="([^"]+)" src="https:\/\/tverma101\.github\.io\/BlankLearn\/([^"]+)"/.exec(html)!;
    expect(existsSync(join('site', film[1]!))).toBe(true);
    expect(existsSync(join('pages', film[2]!))).toBe(true);
    const moved = readFileSync(join('pages', 'index.html'), 'utf8');
    expect(moved).toContain('content="0; url=https://blanklearn.blanklearn.workers.dev/welcome/"');
    expect(readFileSync(join('.github', 'workflows', 'pages.yml'), 'utf8')).toContain('cp -R pages/. _site/');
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
    expect(pkg.scripts['build:cloudflare']).toContain('VITE_LANDING=true');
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

  it('never lets a browser keep a missing built file for long', () => {
    // Cloudflare sends this header with a 404 as well, and answers 404 for some new files just after a deploy.
    const rule = /^\/assets\/\*\n +Cache-Control: (.+)$/m.exec(readFileSync(join('cloudflare', '_headers'), 'utf8').replace(/\r\n/g, '\n'))?.[1];
    expect(rule).not.toContain('immutable');
    expect(Number(/max-age=(\d+)/.exec(rule!)?.[1])).toBeLessThanOrEqual(60);
  });
});
