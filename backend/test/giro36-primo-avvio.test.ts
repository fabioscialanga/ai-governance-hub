/**
 * Giro 36 — il primo avvio non è più un falso allarme in «Sicurezza degli accessi».
 *
 * - `npm run setup` crea il primo amministratore come proprietario dello schema: il cambio registrato dal database
 *   (`db.role_or_admin_changed`) è coperto dall'evento del comando nella stessa transazione e la voce che resta dice
 *   «creato durante l'installazione», non «da guardare».
 * - `npm run auth:create-admin` (recupero) resta «da guardare», con un testo che dice la verità.
 * - Non è un modo per nascondere: un cambio diretto di agh_app (anche con l'evento di copertura scritto a mano) o del
 *   proprietario senza il comando resta «da guardare». `db_session_user` lo scrive il database (0067).
 * - Installazioni di prima (righe senza `db_session_user`): il primo avvio già registrato si riconosce senza riscrivere
 *   il registro.
 */
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { sql } from 'drizzle-orm';
import { freshApp, TEST_ADMIN_DB, TEST_DB } from './helpers.js';
import { createDb, withTenant, type Db } from '../src/db/client.js';
import { loadSecurityItems, type SecurityItem } from '../src/audit/security-view.js';
import { runSetup } from '../src/setup/organization.js';
import { createAdmin } from '../src/auth/create-admin.js';
import { textProblems } from '../src/text/glossary.js';

let app: FastifyInstance;
let admin: pg.Pool;
let appDb: { db: Db; pool: pg.Pool };
const q = async (text: string, params: unknown[] = []) => (await admin.query(text, params)).rows;
const FROM = new Date('2020-01-01T00:00:00Z');

const view = (t: string) => withTenant(appDb.db, t, (tx) => loadSecurityItems(tx, t, FROM)).then((r) => r.items);
const asAppTx = (t: string, stmts: ReturnType<typeof sql>[]) =>
  withTenant(appDb.db, t, async (tx) => {
    for (const s of stmts) await tx.execute(s);
  });
const clean = (i: SecurityItem) => {
  for (const f of ['sentence', 'meaning', 'todo'] as const) expect(textProblems(i[f]), `${f}: ${i[f]}`).toEqual([]);
};

let setupTenant = '';
let adaId = '';
let veraId = '';

beforeAll(async () => {
  app = await freshApp();
  admin = new pg.Pool({ connectionString: TEST_ADMIN_DB, max: 3 });
  appDb = createDb(TEST_DB);
}, 240_000);
afterAll(async () => {
  await appDb?.pool.end();
  await admin?.end();
  await app?.close();
});

describe('primo avvio: voce normale, con parole semplici', () => {
  it('npm run setup (con il membro del vertice): nessun allarme, due voci «durante l’installazione»', async () => {
    const r = await runSetup(TEST_ADMIN_DB, {
      organization: 'Primo Avvio 36 S.p.A.',
      adminName: 'Ada Installa',
      adminEmail: 'ada.installa@giro36.example',
      expectedSystems: 5,
      modules: [],
      board: { name: 'Vera Vertice', email: 'vera.vertice@giro36.example' },
    });
    expect(r.status).toBe('created');
    setupTenant = r.tenantId;
    const ids = await q(`select id, name from users where tenant_id = $1`, [setupTenant]);
    adaId = ids.find((u: any) => u.name === 'Ada Installa').id;
    veraId = ids.find((u: any) => u.name === 'Vera Vertice').id;

    // il database ha registrato i cambi (con l'utente del database scritto da lui) e il comando la sua voce onesta
    const rows = await q(`select action, summary, db_session_user, after from audit_events where tenant_id = $1 order by chain_seq`, [setupTenant]);
    expect(rows.filter((x: any) => x.action === 'db.role_or_admin_changed').length).toBe(2);
    expect(rows.every((x: any) => x.db_session_user === 'agh_owner')).toBe(true);
    const boot = rows.filter((x: any) => x.action === 'auth.admin_bootstrapped');
    expect(boot.map((x: any) => x.summary)).toEqual([
      expect.stringMatching(/^Primo amministratore degli accessi creato durante l’installazione, da riga di comando: Ada Installa;/),
      expect.stringMatching(/^Persona creata durante l’installazione, da riga di comando \(senza amministrazione degli accessi\): Vera Vertice;/),
    ]);
    expect(boot.every((x: any) => x.after.firstSetup === true)).toBe(true);

    const items = await view(setupTenant);
    expect(items.filter((i) => i.technical.kind.startsWith('db.'))).toEqual([]);
    expect(items.filter((i) => i.attention)).toEqual([]);
    const ada = items.find((i) => i.technical.kind === 'auth.admin_bootstrapped' && i.personName === 'Ada Installa')!;
    expect(ada).toMatchObject({ group: 'roles', attention: false });
    expect(ada.sentence).toBe('Primo amministratore degli accessi creato durante l’installazione, dal terminale del server: Ada Installa.');
    expect(ada.meaning).toMatch(/Chi ha installato la piattaforma ha creato il primo amministratore dal terminale del server/);
    expect(ada.todo).toMatch(/^Niente, se l’installazione l’hai fatta tu/);
    const vera = items.find((i) => i.technical.kind === 'auth.admin_bootstrapped' && i.personName === 'Vera Vertice')!;
    expect(vera).toMatchObject({ attention: false });
    expect(vera.sentence).toMatch(/^Membro del vertice creato durante l’installazione/);
    clean(ada);
    clean(vera);
  });

  it('recupero da riga di comando: resta da guardare, e dice che è stato il comando di recupero', async () => {
    // Vera (vertice, non amministratrice) diventa amministratrice con il comando di recupero
    await createAdmin(TEST_ADMIN_DB, { tenant: setupTenant, email: 'vera.vertice@giro36.example' });
    const [row] = await q(`select summary, db_session_user from audit_events where tenant_id = $1 and action = 'auth.admin_bootstrapped' and entity_id = $2 order by chain_seq desc limit 1`, [setupTenant, veraId]);
    expect(row.summary).toMatch(/^Amministratore degli accessi ripristinato da riga di comando, con il comando di recupero: Vera Vertice;/);
    expect(row.db_session_user).toBe('agh_owner');
    const items = (await view(setupTenant)).filter((i) => i.personName === 'Vera Vertice');
    // il cambio di amministrazione registrato dal database non si ripete: lo racconta la voce del comando
    expect(items.filter((i) => i.technical.kind.startsWith('db.'))).toEqual([]);
    const rec = items.filter((i) => i.technical.kind === 'auth.admin_bootstrapped' && i.attention);
    expect(rec.length).toBe(1);
    expect(rec[0].sentence).toBe('Amministratore degli accessi ripristinato dal terminale del server con il comando di recupero: Vera Vertice.');
    expect(rec[0].meaning).not.toMatch(/direttamente nel database/);
    clean(rec[0]);
    // la voce del primo avvio resta tranquilla
    expect(items.filter((i) => i.technical.kind === 'auth.admin_bootstrapped' && !i.attention).length).toBe(1);
  });
});

