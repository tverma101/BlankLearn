import { defineConfig } from 'vite';

// Bundles src/server/worker.ts and every dependency into one ES module for
// Freebuff Sites / Cloudflare Workers (dist-worker/worker.js). The client
// build (dist/) is served beside it as static assets.
export default defineConfig({
  publicDir: false,
  build: {
    ssr: 'src/server/worker.ts',
    outDir: 'dist-worker',
    emptyOutDir: true,
    target: 'es2022',
    minify: true,
    rollupOptions: { output: { entryFileNames: 'worker.js', format: 'es', inlineDynamicImports: true } }
  },
  ssr: {
    target: 'webworker',
    noExternal: true,
    // Prefer packages' Workers builds; their "browser" builds may touch the DOM
    // (decode-named-character-reference does at load time).
    resolve: { conditions: ['workerd', 'worker', 'module', 'import', 'default'], externalConditions: ['workerd', 'worker'] }
  }
});
