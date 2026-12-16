/**
 * Giro 24 — ventitreesima riprova di sicurezza (docs/sicurezza/06-verifica-owasp.md §0):
 * - T-230: amministratore degli accessi SENZA ruolo di governo (`access_admin`): primo avvio, solo gestione degli accessi,
 *   le sue origini non bloccano nessuno; avviso a chi amministra con anche un ruolo; `decider_missing` senza destinatario
 *   arriva a tutti i ruoli di governo come avviso urgente;
 * - T-231: finché la persona non conferma il proprio indirizzo, un collegamento per e-mail fa origine verso chi l'ha scelto;
 * - voce 3: tetto degli inviti configurato dall'ambiente, 429 al superamento (dalla rotta vera);
 * - voce 4: le letture non scrivono (sperimentazioni scadute nel giro automatico).
 *
 * I test condividono lo stato e girano in ordine.
 */
import { vi } from 'vitest';
// voce 3: il tetto si legge dall'ambiente al caricamento del modulo (qui 4, prima di costruire l'app)
const prevCap = vi.hoisted(() => {
  const p = process.env.INVITE_LIMIT_PER_ADMIN_HOUR;
  process.env.INVITE_LIMIT_PER_ADMIN_HOUR = '4';
  return p;
});
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { call, freshApp, TEST_ADMIN_DB, TEST_DB, TENANT, USER } from './helpers.js';
import { DEMO_PASSWORD } from '../src/seed/auth-demo.js';
import { currentStep, totpAt } from '../src/auth/totp.js';
import { createDb, withTenant, type Db } from '../src/db/client.js';
import { withOrigins } from '../src/domain/policy.js';
import { createAdmin } from '../src/auth/create-admin.js';
import { ADMIN_ORIGIN_WARNING } from '../src/domain/admin-warning.js';
import { NO_OWNER_TODO, openDeciderMissing } from '../src/domain/decider-missing.js';
import { originForUnconfirmedEmail } from '../src/email/outbox.js';
import { INVITE_LIMIT_PER_ADMIN_HOUR } from '../src/domain/role-governance.js';
import { setReferenceDate } from '../src/util/dates.js';

const EMAIL = { fserra: 'franco.serra@alfa.example' };

let app: FastifyInstance;
let admin: pg.Pool;
let appDb: { db: Db; pool: pg.Pool };
const q = async (text: string, params: unknown[] = []) => (await admin.query(text, params)).rows;
const inAlfa = <T>(fn: (tx: any) => Promise<T>) => withTenant(appDb.db, TENANT.alfa, fn);

type Res = { status: number; body: any; headers: Record<string, any>; raw: string };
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
  expect(line, `cookie di sessione atteso: ${r.raw}`).toBeTruthy();
  return line!.split(';')[0];
};
/** Accesso con password (secondo fattore attivato al volo se il ruolo lo richiede). */
async function login(email: string, userId: string) {
  await q(`update auth_accounts set mfa_secret_enc = null, mfa_enabled_at = null, mfa_last_step = null where user_id = $1`, [userId]);
  await q('delete from auth_throttle');
  const r = await req('POST', '/auth/login', { body: { email, password: DEMO_PASSWORD } });
  if (r.body?.status === 'mfa_setup_required') {
    const setup = await req('POST', '/auth/mfa/setup', { body: { challengeId: r.body.challengeId } });
    const en = await req('POST', '/auth/mfa/enable', { body: { challengeId: r.body.challengeId, code: totpAt(setup.body.secret, currentStep() - 1) } });
    expect(en.status, en.raw).toBe(200);
    const cookie = cookieOf(en);
    return { cookie, csrf: (await req('GET', '/auth/session', { cookie })).body.csrfToken as string };
  }
  expect(r.status, r.raw).toBe(200);
  const cookie = cookieOf(r);
  return { cookie, csrf: (await req('GET', '/auth/session', { cookie })).body.csrfToken as string };
}
/** Stessa password dimostrativa di Franco (per entrare con un account nuovo senza passare dal collegamento). */
const samePassword = (userId: string) =>
  q(`update auth_accounts set password_hash = (select password_hash from auth_accounts where user_id = $2), must_change_password = false where user_id = $1`, [userId, USER.fserra]);

