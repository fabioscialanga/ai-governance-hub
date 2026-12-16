/**
 * Giro 35 — difetti del «Ricontrollo finale dei giri 32–34» (docs/sicurezza/06-verifica-owasp.md §0).
 * Solo valori FINTI; nessuna connessione verso l'esterno (posta: trasporto in memoria).
 * - R32-1: funzioni SECURITY DEFINER (e PL/pgSQL) con `search_path = public, pg_temp`; `agh_app` senza tabelle temporanee;
 *   una tabella temporanea `audit_events` non nasconde più gli eventi scritti dal database;
 * - R32-2: un evento «di copertura» retrodatato non nasconde più il `db.*` dalla vista «Sicurezza degli accessi»;
 * - R34-1: cambiare la posta dell'organizzazione scarta i collegamenti in coda; il giro d'invio spedisce solo con la
 *   stessa configurazione della messa in coda e registra l'origine per chi ha scelto il server usato;
 * - R34-2: un collegamento parte solo dal canale scelto all'accodamento;
 * - R34-3: modalità rigorosa accesa DURANTE l'invio → la riga resta «skipped» e il collegamento è annullato;
 * - R34-4: la 0066 converte i testi di Beta anche se la 0064 li aveva saltati;
 * - R34-5: la prova della posta risponde con esiti generici (niente dettagli del DNS o della rete interna).
 */
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
process.env.ROLE_CONFIRM_REQUIRE_MFA = 'false';
import type { FastifyInstance } from 'fastify';
import { sql } from 'drizzle-orm';
import { TEST_ADMIN_DB, TEST_DB, TEST_STORAGE, USER } from './helpers.js';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { resetAndSeed } from '../src/seed/run.js';
import { setReferenceDate } from '../src/util/dates.js';
import { currentStep, totpAt } from '../src/auth/totp.js';
import { DEMO_PASSWORD } from '../src/seed/auth-demo.js';
import { createDb, withTenant, type Db } from '../src/db/client.js';
import { MIGRATIONS_DIR } from '../src/db/migrate.js';
import { publicTestError, setTenantMailForTests } from '../src/email/tenant-mail.js';
import { MemoryTransport, SendError } from '../src/email/transport.js';
import { emailOff } from '../src/email/config.js';
import { configureEmail, emailRuntime } from '../src/email/outbox.js';
import { runEmailJob } from '../src/email/worker.js';

let app: FastifyInstance;
let admin: pg.Pool;
let appDb: { db: Db; pool: pg.Pool };
let HASH = '';
const q = async (text: string, params: unknown[] = []) => (await admin.query(text, params)).rows;

type Res = { status: number; body: any; raw: string; setCookie: string[] };
type Sess = { cookie: string; csrf: string };
async function req(method: string, url: string, o: { cookie?: string | null; csrf?: string | null; body?: unknown } = {}): Promise<Res> {
  const headers: Record<string, string> = {};
  if (o.cookie) headers.cookie = o.cookie;
  if (o.csrf) headers['x-csrf-token'] = o.csrf;
  if (o.body !== undefined) headers['content-type'] = 'application/json';
  const r = await app.inject({ method: method as any, url: `/api/v1${url}`, headers, payload: o.body !== undefined ? JSON.stringify(o.body) : undefined });
  let body: any = null;
  try {
    body = r.body ? JSON.parse(r.body) : null;
  } catch {
    body = r.body;
  }
  const sc = r.headers['set-cookie'];
  return { status: r.statusCode, body, raw: r.body, setCookie: (Array.isArray(sc) ? sc : sc ? [sc] : []).map(String) };
}
async function login(email: string): Promise<Sess> {
  await q('delete from auth_throttle');
  const r = await req('POST', '/auth/login', { body: { email, password: DEMO_PASSWORD } });
  let done = r;
  if (r.body?.status === 'mfa_setup_required') {
    const setup = await req('POST', '/auth/mfa/setup', { body: { challengeId: r.body.challengeId } });
    done = await req('POST', '/auth/mfa/enable', { body: { challengeId: r.body.challengeId, code: totpAt(setup.body.secret, currentStep() - 1) } });
  }
  const line = done.setCookie.find((x) => /agh_session=/.test(x));
  expect(line, `accesso di ${email}: ${done.raw}`).toBeTruthy();
  const cookie = line!.split(';')[0];
  return { cookie, csrf: (await req('GET', '/auth/session', { cookie })).body.csrfToken as string };
}
const fresh = (userId: string) => q(`update auth_sessions set reauthenticated_at = now() where user_id = $1 and revoked_at is null`, [userId]);

