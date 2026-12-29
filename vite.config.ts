import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { createRequire } from 'node:module';
import type { Plugin } from 'vite';

// Keep the dev proxy on the same port as the API server (`src/server/index.ts`),
// including its 4242 default when PORT is unset or empty.
const apiPort = process.env.PORT || '4242';

// PWA precache: emit /precache.json with every built asset the app can ask
// for offline — JS/CSS chunks (hashed names, including the offline worker
// chunk), the sql.js wasm, the pdf.js worker (.mjs) and the KaTeX woff2
// fonts — plus the static shell pieces, so public/sw.js can precache the
// whole app on install. The generated list changes whenever an asset hash
// changes, so closeBundle also stamps dist/sw.js with a hash of the final
// list: the service worker file then differs on every deploy and browsers
// pick up the update (and its fresh list).
//
// The bundle object can list files that never reach dist (rolldown drops
// chunks that merge or empty out after generateBundle — a quiz-*.js entry
// once dangled this way). closeBundle therefore checks every entry against
// the real output: missing built assets are dropped with a warning, and a
// missing shell piece fails the build, because the shell is the offline
// contract and an absent icon or document there is an authoring error.
function precacheManifest(): Plugin {
  let outDir = 'dist';
  let base = '/';
  const shellEntries = [
    '/',
    '/index.html',
    '/manifest.webmanifest',
    '/logo.svg',
    '/icons/icon-192.png',
    '/icons/icon-512.png',
    '/icons/icon-maskable-512.png',
    '/icons/apple-touch-icon.png'
  ];
  const withBase = (path: string) => {
    if (path === '/') return base;
    return `${base.replace(/\/$/, '')}${path}`;
  };
  const withoutBase = (path: string) => {
    if (base !== '/' && path.startsWith(base)) return `/${path.slice(base.length)}`;
    return path;
  };
  return {
    name: 'blanklearn-precache',
    apply: 'build',
    configResolved(config) {
      outDir = config.build.outDir;
      base = config.base.endsWith('/') ? config.base : `${config.base}/`;
    },
    generateBundle(_options, bundle) {
      const assets = Object.values(bundle)
        .map((entry) => entry.fileName)
        .filter((name) => /\.(?:js|mjs|css|wasm|woff2)$/.test(name))
        .map((name) => withBase(`/${name}`))
        .sort();
      const precache = [...shellEntries.map(withBase), ...assets];
      this.emitFile({
        type: 'asset',
        fileName: 'precache.json',
        source: `${JSON.stringify(precache)}\n`
      });
    },
    closeBundle() {
      const dist = () => (isAbsolute(outDir) ? outDir : join(process.cwd(), outDir));
      const exists = (path: string) => {
        const relPath = withoutBase(path);
        const rel = relPath === '/' ? 'index.html' : relPath.replace(/^\//, '');
        return existsSync(join(dist(), rel));
      };
      let listed: string[];
      try {
        listed = JSON.parse(readFileSync(join(dist(), 'precache.json'), 'utf8')) as string[];
      } catch {
        return; // No written precache list (custom outDir): nothing to check.
      }
      const missingShell = shellEntries.map(withBase).filter((path) => listed.includes(path) && !exists(path));
      if (missingShell.length > 0) {
        throw new Error(`precache manifest lists shell files missing from dist: ${missingShell.join(', ')}`);
      }
      const kept = listed.filter((path) => exists(path));
      const dropped = listed.filter((path) => !exists(path));
      if (dropped.length > 0) {
        console.warn(`precache manifest: dropping entries not in dist: ${dropped.join(', ')}`);
        writeFileSync(join(dist(), 'precache.json'), `${JSON.stringify(kept)}\n`);
      }

      // public/manifest.webmanifest is static, so root-absolute install URLs
      // need the same base as the built HTML when the app is hosted in a
      // subdirectory (GitHub Pages serves it at /BlankLearn/app/).
      try {
        const manifestPath = join(dist(), 'manifest.webmanifest');
        const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
        const rebase = (value: unknown): unknown =>
          typeof value === 'string' && value.startsWith('/') ? withBase(value) : value;
        manifest.id = rebase(manifest.id);
        manifest.start_url = rebase(manifest.start_url);
        manifest.scope = rebase(manifest.scope);
        if (Array.isArray(manifest.icons)) {
          manifest.icons = manifest.icons.map((icon) => {
            if (!icon || typeof icon !== 'object') return icon;
            const record = icon as Record<string, unknown>;
            return { ...record, src: rebase(record.src) };
          });
        }
        writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
      } catch {
        // A custom outDir without the public manifest still gets a usable app.
      }

      let hash = 0;
      const text = kept.join('\n');
      for (let i = 0; i < text.length; i += 1) {
        hash = ((hash << 5) - hash + text.charCodeAt(i)) | 0;
      }
      const stamp = (hash >>> 0).toString(16);
      try {
        const swPath = join(dist(), 'sw.js');
        const current = readFileSync(swPath, 'utf8');
        if (!current.includes('blanklearn-build-stamp')) {
          writeFileSync(swPath, `${current}\n/* blanklearn-build-stamp ${stamp} */\n`);
        }
      } catch {
        // No built sw.js (custom outDir): runtime caching still applies.
      }
    }
  };
}

const require = createRequire(import.meta.url);

function workerEntityDecoderAlias(): Plugin {
  return {
    name: 'blanklearn-worker-entity-decoder',
    enforce: 'pre',
    resolveId(source) {
      // The browser conditional export decodes entities through `document`,
      // which does not exist inside the offline Web Worker. The package's
      // default export is the same deterministic decoder backed by its
      // entity table, and works in a worker.
      if (source === 'decode-named-character-reference') {
        return require.resolve('decode-named-character-reference');
      }
      return null;
    }
  };
}

/**
 * Automated browser runs must never make a sound on the machine running them:
 * headless Chromium's --mute-audio silences media and Web Audio, but not
 * speechSynthesis, which macOS speaks itself. With BLANKLEARN_SILENT=1 (the
 * Playwright web server sets it) the page stubs speak() and cancel()
 * before the app loads, leaving alone a stub a test already installed (tests
 * that record speak() calls).
 */
function silentBrowser(): Plugin {
  const script = `(() => {
  const native = (f) => typeof f === 'function' && /\\[native code\\]/.test(Function.prototype.toString.call(f));
  const s = window.speechSynthesis;
  if (s) {
    if (native(s.speak)) s.speak = function () {};
    if (native(s.cancel)) s.cancel = function () {};
  }
})();`;
  return {
    name: 'blanklearn-silent-browser',
    transformIndexHtml: () => (process.env.BLANKLEARN_SILENT === '1' ? [{ tag: 'script', children: script, injectTo: 'head-prepend' }] : [])
  };
}

/**
 * The website build (`build:cloudflare`): the app at / and the landing page
 * (site/) at /welcome/. Someone's first visit to the bare address goes to the
 * landing page; everyone else stays in the app. "First" means no trace of the
 * app in this browser: its service worker is not in charge and it has stored
 * nothing (its library is in IndexedDB, so opening it leaves a mark here). A link into the app always has a hash, so it is never sent away.
 */
function landingPage(): Plugin {
  const site = 'https://blanklearn.blanklearn.workers.dev';
  const firstVisit = `try {
  if (!location.hash && !location.search && !(navigator.serviceWorker && navigator.serviceWorker.controller) &&
    !matchMedia('(display-mode: standalone)').matches && !Object.keys(localStorage).some(function (key) { return key.indexOf('blanklearn') === 0; }))
    location.replace('/welcome/');
  else localStorage.setItem('blanklearn-visited', '1');
} catch (e) {}`;
  let outDir = 'dist';
  return {
    name: 'blanklearn-landing-page',
    apply: () => process.env.VITE_LANDING === 'true',
    configResolved(config) {
      outDir = config.build.outDir;
    },
    transformIndexHtml: () => [
      { tag: 'script', children: firstVisit, injectTo: 'head-prepend' },
      // What a shared link to the address shows.
      ...Object.entries({
        'og:type': 'website',
        'og:url': `${site}/`,
        'og:title': 'BlankLearn: paste your notes, get quizzed',
        'og:description': 'Fill-in-the-blank practice, flashcards, tests, games and spaced review from your own notes. Free and open source.',
        'og:image': `${site}/welcome/og.png`
      }).map(([property, content]) => ({ tag: 'meta', attrs: { property, content }, injectTo: 'head' as const })),
      { tag: 'meta', attrs: { name: 'twitter:card', content: 'summary_large_image' }, injectTo: 'head' }
    ],
    closeBundle() {
      const welcome = join(outDir, 'welcome');
      cpSync('site', welcome, { recursive: true });
      const page = join(welcome, 'index.html');
      const html = readFileSync(page, 'utf8');
      for (const [, name] of html.matchAll(/src="screenshots\/([^"]+)"/g)) cpSync(join('docs/screenshots', name!), join(welcome, 'screenshots', name!));
      for (const [, name] of html.matchAll(/url\('fonts\/([^']+)'\)/g)) {
        const from = name!.startsWith('geist-mono') ? 'geist-mono' : 'geist';
        cpSync(join('node_modules/@fontsource-variable', from, 'files', name!), join(welcome, 'fonts', name!));
      }
      if (process.env.VITE_GOOGLE_SIGN_IN !== 'true') writeFileSync(page, html.replace(/ *<!-- sign-in:[^]*?<!-- \/sign-in -->\n/, ''));
    }
  };
}

export default defineConfig({
  plugins: [react(), precacheManifest(), silentBrowser(), landingPage()],
  worker: {
    plugins: () => [workerEntityDecoderAlias()]
  },
  server: {
    port: 5173,
    // Build output, Wrangler state and docs never feed the dev page; watching
    // them only burns CPU on every build or deploy run beside `npm run dev`.
    watch: {
      ignored: ['**/dist*/**', '**/.wrangler/**', '**/test-results/**', '**/playwright-report/**', '**/docs/**']
    },
    proxy: {
      '/api': `http://localhost:${apiPort}`
    }
  },
  build: {
    rolldownOptions: {
      treeshake: {
        // src/core is deterministic pure logic (see AGENTS.md): no module
        // mutates shared state at load time, so an unused module can always
        // be dropped. This lets the Markdown parsing pipeline (unified,
        // micromark — ~130 kB) stay out of the entry chunk: the client never
        // parses Markdown in the main thread (extraction happens server-side
        // or in the offline worker), but the facts.ts facade re-exports it,
        // which default tree-shaking cannot drop. Genuinely used core modules
        // are unaffected — sideEffects only controls dropping unused ones.
        // The first rule wins in rolldown, and `true` is the default
        // package-metadata behaviour, so dependencies keep their own
        // sideEffects semantics even if one ever ships a src/core directory.
        moduleSideEffects: [
          { test: /node_modules/, sideEffects: true },
          { test: /src[\\/]core[\\/]/, sideEffects: false }
        ]
      },
      output: {
        // Markdown and math are used only by lazy screens (the assistant and
        // card text). Keeping them in their own async chunk stops them from
        // being hoisted into the entry chunk shared by those screens.
        codeSplitting: {
          groups: [
            {
              name: 'react',
              test: /node_modules[\\/](?:react|react-dom|scheduler)[\\/]/,              priority: 20
            },
            {
              name: 'markdown',
              test: /node_modules[\\/](?:katex|rehype-katex)[\\/]/,
              includeDependenciesRecursively: false
            }
          ]
        }
      }
    }
  },
  test: {
    environment: 'node',
    // Worker threads start faster and use less memory than forked processes,
    // and half the cores keeps the machine usable while tests run (several
    // checkouts often test at once). VITEST_MAX_WORKERS overrides it, e.g. in CI.
    pool: 'threads',
    maxWorkers: process.env.VITEST_MAX_WORKERS || '50%',
    globals: true,
    setupFiles: ['tests/setup.ts'],
    // Longer than one wait (tests/setup.ts), so a failure names what never appeared.
    testTimeout: 15_000,
    include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx']
  }
});