beforeAll(async () => {
  app = await freshApp();
  admin = new pg.Pool({ connectionString: TEST_ADMIN_DB, max: 3 });
  appDb = createDb(TEST_DB);
}, 240_000);
afterAll(async () => {
  if (prevCap === undefined) delete process.env.INVITE_LIMIT_PER_ADMIN_HOUR;
  else process.env.INVITE_LIMIT_PER_ADMIN_HOUR = prevCap;
  setReferenceDate('2026-11-30');
  await appDb?.pool.end();
  await admin?.end();
  await app?.close();
});

describe('T-230 a: amministratore degli accessi senza ruolo di governo', () => {
  let aaId = '';
  let aa: { cookie: string; csrf: string };
  const AA_EMAIL = 'accessi.dedicato@alfa.example';

  it('il comando di primo avvio crea per difetto un `access_admin` (nessun avviso); con un ruolo di governo avvisa', async () => {
    const r = await createAdmin(TEST_ADMIN_DB, { tenant: TENANT.alfa, email: AA_EMAIL, name: 'Amministratore Accessi' });
    expect(r.role).toBe('access_admin');
    expect(r.originWarning).toBeNull();
    const [u] = await q(`select u.id, u.role::text as role, a.is_admin from users u join auth_accounts a on a.user_id = u.id where u.email = $1`, [AA_EMAIL]);
    expect(u).toMatchObject({ role: 'access_admin', is_admin: true });
    aaId = u.id;
    const g = await createAdmin(TEST_ADMIN_DB, { tenant: TENANT.alfa, email: 'capo.governo@alfa.example', name: 'Capo Governo', role: 'board' });
    expect(g.role).toBe('board');
    expect(g.originWarning).toBe(ADMIN_ORIGIN_WARNING);
  });

  it('gestisce persone e nomine; ogni pagina di governo → 403 ACCESS_ADMIN_ONLY (anche con l’accesso dimostrativo)', async () => {
    await samePassword(aaId);
    aa = await login(AA_EMAIL, aaId);
    const me = await req('GET', '/me', aa);
    expect(me.status, me.raw).toBe(200);
    expect(me.body.role).toBe('access_admin');
    expect((await req('GET', '/users', aa)).status).toBe(200);
    expect((await req('GET', '/role-proposals', aa)).status).toBe(200);
    expect((await req('GET', '/tasks?filter=todo', aa)).status).toBe(200);
    expect((await req('GET', '/notifications', aa)).status).toBe(200);
    for (const url of ['/systems', '/dashboard', '/incidents', '/audit-trail', '/modules']) {
      const r = await req('GET', url, aa);
      expect(r.status, `${url}: ${r.raw}`).toBe(403);
      expect(r.body.error.code).toBe('ACCESS_ADMIN_ONLY');
    }
    const p = await req('POST', '/systems', { ...aa, body: { name: 'Non dovrebbe nascere' } });
    expect(p.status).toBe(403);
    const demo = await call(app, 'GET', '/systems', aaId);
    expect(demo.status).toBe(403);
    expect(demo.body.error.code).toBe('ACCESS_ADMIN_ONLY');
  });

  it('crea una persona (nessun avviso sulle origini) e quella persona resta libera di decidere con tutti gli altri', async () => {
    const r = await req('POST', '/users', { ...aa, body: { name: 'Persona Creata Da Accessi', email: 'creata.accessi@alfa.example', role: 'procurement' } });
    expect(r.status, r.raw).toBe(201);
    expect(r.body.originWarning).toBeNull();
    const created = r.body.user.id as string;
    // le parti in causa di una richiesta della persona creata: lei e l'amministratore degli accessi, nessun altro
    const parties = await inAlfa((tx) => withOrigins(tx, TENANT.alfa, new Map([[created, 'chiede']])));
    expect([...parties.keys()].sort()).toEqual([created, aaId].sort());
    // e l'amministratore degli accessi non ha un ruolo che decide: nessuna decisione di governo può mancare per causa sua
    const [row] = await q(`select role::text as role from users where id = $1`, [aaId]);
    expect(row.role).toBe('access_admin');
  });

  it('le attività di governo non gli sono visibili (solo quelle affidate a lui)', async () => {
    const [t] = await q(`select id from tasks where tenant_id = $1 and status = 'open' and assignee_id <> $2 limit 1`, [TENANT.alfa, aaId]);
    const r = await req('GET', `/tasks/${t.id}`, aa);
    expect(r.status).toBe(404);
  });
});