let seq = 0;
async function tenant(label: string): Promise<string> {
  const [t] = await q(`insert into tenants (name, expected_ai_systems) values ($1, 3) returning id`, [`Giro 35 ${label} ${++seq}`]);
  return t.id;
}
type P = { id: string; email: string; name: string; t: string };
async function person(t: string, name: string, role: string, o: { admin?: boolean; confirmed?: boolean } = {}): Promise<P> {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${++seq}@giro35.example`;
  const [u] = await q(`insert into users (tenant_id, name, email, role, active) values ($1, $2, $3, $4::user_role, true) returning id`, [t, name, email, role]);
  await q(`insert into auth_accounts (user_id, tenant_id, email_normalized, password_hash, password_changed_at, is_admin, email_confirmed_at) values ($1, $2, $3, $4, now(), $5, $6)`, [
    u.id, t, email, HASH, !!o.admin, o.confirmed ? new Date() : null,
  ]);
  return { id: u.id, email, name, t };
}

const MAIL_A = { host: 'smtp.ente-alfa-finto.example', port: 587, security: 'starttls', username: null, password: null, from: 'avvisi@ente-finto.example', replyTo: null };
const MAIL_B = { host: 'smtp.server-di-teresa.example', port: 587, security: 'starttls', username: null, password: null, from: 'avvisi@ente-finto.example', replyTo: null };

async function orgWithMail(label: string) {
  const T = await tenant(label);
  const adm = await person(T, `Franco ${label}`, 'access_admin', { admin: true });
  const S = await login(adm.email);
  await fresh(adm.id);
  const r = await req('PUT', '/mail-settings', { ...S, body: MAIL_A });
  expect(r.status, r.raw).toBe(200);
  return { T, adm, S };
}

type Sent = { to: string; subject: string; text: string; host: string };
const isLink = (m: { text?: string }) => /\/password\/imposta\//.test(m.text ?? '');
/** Giro d'invio: trasporto in memoria per la posta dell'organizzazione (registra il server usato), opzionale per il server. */
async function sendRound(T: string, o: { server?: MemoryTransport | null; onSend?: (m: any) => Promise<void> } = {}) {
  const sent: Sent[] = [];
  setTenantMailForTests({
    factory: (r) =>
      Object.assign(new MemoryTransport(), {
        send: async (m: any) => {
          // solo i collegamenti d'accesso (gli avvisi del cambio di posta partono anche loro da qui)
          if (!isLink(m)) return;
          if (o.onSend) await o.onSend(m);
          sent.push({ ...m, host: r.host });
        },
      }),
  });
  try {
    const res = await runEmailJob(appDb.db, o.server ?? null, emailOff(), emailRuntime()!.key, { tenantId: T, at: new Date(Date.now() + 60_000), onError: (_t, e) => console.error(e) });
    return { res: { ...res, sent: sent.length }, sent };
  } finally {
    setTenantMailForTests({ factory: null });
  }
}
const outbox = (T: string, userId: string) =>
  q(`select id, status, params, last_error, secret_enc is not null as sealed from email_outbox where tenant_id = $1 and user_id = $2 and kind = 'access_link' order by created_at`, [T, userId]);
const origins = (userId: string, by: string) => q(`select kind, ref from account_origins where user_id = $1 and origin_user_id = $2 and ref = 'tenant_mail'`, [userId, by]);

/** Come il server (credenziali applicative `agh_app`), in UNA transazione dentro l'organizzazione. */
const asAppTx = (t: string, stmts: ReturnType<typeof sql>[]) =>
  withTenant(appDb.db, t, async (tx) => {
    for (const s of stmts) await tx.execute(s);
  }).catch((e: any) => {
    throw new Error(`${e?.cause?.message ?? e?.message ?? e}`);
  });

beforeAll(async () => {
  setReferenceDate('2026-11-30');
  await resetAndSeed(TEST_ADMIN_DB, TEST_STORAGE);
  app = await buildApp(loadConfig({ nodeEnv: 'test', authMode: 'demo', databaseUrl: TEST_DB, storageDir: TEST_STORAGE, logLevel: 'silent', referenceDate: '2026-11-30', rateLimitMax: 100_000 }));
  admin = new pg.Pool({ connectionString: TEST_ADMIN_DB, max: 3 });
  appDb = createDb(TEST_DB);
  HASH = (await q(`select password_hash from auth_accounts where user_id = $1`, [USER.fserra]))[0].password_hash;
}, 240_000);
afterAll(async () => {
  setTenantMailForTests({ factory: null, resolver: null });
  await appDb?.pool.end();
  await admin?.end();
  await app?.close();
});
beforeEach(async () => {
  await q('delete from auth_throttle');
});

/* ------------------------------------------------------------------ R32-1 */

describe('R32-1: niente «ombre» con le tabelle temporanee', () => {
  it('ogni funzione SECURITY DEFINER dello schema ha search_path con lo schema esplicito e pg_temp per ultimo (anche quelle future)', async () => {
    const fns = await q(`
      select p.oid::regprocedure::text as sig, p.prosecdef, l.lanname,
             (select split_part(c, '=', 2) from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%') as sp
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace join pg_language l on l.oid = p.prolang
      where n.nspname = 'public' and (p.prosecdef or l.lanname = 'plpgsql')
        and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')`);
    expect(fns.filter((f: any) => f.prosecdef).length).toBeGreaterThanOrEqual(26);
    const bad = fns
      .filter((f: any) => {
        const parts = String(f.sp ?? '').split(',').map((s) => s.trim().replace(/"/g, ''));
        return !(parts.length >= 2 && parts[parts.length - 1] === 'pg_temp' && parts.includes('public') && !parts.includes('$user'));
      })
      .map((f: any) => `${f.sig} (${f.prosecdef ? 'SECURITY DEFINER' : f.lanname}): search_path=${f.sp ?? 'assente'}`);
    expect(bad, 'funzioni senza `search_path = public, pg_temp`: aggiungerlo nella migrazione che le crea').toEqual([]);
  });

  it('agh_app non ha il diritto TEMPORARY né CREATE (nessuno schema o tabella «ombra» possibile)', async () => {
    const [r] = await q(`select has_database_privilege('agh_app', current_database(), 'TEMPORARY') as temp,
                                has_database_privilege('agh_app', current_database(), 'CREATE') as dbcreate,
                                has_schema_privilege('agh_app', 'public', 'CREATE') as schemacreate`);
    expect(r).toEqual({ temp: false, dbcreate: false, schemacreate: false });
    const c = await appDb.pool.connect();
    try {
      await expect(c.query(`create temp table audit_events (tenant_id uuid)`)).rejects.toThrow(/permission denied/);
    } finally {
      c.release();
    }
  });

  it('anche chi ha il diritto TEMPORARY (il proprietario): la tabella temporanea audit_events non riceve gli eventi del database', async () => {
    const T = await tenant('ombra');
    const d = await person(T, 'Davide Ombra', 'procurement');
    const c = await admin.connect();
    try {
      await c.query('begin');
      await c.query(`create temp table audit_events (like public.audit_events) on commit drop`);
      await c.query(`select set_config('app.tenant_id', $1, true)`, [T]);
      await c.query(`update users set active = false where id = $1`, [d.id]);
      const [real] = (await c.query(`select count(*)::int as n from public.audit_events where tenant_id = $1 and entity_id = $2 and action = 'db.access_state_changed'`, [T, d.id])).rows;
      const [shadow] = (await c.query(`select count(*)::int as n from pg_temp.audit_events`)).rows;
      expect(real.n).toBe(1);
      expect(shadow.n).toBe(0);
    } finally {
      await c.query('rollback');
      c.release();
    }
  });
});

