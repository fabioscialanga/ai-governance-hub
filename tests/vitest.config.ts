import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['specs/**/*.test.ts'],
    environment: 'node',
    // Black-box contro un unico backend di sviluppo: un file alla volta per non
    // falsare i test di rate limiting e non saturare il server locale.
    fileParallelism: false,
    // L'ordine dei test è casuale a ogni esecuzione: i test non devono dipendere dall'ordine.
    sequence: { shuffle: true },
    testTimeout: Number(process.env.AGH_TIMEOUT_MS ?? 240_000),
    hookTimeout: Number(process.env.AGH_TIMEOUT_MS ?? 300_000),
    globalSetup: ['./src/global-setup.ts'],
    reporters: ['verbose'],
  },
});
