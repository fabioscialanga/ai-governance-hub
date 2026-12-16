import { defineConfig } from 'vitest/config';

/**
 * Test del primo avvio (`npm run test:setup`): database PROPRIO, creato e cancellato dal test (nome che finisce con
 * «_install», mai `agh`, `agh_test` o `agh_sec`). Variabili: SETUP_TEST_DATABASE_ADMIN_URL e SETUP_TEST_DATABASE_URL
 * (vedi test-setup/setup.test.ts); senza, i test con il database sono saltati.
 */
export default defineConfig({
  test: {
    include: ['test-setup/**/*.test.ts'],
    fileParallelism: false,
    maxWorkers: 1,
    testTimeout: 120_000,
    hookTimeout: 180_000,
    env: { NODE_ENV: 'test' },
  },
});
