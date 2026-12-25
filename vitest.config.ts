import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const root = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    // Next.js app code imports `@/…`; tests that load those modules need the same alias.
    alias: { '@': resolve(root, 'apps/web/src') },
  },
  test: {
    include: ['packages/*/src/**/*.test.ts', 'apps/*/src/**/*.test.ts'],
    testTimeout: 30_000,
    // PGlite boots a full Postgres per suite; slow when the ffmpeg tests run alongside.
    hookTimeout: 60_000,
    // Each PGlite and ffmpeg suite is memory-heavy; unbounded workers ran a 16 GB laptop out of memory.
    maxWorkers: 4,
  },
});
