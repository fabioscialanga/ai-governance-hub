/**
 * Giro 21: protezione contro le prove partite verso il server dell'utente (incidente del giro 20). Nessun indirizzo
 * predefinito né in `config.ts` né in `global-setup.ts`; la porta 3000 è rifiutata sempre. Test puro, senza rete.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { resolveBaseUrl } from '../src/config-base.js';

describe('[v00] Indirizzo dell’istanza di prova', () => {
  test('[controllo] senza AGH_BASE_URL errore chiaro; la porta 3000 è rifiutata con qualunque host; 3100 accettata', () => {
    expect(() => resolveBaseUrl(undefined)).toThrow(/AGH_BASE_URL mancante/);
    expect(() => resolveBaseUrl('  ')).toThrow(/AGH_BASE_URL mancante/);
    expect(() => resolveBaseUrl('non un indirizzo')).toThrow(/non valida/);
    for (const u of ['http://localhost:3000/api/v1', 'http://127.0.0.1:3000/api/v1', 'http://[::1]:3000/api/v1', 'https://0.0.0.0:3000/']) {
      expect(() => resolveBaseUrl(u), u).toThrow(/porta 3000/);
    }
    expect(resolveBaseUrl('http://127.0.0.1:3100/api/v1/')).toBe('http://127.0.0.1:3100/api/v1');
  });

  test('[controllo] global-setup e config non contengono più un indirizzo predefinito verso la porta 3000', () => {
    for (const f of ['../src/global-setup.ts', '../src/config.ts', '../src/config-base.ts']) {
      const text = readFileSync(new URL(f, import.meta.url), 'utf8');
      expect(text, f).not.toMatch(/\?\?\s*['"`]https?:\/\/[^'"`]*:3000/);
    }
    expect(readFileSync(new URL('../src/global-setup.ts', import.meta.url), 'utf8')).toMatch(/resolveBaseUrl\(process\.env\.AGH_BASE_URL\)/);
  });
});
