/**
 * Primo avvio (src/setup): organizzazione nuova e vuota + primo amministratore, su un database PROPRIO che il test crea
 * e cancella (mai `agh`, `agh_test`, `agh_sec`). Eseguire con:
 *
 *   SETUP_TEST_DATABASE_ADMIN_URL=postgres://agh_owner:agh_owner_dev@127.0.0.1:5433/agh_install \
 *   SETUP_TEST_DATABASE_URL=postgres://agh_app:agh_app_dev@127.0.0.1:5433/agh_install \
 *   npm run test:setup
 *
 * Senza le due variabili i test sono saltati. Il nome del database deve finire con «_install» (protezione contro
 * l'azzeramento di un database di lavoro).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import pg from 'pg';

const ADMIN_URL = process.env.SETUP_TEST_DATABASE_ADMIN_URL ?? '';
const APP_URL = process.env.SETUP_TEST_DATABASE_URL ?? '';
const enabled = !!ADMIN_URL && !!APP_URL;

const dbNameOf = (url: string) => new URL(url).pathname.replace(/^\//, '');
const withDb = (url: string, db: string) => {
  const u = new URL(url);
  u.pathname = `/${db}`;
  return u.toString();
};
const SAFE = /^[a-z0-9_]+_install$/;
const FORBIDDEN = new Set(['agh', 'agh_test', 'agh_sec', 'postgres']);

async function recreate(db: string) {
  if (!SAFE.test(db) || FORBIDDEN.has(db)) throw new Error(`Database di prova non ammesso: ${db}`);
  const m = new pg.Client({ connectionString: withDb(ADMIN_URL, 'postgres') });
  await m.connect();
  try {
    await m.query(`drop database if exists ${db} with (force)`);
    await m.query(`create database ${db}`);
  } finally {
    await m.end();
  }
}
async function drop(db: string) {
  if (!SAFE.test(db) || FORBIDDEN.has(db)) return;
  const m = new pg.Client({ connectionString: withDb(ADMIN_URL, 'postgres') });
  await m.connect();
  try {
    await m.query(`drop database if exists ${db} with (force)`);
  } finally {
    await m.end();
  }
}

let admin: pg.Pool;
const q = async (s: string, p: unknown[] = []) => (await admin.query(s, p)).rows;

const INPUT = {
  organization: 'Esempio Installazione S.p.A.',
  adminName: 'Ada Prova',
  adminEmail: 'Ada.Prova@esempio.example',
  expectedSystems: 7,
  modules: ['wizard'],
};
const OTHER_DB = 'agh_setup_estraneo_install';

describe.skipIf(!enabled)('primo avvio: organizzazione vuota e primo amministratore', () => {
  const DB = enabled ? dbNameOf(ADMIN_URL) : '';
  let setup: typeof import('../src/setup/organization.js');
  let cli: typeof import('../src/setup/setup.js');
  let first: Awaited<ReturnType<typeof setup.runSetup>>;

  beforeAll(async () => {
    await recreate(DB);
    admin = new pg.Pool({ connectionString: ADMIN_URL, max: 2 });
    setup = await import('../src/setup/organization.js');
    cli = await import('../src/setup/setup.js');
  });

  afterAll(async () => {
    await admin?.end();
    await drop(DB);
    await drop(OTHER_DB);
  });

  it('i dati sbagliati si fermano PRIMA di scrivere (nessuna organizzazione a metà)', async () => {
    await expect(setup.runSetup(ADMIN_URL, { ...INPUT, adminEmail: 'non-una-email' })).rejects.toThrow(/e-mail non valido/);
    await expect(setup.runSetup(ADMIN_URL, { ...INPUT, modules: ['oversight'] })).rejects.toThrow(/seconda persona/);
    await expect(setup.runSetup(ADMIN_URL, { ...INPUT, expectedSystems: 0 })).rejects.toThrow(/tra 1 e/);
    await expect(setup.runSetup(ADMIN_URL, { ...INPUT, board: { name: 'Vera Vertice', email: 'ada.prova@esempio.example' } })).rejects.toThrow(/diverso/);
    // il database è ancora vuoto: nemmeno le migrazioni sono partite
    expect((await q(`select count(*)::int as n from pg_tables where schemaname = 'public'`))[0].n).toBe(0);
  });

  it('su un database vuoto applica le migrazioni, crea l’organizzazione con i dati di base e l’amministratore degli accessi', async () => {
    first = await setup.runSetup(ADMIN_URL, INPUT);
    expect(first.status).toBe('created');
    expect(first.migrated).toBe(true);
    expect(first.admin?.role).toBe('access_admin');
    expect(first.admin?.originWarning).toBeNull();
    expect(first.admin?.link).toMatch(/\/password\/imposta\/[A-Za-z0-9_-]{20,}$/);

    const [t] = await q('select id, name, expected_ai_systems, catalog_version, rules_version, jsonb_array_length(profile_facts) as facts from tenants');
    expect(t.name).toBe(INPUT.organization);
    expect(t.expected_ai_systems).toBe(7);
    expect(t.catalog_version).toBeTruthy();
    expect(t.facts).toBeGreaterThan(0);

    const { loadTaxonomy } = await import('../src/catalog/taxonomy.js');
    const { BUILTIN_DEFINITIONS } = await import('../src/workflow/definitions.js');
    const tax = loadTaxonomy();
    const count = async (table: string) => (await q(`select count(*)::int as n from ${table} where tenant_id = $1`, [t.id]))[0].n;
    expect(await count('requirements')).toBe(tax.requirements.length);
    expect(await count('control_templates')).toBe(tax.controls.length);
    expect(await count('evidence_types')).toBe(tax.evidenceTypes.length);
    expect(await count('workflow_definitions')).toBe(BUILTIN_DEFINITIONS.length);
    expect(await q('select module, active from tenant_modules where tenant_id = $1', [t.id])).toEqual([{ module: 'wizard', active: true }]);

    const users = await q('select u.name, u.email, u.role::text as role, a.is_admin, a.password_hash is null as no_password from users u join auth_accounts a on a.user_id = u.id where u.tenant_id = $1', [t.id]);
    expect(users).toEqual([{ name: 'Ada Prova', email: 'ada.prova@esempio.example', role: 'access_admin', is_admin: true, no_password: true }]);

    const actions = (await q('select action, auth_method from audit_events where tenant_id = $1 order by chain_seq', [t.id])).map((r) => `${r.action}/${r.auth_method}`);
    // il trigger del database annota anche il flag di amministratore dato fuori dall'applicazione
    expect(actions).toEqual(['tenant.created/cli', 'module.activated/cli', 'db.role_or_admin_changed/database', 'auth.admin_bootstrapped/cli']);
  });

  it('il collegamento non è salvato in chiaro né nel registro: solo la sua impronta', async () => {
    const token = first.admin!.link.split('/password/imposta/')[1];
    const hash = createHash('sha256').update(token).digest('hex');
    expect((await q('select count(*)::int as n from auth_tokens where token_hash = $1 and purpose = $2', [hash, 'invite']))[0].n).toBe(1);
    const leaks = await q(`select count(*)::int as n from audit_events where summary like '%' || $1 || '%' or coalesce(after::text, '') like '%' || $1 || '%'`, [token]);
    expect(leaks[0].n).toBe(0);
  });

  it('la catena delle impronte del registro dell’organizzazione nuova è integra', async () => {
    const { createDb, withTenant } = await import('../src/db/client.js');
    const { verifyChain } = await import('../src/audit/chain.js');
    const d = createDb(ADMIN_URL);
    try {
      const c = await withTenant(d.db, first.tenantId, (tx) => verifyChain(tx, 'audit_events', first.tenantId));
      expect(c.ok, c.detail ?? '').toBe(true);
      expect(c.rowsChecked).toBe(4);
    } finally {
      await d.pool.end();
    }
  });

  it('con le credenziali dell’applicazione (soggette a RLS) i dati di base si leggono solo dentro l’organizzazione', async () => {
    const app = new pg.Client({ connectionString: APP_URL });
    await app.connect();
    try {
      await app.query('begin');
      await app.query(`select set_config('app.tenant_id', $1, true)`, [first.tenantId]);
      expect((await app.query('select count(*)::int as n from requirements')).rows[0].n).toBeGreaterThan(0);
      await app.query('rollback');
      await app.query('begin');
      await app.query(`select set_config('app.tenant_id', '00000000-0000-4000-8000-000000000000', true)`);
      expect((await app.query('select count(*)::int as n from requirements')).rows[0].n).toBe(0);
      await app.query('rollback');
    } finally {
      await app.end();
    }
  });

  it('il collegamento d’invito funziona con il server vero: la persona sceglie la password', async () => {
    const { buildApp } = await import('../src/app.js');
    const { loadConfig } = await import('../src/config.js');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agh-setup-'));
    const app = await buildApp(loadConfig({ nodeEnv: 'test', authMode: '', authDemoMode: false, databaseUrl: APP_URL, storageDir: tmp, logLevel: 'silent', rateLimitMax: 100_000 }));
    try {
      const token = first.admin!.link.split('/password/imposta/')[1];
      const info = await app.inject({ method: 'GET', url: `/api/v1/auth/password/token/${token}` });
      expect(info.statusCode, info.body).toBe(200);
      expect(JSON.parse(info.body)).toMatchObject({ purpose: 'invite', email: 'ada.prova@esempio.example', activationCode: null });
      const set = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/password/reset',
        headers: { 'content-type': 'application/json' },
        payload: JSON.stringify({ token, newPassword: 'Prato-Lontano-Sereno-2026' }),
      });
      expect(set.statusCode, set.body).toBe(204);
    } finally {
      await app.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('rieseguito con lo stesso nome (maiuscole e spazi diversi) dice che esiste e non tocca nulla', async () => {
    const before = await q('select (select count(*) from tenants)::int as t, (select count(*) from auth_tokens)::int as k, (select count(*) from audit_events)::int as e, (select count(*) from users)::int as u');
    const r = await setup.runSetup(ADMIN_URL, { ...INPUT, organization: '  esempio installazione   s.p.a. ', adminEmail: 'altra@esempio.example', adminName: 'Altra Persona' });
    expect(r.status).toBe('exists');
    expect(r.tenantId).toBe(first.tenantId);
    expect(r.admin).toBeNull();
    expect(await q('select (select count(*) from tenants)::int as t, (select count(*) from auth_tokens)::int as k, (select count(*) from audit_events)::int as e, (select count(*) from users)::int as u')).toEqual(before);
    const text = cli.resultText(r);
    expect(text).toMatch(/esiste già/);
    expect(text).not.toMatch(/password\/imposta/);
  });

  it('un primo avvio interrotto dopo l’organizzazione si completa rieseguendo il comando, senza doppioni', async () => {
    const half = await setup.createOrganization(ADMIN_URL, { organization: 'Organizzazione Interrotta', expectedSystems: 3, modules: [] });
    expect(half.created).toBe(true);
    const r = await setup.runSetup(ADMIN_URL, { ...INPUT, organization: 'Organizzazione Interrotta', adminEmail: 'bruno.prova@esempio.example', adminName: 'Bruno Prova' });
    expect(r.status).toBe('completed');
    expect(r.tenantId).toBe(half.tenantId);
    expect(r.admin?.role).toBe('access_admin');
    expect((await q(`select count(*)::int as n from tenants where name = 'Organizzazione Interrotta'`))[0].n).toBe(1);
    // il secondo createOrganization con lo stesso nome non crea nulla
    expect((await setup.createOrganization(ADMIN_URL, { organization: 'organizzazione interrotta', expectedSystems: 3, modules: [] })).created).toBe(false);
  });

  it('organizzazione e amministratore in una sola transazione: se l’amministratore non si può creare, non resta nulla', async () => {
    const before = (await q('select count(*)::int as n from tenants'))[0].n;
    // l'e-mail è già dell'amministratore di un'altra organizzazione: createAdminWith si ferma e annulla anche l'organizzazione
    await expect(setup.runSetup(ADMIN_URL, { ...INPUT, organization: 'Organizzazione Mai Nata', adminName: 'Altra Ada' })).rejects.toThrow(/già usata/);
    expect((await q('select count(*)::int as n from tenants'))[0].n).toBe(before);
    expect(await q(`select 1 from tenants where name = 'Organizzazione Mai Nata'`)).toHaveLength(0);
  });

  it('con il membro del vertice: creato dalla console SENZA amministrazione degli accessi e con l’origine «stessa mano» (giro 30, R28-5)', async () => {
    const r = await setup.runSetup(ADMIN_URL, {
      ...INPUT,
      organization: 'Esempio Con Vertice S.r.l.',
      adminEmail: 'carla.prova@esempio.example',
      adminName: 'Carla Prova',
      modules: [],
      board: { name: 'Dario Vertice', email: 'dario.vertice@esempio.example' },
    });
    expect(r.status).toBe('created');
    expect(r.board?.role).toBe('board');
    expect(r.board?.originWarning).toBeNull();
    expect((await q('select strict_access_governance as s from tenants where id = $1', [r.tenantId]))[0].s).toBe(false);
    const people = await q('select u.role::text as role, a.is_admin from users u join auth_accounts a on a.user_id = u.id where u.tenant_id = $1 order by u.role::text', [r.tenantId]);
    expect(people).toEqual([
      { role: 'access_admin', is_admin: true },
      { role: 'board', is_admin: false },
    ]);
    // un solo anello: il vertice «creato dalla console insieme a» l'amministratore (account_origins ha RLS forzata)
    const c = await admin.connect();
    try {
      await c.query(`select set_config('app.tenant_id', $1, false)`, [r.tenantId]);
      const o = (await c.query(`select o.kind, ub.role::text as user_role, ua.role::text as origin_role from account_origins o join users ub on ub.id = o.user_id join users ua on ua.id = o.origin_user_id where o.tenant_id = $1`, [r.tenantId])).rows;
      expect(o).toEqual([{ kind: 'console_same_hand', user_role: 'board', origin_role: 'access_admin' }]);
      await c.query(`select set_config('app.tenant_id', '', false)`);
    } finally {
      c.release();
    }
    expect(r.admin!.link).not.toBe(r.board!.link);
  });

  it('con le credenziali dell’applicazione si rifiuta e non scrive nulla', async () => {
    const before = (await q('select count(*)::int as n from tenants'))[0].n;
    await expect(setup.runSetup(APP_URL, { ...INPUT, organization: 'Tentativo Con Credenziali App' })).rejects.toThrow(/Credenziali del database non ammesse/);
    expect((await q('select count(*)::int as n from tenants'))[0].n).toBe(before);
  });

  it('un database con tabelle estranee non si tocca; i dati dimostrativi chiedono la conferma scritta', async () => {
    await recreate(OTHER_DB);
    const otherUrl = withDb(ADMIN_URL, OTHER_DB);
    const c = new pg.Client({ connectionString: otherUrl });
    await c.connect();
    await c.query('create table appunti (id int primary key, testo text)');
    await c.query(`insert into appunti values (1, 'dato da non perdere')`);
    await c.end();
    await expect(setup.runSetup(otherUrl, INPUT)).rejects.toThrow(/non quelle di AI Governance Hub/);

    const state = await setup.inspectDatabase(otherUrl);
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agh-setup-vuota-'));
    try {
      expect(setup.resetNeedsConfirmation(state, emptyDir)).toBe(true);
      expect(() => setup.assertResetConfirmed(state, emptyDir, undefined)).toThrow(/AZZERA agh_setup_estraneo_install/);
      expect(() => setup.assertResetConfirmed(state, emptyDir, 'azzera')).toThrow(/scrivi esattamente/);
      expect(() => setup.assertResetConfirmed(state, emptyDir, `AZZERA ${OTHER_DB}`)).not.toThrow();
      // senza conferma il comando dimostrativo si ferma prima di toccare database e cartella
      await expect(setup.runDemo(otherUrl, emptyDir, undefined)).rejects.toThrow(/contiene dati/);
      // in produzione (NODE_ENV diverso da development/test) i dati dimostrativi non partono nemmeno con la conferma
      const saved = process.env.NODE_ENV;
      process.env.NODE_ENV = 'production';
      try {
        await expect(setup.runDemo(otherUrl, emptyDir, `AZZERA ${OTHER_DB}`)).rejects.toThrow(/NODE_ENV=development o test/);
      } finally {
        process.env.NODE_ENV = saved;
      }
    } finally {
      fs.rmSync(emptyDir, { recursive: true, force: true });
    }
    const c2 = new pg.Client({ connectionString: otherUrl });
    await c2.connect();
    expect((await c2.query('select testo from appunti')).rows).toEqual([{ testo: 'dato da non perdere' }]);
    await c2.end();
  });

  it('una cartella dei file caricati non vuota chiede la conferma anche con il database vuoto', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agh-setup-file-'));
    try {
      fs.writeFileSync(path.join(dir, 'prova.txt'), 'x');
      const s = { dbName: 'x_install', dbUser: 'o', allowed: true, owner: 'o', publicTables: 0, migrated: false, tenantCount: 0 };
      expect(setup.resetNeedsConfirmation(s, dir)).toBe(true);
      expect(setup.resetNeedsConfirmation(s, path.join(dir, 'non-esiste'))).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('primo avvio: opzioni della riga di comando (senza database)', () => {
  it('nomi italiani e inglesi, presidi, numero di impieghi', async () => {
    const cli = await import('../src/setup/setup.js');
    expect(cli.parseSetupArgs(['--org', 'A', '--name', 'B C', '--email', 'b@x.example', '--expected-systems', '4', '--modules', 'none', '--yes'])).toMatchObject({
      organization: 'A',
      name: 'B C',
      email: 'b@x.example',
      expectedSystems: '4',
      modules: 'none',
      nonInteractive: true,
      demo: false,
    });
    expect(cli.parseSetupArgs(['--organizzazione=Esempio', '--dimostrativo', '--conferma-azzeramento', 'AZZERA x'])).toMatchObject({ organization: 'Esempio', demo: true, confirmReset: 'AZZERA x' });
    expect(() => cli.parseSetupArgs(['--sconosciuta'])).toThrow();
    expect(cli.parseModules(undefined)).toEqual(['wizard']);
    expect(cli.parseModules('nessuno')).toEqual([]);
    expect(cli.parseModules(' Wizard , navigator ')).toEqual(['wizard', 'navigator']);
    expect(cli.parseExpected('12')).toBe(12);
    expect(cli.parseExpected('12a')).toBeNaN();
  });

  it('le domande sono solo quattro (organizzazione, nome, e-mail, stima con Invio = predefinito): nessuna su vertice o altri ruoli', async () => {
    const cli = await import('../src/setup/setup.js');
    const { DEFAULT_EXPECTED_SYSTEMS } = await import('../src/setup/organization.js');
    const asked: string[] = [];
    const answers = ['Esempio Domande S.r.l.', 'Ada Esempio', 'ada@esempio.example', ''];
    const input = await cli.collectInput(cli.parseSetupArgs([]), async (q) => {
      asked.push(q);
      return answers.shift() ?? '';
    });
    expect(asked).toHaveLength(4);
    expect(asked[1]).toMatch(/amministratore del sistema/);
    expect(asked[1]).toMatch(/Amministratore degli accessi/);
    expect(asked.join('\n')).not.toMatch(/vertice|CAIO|presidi/i);
    expect(input).toMatchObject({
      organization: 'Esempio Domande S.r.l.',
      adminName: 'Ada Esempio',
      adminEmail: 'ada@esempio.example',
      expectedSystems: DEFAULT_EXPECTED_SYSTEMS,
      expectedIsDefault: true,
      modules: ['wizard'],
      board: null,
    });
    // una stima scritta vale e non è più «predefinita»
    const answers2 = ['Esempio Due', 'Bea Esempio', 'bea@esempio.example', '7'];
    const input2 = await cli.collectInput(cli.parseSetupArgs([]), async () => answers2.shift() ?? '');
    expect(input2).toMatchObject({ expectedSystems: 7, expectedIsDefault: false });
    // senza terminale: mancano solo i tre dati veri, la stima ha il valore predefinito
    await expect(cli.collectInput(cli.parseSetupArgs(['--yes']), null)).rejects.toThrow(/Mancano: --organizzazione, --nome, --email \(/);
    const quiet = await cli.collectInput(cli.parseSetupArgs(['--org', 'Esempio Tre', '--name', 'Ciro Esempio', '--email', 'ciro@esempio.example']), null);
    expect(quiet).toMatchObject({ expectedSystems: DEFAULT_EXPECTED_SYSTEMS, expectedIsDefault: true, board: null });
    // il membro del vertice solo come opzione esplicita
    const withBoard = await cli.collectInput(
      cli.parseSetupArgs(['--org', 'Esempio Tre', '--name', 'Ciro Esempio', '--email', 'ciro@esempio.example', '--board-name', 'Dora Vertice', '--board-email', 'dora@esempio.example']),
      null,
    );
    expect(withBoard.board).toEqual({ name: 'Dora Vertice', email: 'dora@esempio.example' });
  });

  it('il messaggio finale dice in ordine: collegamento, password e secondo fattore, poi le altre persone (effetto immediato; doppia conferma facoltativa)', async () => {
    const cli = await import('../src/setup/setup.js');
    const link = { userName: 'Ada Esempio', link: 'http://localhost:8480/password/imposta/x', expiresAt: new Date(), role: 'access_admin', originWarning: null };
    const base = { status: 'created' as const, tenantId: 't', tenantName: 'Esempio', migrated: false, admin: link, board: null, modules: ['wizard'] };
    const text = cli.resultText(base);
    expect(text).toMatch(/Amministratore del sistema \(nell’applicazione: «Amministratore degli accessi»/);
    const i1 = text.indexOf('Apri il collegamento');
    const i2 = text.indexOf('secondo fattore');
    const i3 = text.indexOf('CAIO compreso');
    const i4 = text.indexOf('Doppia conferma (facoltativa)');
    expect(i1).toBeGreaterThan(-1);
    expect(i2).toBeGreaterThan(i1);
    expect(i3).toBeGreaterThan(i2);
    expect(i4).toBeGreaterThan(i3);
    expect(text).toMatch(/valgono subito/);
    expect(text).toMatch(/governo rigoroso degli accessi/);
    // nessuna attesa né «trappola dell'ordine» nella strada predefinita
    expect(text).not.toMatch(/72 ore|in ordine giusto|prima il vertice/);
    const withBoard = cli.resultText({ ...base, board: { ...link, userName: 'Dora Vertice', role: 'board' } });
    expect(withBoard).toMatch(/Il membro del vertice entra/);
    expect(withBoard).toMatch(/NON amministra gli accessi/);
    expect(withBoard).toMatch(/consegnaglielo di persona e non usarlo tu/);
    expect(withBoard).not.toMatch(/72 ore/);
  });

  it('i presidi accendibili al primo avvio sono solo quelli che non chiedono una seconda persona', async () => {
    const { SETUP_MODULES } = await import('../src/setup/organization.js');
    const { MODULES } = await import('../src/domain/modules.js');
    for (const k of SETUP_MODULES) {
      const m = MODULES.find((x) => x.key === k)!;
      expect(m.alwaysOn).toBe(false);
      expect(m.activationApproval ?? false).toBe(false);
    }
    expect(SETUP_MODULES).toContain('wizard');
    expect(SETUP_MODULES).not.toContain('oversight');
    expect(SETUP_MODULES).not.toContain('assurance');
    expect(SETUP_MODULES).not.toContain('shadow_ai');
  });
});