describe('T-230 b: avviso a chi amministra con anche un ruolo di governo', () => {
  it('GET /users e POST /users portano `originWarning` per Franco (CAIO e amministratore)', async () => {
    const f = await login(EMAIL.fserra, USER.fserra);
    const list = await req('GET', '/users', f);
    expect(list.status, list.raw).toBe(200);
    const me = list.body.find((u: any) => u.id === USER.fserra);
    expect(me.originWarning).toBe(ADMIN_ORIGIN_WARNING);
    const other = list.body.find((u: any) => u.id === USER.laura);
    expect(other.originWarning).toBeNull();
    const c = await req('POST', '/users', { ...f, body: { name: 'Persona Creata Da Franco', email: 'creata.fserra@alfa.example', role: 'procurement' } });
    expect(c.status, c.raw).toBe(201);
    expect(c.body.originWarning).toBe(ADMIN_ORIGIN_WARNING);
    expect(c.body.originWarning).toMatch(/non potranno decidere sulle tue richieste per 12 mesi, e tu sulle loro/);
  });
});

describe('T-230 c: «manca una persona ammessa» senza destinatario non resta muta', () => {
  let missingId = '';
  it('nessun amministratore, vertice o CAIO fuori dalle parti → nessun assegnatario, avviso URGENTE a tutti i ruoli di governo con che cosa fare', async () => {
    const heads = await q(
      `select u.id from users u left join auth_accounts a on a.user_id = u.id where u.tenant_id = $1 and u.active and (u.role in ('caio', 'board') or coalesce(a.is_admin, false))`,
      [TENANT.alfa],
    );
    const [dec] = await q(
      `insert into tasks (tenant_id, kind, category, module, title, status, due_date, allowed_actions, gate, effects)
       values ($1, 'decision', 'module_change', 'registry', '[TEST] decisione senza nessuno ammesso', 'open', '2027-01-30', '["approve","reject"]', '[]', '[]') returning id`,
      [TENANT.alfa],
    );
    const parties = new Map<string, string>(heads.map((h: any) => [h.id, 'legato a chi chiede']));
    missingId = (await inAlfa((tx) =>
      openDeciderMissing(tx, TENANT.alfa, { id: dec.id, title: '[TEST] decisione senza nessuno ammesso', category: 'module_change' }, { userId: null, mode: 'none', boardFallback: false, need: 'un CAIO senza legami', why: 'tutti legati a chi chiede' }, { roles: ['caio'], parties, what: 'Prova senza destinatario' }),
    ))!;
    const [m] = await q(`select assignee_id, facts, note from tasks where id = $1`, [missingId]);
    expect(m.assignee_id).toBeNull();
    expect(m.note).toContain(NO_OWNER_TODO);
    expect(m.facts.some((f: any) => f.label === 'Che cosa fare')).toBe(true);
    const gov = await q(`select id from users where tenant_id = $1 and active and role in ('caio', 'board', 'compliance', 'auditor')`, [TENANT.alfa]);
    const notes = await q(`select user_id, urgent, body from notifications where link_id = $1 and event = 'task.decider_missing'`, [missingId]);
    expect(notes.length).toBe(gov.length);
    expect(new Set(notes.map((n: any) => n.user_id))).toEqual(new Set(gov.map((g: any) => g.id)));
    for (const n of notes) {
      expect(n.urgent).toBe(true);
      expect(n.body).toMatch(/amministratore degli accessi dedicato/);
      expect(n.body).toMatch(/tutti legati a chi chiede/);
    }
  });

  it('compare tra le cose da fare di Compliance, che la può completare (giro 25: 200 e attività «manca» nuova finché nessuno è ammesso, mai 403)', async () => {
    const todo = (await call(app, 'GET', '/tasks?filter=todo', USER.laura)).body;
    const t = todo.find((x: any) => x.id === missingId);
    expect(t, 'attività visibile a Compliance').toBeTruthy();
    expect((await call(app, 'GET', `/tasks/${missingId}`, USER.laura)).body.allowedActions).toContain('complete');
    const r = await call(app, 'POST', `/tasks/${missingId}/complete`, USER.laura, {});
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const [dec] = await q(`select resolves_condition from tasks where id = $1`, [missingId]);
    const again = await q(`select id, assignee_id from tasks where resolves_condition = $1 and status = 'open'`, [dec.resolves_condition]);
    expect(again.length).toBe(1);
    expect(again[0].id).not.toBe(missingId);
    expect(again[0].assignee_id).not.toBe(USER.laura);
    // un ruolo operativo no
    expect((await call(app, 'POST', `/tasks/${again[0].id}/complete`, USER.marco, {})).status).toBe(403);
  });
});

