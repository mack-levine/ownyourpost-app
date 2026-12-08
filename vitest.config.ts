import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/src/**/*.test.ts', 'apps/*/src/**/*.test.ts'],
    testTimeout: 30_000,
    // PGlite boots a full Postgres per suite; slow when the ffmpeg tests run alongside.
    hookTimeout: 60_000,
    // Each PGlite and ffmpeg suite is memory-heavy; unbounded workers ran a 16 GB laptop out of memory.
    maxWorkers: 4,
  },
});
