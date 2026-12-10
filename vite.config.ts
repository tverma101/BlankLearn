import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// Keep the dev proxy on the same port as the API server (`src/server/index.ts`),
// including its 4242 default when PORT is unset or empty.
const apiPort = process.env.PORT || '4242';

export default defineConfig({
  plugins: [react()],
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