/* ------------------------------------------------------------------ R32-2 */

describe('R32-2: la copertura retrodatata non nasconde il cambio', () => {
  const view = async (s: Sess) => {
    const r = await req('GET', '/security-events?group=roles&period=30d&limit=100', s);
    expect(r.status, r.raw).toBe(200);
    return r.body.items as any[];
  };
  it('copertura con occurred_at nel 2020 nella stessa transazione: il db.* resta visibile e da guardare; con l’istante vero si abbina', async () => {
    const T = await tenant('copertura');
    const a = await person(T, 'Ada Amministra', 'access_admin', { admin: true });
    const s1 = await person(T, 'Sara Retrodatata', 'procurement');
    const s2 = await person(T, 'Sergio Vero', 'procurement');
    await asAppTx(T, [
      sql`select set_config('app.access_change', 'on', true)`,
      sql`update users set active = false where id = ${s1.id}::uuid`,
      sql`insert into audit_events (tenant_id, actor_name, action, entity_type, entity_id, summary, occurred_at) values (${T}::uuid, 'Sistema', 'auth.user_disabled', 'user', ${s1.id}::uuid, 'Accesso disattivato', '2020-01-01T00:00:00Z')`,
    ]);
    await asAppTx(T, [
      sql`select set_config('app.access_change', 'on', true)`,
      sql`update users set active = false where id = ${s2.id}::uuid`,
      sql`insert into audit_events (tenant_id, actor_name, action, entity_type, entity_id, summary) values (${T}::uuid, 'Sistema', 'auth.user_disabled', 'user', ${s2.id}::uuid, 'Accesso disattivato')`,
    ]);
    const items = await view(await login(a.email));
    const of = (name: string) => items.filter((i) => i.personName === name && i.technical.kind === 'db.access_state_changed');
    expect(of(s1.name)).toMatchObject([{ attention: true }]);
    // controprova (limite dichiarato, come prima): la copertura con l'istante vero si abbina e resta visibile lei
    expect(of(s2.name)).toEqual([]);
    expect(items.filter((i) => i.personName === s2.name).map((i) => i.technical.kind)).toContain('auth.user_disabled');
  });
});

