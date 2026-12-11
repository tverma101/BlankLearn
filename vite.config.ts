import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Plugin } from 'vite';

// Keep the dev proxy on the same port as the API server (`src/server/index.ts`),
// including its 4242 default when PORT is unset or empty.
const apiPort = process.env.PORT || '4242';

// PWA precache: emit /precache.json with every built JS/CSS file (hashed
// names, including the offline worker chunk) plus the static shell pieces,
// so public/sw.js can precache the whole app on install. The generated
// list changes whenever an asset hash changes, so closeBundle also stamps
// dist/sw.js with a hash of the list: the service worker file then differs
// on every deploy and browsers pick up the update (and its fresh list).
function precacheManifest(): Plugin {
  let stamp = '';
  return {
    name: 'blanklearn-precache',
    apply: 'build',
    generateBundle(_options, bundle) {
      const assets = Object.values(bundle)
        .map((entry) => entry.fileName)
        .filter((name) => name.endsWith('.js') || name.endsWith('.css'))
        .map((name) => `/${name}`)
        .sort();
      const precache = [
        '/',
        '/index.html',
        '/manifest.webmanifest',
        '/logo.svg',
        '/icons/icon-192.png',
        '/icons/icon-512.png',
        '/icons/icon-maskable-512.png',
        '/icons/apple-touch-icon.png',
        ...assets
      ];
      this.emitFile({
        type: 'asset',
        fileName: 'precache.json',
        source: `${JSON.stringify(precache)}\n`
      });
      let hash = 0;
      const text = precache.join('\n');
      for (let i = 0; i < text.length; i += 1) {
        hash = ((hash << 5) - hash + text.charCodeAt(i)) | 0;
      }
      stamp = (hash >>> 0).toString(16);
    },
    closeBundle() {
      if (!stamp) return;
      try {
        const swPath = join(process.cwd(), 'dist', 'sw.js');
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