describe('T-231: indirizzo non confermato → il collegamento per e-mail fa origine verso chi l’ha scelto', () => {
  let uid = '';
  it('chi crea la persona ha scelto l’indirizzo; un collegamento per e-mail prima della conferma registra l’origine', async () => {
    const [u] = await q(`select u.id, a.email_chosen_by, a.email_confirmed_at from users u join auth_accounts a on a.user_id = u.id where u.email = 'creata.fserra@alfa.example'`);
    expect(u.email_chosen_by).toBe(USER.fserra);
    expect(u.email_confirmed_at).toBeNull();
    uid = u.id;
    // il registro delle origini è in sola aggiunta: si guarda la riga nuova
    expect(await q(`select 1 from account_origins where user_id = $1 and ref = 'email_unconfirmed'`, [uid])).toEqual([]);
    const chooser = await inAlfa((tx) => originForUnconfirmedEmail(tx, uid, 'reset'));
    expect(chooser).toBe(USER.fserra);
    const rows = await q(`select origin_user_id, kind, ref from account_origins where user_id = $1 and ref = 'email_unconfirmed'`, [uid]);
    expect(rows).toEqual([{ origin_user_id: USER.fserra, kind: 'credential_reset', ref: 'email_unconfirmed' }]);
  });

  it('account precedenti (senza chi ha scelto): vale chi ha creato la persona', async () => {
    await q(`update auth_accounts set email_chosen_by = null where user_id = $1`, [uid]);
    await q(`insert into account_origins (tenant_id, user_id, origin_user_id, kind, created_at) values ($1, $2, $3, 'create', '2025-01-01T10:00:00Z')`, [TENANT.alfa, uid, USER.laura]);
    expect(await inAlfa((tx) => originForUnconfirmedEmail(tx, uid, 'invite'))).toBe(USER.laura);
  });

  it('la persona conferma il proprio indirizzo (solo con un accesso vero): da lì nessuna origine', async () => {
    expect((await call(app, 'POST', '/me/email/confirm', uid, {})).status).toBe(403);
    await samePassword(uid);
    const s = await login('creata.fserra@alfa.example', uid);
    expect((await req('GET', '/me', s)).body.emailConfirmed).toBe(false);
    // giro 25 (T-232, punto 4): una sessione nata da un collegamento tornato a un'altra persona non conferma
    const no = await req('POST', '/me/email/confirm', { ...s, body: {} });
    expect([no.status, no.body.error?.code]).toEqual([409, 'EMAIL_NOT_CONFIRMABLE']);
    // giro 26 (T-233): conferma solo una sessione nata dal collegamento di consegna
    await q(`update auth_accounts set credentials_source = 'handover' where user_id = $1`, [uid]);
    const c = await req('POST', '/me/email/confirm', { ...s, body: {} });
    expect(c.status, c.raw).toBe(200);
    expect(c.body).toMatchObject({ emailConfirmed: true, alreadyConfirmed: false });
    expect((await req('GET', '/me', s)).body.emailConfirmed).toBe(true);
    const before = (await q(`select count(*)::int as n from account_origins where user_id = $1`, [uid]))[0].n;
    expect(await inAlfa((tx) => originForUnconfirmedEmail(tx, uid, 'reset'))).toBeNull();
    expect((await q(`select count(*)::int as n from account_origins where user_id = $1`, [uid]))[0].n).toBe(before);
    const [ev] = await q(`select action from audit_events where entity_id = $1 and action = 'auth.email_confirmed'`, [uid]);
    expect(ev).toBeTruthy();
  });
});

