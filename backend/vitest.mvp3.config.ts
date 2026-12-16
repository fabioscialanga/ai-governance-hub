import { defineConfig } from 'vitest/config';

/**
 * Test di MVP 3: `npx vitest run --config vitest.mvp3.config.ts`. Database proprio `agh_mvp3` (mai `agh` né `agh_test`),
 * un file alla volta (il database è condiviso tra i file).
 */
export default defineConfig({
  test: {
    include: ['test-mvp3/**/*.test.ts'],
    fileParallelism: false,
    maxWorkers: 1,
    testTimeout: 60_000,
    hookTimeout: 180_000,
    env: { NODE_ENV: 'test' },
  },
});