/* ------------------------------------------------------------------ R34-1, R34-2, R34-3 */

describe('R34-1: chi cambia il server di posta non riceve i collegamenti già in coda', () => {
  it('scenario del revisore: Franco imposta la posta e genera il collegamento; Teresa cambia server → il collegamento non parte dal server di Teresa', async () => {
    const { T, adm, S } = await orgWithMail('cambio');
    const paolo = await person(T, 'Paolo In Coda', 'system_owner');
    await fresh(adm.id);
    expect((await req('POST', `/users/${paolo.id}/invite`, S)).body.deliveredTo).toBe('email');
    const [queued] = await outbox(T, paolo.id);
    expect(queued.status).toBe('pending');
    expect(queued.params).toMatchObject({ via: 'organization', mailBy: adm.id, mailStamp: expect.stringMatching(/^\d+$/) });
    // Teresa, seconda amministratrice, mette un suo server
    const teresa = await person(T, 'Teresa Seconda', 'access_admin', { admin: true });
    const St = await login(teresa.email);
    await fresh(teresa.id);
    const ch = await req('PUT', '/mail-settings', { ...St, body: MAIL_B });
    expect(ch.status, ch.raw).toBe(200);
    // (a) scartato subito, segreto cancellato
    const [after] = await outbox(T, paolo.id);
    expect(after).toMatchObject({ status: 'skipped', sealed: false });
    expect(after.last_error).toMatch(/posta dell’organizzazione cambiata/);
    const [ev] = await q(`select after from audit_events where tenant_id = $1 and action = 'mail.settings_set' order by occurred_at desc, chain_seq desc limit 1`, [T]);
    expect(ev.after.accessLinksDropped).toBe(1);
    const { sent } = await sendRound(T);
    expect(sent).toHaveLength(0);
    expect(await origins(paolo.id, teresa.id)).toHaveLength(0);
  });

  it('(b) anche se la riga fosse rimasta in coda (es. accodata prima del giro 35): il giro d’invio non spedisce con una configurazione diversa', async () => {
    const { T, adm, S } = await orgWithMail('impronta');
    const p1 = await person(T, 'Piero Vecchia Coda', 'system_owner');
    await fresh(adm.id);
    await req('POST', `/users/${p1.id}/invite`, S);
    const teresa = await person(T, 'Teresa Impronta', 'access_admin', { admin: true });
    const St = await login(teresa.email);
    await fresh(teresa.id);
    expect((await req('PUT', '/mail-settings', { ...St, body: MAIL_B })).status).toBe(200);
    const [row] = await outbox(T, p1.id);
    expect(row.status).toBe('skipped');
    // simulazione: una riga in coda (segreto valido) con l'impronta di una configurazione che non è più quella attuale
    await fresh(teresa.id);
    expect((await req('POST', `/users/${p1.id}/invite`, St)).body.deliveredTo).toBe('email');
    const rows2 = await outbox(T, p1.id);
    const live = rows2.find((r: any) => r.status === 'pending');
    expect(live.params).toMatchObject({ mailBy: teresa.id });
    await q(`update email_outbox set params = params || jsonb_build_object('mailBy', $2::text, 'mailStamp', '1') where id = $1`, [live.id, adm.id]);
    const { sent } = await sendRound(T);
    expect(sent).toHaveLength(0);
    const [skipped] = (await outbox(T, p1.id)).filter((r: any) => r.id === live.id);
    expect(skipped.status).toBe('skipped');
    expect(skipped.last_error).toMatch(/posta dell’organizzazione cambiata/);
    // senza impronta (righe accodate prima del giro 35): stessa cosa
    await fresh(teresa.id);
    await req('POST', `/users/${p1.id}/invite`, St);
    const live2 = (await outbox(T, p1.id)).find((r: any) => r.status === 'pending');
    await q(`update email_outbox set params = params - 'mailStamp' - 'mailBy' where id = $1`, [live2.id]);
    expect((await sendRound(T)).sent).toHaveLength(0);
  });

  it('(c) configurazione invariata: parte dal server scelto e l’origine va a chi ha scelto quel server', async () => {
    const { T, adm } = await orgWithMail('origine');
    const teresa = await person(T, 'Teresa Sceglie', 'access_admin', { admin: true });
    const St = await login(teresa.email);
    await fresh(teresa.id);
    expect((await req('PUT', '/mail-settings', { ...St, body: MAIL_B })).status).toBe(200);
    const v = await person(T, 'Vera Nuova', 'system_owner');
    await fresh(teresa.id);
    expect((await req('POST', `/users/${v.id}/invite`, St)).body.deliveredTo).toBe('email');
    const { sent } = await sendRound(T);
    expect(sent).toHaveLength(1);
    expect(sent[0].host).toBe(MAIL_B.host);
    expect((await origins(v.id, teresa.id)).length).toBeGreaterThanOrEqual(2); // all'accodamento e all'invio
    expect(await origins(v.id, adm.id)).toHaveLength(0);
    const [ev] = await q(`select after from audit_events where tenant_id = $1 and entity_id = $2 and action = 'email.sent'`, [T, v.id]);
    expect(ev.after.via).toBe('organization');
  });

  it('togliere la posta dell’organizzazione scarta i collegamenti in coda', async () => {
    const { T, adm, S } = await orgWithMail('tolta');
    const u = await person(T, 'Ugo Tolta', 'system_owner');
    await fresh(adm.id);
    await req('POST', `/users/${u.id}/invite`, S);
    await fresh(adm.id);
    expect((await req('DELETE', '/mail-settings', S)).status).toBe(200);
    expect((await outbox(T, u.id))[0]).toMatchObject({ status: 'skipped', sealed: false });
  });
});

