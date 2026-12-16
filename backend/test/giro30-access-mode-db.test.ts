/**
 * Giro 30 — difetti della riprova 28–29 (docs/sicurezza/06-verifica-owasp.md §0; tabella 09, sezione «Giro 30»).
 * - R28-1: con le credenziali applicative (`agh_app`) l'opzione non si spegne senza seconda persona né senza traccia:
 *   la proposta nasce solo `pending`, l'esito lo scrive solo `agh_access_mode_close` (che ricontrolla chi decide e i
 *   tempi e scrive l'evento), `agh_set_strict_access(false)` rifiuta sempre;
 * - R28-2: alla riaccensione i collegamenti aperti di chi governa o amministra si revocano;
 * - R28-3: le proposte di chi ha una richiesta di disattivazione in attesa sono sospese;
 * - R28-4: Compliance e auditor ricevono gli avvisi su nomine, disattivazioni di chi governa e cambio dell'opzione.
 */
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
process.env.ROLE_CONFIRM_REQUIRE_MFA = 'false';
import type { FastifyInstance } from 'fastify';
import { sql } from 'drizzle-orm';
import { freshApp, TEST_ADMIN_DB, TEST_DB, USER } from './helpers.js';
import { DEMO_PASSWORD } from '../src/seed/auth-demo.js';
import { currentStep, totpAt } from '../src/auth/totp.js';
import { createDb, withTenant, type Db } from '../src/db/client.js';
import { ACTS, expectedOff } from './power-matrix.js';
import { migrationState, UPDATE_TEXT } from '../src/db/migrate-on-start.js';

let app: FastifyInstance;
let admin: pg.Pool;
let appDb: { db: Db; pool: pg.Pool };
let HASH = '';
const q = async (text: string, params: unknown[] = []) => (await admin.query(text, params)).rows;

type Res = { status: number; body: any; headers: Record<string, any>; raw: string };
type Sess = { cookie: string; csrf: string };
async function req(method: string, url: string, o: { cookie?: string | null; csrf?: string; body?: unknown } = {}): Promise<Res> {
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
  return { status: r.statusCode, body, headers: r.headers, raw: r.body };
}
const cookieOf = (r: Res) => {
  const sc = r.headers['set-cookie'];
  const line = (Array.isArray(sc) ? sc : sc ? [sc] : []).map(String).find((x) => /agh_session=/.test(x));
  return line ? line.split(';')[0] : null;
};
async function login(email: string, password = DEMO_PASSWORD): Promise<Sess> {
  await q('delete from auth_throttle');
  await q(`update auth_accounts set mfa_secret_enc = null, mfa_enabled_at = null, mfa_last_step = null where email_normalized = $1`, [email]);
  const r = await req('POST', '/auth/login', { body: { email, password } });
  let c: string | null = null;
  if (r.body?.status === 'mfa_setup_required') {
    const setup = await req('POST', '/auth/mfa/setup', { body: { challengeId: r.body.challengeId } });
    c = cookieOf(await req('POST', '/auth/mfa/enable', { body: { challengeId: r.body.challengeId, code: totpAt(setup.body.secret, currentStep() - 1) } }));
  } else if (r.status === 200 && r.body?.status === 'ok') c = cookieOf(r);
  expect(c, `accesso di ${email}: ${r.raw}`).toBeTruthy();
  return { cookie: c!, csrf: (await req('GET', '/auth/session', { cookie: c })).body.csrfToken as string };
}

