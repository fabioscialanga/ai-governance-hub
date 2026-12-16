// Configurazione dei test: quella di vite.config.ts più un limite al parallelismo.
// Con molti processi in parallelo, su macchine con poca memoria i worker di jsdom si fermano; con due si regge.
// (Sta in un file a parte perché i dev server già avviati non rileggono la configurazione.)
import { defineConfig, mergeConfig } from 'vitest/config';
import base from './vite.config';

export default defineConfig((env) =>
  mergeConfig(typeof base === 'function' ? base(env) : base, {
    test: {
      maxWorkers: 2,
      // Sotto carico (altre suite o il backend in esecuzione) i test con più passi superano i 5 secondi predefiniti.
      testTimeout: 20_000,
    },
  }),
);