describe('R34-2: il collegamento parte solo dal canale scelto all’accodamento', () => {
  it('accodato per la posta del server, poi la posta del server sparisce: non parte dalla posta dell’organizzazione', async () => {
    const key = emailRuntime()!.key;
    const { T, adm, S } = await orgWithMail('via server');
    const u = await person(T, 'Sandro Server', 'system_owner', { confirmed: true });
    configureEmail({ ...emailOff(), transport: 'file', enabled: true, from: 'avvisi@ente-di-prova.example' }, key);
    try {
      await fresh(adm.id);
      expect((await req('POST', `/users/${u.id}/invite`, S)).body.deliveredTo).toBe('email');
    } finally {
      configureEmail(emailOff(), key);
    }
    const [row] = await outbox(T, u.id);
    expect(row.params.via).toBe('server');
    // riavvio senza posta del server: la posta dell'organizzazione c'è, modalità predefinita
    const { sent } = await sendRound(T);
    expect(sent).toHaveLength(0);
    expect((await outbox(T, u.id))[0].status).toBe('pending');
    // e il token resta «pulito» solo perché non è partito da nessuna parte
    expect(await origins(u.id, adm.id)).toHaveLength(0);
  });

  it('accodato per la posta dell’organizzazione, con la posta del server presente: parte dall’organizzazione, non dal server', async () => {
    const { T, adm, S } = await orgWithMail('via organizzazione');
    const u = await person(T, 'Olga Organizzazione', 'system_owner');
    await fresh(adm.id);
    await req('POST', `/users/${u.id}/invite`, S);
    const server = new MemoryTransport();
    const { sent } = await sendRound(T, { server });
    expect(server.sent.filter(isLink)).toHaveLength(0);
    expect(sent).toHaveLength(1);
    expect(sent[0].host).toBe(MAIL_A.host);
  });
});