let seq = 0;
async function tenant(label: string, strict: boolean): Promise<string> {
  const [t] = await q(`insert into tenants (name, expected_ai_systems, strict_access_governance) values ($1, 3, $2) returning id`, [`Modo 30 ${label} ${++seq}`, strict]);
  return t.id;
}
type P = { id: string; email: string; name: string };
async function person(t: string, name: string, role: string, o: { admin?: boolean } = {}): Promise<P> {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${seq}.${Math.random().toString(36).slice(2, 6)}@modo30.example`;
  const [u] = await q(`insert into users (tenant_id, name, email, role) values ($1, $2, $3, $4::user_role) returning id`, [t, name, email, role]);
  await q(
    `insert into auth_accounts (user_id, tenant_id, email_normalized, password_hash, password_changed_at, is_admin) values ($1, $2, $3, $4, now(), $5)`,
    [u.id, t, email, HASH, !!o.admin],
  );
  return { id: u.id, email, name };
}
const strictOf = async (t: string) => (await q(`select strict_access_governance as s from tenants where id = $1`, [t]))[0].s as boolean;
const auditCount = async (t: string, action: string) => (await q(`select count(*)::int as n from audit_events where tenant_id = $1 and action = $2`, [t, action]))[0].n as number;
const notified = async (userId: string, event: string) => (await q(`select count(*)::int as n from notifications where user_id = $1 and event = $2`, [userId, event]))[0].n as number;
const tokenOf = (link: string) => String(link).split('/').pop()!;
/** Come il server (credenziali applicative `agh_app`), dentro l'organizzazione. */
const asApp = (t: string, stmt: ReturnType<typeof sql>) =>
  withTenant(appDb.db, t, (tx) => tx.execute(stmt)).catch((e: any) => {
    // drizzle avvolge l'errore del database: si rilancia con il messaggio vero (per i confronti dei test)
    throw new Error(`${e?.cause?.message ?? e?.message ?? e}`);
  });

/** Giro 31 (R30-1 a): l'ora di nascita la scrive il database e non si cambia; per simulare 24 ore reali già passate la
 * retrodata il proprietario dello schema, sospendendo per un istante il trigger (cosa che `agh_app` non può fare). */
async function ageProposal(id: string, hours = 48) {
  const c = await admin.connect();
  try {
    await c.query('begin');
    await c.query('alter table access_mode_proposals disable trigger access_mode_proposals_once');
    await c.query(`update access_mode_proposals set created_at = created_at - make_interval(hours => $2) where id = $1`, [id, hours]);
    await c.query('alter table access_mode_proposals enable trigger access_mode_proposals_once');
    await c.query('commit');
  } catch (e) {
    await c.query('rollback');
    throw e;
  } finally {
    c.release();
  }
}

beforeAll(async () => {
  app = await freshApp();
  admin = new pg.Pool({ connectionString: TEST_ADMIN_DB, max: 3 });
  appDb = createDb(TEST_DB);
  HASH = (await q(`select password_hash from auth_accounts where user_id = $1`, [USER.fserra]))[0].password_hash;
}, 240_000);
afterAll(async () => {
  await appDb?.pool.end();
  await admin?.end();
  await app?.close();
});

describe('R28-1: con le credenziali applicative l’opzione non si spegne senza seconda persona né senza traccia', () => {
  it('l’attacco della riprova (proposta già decisa, esito scritto a mano, interruttore diretto) fallisce; l’opzione resta accesa e il registro non ha spegnimenti', async () => {
    const t = await tenant('attacco', true);
    const a = await person(t, 'Ada Amministra', 'access_admin', { admin: true });
    const f = await person(t, 'Franca Vertice', 'board');
    const o = await person(t, 'Omar Ordinario', 'procurement');
    // 1. proposta che nasce già decisa
    for (const st of ['released', 'confirmed']) {
      await expect(asApp(t, sql`insert into access_mode_proposals (tenant_id, proposed_by, status, release_at, proposed_at) values (${t}::uuid, ${a.id}::uuid, ${st}, now() - interval '1 day', now() - interval '4 days')`)).rejects.toThrow(/nasce solo in attesa/);
    }
    await expect(asApp(t, sql`insert into access_mode_proposals (tenant_id, proposed_by, decided_by, decided_at) values (${t}::uuid, ${a.id}::uuid, ${f.id}::uuid, now())`)).rejects.toThrow(/nasce solo in attesa/);
    // attesa troppo corta o data fuori finestra; chi propone deve essere un amministratore attivo
    await expect(asApp(t, sql`insert into access_mode_proposals (tenant_id, proposed_by, release_at) values (${t}::uuid, ${a.id}::uuid, now())`)).rejects.toThrow(/24 ore/);
    await expect(asApp(t, sql`insert into access_mode_proposals (tenant_id, proposed_by, proposed_at) values (${t}::uuid, ${a.id}::uuid, now() - interval '400 days')`)).rejects.toThrow(/finestra/);
    await expect(asApp(t, sql`insert into access_mode_proposals (tenant_id, proposed_by) values (${t}::uuid, ${o.id}::uuid)`)).rejects.toThrow(/amministratore/);
    // 2. proposta in attesa, poi esito scritto a mano: niente permesso di UPDATE
    const [p] = (await asApp(t, sql`insert into access_mode_proposals (tenant_id, proposed_by, release_at, proposed_at) values (${t}::uuid, ${a.id}::uuid, now() - interval '1 day', now() - interval '4 days') returning id`)).rows as { id: string }[];
    await ageProposal(p.id);
    await expect(asApp(t, sql`update access_mode_proposals set status = 'confirmed', decided_by = ${f.id}::uuid, decided_at = now() where id = ${p.id}::uuid`)).rejects.toThrow(/permission denied|permesso negato/i);
    // 3. l'interruttore diretto non spegne mai
    await expect(asApp(t, sql`select agh_set_strict_access(false, ${a.id}::uuid, ${p.id}::uuid)`)).rejects.toThrow(/agh_access_mode_close/);
    // 4. la funzione di chiusura ricontrolla chi decide
    await expect(asApp(t, sql`select agh_access_mode_close(${p.id}::uuid, ${a.id}::uuid, 'confirmed', null)`)).rejects.toThrow(/un'altra persona/);
    await expect(asApp(t, sql`select agh_access_mode_close(${p.id}::uuid, ${o.id}::uuid, 'confirmed', null)`)).rejects.toThrow(/un'altra persona/);
    await expect(asApp(t, sql`select agh_access_mode_close(${p.id}::uuid, ${f.id}::uuid, 'released', null)`)).rejects.toThrow(/la libera solo chi/);
    // c'è una seconda persona con titolo (Franca): chi propone non libera da solo, nemmeno ad attesa finita
    await expect(asApp(t, sql`select agh_access_mode_close(${p.id}::uuid, ${a.id}::uuid, 'released', null)`)).rejects.toThrow(/altra persona con titolo/);
    await expect(asApp(t, sql`select agh_access_mode_close(${p.id}::uuid, ${f.id}::uuid, 'whatever', null)`)).rejects.toThrow(/esito non ammesso/);
    expect(await strictOf(t)).toBe(true);
    expect(await auditCount(t, 'access.strict_disabled')).toBe(0);
    expect((await q(`select status from access_mode_proposals where id = $1`, [p.id]))[0].status).toBe('pending');
    // da un'altra organizzazione la proposta non esiste
    const t2 = await tenant('altra', true);
    const f2 = await person(t2, 'Fausto Altro', 'board');
    await expect(asApp(t2, sql`select agh_access_mode_close(${p.id}::uuid, ${f2.id}::uuid, 'confirmed', null)`)).rejects.toThrow(/inesistente/);
    // 5. la strada legittima: la seconda persona conferma; esito, spegnimento ed evento li scrive la stessa funzione
    const r = await asApp(t, sql`select agh_access_mode_close(${p.id}::uuid, ${f.id}::uuid, 'confirmed', 'Va bene') as s`);
    expect((r.rows[0] as { s: string }).s).toBe('confirmed');
    expect(await strictOf(t)).toBe(false);
    const ev = await q(`select actor_id, after from audit_events where tenant_id = $1 and action = 'access.strict_disabled'`, [t]);
    expect(ev).toHaveLength(1);
    expect(ev[0].actor_id).toBe(f.id);
    expect(ev[0].after).toMatchObject({ proposalId: p.id, status: 'confirmed', via: 'two_person', writtenBy: 'agh_access_mode_close' });
    // una proposta decisa non si richiude
    await expect(asApp(t, sql`select agh_access_mode_close(${p.id}::uuid, ${f.id}::uuid, 'rejected', null)`)).rejects.toThrow(/già decisa/);
  });

  it('liberazione dopo l’attesa: il database usa il proprio orologio; senza attesa fissata non si libera', async () => {
    const t = await tenant('attesa', true);
    const a = await person(t, 'Ada Sola', 'access_admin', { admin: true });
    const [early] = (await asApp(t, sql`insert into access_mode_proposals (tenant_id, proposed_by, release_at) values (${t}::uuid, ${a.id}::uuid, now() + interval '3 days') returning id`)).rows as { id: string }[];
    await expect(asApp(t, sql`select agh_access_mode_close(${early.id}::uuid, ${a.id}::uuid, 'released', null)`)).rejects.toThrow(/non è ancora finita/);
    await asApp(t, sql`select agh_access_mode_close(${early.id}::uuid, ${a.id}::uuid, 'cancelled', null)`);
    expect(await auditCount(t, 'access.strict_off_cancelled')).toBe(1);
    const [none] = (await asApp(t, sql`insert into access_mode_proposals (tenant_id, proposed_by) values (${t}::uuid, ${a.id}::uuid) returning id`)).rows as { id: string }[];
    await expect(asApp(t, sql`select agh_access_mode_close(${none.id}::uuid, ${a.id}::uuid, 'released', null)`)).rejects.toThrow(/la libera solo chi/);
    await asApp(t, sql`select agh_access_mode_close(${none.id}::uuid, ${a.id}::uuid, 'cancelled', null)`);
    const [ok] = (await asApp(t, sql`insert into access_mode_proposals (tenant_id, proposed_by, release_at, proposed_at) values (${t}::uuid, ${a.id}::uuid, now() - interval '1 day', now() - interval '4 days') returning id`)).rows as { id: string }[];
    await ageProposal(ok.id);
    await asApp(t, sql`select agh_access_mode_close(${ok.id}::uuid, ${a.id}::uuid, 'released', null)`);
    expect(await strictOf(t)).toBe(false);
    expect((await q(`select after->>'via' as via from audit_events where tenant_id = $1 and action = 'access.strict_disabled'`, [t]))[0].via).toBe('after_wait');
    // la scadenza la scrive il database, con l'evento
    await asApp(t, sql`select agh_set_strict_access(true, ${a.id}::uuid, null)`);
    await q(`insert into access_mode_proposals (tenant_id, proposed_by, proposed_at) values ($1, $2, now() - interval '30 days')`, [t, a.id]);
    const n = await asApp(t, sql`select agh_access_mode_expire(now() - interval '14 days') as n`);
    expect(Number((n.rows[0] as { n: number }).n)).toBe(1);
    expect(await auditCount(t, 'access.strict_off_expired')).toBe(1);
  });

  it('accendere dal database richiede un amministratore attivo e scrive l’evento (una sola volta, anche dall’API)', async () => {
    const t = await tenant('accendi', false);
    const a = await person(t, 'Ada Amministra', 'access_admin', { admin: true });
    const o = await person(t, 'Omar Ordinario', 'procurement');
    await expect(asApp(t, sql`select agh_set_strict_access(true, ${o.id}::uuid, null)`)).rejects.toThrow(/amministratore/);
    const r = await req('PUT', '/access-governance', { ...(await login(a.email)), body: { strict: true } });
    expect(r.status, r.raw).toBe(200);
    expect(await auditCount(t, 'access.strict_enabled')).toBe(1);
    expect((await q(`select after->>'writtenBy' as w from audit_events where tenant_id = $1 and action = 'access.strict_enabled'`, [t]))[0].w).toBe('agh_set_strict_access');
  });
});

describe('R28-2: alla riaccensione i collegamenti aperti di chi governa o amministra si revocano', () => {
  it('invito di un CAIO e reimpostazione di un amministratore coniati a opzione spenta non valgono più; quelli di chi non governa restano', async () => {
    const t = await tenant('collegamenti', false);
    const a = await person(t, 'Ada Amministra', 'access_admin', { admin: true });
    const s = await login(a.email);
    const caio = await req('POST', '/users', { ...s, body: { name: 'Carlo Caio', email: `carlo.caio.${seq}@modo30.example`, role: 'caio' } });
    expect(caio.status, caio.raw).toBe(201);
    const adm = await person(t, 'Bea Amministra', 'security', { admin: true });
    const bea = await req('POST', `/users/${adm.id}/invite`, { ...(await login(a.email)), body: {} });
    expect(bea.status, bea.raw).toBe(200);
    const ord = await req('POST', '/users', { ...(await login(a.email)), body: { name: 'Pia Acquisti', email: `pia.${seq}@modo30.example`, role: 'procurement' } });
    expect(ord.status, ord.raw).toBe(201);
    const on = await req('PUT', '/access-governance', { ...(await login(a.email)), body: { strict: true } });
    expect(on.status, on.raw).toBe(200);
    expect((await q(`select after->>'linksRevoked' as n from audit_events where tenant_id = $1 and action = 'access.strict_enabled'`, [t]))[0].n).toBe('2');
    expect((await req('POST', '/auth/password/reset', { body: { token: tokenOf(caio.body.link), newPassword: 'Pioggia-Verde-Lenta-8841!' } })).status).not.toBe(204);
    expect((await req('POST', '/auth/password/reset', { body: { token: tokenOf(bea.body.link), newPassword: 'Pioggia-Verde-Lenta-8842!' } })).status).not.toBe(204);
    expect((await req('POST', '/auth/password/reset', { body: { token: tokenOf(ord.body.link), newPassword: 'Pioggia-Verde-Lenta-8843!' } })).status).toBe(204);
  });
});

describe('R28-3: le proposte di chi ha una richiesta di disattivazione in attesa sono sospese', () => {
  it(`${ACTS.proposerDisablePending}: spegnimento → 409 ROLE_PROPOSER_DISABLE_PENDING finché la richiesta è aperta; annullata, torna confermabile (spenta: ${expectedOff('proposerDisablePending').outcome})`, async () => {
    const t = await tenant('sospesa-off', true);
    const p = await person(t, 'Paola Propone', 'access_admin', { admin: true });
    const b = await person(t, 'Bruno Amministra', 'security', { admin: true });
    const f = await person(t, 'Franca Vertice', 'board');
    const off = await req('PUT', '/access-governance', { ...(await login(p.email)), body: { strict: false, rationale: 'Organizzazione piccola' } });
    expect(off.status, off.raw).toBe(202);
    const d = await req('POST', `/users/${p.id}/disable`, { ...(await login(b.email)), body: { rationale: 'Comportamento anomalo da verificare' } });
    expect(d.status, d.raw).toBe(202);
    const [dp] = await q(`select id from role_proposals where tenant_id = $1 and kind = 'disable' and status = 'pending' and target_user_id = $2`, [t, p.id]);
    const fs = await login(f.email);
    const st = await req('GET', '/access-governance', fs);
    expect(st.body.pendingOff).toMatchObject({ suspended: true, canConfirm: false });
    const c = await req('POST', `/access-governance/proposals/${off.body.proposal.id}/confirm`, { ...fs, body: {} });
    expect([c.status, c.body.error?.code], c.raw).toEqual([409, 'ROLE_PROPOSER_DISABLE_PENDING']);
    expect(await strictOf(t)).toBe(true);
    // la richiesta di disattivazione è annullata da chi l'ha fatta: la proposta torna confermabile
    expect((await req('POST', `/role-proposals/${dp.id}/cancel`, { ...(await login(b.email)), body: {} })).status).toBe(200);
    const fs2 = await login(f.email);
    expect((await req('GET', '/access-governance', fs2)).body.pendingOff).toMatchObject({ suspended: false, canConfirm: true });
    const ok = await req('POST', `/access-governance/proposals/${off.body.proposal.id}/confirm`, { ...fs2, body: {} });
    expect(ok.status, ok.raw).toBe(200);
    expect(await strictOf(t)).toBe(false);
  });

  it('nomina proposta da chi ha una richiesta di disattivazione in attesa: sospesa nella lista, conferma 409; respinta la richiesta, si conferma', async () => {
    const t = await tenant('sospesa-nomina', true);
    const p = await person(t, 'Paola Propone', 'access_admin', { admin: true });
    const b = await person(t, 'Bruno Amministra', 'security', { admin: true });
    const f = await person(t, 'Franca Vertice', 'board');
    const n = await req('POST', '/users', { ...(await login(p.email)), body: { name: 'Lia Compliance', email: `lia.${seq}@modo30.example`, role: 'compliance' } });
    expect(n.body.proposal?.status, n.raw).toBe('pending');
    const d = await req('POST', `/users/${p.id}/disable`, { ...(await login(b.email)), body: { rationale: 'Comportamento anomalo da verificare' } });
    expect(d.status, d.raw).toBe(202);
    const [dp] = await q(`select id from role_proposals where tenant_id = $1 and kind = 'disable' and status = 'pending' and target_user_id = $2`, [t, p.id]);
    const fs = await login(f.email);
    const item = (await req('GET', '/role-proposals', fs)).body.items.find((x: any) => x.id === n.body.proposal.id);
    expect(item).toMatchObject({ suspended: true, canConfirm: false });
    expect(item.waitingFor).toBeTruthy();
    const c = await req('POST', `/role-proposals/${n.body.proposal.id}/confirm`, { ...fs, body: {} });
    expect([c.status, c.body.error?.code], c.raw).toEqual([409, 'ROLE_PROPOSER_DISABLE_PENDING']);
    // Franca respinge la richiesta di disattivazione: la nomina torna confermabile
    const rj = await req('POST', `/role-proposals/${dp.id}/reject`, { ...(await login(f.email)), body: { rationale: 'Verificato: nessun problema' } });
    expect(rj.status, rj.raw).toBe(200);
    const ok = await req('POST', `/role-proposals/${n.body.proposal.id}/confirm`, { ...(await login(f.email)), body: {} });
    expect(ok.status, ok.raw).toBe(200);
  });
});

describe('R28-4: Compliance e auditor ricevono gli avvisi in entrambe le modalità', () => {
  it('spenta: nomina, disattivazione di chi governa, accensione dell’opzione', async () => {
    const t = await tenant('avvisi-off', false);
    const a = await person(t, 'Ada Amministra', 'access_admin', { admin: true });
    const l = await person(t, 'Laura Compliance', 'compliance');
    const u = await person(t, 'Ugo Auditor', 'auditor');
    const w = await person(t, 'Walter Vertice', 'board');
    const c = await req('POST', '/users', { ...(await login(a.email)), body: { name: 'Carlo Caio', email: `carlo.${seq}@modo30.example`, role: 'caio' } });
    expect(c.status, c.raw).toBe(201);
    for (const x of [l, u, w]) expect(await notified(x.id, 'role.appointed'), x.name).toBe(1);
    const d = await req('POST', `/users/${w.id}/disable`, { ...(await login(a.email)), body: { acknowledgeUncovered: true } });
    expect(d.status, d.raw).toBe(204);
    for (const x of [l, u]) expect(await notified(x.id, 'user.governance_disabled'), x.name).toBe(1);
    expect(await notified(w.id, 'user.governance_disabled')).toBe(0);
    expect((await req('PUT', '/access-governance', { ...(await login(a.email)), body: { strict: true } })).status).toBe(200);
    for (const x of [l, u]) expect(await notified(x.id, 'access.strict_enabled'), x.name).toBe(1);
  });

  it('accesa: proposta di nomina, proposta di spegnimento, spegnimento confermato', async () => {
    const t = await tenant('avvisi-on', true);
    const a = await person(t, 'Ada Amministra', 'access_admin', { admin: true });
    const f = await person(t, 'Franca Vertice', 'board');
    const l = await person(t, 'Laura Compliance', 'compliance');
    const u = await person(t, 'Ugo Auditor', 'auditor');
    const n = await req('POST', '/users', { ...(await login(a.email)), body: { name: 'Carlo Caio', email: `carlo.${seq}@modo30.example`, role: 'caio' } });
    expect(n.body.proposal?.status, n.raw).toBe('pending');
    for (const x of [l, u]) expect((await q(`select count(*)::int as n from notifications where user_id = $1`, [x.id]))[0].n, x.name).toBeGreaterThan(0);
    const off = await req('PUT', '/access-governance', { ...(await login(a.email)), body: { strict: false } });
    expect(off.status, off.raw).toBe(202);
    for (const x of [l, u]) expect(await notified(x.id, 'access.strict_off_proposed'), x.name).toBe(1);
    const c = await req('POST', `/access-governance/proposals/${off.body.proposal.id}/confirm`, { ...(await login(f.email)), body: {} });
    expect(c.status, c.raw).toBe(200);
    for (const x of [l, u]) expect(await notified(x.id, 'access.strict_disabled'), x.name).toBe(1);
  });
});

describe('installazione Docker: migrazioni automatiche solo sul database vuoto', () => {
  it('database di prova aggiornato: niente da applicare; il testo dell’aggiornamento chiede copia e comando esplicito', async () => {
    expect(await migrationState(TEST_ADMIN_DB)).toEqual({ empty: false, pending: [] });
    const text = UPDATE_TEXT(['0060_giro30_access_mode_db']);
    expect(text).toMatch(/copia di sicurezza/);
    expect(text).toMatch(/docker compose run --rm admin npm run db:migrate/);
  });
});
