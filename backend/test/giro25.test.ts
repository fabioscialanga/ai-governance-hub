/**
 * Giro 25 — T-232: chi riceve un potere di governo (ruolo, amministrazione, qualifica, riattivazione) e ha credenziali
 * passate da altre persone riceve credenziali NUOVE, consegnate a chi non è legato a chi l'ha nominato.
 * Punto 1 (azzeramento alla promozione), 2 (trasparenza della proposta), 3 («manca una persona ammessa»: chi completa è
 * parte), 4 (conferma dell'indirizzo), 5 (riattivazione e qualifiche), 6 (amministratore degli accessi da solo; proposta
 * scaduta non confermabile prima del giro automatico).
 *
 * I test condividono lo stato e girano in ordine.
 */
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
// chi conferma (Roberto nei dati di prova) non ha il secondo fattore: qui lo spegniamo (il caso acceso è in giro20-origins)
process.env.ROLE_CONFIRM_REQUIRE_MFA = 'false';
import type { FastifyInstance } from 'fastify';
import { freshApp, TEST_ADMIN_DB, TEST_DB, TENANT, USER } from './helpers.js';
import { DEMO_PASSWORD } from '../src/seed/auth-demo.js';
import { currentStep, totpAt } from '../src/auth/totp.js';
import { createDb, withTenant, type Db } from '../src/db/client.js';
import { createAdmin } from '../src/auth/create-admin.js';
import { handOverCredentials, CREDENTIALS_HANDOVER } from '../src/domain/credential-handover.js';
import { openDeciderMissing } from '../src/domain/decider-missing.js';
import { pickDecider } from '../src/domain/policy.js';
import { confirmersOf } from '../src/domain/role-governance.js';
import { referenceNow, setReferenceDate } from '../src/util/dates.js';

const EMAIL = { fserra: 'franco.serra@alfa.example', roberto: 'roberto.lombardi@alfa.example', paolo: 'paolo.greco@alfa.example' };
const R = 'Motivazione di prova sufficientemente lunga per la nomina.';
const PW1 = 'Scelta-da-chi-crea-2026!';
const PW2 = 'Scelta-dalla-persona-2026!';

let app: FastifyInstance;
let admin: pg.Pool;
let appDb: { db: Db; pool: pg.Pool };
const q = async (text: string, params: unknown[] = []) => (await admin.query(text, params)).rows;
const inT = <T>(tenant: string, fn: (tx: any) => Promise<T>) => withTenant(appDb.db, tenant, fn);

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
  expect(line, `cookie di sessione atteso: ${r.raw}`).toBeTruthy();
  return line!.split(';')[0];
};
async function session(cookie: string): Promise<Sess> {
  return { cookie, csrf: (await req('GET', '/auth/session', { cookie })).body.csrfToken as string };
}
/** Tentativo di accesso con password (secondo fattore attivato al volo se il ruolo lo richiede). */
async function tryLogin(email: string, password: string): Promise<Res & { sess?: Sess }> {
  await q('delete from auth_throttle');
  const r = await req('POST', '/auth/login', { body: { email, password } });
  if (r.body?.status === 'mfa_setup_required') {
    const setup = await req('POST', '/auth/mfa/setup', { body: { challengeId: r.body.challengeId } });
    const en = await req('POST', '/auth/mfa/enable', { body: { challengeId: r.body.challengeId, code: totpAt(setup.body.secret, currentStep() - 1) } });
    expect(en.status, en.raw).toBe(200);
    return { ...en, sess: await session(cookieOf(en)) };
  }
  return r.status === 200 && r.body?.status === 'ok' ? { ...r, sess: await session(cookieOf(r)) } : r;
}
async function login(email: string, userId: string, password = DEMO_PASSWORD): Promise<Sess> {
  await q(`update auth_accounts set mfa_secret_enc = null, mfa_enabled_at = null, mfa_last_step = null where user_id = $1`, [userId]);
  const r = await tryLogin(email, password);
  expect(r.sess, r.raw).toBeTruthy();
  return r.sess!;
}
const fserra = () => login(EMAIL.fserra, USER.fserra);
const paolo = async () => (await samePassword(USER.paolo), login(EMAIL.paolo, USER.paolo));
const roberto = () => login(EMAIL.roberto, USER.roberto);
const tokenOf = (link: string) => link.split('/').pop()!;
const setPassword = (link: string, pw: string, activationCode?: string) => req('POST', '/auth/password/reset', { body: { token: tokenOf(link), newPassword: pw, ...(activationCode ? { activationCode } : {}) } });
const samePassword = (userId: string) =>
  q(`update auth_accounts set password_hash = (select password_hash from auth_accounts where user_id = $2), must_change_password = false where user_id = $1`, [userId, USER.fserra]);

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
beforeEach(async () => {
  await q('delete from auth_throttle');
});

