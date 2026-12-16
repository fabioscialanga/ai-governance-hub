import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { freshApp, TENANT, TEST_ADMIN_DB, TEST_DB } from './helpers.js';

let app: FastifyInstance;
let appClient: pg.Client;
let adminClient: pg.Client;

beforeAll(async () => {
  app = await freshApp();
  appClient = new pg.Client({ connectionString: TEST_DB });
  adminClient = new pg.Client({ connectionString: TEST_ADMIN_DB });
  await appClient.connect();
  await adminClient.connect();
});
afterAll(async () => {
  await appClient?.end();
  await adminClient?.end();
  await app?.close();
});

describe('registro append-only a livello di database', () => {
  it("l'utente applicativo non ha UPDATE/DELETE sul registro", async () => {
    await appClient.query('begin');
    await appClient.query(`select set_config('app.tenant_id', $1, true)`, [TENANT.alfa]);
    await expect(appClient.query(`update audit_events set summary = 'manomesso'`)).rejects.toThrow(/permission denied/);
    await appClient.query('rollback');
    await appClient.query('begin');
    await appClient.query(`select set_config('app.tenant_id', $1, true)`, [TENANT.alfa]);
    await expect(appClient.query(`delete from audit_events`)).rejects.toThrow(/permission denied/);
    await appClient.query('rollback');
  });
  it('anche il proprietario dello schema è bloccato dal trigger (UPDATE, DELETE, TRUNCATE)', async () => {
    await expect(adminClient.query(`update audit_events set summary = 'manomesso' where seq = 1`)).rejects.toThrow(/append-only/);
    await expect(adminClient.query(`delete from audit_events where seq = 1`)).rejects.toThrow(/append-only/);
    await expect(adminClient.query(`truncate audit_events`)).rejects.toThrow(/append-only/);
  });
  it("l'inserimento resta possibile", async () => {
    await appClient.query('begin');
    await appClient.query(`select set_config('app.tenant_id', $1, true)`, [TENANT.alfa]);
    const r = await appClient.query(
      `insert into audit_events (tenant_id, action, entity_type, summary) values ($1, 'test.insert', 'test', 'inserimento consentito') returning seq`,
      [TENANT.alfa],
    );
    await appClient.query('rollback');
    expect(Number(r.rows[0].seq)).toBeGreaterThan(0);
  });
});

describe('identificativo stabile degli impieghi', () => {
  it('il codice non si modifica e un impiego non si cancella (nemmeno dal proprietario dello schema)', async () => {
    await expect(adminClient.query(`update ai_systems set code = '999' where code = '014'`)).rejects.toThrow(/immutabile/);
    await expect(adminClient.query(`delete from ai_systems where code = '001'`)).rejects.toThrow(/non si cancella/);
    await appClient.query('begin');
    await appClient.query(`select set_config('app.tenant_id', $1, true)`, [TENANT.alfa]);
    await expect(appClient.query(`delete from ai_systems where code = '001'`)).rejects.toThrow(/permission denied/);
    await appClient.query('rollback');
  });
});

describe('Row-Level Security (seconda linea di difesa)', () => {
  it('senza tenant impostato una query senza filtro non vede righe', async () => {
    const r = await appClient.query('select count(*)::int as n from ai_systems');
    expect(r.rows[0].n).toBe(0);
  });
  it('con il tenant impostato vede solo le proprie righe, anche senza WHERE', async () => {
    await appClient.query('begin');
    await appClient.query(`select set_config('app.tenant_id', $1, true)`, [TENANT.beta]);
    const r = await appClient.query('select distinct tenant_id from ai_systems');
    await appClient.query('rollback');
    expect(r.rows.map((x) => x.tenant_id)).toEqual([TENANT.beta]);
  });
  it('non si possono scrivere righe per un altro tenant', async () => {
    await appClient.query('begin');
    await appClient.query(`select set_config('app.tenant_id', $1, true)`, [TENANT.beta]);
    await expect(
      appClient.query(`insert into audit_events (tenant_id, action, entity_type, summary) values ($1, 'x', 'x', 'x')`, [TENANT.alfa]),
    ).rejects.toThrow(/row-level security/);
    await appClient.query('rollback');
  });
});
