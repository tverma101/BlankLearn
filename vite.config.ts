import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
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
  const dist = () => join(process.cwd(), 'dist');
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
  return {
    name: 'blanklearn-precache',
    apply: 'build',
    generateBundle(_options, bundle) {
      const assets = Object.values(bundle)
        .map((entry) => entry.fileName)
        .filter((name) => /\.(?:js|mjs|css|wasm|woff2)$/.test(name))
        .map((name) => `/${name}`)
        .sort();
      const precache = [...shellEntries, ...assets];
      this.emitFile({
        type: 'asset',
        fileName: 'precache.json',
        source: `${JSON.stringify(precache)}\n`
      });
    },
    closeBundle() {
      const exists = (path: string) => {
        const rel = path === '/' ? 'index.html' : path.replace(/^\//, '');
        return existsSync(join(dist(), rel));
      };
      let listed: string[];
      try {
        listed = JSON.parse(readFileSync(join(dist(), 'precache.json'), 'utf8')) as string[];
      } catch {
        return; // No written precache list (custom outDir): nothing to check.
      }
      const missingShell = shellEntries.filter((path) => listed.includes(path) && !exists(path));
      if (missingShell.length > 0) {
        throw new Error(`precache manifest lists shell files missing from dist: ${missingShell.join(', ')}`);
      }
      const kept = listed.filter((path) => exists(path));
      const dropped = listed.filter((path) => !exists(path));
      if (dropped.length > 0) {
        console.warn(`precache manifest: dropping entries not in dist: ${dropped.join(', ')}`);
        writeFileSync(join(dist(), 'precache.json'), `${JSON.stringify(kept)}\n`);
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

export default defineConfig({
  plugins: [react(), precacheManifest()],
  server: {
    port: 5173,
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
    globals: true,
    include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx']
  }
});