describe('R34-3: modalità rigorosa accesa durante l’invio', () => {
  it('la riga resta «skipped» (mai riscritta «sent») e il collegamento spedito non vale più', async () => {
    const { T, adm, S } = await orgWithMail('gara');
    const u = await person(T, 'Gaia Gara', 'system_owner');
    await fresh(adm.id);
    await req('POST', `/users/${u.id}/invite`, S);
    const before = await q(`select id from auth_tokens where user_id = $1 and used_at is null and revoked_at is null`, [u.id]);
    expect(before).toHaveLength(1);
    const { sent } = await sendRound(T, {
      onSend: async () => {
        // mentre lo scambio SMTP è in corso, l'amministratore accende la modalità rigorosa
        await fresh(adm.id);
        const r = await req('PUT', '/access-governance', { ...S, body: { strict: true } });
        expect(r.status, r.raw).toBe(200);
      },
    });
    expect(sent).toHaveLength(1);
    const [row] = await outbox(T, u.id);
    expect(row.status).toBe('skipped');
    expect(row.last_error).toMatch(/governo rigoroso/);
    expect((await q(`select revoked_at from auth_tokens where id = $1`, [before[0].id]))[0].revoked_at).not.toBeNull();
    // il collegamento ricevuto non funziona
    const token = /\/password\/imposta\/([A-Za-z0-9_-]+)/.exec(sent[0].text)![1];
    expect((await req('POST', '/auth/password/reset', { body: { token, newPassword: 'Una-Password-Nuova-Lunga-35!' } })).status).not.toBe(204);
  });

  it('modalità rigorosa accesa fra la prenotazione e l’invio: la rilettura con la riga bloccata la vede, non parte', async () => {
    const { T, adm, S } = await orgWithMail('rilettura');
    const u1 = await person(T, 'Rino Rilettura', 'system_owner');
    const u2 = await person(T, 'Rina Rilettura', 'system_owner');
    await fresh(adm.id);
    await req('POST', `/users/${u1.id}/invite`, S);
    await fresh(adm.id);
    await req('POST', `/users/${u2.id}/invite`, S);
    // due righe prenotate nello stesso giro; durante l'invio della prima la modalità si accende «per altra via»
    // (senza lo scarto della piattaforma): la seconda, riletta subito prima di spedire, non parte
    const { sent, res } = await sendRound(T, {
      onSend: async () => {
        await q(`update tenants set strict_access_governance = true where id = $1`, [T]);
      },
    });
    expect(sent.map((m) => m.to)).toEqual([u1.email]);
    expect(res.sent).toBe(1);
    const [r2] = await outbox(T, u2.id);
    expect(r2.status).toBe('skipped');
    expect(r2.last_error).toMatch(/governo rigoroso/);
  });
});

/* ------------------------------------------------------------------ R34-4 */

