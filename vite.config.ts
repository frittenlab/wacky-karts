import { defineConfig } from 'vitest/config';

export default defineConfig({
  build: {
    target: 'es2022',
    // No source maps in production (smaller image, nothing to serve).
    sourcemap: false,
    // three.js alone is ~530 kB minified; a single upfront chunk is expected.
    chunkSizeWarningLimit: 900,
  },
  server: {
    port: 5173,
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
