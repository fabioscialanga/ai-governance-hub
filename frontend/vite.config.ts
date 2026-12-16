/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Content Security Policy per i build (non per il dev server, che usa script inline di Vite).
 * Va servita anche come header HTTP dal server che ospita il frontend in produzione, insieme a
 * `frame-ancestors 'none'` (non ammesso nel meta), HSTS, Referrer-Policy e Permissions-Policy (SEC-11).
 */
export const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "font-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join('; ');

function cspMeta(): Plugin {
  return {
    name: 'agh-csp-meta',
    apply: 'build',
    transformIndexHtml(html) {
      return html.replace(
        '<meta charset="utf-8" />',
        `<meta charset="utf-8" />\n    <meta name="referrer" content="strict-origin-when-cross-origin" />`,
      );
    },
  };
}

/**
 * Backend verso cui il dev server (e `vite preview`) inoltra /api. Predefinito: il backend di sviluppo sulla 3000.
 * `AGH_API_TARGET=http://127.0.0.1:3100` serve per provare l'istanza dei test di sicurezza senza toccare la 3000.
 * Nota: con `changeOrigin` il backend vede come Host il proprio indirizzo, quindi l'origine della pagina
 * (es. http://localhost:5190) deve stare in CORS_ORIGINS o AUTH_TRUSTED_ORIGINS, altrimenti le POST con il
 * cookie e quelle di /auth/* rispondono 403 CSRF_INVALID (contratto auth-0.1.1, punto 6).
 */
const API_TARGET = process.env.AGH_API_TARGET || 'http://127.0.0.1:3000';

export default defineConfig(({ mode }) => ({
  plugins: [react(), cspMeta()],
  // Il service worker di MSW sta in public-mock/: entra solo nei build e nel dev server in modalità mock.
  publicDir: mode === 'mock' ? 'public-mock' : 'public',
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: API_TARGET,
        changeOrigin: true,
      },
    },
  },
  preview: {
    port: 4173,
    proxy: {
      '/api': {
        target: API_TARGET,
        changeOrigin: true,
      },
    },
  },
  test: {
    environment: 'jsdom',
    globals: false,
    setupFiles: ['./src/test/setup.ts'],
    css: false,
    restoreMocks: true,
  },
}));
