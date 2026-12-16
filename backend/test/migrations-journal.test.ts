/**
 * Giornale delle migrazioni di Drizzle (`drizzle/meta/_journal.json`).
 *
 * Il migratore applica solo le voci con `when` maggiore dell'ultima registrata nel database: una migrazione con `when`
 * più basso di una già applicata verrebbe SALTATA in silenzio. Qui si controlla che il giornale sia in ordine di numero,
 * con `when` strettamente crescenti, e che ogni file .sql abbia la sua voce (e viceversa).
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MIGRATIONS_DIR } from '../src/db/migrate.js';

type Entry = { idx: number; when: number; tag: string };
const journal = JSON.parse(fs.readFileSync(path.join(MIGRATIONS_DIR, 'meta', '_journal.json'), 'utf8')) as { entries: Entry[] };

describe('giornale delle migrazioni', () => {
  it('le voci sono in ordine di numero e i `when` sono strettamente crescenti', () => {
    const bad: string[] = [];
    journal.entries.forEach((e, i) => {
      if (Number(e.tag.slice(0, 4)) !== e.idx) bad.push(`${e.tag}: idx ${e.idx} diverso dal numero del file`);
      if (i === 0) return;
      const prev = journal.entries[i - 1];
      if (e.idx <= prev.idx) bad.push(`${e.tag} dopo ${prev.tag}: numero non crescente`);
      if (e.when <= prev.when) bad.push(`${e.tag} (when ${e.when}) non è dopo ${prev.tag} (when ${prev.when}): verrebbe saltata`);
    });
    expect(bad).toEqual([]);
  });

  it('ogni file .sql ha la sua voce e ogni voce il suo file', () => {
    const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).map((f) => f.slice(0, -4)).sort();
    const tags = journal.entries.map((e) => e.tag);
    expect(files.filter((f) => !tags.includes(f)), 'file senza voce nel giornale').toEqual([]);
    expect(tags.filter((t) => !files.includes(t)), 'voci senza file').toEqual([]);
  });
});