/* ------------------------------------------------------------------------------------------- punti 1 e 2 */
describe('T-232 punti 1-2: promozione di una persona con il collegamento tornato a chi l’ha creata', () => {
  let aldo = '';
  let aldoSess: Sess;
  let proposalId = '';
  let newLink = '';

  it('Franco crea Aldo (Security): il collegamento torna a Franco, che sceglie la password; Aldo entra', async () => {
    const r = await req('POST', '/users', { ...(await fserra()), body: { name: 'Aldo Arduini', email: 'aldo.arduini@alfa.example', role: 'security' } });
    expect(r.status, r.raw).toBe(201);
    expect(r.body.deliveredTo).toBe('inviter');
    aldo = r.body.user.id;
    expect((await setPassword(r.body.link, PW1)).status).toBe(204);
    expect((await q(`select credentials_source from auth_accounts where user_id = $1`, [aldo]))[0].credentials_source).toBe('returned');
    aldoSess = (await tryLogin('aldo.arduini@alfa.example', PW1)).sess!;
    expect(aldoSess).toBeTruthy();
  });

  it('proposta di amministrazione: chi conferma legge chi l’ha creata e quando, chi ha avuto il collegamento, e-mail non confermata, azzeramento e a chi va il collegamento nuovo', async () => {
    const p = await req('POST', `/users/${aldo}/admin`, { ...(await fserra()), body: { admin: true, rationale: R } });
    expect(p.status, p.raw).toBe(202);
    proposalId = p.body.proposal.id;
    const list = await req('GET', '/role-proposals', await roberto());
    const item = list.body.items.find((x: any) => x.id === proposalId);
    expect(item?.canConfirm, JSON.stringify(item).slice(0, 600)).toBe(true);
    expect(item.credentials).toMatchObject({ createdByName: 'Franco Serra', emailConfirmed: false, resetOnConfirm: true, newLinkTo: 'confirmer' });
    expect(item.credentials.createdAt).toBeTruthy();
    expect(item.credentials.linkReceivedBy.map((x: any) => x.name)).toContain('Franco Serra');
    expect(item.credentials.sentence).toMatch(/Creata da Franco Serra il \d{4}-\d\d-\d\d/);
    expect(item.credentials.sentence).toMatch(/Indirizzo e-mail scelto da Franco Serra, NON confermato dalla persona/);
    expect(item.credentials.sentence).toMatch(/saranno azzerate .* a chi conferma, che lo consegna di persona: mai a chi propone/);
    const notes = await q(`select body from notifications where user_id = $1 and body like '%saranno azzerate%' order by created_at desc limit 1`, [USER.roberto]);
    expect(notes.length, 'la notifica a chi conferma lo dice in parole').toBe(1);
  });

  it('Roberto conferma: password, secondo fattore e sessioni di Aldo azzerati nella stessa transazione; collegamento nuovo a Roberto, mai a Franco', async () => {
    const c = await req('POST', `/role-proposals/${proposalId}/confirm`, { ...(await roberto()), body: {} });
    expect(c.status, c.raw).toBe(200);
    expect(c.body.credentialHandover).toMatchObject({ reset: true, deliveredTo: 'confirmer' });
    expect(c.body.credentialHandover.heldBy.join(' ')).toMatch(/Franco Serra/);
    newLink = c.body.credentialHandover.link;
    expect(newLink).toMatch(/\/password\/imposta\//);
    const [acc] = await q(`select password_hash, mfa_secret_enc, credentials_handover_at, is_admin from auth_accounts where user_id = $1`, [aldo]);
    expect(acc).toMatchObject({ password_hash: null, mfa_secret_enc: null, is_admin: true });
    expect(acc.credentials_handover_at).toBeTruthy();
    // la vecchia sessione e la password scelta da Franco non valgono più
    expect((await req('GET', '/me', aldoSess)).status).toBe(401);
    expect((await tryLogin('aldo.arduini@alfa.example', PW1)).sess).toBeUndefined();
    // chi ha ricevuto il collegamento nuovo ne è origine; l'evento è nel registro
    expect(await q(`select 1 from account_origins where user_id = $1 and origin_user_id = $2 and kind = 'link_delivered'`, [aldo, USER.roberto])).toHaveLength(1);
    expect(await q(`select 1 from audit_events where entity_id = $1 and action = 'auth.credentials_handover'`, [aldo])).toHaveLength(1);
    // finché non reimposta, non è una seconda persona né chi decide
    const conf = await inT(TENANT.alfa, (tx) => confirmersOf(tx, TENANT.alfa, USER.paolo, USER.elena));
    expect(conf.map((x) => x.id)).not.toContain(aldo);
    const users = (await req('GET', '/users', await fserra())).body as any[];
    expect(users.find((u) => u.id === aldo)).toMatchObject({ credentialsHandoverPending: true });
  });

  it('Aldo usa il collegamento nuovo: entra con la sua password, l’azzeramento è chiuso e l’indirizzo si può confermare', async () => {
    // giro 27 (T-235): il collegamento da solo non basta; il codice lo legge una volta chi ha proposto (Franco)
    const alone = await setPassword(newLink, PW2);
    expect([alone.status, alone.body.error?.code]).toEqual([400, 'ACTIVATION_CODE_REQUIRED']);
    const code = await req('POST', `/role-proposals/${proposalId}/activation-code`, { ...(await fserra()), body: {} });
    expect(code.status, code.raw).toBe(200);
    expect((await setPassword(newLink, PW2, code.body.code)).status).toBe(204);
    const [acc] = await q(`select credentials_source, credentials_handover_at from auth_accounts where user_id = $1`, [aldo]);
    expect(acc).toMatchObject({ credentials_source: 'handover', credentials_handover_at: null });
    const s = await login('aldo.arduini@alfa.example', aldo, PW2);
    const c = await req('POST', '/me/email/confirm', { ...s, body: {} });
    expect(c.status, c.raw).toBe(200);
    // le credenziali ora sono sue: nel registro delle persone nessuno le ha avute in mano
    const users = (await req('GET', '/users', await fserra())).body as any[];
    expect(users.find((u) => u.id === aldo)).toMatchObject({ credentialsHandoverPending: false, credentialsHeldBy: null });
  });
});

/* ------------------------------------------------------------------------------- punto 5: riattivazione, qualifiche */
describe('T-232 punto 5: altri punti in cui un account guadagna potere', () => {
  let bice = '';
  let carla = '';

  it('riattivazione di un amministratore con credenziali passate da Franco: azzerate, nessun collegamento a chi riattiva, attività ai ruoli di governo liberi', async () => {
    const a = await fserra();
    const r = await req('POST', '/users', { ...a, body: { name: 'Bice Bassi', email: 'bice.bassi@alfa.example', role: 'security' } });
    expect(r.status, r.raw).toBe(201);
    bice = r.body.user.id;
    expect((await setPassword(r.body.link, PW1)).status).toBe(204);
    // account precedente al giro 25: amministratore, poi disattivato
    await q(`update auth_accounts set is_admin = true, disabled_at = now() where user_id = $1`, [bice]);
    // giro 28 (T-237): riattivare chi amministra vuole due persone — Franco propone, Roberto conferma
    const en = await req('POST', `/users/${bice}/enable`, { ...a, body: {} });
    expect(en.status, en.raw).toBe(202);
    expect(en.body.proposal).toMatchObject({ kind: 'enable', status: 'pending' });
    const ok = await req('POST', `/role-proposals/${en.body.proposal.id}/confirm`, { ...(await roberto()), body: {} });
    expect(ok.status, ok.raw).toBe(200);
    const [acc] = await q(`select password_hash, credentials_handover_at from auth_accounts where user_id = $1`, [bice]);
    expect(acc.password_hash).toBeNull();
    expect(acc.credentials_handover_at).toBeTruthy();
    const [t] = await q(`select id, assignee_id, category from tasks where resolves_condition = $1 and status = 'open'`, [`credentials:${bice}`]);
    expect(t).toMatchObject({ assignee_id: null, category: CREDENTIALS_HANDOVER });
    const notes = (await q(`select user_id, urgent from notifications where event = 'auth.credentials_handover' and link_id = $1`, [t.id])).map((n: any) => n.user_id);
    expect(notes).toContain(USER.roberto);
    expect(notes).not.toContain(USER.fserra);
    const todo = (await req('GET', '/tasks?filter=todo&limit=200', await roberto())).body as any[];
    expect(todo.some((x) => x.id === t.id), 'tra le cose da fare del vertice').toBe(true);
  });

  it('qualifica o altro potere senza seconda persona: il collegamento nuovo non lo prende chi è legato (409 HANDOVER_LINK_NOT_YOURS); lo prende un amministratore libero', async () => {
    const a = await fserra();
    const r = await req('POST', '/users', { ...a, body: { name: 'Carla Caruso', email: 'carla.caruso@alfa.example', role: 'procurement' } });
    expect(r.status, r.raw).toBe(201);
    carla = r.body.user.id;
    const h = await inT(TENANT.alfa, (tx) => handOverCredentials(tx, { userId: USER.fserra, tenantId: TENANT.alfa, role: 'caio', name: 'Franco Serra' } as any, { id: carla, name: 'Carla Caruso' }, { proposerId: USER.fserra, confirmerId: null, what: 'Designazione DPO di Carla Caruso' }));
    expect(h).toMatchObject({ reset: true, deliverTo: null });
    expect(h.taskId).toBeTruthy();
    // giro 28 (T-239): senza un amministratore libero lo può chiedere anche Franco (legato): proposta, terrà solo il codice
    const alone = await req('POST', `/users/${carla}/invite`, { ...a, body: {} });
    expect([alone.status, alone.body.status], alone.raw).toEqual([200, 'pending_confirmation']);
    expect((await req('POST', `/role-proposals/${alone.body.proposal.id}/cancel`, { ...(await fserra()), body: { rationale: 'Lo chiede un amministratore libero' } })).status).toBe(200);
    await q(`update auth_accounts set is_admin = true where user_id = $1`, [USER.paolo]);
    // con un amministratore libero (Paolo) Franco riceve 409 con il suo nome
    const no = await req('POST', `/users/${carla}/invite`, { ...(await fserra()), body: {} });
    expect([no.status, no.body.error?.code], no.raw).toEqual([409, 'HANDOVER_LINK_NOT_YOURS']);
    expect(no.body.error.details.freeAdmins.map((x: any) => x.id)).toContain(USER.paolo);
    // giro 27 (T-235): l'amministratore libero non riceve più il collegamento da solo — propone, una seconda persona
    // conferma e riceve il collegamento, chi ha proposto legge il codice
    const pr = await req('POST', `/users/${carla}/invite`, { ...(await paolo()), body: {} });
    expect(pr.status, pr.raw).toBe(200);
    expect(pr.body.status).toBe('pending_confirmation');
    expect(pr.body.proposal.kind).toBe('invite');
    expect(pr.body.proposal.credentials).toMatchObject({ newLinkTo: 'confirmer', codeTo: 'proposer' });
    expect(pr.body.link ?? null).toBeNull();
    const cf = await req('POST', `/role-proposals/${pr.body.proposal.id}/confirm`, { ...(await roberto()), body: {} });
    expect(cf.status, cf.raw).toBe(200);
    expect(cf.body.credentialHandover.activationCode).toMatchObject({ via: 'proposer' });
    const code = await req('POST', `/role-proposals/${pr.body.proposal.id}/activation-code`, { ...(await paolo()), body: {} });
    expect(code.status, code.raw).toBe(200);
    expect((await setPassword(cf.body.credentialHandover.link, PW2, code.body.code)).status).toBe(204);
    const [t] = await q(`select status, outcome from tasks where id = $1`, [h.taskId]);
    expect(t).toMatchObject({ status: 'cancelled', outcome: 'credentials_restored' });
  });
});

describe('T-232: chi aspetta il collegamento nuovo non riceve attività (presa visione delle sperimentazioni)', () => {
  it('Compliance con le credenziali azzerate (primo per nome) → la presa visione va a un’altra persona', async () => {
    const [u] = await q(`insert into users (tenant_id, name, email, role) values ($1, 'Aaaa Attesa', 'aaaa.attesa@alfa.example', 'compliance') returning id`, [TENANT.alfa]);
    await q(`insert into auth_accounts (user_id, tenant_id, email_normalized, credentials_handover_at) values ($1, $2, 'aaaa.attesa@alfa.example', now())`, [u.id, TENANT.alfa]);
    const c = await req('POST', '/systems', { ...(await samePassword(USER.marco), await login('marco.rinaldi@alfa.example', USER.marco)), body: { name: '[TEST] pilota giro 25', lifecycleStatus: 'pilot', pilotEndsOn: '2027-01-10' } });
    expect(c.status, c.raw).toBe(201);
    const [t] = await q(`select assignee_id from tasks where category = 'pilot_review' and system_id = $1`, [c.body.id]);
    expect(t.assignee_id).toBeTruthy();
    expect(t.assignee_id).not.toBe(u.id);
  });
});

/* -------------------------------------------------------------------------- punto 3: chi completa è parte */
describe('T-232 punto 3: chi completa «manca una persona ammessa» diventa parte della decisione', () => {
  it('la nuova scelta esclude chi completa e le sue creature; nessuno ammesso → 200 e attività «manca» nuova non sua', async () => {
    const [cesare] = await q(`insert into users (tenant_id, name, email, role) values ($1, 'Cesare Creatura', 'cesare.creatura@alfa.example', 'caio') returning id`, [TENANT.alfa]);
    await q(`insert into account_origins (tenant_id, user_id, origin_user_id, kind) values ($1, $2, $3, 'create')`, [TENANT.alfa, cesare.id, USER.paolo]);
    const [dec] = await q(
      `insert into tasks (tenant_id, kind, category, module, title, status, due_date, allowed_actions, gate, effects)
       values ($1, 'decision', 'module_change', 'registry', '[TEST] decisione giro 25', 'open', '2027-01-30', '["approve","reject"]', '[]', '[]') returning id`,
      [TENANT.alfa],
    );
    const parties = new Map<string, string>([[USER.fserra, 'chiede la decisione']]);
    // senza la regola del giro 25 la scelta cadrebbe sulla creatura di chi completa
    const before = await inT(TENANT.alfa, (tx) => pickDecider(tx, TENANT.alfa, { roles: ['caio'], parties }));
    expect(before.userId).toBe(cesare.id);
    const missingId = (await inT(TENANT.alfa, (tx) =>
      openDeciderMissing(tx, TENANT.alfa, { id: dec.id, title: '[TEST] decisione giro 25', category: 'module_change' }, { userId: null, mode: 'none', boardFallback: false, need: 'un CAIO', why: 'prova' }, { roles: ['caio'], parties, what: 'Prova giro 25' }),
    ))!;
    const [m] = await q(`select assignee_id from tasks where id = $1`, [missingId]);
    expect(m.assignee_id).toBe(USER.paolo);
    const r = await req('POST', `/tasks/${missingId}/complete`, { ...(await paolo()), body: {} });
    expect(r.status, r.raw).toBe(200);
    const [d] = await q(`select assignee_id, decision_parties from tasks where id = $1`, [dec.id]);
    expect(d.assignee_id).toBeNull();
    expect((d.decision_parties as [string, string][]).map((x) => x[0])).toEqual(expect.arrayContaining([USER.fserra, USER.paolo]));
    const again = await q(`select id, assignee_id from tasks where resolves_condition = $1 and status = 'open'`, [`decider:${dec.id}`]);
    expect(again).toHaveLength(1);
    expect(again[0].id).not.toBe(missingId);
    expect([USER.paolo, cesare.id]).not.toContain(again[0].assignee_id);
  });
});

/* -------------------------------------------------------------------------- punto 4: conferma dell'indirizzo */
describe('T-232 punto 4: la conferma dell’indirizzo da una sessione nata da un collegamento tornato non conta', () => {
  it('collegamento tornato a chi crea → 409 EMAIL_NOT_CONFIRMABLE; l’indirizzo resta non confermato', async () => {
    const r = await req('POST', '/users', { ...(await fserra()), body: { name: 'Dora Dini', email: 'dora.dini@alfa.example', role: 'procurement' } });
    expect(r.status, r.raw).toBe(201);
    expect((await setPassword(r.body.link, PW1)).status).toBe(204);
    const s = (await tryLogin('dora.dini@alfa.example', PW1)).sess!;
    const c = await req('POST', '/me/email/confirm', { ...s, body: {} });
    expect([c.status, c.body.error?.code]).toEqual([409, 'EMAIL_NOT_CONFIRMABLE']);
    expect((await req('GET', '/me', s)).body.emailConfirmed).toBe(false);
  });
});

/* -------------------------------------------------------------------------- punto 6 */
describe('T-232 punto 6: proposta scaduta; amministratore degli accessi da solo', () => {
  it('una proposta oltre il termine non si conferma, anche prima del giro automatico (409 ROLE_PROPOSAL_DECIDED)', async () => {
    const [dora] = await q(`select id from users where email = 'dora.dini@alfa.example'`);
    const p = await req('POST', `/users/${dora.id}/role`, { ...(await fserra()), body: { role: 'compliance', rationale: R } });
    expect(p.status, p.raw).toBe(202);
    expect(p.body.proposal?.id, p.raw).toBeTruthy();
    // 15 giorni dopo (termine 14), prima che giri il lavoro automatico
    const ref = referenceNow();
    setReferenceDate(new Date(ref.getTime() + 15 * 86_400_000).toISOString().slice(0, 10));
    try {
      const c = await req('POST', `/role-proposals/${p.body.proposal.id}/confirm`, { ...(await roberto()), body: {} });
      expect([c.status, c.body.error?.code], c.raw).toEqual([409, 'ROLE_PROPOSAL_DECIDED']);
    } finally {
      setReferenceDate(ref.toISOString().slice(0, 10));
    }
    expect((await q(`select role::text as role from users where id = $1`, [dora.id]))[0].role).toBe('procurement');
  });

  it('organizzazione nuova con il solo amministratore degli accessi: il primo vertice nasce in attesa ma il collegamento NON si libera ad Ada; percorso dichiarato: il vertice creato dal comando di primo avvio (nessuna origine) conferma e consegna di persona', async () => {
    const [g] = await q(`insert into tenants (name, expected_ai_systems, strict_access_governance) values ('Gamma prova giro 25', 1, true) returning id`);
    const gamma = g.id as string;
    await createAdmin(TEST_ADMIN_DB, { tenant: gamma, email: 'ada.accessi@gamma.example', name: 'Ada Accessi' });
    const [ada] = await q(`select id from users where email = 'ada.accessi@gamma.example'`);
    await samePassword(ada.id);
    const s = await login('ada.accessi@gamma.example', ada.id);
    const r = await req('POST', '/users', { ...s, body: { name: 'Bea Vertice', email: 'bea.vertice@gamma.example', role: 'board' } });
    expect(r.status, r.raw).toBe(201);
    expect(r.body).toMatchObject({ noSecondPerson: true, link: null });
    const inv = r.body.proposal;
    expect(inv, r.raw).toBeTruthy();
    // nessuna seconda persona: nessuna liberazione dopo l'attesa (Ada non avrà mai il collegamento del vertice)
    expect(inv.releaseAt).toBeNull();
    expect(inv.confirmers).toEqual([]);
    expect(inv.waitingFor.todo).toMatch(/nomina un amministratore degli accessi o un membro del vertice/);
    const no = await req('POST', `/role-proposals/${inv.id}/confirm`, { ...s, body: {} });
    expect(no.status).toBe(403);
    const [bea] = await q(`select id from users where email = 'bea.vertice@gamma.example'`);
    expect((await q(`select password_hash from auth_accounts where user_id = $1`, [bea.id]))[0].password_hash).toBeNull();
    // il vertice nato così non conferma le proposte di Ada (legato per origine)
    const [x] = await q(`insert into users (tenant_id, name, email, role) values ($1, 'Xeno Prova', 'xeno.prova@gamma.example', 'procurement') returning id`, [gamma]);
    expect((await inT(gamma, (tx) => confirmersOf(tx, gamma, ada.id, x.id))).map((c) => c.id)).not.toContain(bea.id);
    // percorso dichiarato: chi gestisce il server crea il primo vertice con il comando di primo avvio (collegamento monouso
    // in console, consegnato di persona; nessuna origine verso Ada; avviso «ruolo di governo e amministrazione»)
    const boot = await createAdmin(TEST_ADMIN_DB, { tenant: gamma, email: 'bruno.vertice@gamma.example', name: 'Bruno Vertice', role: 'board' });
    expect(boot.originWarning).toBeTruthy();
    const [bruno] = await q(`select id from users where email = 'bruno.vertice@gamma.example'`);
    expect(await q(`select 1 from account_origins where user_id = $1`, [bruno.id])).toHaveLength(0);
    expect((await inT(gamma, (tx) => confirmersOf(tx, gamma, ada.id, bea.id))).map((c) => c.id)).toContain(bruno.id);
    await samePassword(bruno.id);
    const c = await req('POST', `/role-proposals/${inv.id}/confirm`, { ...(await login('bruno.vertice@gamma.example', bruno.id)), body: {} });
    expect(c.status, c.raw).toBe(200);
    expect(c.body.deliveredTo).toBe('confirmer');
    expect(c.body.link).toBeTruthy();
    // giro 28 (T-236): consegna a conoscenza divisa — Bruno ha il collegamento, Ada (che ha proposto) il codice
    expect(c.body.credentialHandover).toMatchObject({ reset: false, deliveredTo: 'confirmer', activationCode: { required: true, via: 'proposer' } });
    const held = (await q(`select origin_user_id, kind from account_origins where user_id = $1 order by kind`, [bea.id])).map((o: any) => `${o.origin_user_id === ada.id ? 'ada' : o.origin_user_id === bruno.id ? 'bruno' : '?'}:${o.kind}`).sort();
    expect(held).toEqual(['ada:appointment', 'ada:create', 'ada:link_delivered', 'bruno:link_delivered']);
    expect(held).not.toContain('ada:recovery_after_wait');
    // registro delle persone: chi altro ha avuto in mano le credenziali del vertice
    const users = (await req('GET', '/users', await login('ada.accessi@gamma.example', ada.id))).body as any[];
    expect(users.find((u) => u.id === bea.id)?.credentialsHeldBy).toEqual(expect.arrayContaining(['Ada Accessi', 'Bruno Vertice']));
  });
});
