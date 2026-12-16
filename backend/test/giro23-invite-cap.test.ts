/**
 * Giro 23 (richiesta 7): il tetto agli inviti per amministratore si regola dall'ambiente (INVITE_LIMIT_PER_ADMIN_HOUR)
 * e il controllo usa il valore configurato (non il predefinito 10). Senza database: il conteggio del registro è finto.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const fakeDb = (mine: number, all = mine) => ({ execute: async () => ({ rows: [{ mine, all }] }) }) as any;

async function load(v: string | undefined) {
  vi.resetModules();
  if (v === undefined) delete process.env.INVITE_LIMIT_PER_ADMIN_HOUR;
  else process.env.INVITE_LIMIT_PER_ADMIN_HOUR = v;
  return import('../src/domain/role-governance.js');
}

describe('giro 23: tetto agli inviti per amministratore configurabile', () => {
  const prev = process.env.INVITE_LIMIT_PER_ADMIN_HOUR;
  afterEach(() => {
    if (prev === undefined) delete process.env.INVITE_LIMIT_PER_ADMIN_HOUR;
    else process.env.INVITE_LIMIT_PER_ADMIN_HOUR = prev;
    vi.resetModules();
  });

  it('predefinito 10', async () => {
    const m = await load(undefined);
    expect(m.INVITE_LIMIT_PER_ADMIN_HOUR).toBe(10);
  });

  it('INVITE_LIMIT_PER_ADMIN_HOUR=3: il terzo invito dell’ora passa il controllo solo se prima ce n’erano 2; con 3 → 429 con il tetto 3', async () => {
    const m = await load('3');
    expect(m.INVITE_LIMIT_PER_ADMIN_HOUR).toBe(3);
    await expect(m.assertInviteRate(fakeDb(2), 't', 'a')).resolves.toBeUndefined();
    await expect(m.assertInviteRate(fakeDb(3), 't', 'a')).rejects.toMatchObject({ status: 429, code: 'INVITE_RATE_LIMITED', details: { scope: 'admin', limit: 3, windowHours: 1 } });
  });

  it('INVITE_LIMIT_PER_ADMIN_HOUR=0 blocca ogni invito; valori non validi tornano al predefinito', async () => {
    const zero = await load('0');
    await expect(zero.assertInviteRate(fakeDb(0), 't', 'a')).rejects.toMatchObject({ code: 'INVITE_RATE_LIMITED', details: { limit: 0 } });
    expect((await load('-4')).INVITE_LIMIT_PER_ADMIN_HOUR).toBe(10);
    expect((await load('molti')).INVITE_LIMIT_PER_ADMIN_HOUR).toBe(10);
  });
});