describe('R34-4: la 0066 converte i testi di Beta anche dove la 0064 li aveva saltati', () => {
  const ALFA = '10000000-0000-4000-8000-000000000001';
  const BETA = '10000000-0000-4000-8000-000000000002';
  const mig = fs.readFileSync(path.join(MIGRATIONS_DIR, '0066_giro35_demo_person_texts.sql'), 'utf8');
  it('testo di Beta col nome vecchio → convertito; nota scritta da una persona e registro intatti; senza seed riconosciuto nessun cambio', async () => {
    const c = await admin.connect();
    try {
      await c.query('begin');
      await c.query(`select set_config('app.tenant_id', $1, true)`, [BETA]);
      const [n] = (
        await c.query(
          `insert into notifications (tenant_id, user_id, event, title, body) select $1, u.id, 'demo.prova', 'Beta: Fabio Scialanga', 'Avviso per Fabio Scialanga' from users u where u.tenant_id = $1 order by u.id limit 1 returning id`,
          [BETA],
        )
      ).rows;
      expect(n, 'Beta senza persone nel seed').toBeTruthy();
      await c.query(`select set_config('app.tenant_id', $1, true)`, [ALFA]);
      const [t] = (await c.query(`update tasks set note = coalesce(note, '') || ' Fabio ha chiesto' where id = (select id from tasks where tenant_id = $1 order by created_at limit 1) returning id, note`, [ALFA])).rows;
      const [reg] = (await c.query(`select count(*)::int as n, max(chain_seq)::text as s from audit_events`)).rows;
      // senza seed riconosciuto (persona di Alfa con un altro nome): nulla cambia
      await c.query(`savepoint s1`);
      await c.query(`update users set name = 'Nome Cambiato A Mano' where id = '20000000-0000-4000-8000-000000000001'`);
      for (const stmt of mig.split('--> statement-breakpoint')) if (stmt.trim()) await c.query(stmt);
      await c.query(`select set_config('app.tenant_id', $1, true)`, [BETA]);
      expect((await c.query(`select title from notifications where id = $1`, [n.id])).rows[0].title).toBe('Beta: Fabio Scialanga');
      await c.query(`rollback to savepoint s1`);
      // seed riconosciuto: convertito
      for (const stmt of mig.split('--> statement-breakpoint')) if (stmt.trim()) await c.query(stmt);
      await c.query(`select set_config('app.tenant_id', $1, true)`, [BETA]);
      expect((await c.query(`select title from notifications where id = $1`, [n.id])).rows[0].title).toBe('Beta: Franco Serra');
      await c.query(`select set_config('app.tenant_id', $1, true)`, [ALFA]);
      expect((await c.query(`select note from tasks where id = $1`, [t.id])).rows[0].note).toBe(t.note);
      const [reg2] = (await c.query(`select count(*)::int as n, max(chain_seq)::text as s from audit_events`)).rows;
      expect(reg2).toEqual(reg);
    } finally {
      await c.query('rollback');
      c.release();
    }
  });
});

/* ------------------------------------------------------------------ R34-5 */

describe('R34-5: la prova della posta non rivela il DNS né la rete interna', () => {
  it('nome inesistente, indirizzo interno, connessione rifiutata, rete, tempo scaduto → lo stesso esito «non raggiungibile»', () => {
    const same = ['EDNS', 'EADDRNOTALLOWED', 'ECONNECTION', 'ESOCKET', 'ETIMEDOUT'].map((c) => publicTestError(new SendError(c, `dettaglio ${c}`)));
    expect(new Set(same.map((x) => JSON.stringify(x))).size).toBe(1);
    expect(same[0]).toEqual({ code: 'ECONNECTION', message: 'server di posta non raggiungibile' });
    expect(publicTestError(new SendError('EAUTH', 'x')).code).toBe('EAUTH');
    expect(publicTestError(new SendError('ETLS', 'x')).code).toBe('ETLS');
    expect(publicTestError(new Error('qualunque'))).toEqual({ code: 'ESEND', message: 'invio di prova non riuscito' });
  });

  it('dalle API: risposta, vista e registro con il solo esito generico', async () => {
    const { T, adm, S } = await orgWithMail('prova generica');
    setTenantMailForTests({ factory: () => Object.assign(new MemoryTransport(), { send: async () => { throw new SendError('EADDRNOTALLOWED', 'il server di posta ha un indirizzo interno non ammesso su questa installazione', true); } }) });
    try {
      await fresh(adm.id);
      const r = await req('POST', '/mail-settings/test', { ...S, body: {} });
      expect(r.status, r.raw).toBe(200);
      expect(r.body.ok).toBe(false);
      expect(r.body.error).toEqual({ code: 'ECONNECTION', message: 'server di posta non raggiungibile' });
      expect(r.raw).not.toMatch(/EADDRNOTALLOWED|interno|EDNS|risolto/);
      expect(r.body.settings.lastTest.error).toBe('[ECONNECTION] server di posta non raggiungibile');
      const [ev] = await q(`select summary, after from audit_events where tenant_id = $1 and action = 'mail.settings_tested'`, [T]);
      expect(ev.after).toEqual({ ok: false, errorCode: 'ECONNECTION' });
      expect(ev.summary).not.toMatch(/interno/);
    } finally {
      setTenantMailForTests({ factory: null });
    }
  });
});