describe('voce 4: una lettura non scrive', () => {
  it('una sperimentazione scaduta resta tale nelle letture; la sospende il giro automatico', async () => {
    const c = await call(app, 'POST', '/systems', USER.marco, { name: '[TEST] pilota giro 24', lifecycleStatus: 'pilot', pilotEndsOn: '2027-01-10' });
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    setReferenceDate('2027-01-20');
    try {
      for (const url of ['/dashboard', '/systems', `/systems/${c.body.id}`, '/tasks?filter=todo']) expect((await call(app, 'GET', url, USER.fserra)).status).toBe(200);
      const [s1] = await q(`select lifecycle_status from ai_systems where id = $1`, [c.body.id]);
      expect(s1.lifecycle_status).toBe('pilot');
      const { runDeadlineJob } = await import('../src/jobs/deadlines.js');
      await runDeadlineJob(appDb.db, { tenantId: TENANT.alfa });
      const [s2] = await q(`select lifecycle_status from ai_systems where id = $1`, [c.body.id]);
      expect(s2.lifecycle_status).toBe('suspended');
      const [t] = await q(`select id from tasks where category = 'pilot_expired' and system_id = $1 and status = 'open'`, [c.body.id]);
      expect(t).toBeTruthy();
    } finally {
      setReferenceDate('2026-11-30');
    }
  });
});

describe('voce 3: tetto degli inviti dall’ambiente, 429 al superamento (rotta vera)', () => {
  it('INVITE_LIMIT_PER_ADMIN_HOUR=4: al quinto invito dell’ora → 429 INVITE_RATE_LIMITED con il tetto 4', async () => {
    expect(INVITE_LIMIT_PER_ADMIN_HOUR).toBe(4);
    const f = await login(EMAIL.fserra, USER.fserra);
    let ok = 0;
    let limited: Res | null = null;
    for (let i = 0; i < 6 && !limited; i++) {
      const r = await req('POST', '/users', { ...f, body: { name: `Invitata Tetto ${i}`, email: `tetto.${i}@alfa.example`, role: 'hr' } });
      if (r.status === 429) limited = r;
      else {
        expect(r.status, r.raw).toBe(201);
        ok++;
      }
    }
    expect(limited, 'il tetto scatta').toBeTruthy();
    expect(limited!.body.error).toMatchObject({ code: 'INVITE_RATE_LIMITED', details: { scope: 'admin', limit: 4, windowHours: 1 } });
    // Franco aveva già invitato una persona in questo file (T-230 b): 3 inviti passano, il quinto dell'ora no
    expect(ok).toBe(3);
  });
});
