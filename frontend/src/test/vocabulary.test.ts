import { describe, expect, it } from 'vitest';
import { SYSTEM_AS_USE } from './plainWords';

/**
 * Controllo sul sorgente (anche il testo nelle righe piegate, che le prove a schermo non aprono): «sistema» non si usa
 * per dire «impiego» né «la piattaforma». Esclusi i dati simulati e le prove, che imitano il server.
 */
const files = import.meta.glob(['../**/*.{ts,tsx}', '!../mocks/**', '!../**/*.test.{ts,tsx}', '!../test/**'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

describe('Vocabolario: «sistema» al posto di «impiego»', () => {
  it('ci sono file da controllare', () => {
    expect(Object.keys(files).length).toBeGreaterThan(50);
  });

  it('nessun testo dice «sistema» per l’impiego o per la piattaforma', () => {
    const found: string[] = [];
    for (const [path, src] of Object.entries(files)) {
      src.split('\n').forEach((line, i) => {
        for (const re of SYSTEM_AS_USE) {
          const m = line.match(re);
          if (m) found.push(`${path}:${i + 1} «${m[0]}»`);
        }
      });
    }
    expect(found).toEqual([]);
  });
});
