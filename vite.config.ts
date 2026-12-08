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
  test: {
    environment: 'node',
    globals: true,
    include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx']
  }
});