describe('non è un modo per nascondere un cambio fatto a mano', () => {
  it('agh_app dà l’amministrazione e scrive a mano le voci del primo avvio nella stessa transazione: resta da guardare', async () => {
    const [u] = await q(`insert into users (tenant_id, name, email, role) values ($1, 'Mario Mascherato', 'mario.mascherato@giro36.example', 'procurement') returning id`, [setupTenant]);
    await q(`insert into auth_accounts (user_id, tenant_id, email_normalized, is_admin) values ($1, $2, 'mario.mascherato@giro36.example', false)`, [u.id, setupTenant]);
    await asAppTx(setupTenant, [
      sql`select set_config('app.role_change', 'on', true)`,
      sql`update auth_accounts set is_admin = true where user_id = ${u.id}::uuid`,
      // copertura scritta a mano, anche con l'organizzazione «appena creata» e un falso cambio «del proprietario»
      sql`insert into audit_events (tenant_id, actor_name, auth_method, action, entity_type, entity_id, summary, after) values
        (${setupTenant}::uuid, 'Sistema', 'cli', 'tenant.created', 'tenant', ${setupTenant}::uuid, 'Organizzazione creata al primo avvio', '{}'::jsonb),
        (${setupTenant}::uuid, 'Database (agh_owner)', 'database', 'db.role_or_admin_changed', 'user', ${u.id}::uuid, 'falso', '{"isAdmin":true,"dbUser":"agh_owner","viaRoleChange":false}'::jsonb),
        (${setupTenant}::uuid, 'Sistema', 'cli', 'auth.admin_bootstrapped', 'user', ${u.id}::uuid, 'Primo amministratore degli accessi creato durante l’installazione', '{"accessAdmin":true,"firstSetup":true}'::jsonb)`,
    ]);
    const rows = await q(`select action, db_session_user, after->>'dbUser' as db_user from audit_events where tenant_id = $1 and entity_id = $2 and action like 'db.%'`, [setupTenant, u.id]);
    // il database ha scritto chi ha davvero fatto il cambio, e anche chi ha scritto la riga falsa
    expect(rows.find((x: any) => x.db_user === 'agh_app')).toMatchObject({ db_session_user: 'agh_app' });
    expect(rows.find((x: any) => x.db_user === 'agh_owner')).toMatchObject({ db_session_user: 'agh_app' });
    const items = (await view(setupTenant)).filter((i) => i.personName === 'Mario Mascherato');
    const real = items.filter((i) => i.technical.kind === 'db.role_or_admin_changed' && /utente del database: agh_app/.test(i.technical.summary ?? ''));
    expect(real.length).toBe(1);
    expect(real[0].attention).toBe(true);
    // la voce «del comando» scritta a mano non passa per installazione: è da guardare e lo dice
    const forged = items.filter((i) => i.technical.kind === 'auth.admin_bootstrapped');
    expect(forged).toMatchObject([{ attention: true }]);
    expect(forged[0].sentence).toMatch(/scritta con le credenziali dell’applicazione/);
    clean(forged[0]);
  });

  it('agh_app non può scrivere db_session_user: lo scrive il database', async () => {
    await asAppTx(setupTenant, [
      sql`insert into audit_events (tenant_id, actor_name, action, entity_type, entity_id, summary, db_session_user) values (${setupTenant}::uuid, 'Sistema', 'auth.admin_bootstrapped', 'user', ${adaId}::uuid, 'timbro', 'agh_owner')`,
    ]);
    const [e] = await q(`select db_session_user from audit_events where tenant_id = $1 and summary = 'timbro'`, [setupTenant]);
    expect(e.db_session_user).toBe('agh_app');
  });

  it('il proprietario cambia l’amministrazione direttamente, senza il comando: resta da guardare', async () => {
    const [u] = await q(`insert into users (tenant_id, name, email, role) values ($1, 'Olga Diretta', 'olga.diretta@giro36.example', 'procurement') returning id`, [setupTenant]);
    await q(`insert into auth_accounts (user_id, tenant_id, email_normalized, is_admin) values ($1, $2, 'olga.diretta@giro36.example', true)`, [u.id, setupTenant]);
    const items = (await view(setupTenant)).filter((i) => i.personName === 'Olga Diretta');
    expect(items).toMatchObject([{ attention: true, technical: { kind: 'db.role_or_admin_changed' } }]);
    expect(items[0].sentence).toMatch(/direttamente nel database/);
  });
});

describe('installazioni di prima della correzione: il registro non si riscrive', () => {
  /** Righe come le scriveva il primo avvio prima della 0067: transazione timbrata, `db_session_user` vuoto. */
  async function legacySetup(dbUser: string): Promise<{ t: string; u: string; name: string }> {
    const name = `Lia Storica ${dbUser}`;
    const [t] = await q(`insert into tenants (name, expected_ai_systems) values ($1, 3) returning id`, [`Vecchio Avvio ${dbUser}`]);
    const [u] = await q(`insert into users (tenant_id, name, email, role) values ($1, $2, $3, 'procurement') returning id`, [t.id, name, `lia.${dbUser}@giro36.example`]);
    const c = await admin.connect();
    try {
      await c.query('begin');
      await c.query('alter table audit_events disable trigger audit_events_tx_stamp');
      const ins = (action: string, method: string, et: string, eid: string, summary: string, after: unknown) =>
        c.query(
          `insert into audit_events (tenant_id, actor_name, auth_method, action, entity_type, entity_id, summary, after, db_txid, db_tx_started_at)
           values ($1, 'Sistema', $2, $3, $4, $5, $6, $7, txid_current(), now())`,
          [t.id, method, action, et, eid, summary, JSON.stringify(after)],
        );
      await ins('tenant.created', 'cli', 'tenant', t.id, 'Organizzazione creata al primo avvio da riga di comando', {});
      await ins('db.role_or_admin_changed', 'database', 'user', u.id, `Cambio registrato dal database per ${name}: amministratore degli accessi: concesso (utente del database: ${dbUser}, fuori dal punto unico)`, { isAdmin: true, dbUser, viaRoleChange: false });
      await ins('auth.admin_bootstrapped', 'cli', 'user', u.id, `Amministratore degli accessi impostato da riga di comando: ${name}`, { accessAdmin: true, dbUser });
      await c.query('alter table audit_events enable trigger audit_events_tx_stamp');
      await c.query('commit');
    } catch (e) {
      await c.query('rollback');
      throw e;
    } finally {
      c.release();
    }
    expect((await q(`select count(*)::int as n from audit_events where tenant_id = $1 and db_session_user is null and db_txid is not null`, [t.id]))[0].n).toBe(3);
    return { t: t.id, u: u.id, name };
  }

  it('il primo avvio già registrato dal proprietario non resta in cima come allarme', async () => {
    const l = await legacySetup('agh_owner');
    const items = await view(l.t);
    expect(items.filter((i) => i.technical.kind.startsWith('db.'))).toEqual([]);
    expect(items.filter((i) => i.attention)).toEqual([]);
    expect(items.find((i) => i.technical.kind === 'auth.admin_bootstrapped')!.sentence).toMatch(/durante l’installazione/);
  });

  it('una vecchia riga con il cambio fatto da agh_app resta da guardare, anche con le voci del primo avvio accanto', async () => {
    const l = await legacySetup('agh_app');
    const items = await view(l.t);
    expect(items.filter((i) => i.technical.kind === 'db.role_or_admin_changed')).toMatchObject([{ attention: true }]);
    // e la voce del comando non si presenta come installazione
    expect(items.find((i) => i.technical.kind === 'auth.admin_bootstrapped')).toMatchObject({ attention: true });
  });
});
