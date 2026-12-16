/**
 * Giro 20 — ORIGINI degli account (T-215, T-216), credenziali di chi governa in due persone (T-218), modalità «nessuna
 * seconda persona» limitata (T-217) e debito: scadenza delle proposte, secondo fattore per chi conferma, testi delle
 * persone non toccati, `event_chain_progress` e `role_appointments` non scrivibili da agh_app, evento all'inserimento
 * (T-214), scansione: ogni atto per conto di un dovere passa dalla chiusura delle origini.
 *
 * I test condividono lo stato e girano in ordine.
 */
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
// giro 20: ROLE_CONFIRM_REQUIRE_MFA è acceso sempre; qui chi conferma (Roberto nei dati di prova) non ha il secondo fattore,
// quindi lo spegniamo esplicitamente. Il caso predefinito (acceso) è provato in giro20-origins.
process.env.ROLE_CONFIRM_REQUIRE_MFA = 'false';
import type { FastifyInstance } from 'fastify';
import { call, freshApp, SYSTEM, TEST_ADMIN_DB, TEST_DB, TEST_STORAGE, TENANT, USER } from './helpers.js';
import { DEMO_PASSWORD } from '../src/seed/auth-demo.js';
import { currentStep, totpAt } from '../src/auth/totp.js';
import { upgradeOversight } from '../src/seed/oversight-demo.js';
import { upgradeAssurance } from '../src/seed/assurance-demo.js';
import { setReferenceDate } from '../src/util/dates.js';
import { createDb, withTenant, type Db } from '../src/db/client.js';
import { admittedDecider, decideDecisionParty, decideEvidenceReview } from '../src/domain/policy.js';
import { readableSummary } from '../src/audit/view.js';
import { descendants, type OriginEdge } from '../src/domain/origins.js';
import { ACTS } from '../src/domain/acts.js';
import { reaches, scanRoutesStrict } from './person-fields-scan.js';

const EMAIL = { fserra: 'franco.serra@alfa.example', roberto: 'roberto.lombardi@alfa.example', elena: 'elena.marchi@alfa.example', laura: 'laura.conti@alfa.example' };
const R = 'Motivazione di prova sufficientemente lunga per la nomina.';
const REF = '2026-12-03';

let app: FastifyInstance;
let admin: pg.Pool;
let appDb: { db: Db; pool: pg.Pool };
const q = async (text: string, params: unknown[] = []) => (await admin.query(text, params)).rows;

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
async function session(cookie: string) {
  const s = await req('GET', '/auth/session', { cookie });
  return { cookie, csrf: s.body.csrfToken as string };
}
/** Accesso con password e, se serve, secondo fattore attivato al volo. */
async function login(email: string, userId: string, password = DEMO_PASSWORD) {
  await q(`update auth_accounts set mfa_secret_enc = null, mfa_enabled_at = null, mfa_last_step = null where user_id = $1`, [userId]);
  const r = await req('POST', '/auth/login', { body: { email, password } });
  if (r.body?.status === 'mfa_setup_required') {
    const setup = await req('POST', '/auth/mfa/setup', { body: { challengeId: r.body.challengeId } });
    const en = await req('POST', '/auth/mfa/enable', { body: { challengeId: r.body.challengeId, code: totpAt(setup.body.secret, currentStep() - 1) } });
    expect(en.status, en.raw).toBe(200);
    return session(cookieOf(en));
  }
  expect(r.status, r.raw).toBe(200);
  return session(cookieOf(r));
}
const fserra = () => login(EMAIL.fserra, USER.fserra);
const roberto = () => login(EMAIL.roberto, USER.roberto);
async function asOwner(fn: (c: pg.PoolClient) => Promise<void>) {
  const c = await admin.connect();
  try {
    await c.query('begin');
    await c.query(`select set_config('app.role_change', 'on', true)`);
    await fn(c);
    await c.query('commit');
  } catch (e) {
    await c.query('rollback');
    throw e;
  } finally {
    c.release();
  }
}
const setUser = (set: string, id: string) => asOwner(async (c) => void (await c.query(`update users set ${set} where id = $1`, [id])));
async function inTenant<T>(fn: (db: any) => Promise<T>): Promise<T> {
  return withTenant(appDb.db, TENANT.alfa, fn);
}
const like = (o: Partial<{ id: string; category: string; assessedBy: string | null }>) => ({
  id: o.id,
  category: o.category ?? 'obligation_exclusion',
  subjectType: 'incident',
  subjectId: null,
  resolvesCondition: null,
  assessedBy: o.assessedBy ?? null,
  requestedBy: null,
  systemId: null,
});
/** Persona nel tenant Alfa creata come superutente (senza origini), per costruire catene a mano. */
async function person(name: string, role = 'compliance'): Promise<string> {
  const [u] = await q(`insert into users (tenant_id, name, email, role) values ($1, $2, $3, $4::user_role) returning id`, [TENANT.alfa, name, `${name.toLowerCase().replace(/\W+/g, '.')}@alfa.example`, role]);
  return u.id;
}
const edge = (user: string, origin: string, kind: string, at = `${REF}T10:00:00Z`) =>
  q(`insert into account_origins (tenant_id, user_id, origin_user_id, kind, created_at) values ($1, $2, $3, $4, $5)`, [TENANT.alfa, user, origin, kind, at]);

beforeAll(async () => {
  app = await freshApp();
  admin = new pg.Pool({ connectionString: TEST_ADMIN_DB, max: 3 });
  await upgradeOversight(TEST_ADMIN_DB, TEST_STORAGE);
  setReferenceDate(REF);
  await upgradeAssurance(TEST_ADMIN_DB, TEST_STORAGE);
  appDb = createDb(TEST_DB);
});
afterAll(async () => {
  setReferenceDate(REF);
  await appDb?.pool.end();
  await admin?.end();
  await app?.close();
});
beforeEach(async () => {
  await q('delete from auth_throttle');
});

let sock = '';
describe('T-215: chi crea o invita una persona, di qualunque ruolo, ne è origine', () => {
  it('il calzino Security creato da Franco (responsabile di SmartHub) non approva una prova di SmartHub; la può respingere', async () => {
    expect((await q(`select owner_id from ai_systems where id = $1`, [SYSTEM.smartHub]))[0].owner_id).toBe(USER.fserra);
    const a = await fserra();
    const r = await req('POST', '/users', { ...a, body: { name: 'Aaron Abate', email: 'aaron.abate@alfa.example', role: 'security' } });
    expect(r.status, r.raw).toBe(201);
    expect(r.body.deliveredTo).toBe('inviter');
    sock = r.body.user.id;
    const kinds = (await q(`select kind from account_origins where user_id = $1 and origin_user_id = $2 order by kind`, [sock, USER.fserra])).map((x) => x.kind);
    expect(kinds).toEqual(['create', 'invite']);
    const [ev] = await q(`select id from evidence where tenant_id = $1 and system_id = $2 limit 1`, [TENANT.alfa, SYSTEM.smartHub]);
    expect(ev, 'una prova su SmartHub nei dati di prova').toBeTruthy();
    const actor = { userId: sock, role: 'security' };
    const no = await inTenant((db) => decideEvidenceReview(db, TENANT.alfa, actor, ev.id, 'approved', { hasPermission: true, systemId: SYSTEM.smartHub }));
    expect([no.allowed, no.rule]).toEqual([false, 'SoD-RED-1']);
    expect(no.details?.partyReason).toMatch(/è stato creato da Franco Serra, che è responsabile dell’impiego/);
    const yes = await inTenant((db) => decideEvidenceReview(db, TENANT.alfa, actor, ev.id, 'rejected', { hasPermission: true, systemId: SYSTEM.smartHub }));
    expect(yes.allowed).toBe(true);
  });

  it('il controllo vale AL MOMENTO DELLA DECISIONE, a parte dall’assegnazione: un legame nato dopo l’assegnazione esclude', async () => {
    const x = await person('Ugo Tardivo');
    expect((await inTenant((db) => decideDecisionParty(db, TENANT.alfa, like({ assessedBy: USER.fserra }) as never, { userId: x }, 'approve'))).allowed).toBe(true);
    await edge(x, USER.fserra, 'credential_reset');
    const d = await inTenant((db) => decideDecisionParty(db, TENANT.alfa, like({ assessedBy: USER.fserra }) as never, { userId: x }, 'approve'));
    expect([d.allowed, d.rule]).toEqual([false, 'SoD-RED-1']);
    expect(d.reason).toMatch(/credenziali reimpostate da Franco Serra/);
  });
});

describe('T-216: chiusura transitiva, guardia dei cicli, scadenza per anello', () => {
  let b = '', c = '', d = '';
  it('catene di 2, 3 e 4 anelli (l’ultimo è il flag di amministratore): tutti parte in causa dove lo è Franco', async () => {
    b = await person('Abele Abba');
    c = await person('Carlo Coda');
    d = await person('Dario Dente');
    await edge(b, sock, 'create');
    await edge(c, b, 'appointment');
    await edge(d, c, 'admin_grant');
    for (const [id, n] of [[b, 2], [c, 3], [d, 4]] as const) {
      const r = await inTenant((db) => admittedDecider(db, TENANT.alfa, like({ assessedBy: USER.fserra }) as never, id));
      expect(r.ok, `${n} anelli`).toBe(false);
      expect(r.why).toMatch(new RegExp(`catena di ${n} anelli`));
    }
    const rd = await inTenant((db) => admittedDecider(db, TENANT.alfa, like({ assessedBy: USER.fserra }) as never, d));
    expect(rd.why).toMatch(/ha ricevuto l’amministrazione degli accessi su proposta di Carlo Coda/);
    // dove Franco non è parte in causa decidono
    expect((await inTenant((db) => admittedDecider(db, TENANT.alfa, like({ assessedBy: USER.davide }) as never, d))).ok).toBe(true);
  });

  it('un ciclo nelle origini non blocca la chiusura (guardia) e non cambia l’esito', async () => {
    await edge(sock, d, 'mfa_reset');
    const r = await inTenant((db) => admittedDecider(db, TENANT.alfa, like({ assessedBy: USER.fserra }) as never, d));
    expect(r.ok).toBe(false);
    // funzione pura: cicli e profondità senza limite
    const at = new Date(`${REF}T12:00:00Z`);
    const ids = Array.from({ length: 60 }, (_, i) => `u${i}`);
    const chain: OriginEdge[] = ids.slice(1).map((u, i) => ({ userId: u, originId: ids[i], at, kind: 'create' }));
    chain.push({ userId: 'u0', originId: 'u59', at, kind: 'create' });
    const out = descendants(chain, ['u0'], at);
    expect(out.size).toBe(59);
    expect(out.get('u59')!.path.length).toBe(60);
  });

  it('ogni anello vale 12 mesi: oltre, la catena si spezza', async () => {
    try {
      setReferenceDate('2028-01-20');
      expect((await inTenant((db) => admittedDecider(db, TENANT.alfa, like({ assessedBy: USER.fserra }) as never, d))).ok).toBe(true);
    } finally {
      setReferenceDate(REF);
    }
    // un anello vecchio di 13 mesi in mezzo spezza la catena anche oggi
    const e = await person('Ezio Esterno');
    const f = await person('Fede Finale');
    await edge(e, USER.fserra, 'create', '2025-10-01T10:00:00Z');
    await edge(f, e, 'create');
    expect((await inTenant((db) => admittedDecider(db, TENANT.alfa, like({ assessedBy: USER.fserra }) as never, f))).ok).toBe(true);
  });

  it('la sola conferma di una nomina NON è un’origine: Roberto conferma, la persona nominata non eredita le sue parti', async () => {
    const a = await fserra();
    const p = await req('POST', `/users/${USER.paolo}/role`, { ...a, body: { role: 'compliance', rationale: R } });
    expect(p.status, p.raw).toBe(202);
    const rob = await roberto();
    expect((await req('POST', `/role-proposals/${p.body.proposal.id}/confirm`, { ...rob, body: {} })).status).toBe(200);
    expect((await inTenant((db) => admittedDecider(db, TENANT.alfa, like({ assessedBy: USER.roberto }) as never, USER.paolo))).ok).toBe(true);
    expect((await inTenant((db) => admittedDecider(db, TENANT.alfa, like({ assessedBy: USER.fserra }) as never, USER.paolo))).ok).toBe(false);
    expect((await q(`select kind from account_origins where user_id = $1 and origin_user_id = $2`, [USER.paolo, USER.roberto])).length).toBe(0);
  });
});

describe('T-218: credenziali di chi governa in due persone', () => {
  it('nuovo collegamento per Laura: lo vede solo chi conferma, che ne diventa origine (giro 22, T-228: chi lo chiede no, il collegamento non torna a lui)', async () => {
    const a = await fserra();
    const r = await req('POST', `/users/${USER.laura}/invite`, { ...a, body: {} });
    expect(r.body).toMatchObject({ status: 'pending_confirmation', link: null, deliveredTo: 'confirmer' });
    const rob = await roberto();
    const c = await req('POST', `/role-proposals/${r.body.proposal.id}/confirm`, { ...rob, body: {} });
    expect([c.status, c.body.deliveredTo, !!c.body.link]).toEqual([200, 'confirmer', true]);
    // giro 28 (T-236): consegna a conoscenza divisa anche qui; chi conferma riceve il collegamento (origine, rif. = proposta),
    // chi ha chiesto tiene solo il codice (origine per le decisioni, rif. `handover:…:code`); il collegamento non torna a lui
    const o = await q(`select origin_user_id as o, kind, ref from account_origins where user_id = $1 order by ref`, [USER.laura]);
    const pid = r.body.proposal.id;
    expect(o).toEqual([{ o: USER.roberto, kind: 'link_delivered', ref: pid }, { o: USER.fserra, kind: 'link_delivered', ref: `handover:${pid}:code` }]);
    expect(c.body.credentialHandover).toMatchObject({ reset: false, deliveredTo: 'confirmer', activationCode: { required: true, via: 'proposer' } });
  });

  it('azzerare il secondo fattore di chi governa: richiesta (202), conferma della seconda persona, poi azzerato; per un ruolo ordinario subito, con l’origine', async () => {
    await q(`update auth_accounts set mfa_secret_enc = 'x', mfa_enabled_at = now() where user_id = $1`, [USER.elena]);
    const a = await fserra();
    const r = await req('POST', `/users/${USER.elena}/mfa/reset`, { ...a, body: {} });
    expect(r.status, r.raw).toBe(202);
    expect(r.body.proposal).toMatchObject({ kind: 'mfa_reset', status: 'pending' });
    expect((await q(`select mfa_enabled_at from auth_accounts where user_id = $1`, [USER.elena]))[0].mfa_enabled_at).not.toBeNull();
    const rob = await roberto();
    expect((await req('POST', `/role-proposals/${r.body.proposal.id}/confirm`, { ...rob, body: {} })).status).toBe(200);
    expect((await q(`select mfa_enabled_at from auth_accounts where user_id = $1`, [USER.elena]))[0].mfa_enabled_at).toBeNull();
    expect((await q(`select 1 from account_origins where user_id = $1 and origin_user_id = $2 and kind = 'mfa_reset'`, [USER.elena, USER.fserra])).length).toBe(1);
    const b = await fserra();
    expect((await req('POST', `/users/${USER.davide}/mfa/reset`, { ...b, body: {} })).status).toBe(204);
    expect((await q(`select 1 from account_origins where user_id = $1 and origin_user_id = $2 and kind = 'mfa_reset'`, [USER.davide, USER.fserra])).length).toBe(1);
  });

  it('nessuna terza persona: niente collegamento a chi lo chiede, 72 ore di attesa, avviso urgente; la persona interessata annulla con un clic', async () => {
    await setUser('active = false', USER.roberto);
    try {
      const a = await fserra();
      const r = await req('POST', `/users/${USER.elena}/invite`, { ...a, body: {} });
      expect(r.body).toMatchObject({ status: 'pending_confirmation', link: null, deliveredTo: 'confirmer', proposal: { kind: 'invite', confirmers: [] } });
      expect(r.body.proposal.releaseAt).toBeTruthy();
      expect(r.body.proposal.waitingFor.reason).toMatch(/resta ferma fino al/);
      expect((await q(`select urgent from notifications where event = 'role.credential_reset_requested' and user_id = $1`, [USER.elena]))[0]?.urgent).toBe(true);
      // prima della fine dell'attesa chi l'ha chiesto non la libera
      const early = await req('POST', `/role-proposals/${r.body.proposal.id}/confirm`, { ...a, body: {} });
      expect([early.status, early.body.error?.code]).toEqual([403, 'ROLE_RELEASE_NOT_YET']);
      const el = await login(EMAIL.elena, USER.elena);
      const mine = await req('GET', '/me/credential-requests', el);
      expect(mine.body.items.map((x: any) => x.id)).toEqual([r.body.proposal.id]);
      const cancel = await req('POST', `/role-proposals/${r.body.proposal.id}/cancel`, { ...el, body: { rationale: 'Non l’ho chiesto io' } });
      expect(cancel.status, cancel.raw).toBe(200);
      expect(cancel.body.proposal).toMatchObject({ status: 'cancelled', decisionRationale: 'Annullata dalla persona interessata: Non l’ho chiesto io' });
      expect((await q(`select 1 from notifications where event = 'role.proposal_cancelled_by_target' and user_id = $1`, [USER.fserra])).length).toBe(1);
    } finally {
      await setUser('active = true', USER.roberto);
    }
  });

  it('dopo l’attesa chi l’ha chiesto libera il collegamento e diventa origine dell’account', async () => {
    await setUser('active = false', USER.roberto);
    try {
      const a = await fserra();
      const r = await req('POST', `/users/${USER.elena}/invite`, { ...a, body: {} });
      expect(r.body.proposal.releaseAt).toBeTruthy();
      setReferenceDate('2026-12-07');
      const b = await fserra();
      const c = await req('POST', `/role-proposals/${r.body.proposal.id}/confirm`, { ...b, body: {} });
      expect(c.status, c.raw).toBe(200);
      expect([c.body.proposal.status, c.body.deliveredTo, !!c.body.link]).toEqual(['released', 'proposer_after_wait', true]);
      expect((await q(`select 1 from account_origins where user_id = $1 and origin_user_id = $2 and kind = 'recovery_after_wait'`, [USER.elena, USER.fserra])).length).toBe(1);
    } finally {
      setReferenceDate(REF);
      await setUser('active = true', USER.roberto);
    }
  });
});

describe('T-216/T-218: chi conferma non è legato per origine a chi propone né alla persona interessata', () => {
  it('Laura (credenziali reimpostate da Franco, collegamento consegnato da Roberto): l’amministrazione resta in attesa (giro 26, T-234); Roberto conferma le altre proposte di Franco', async () => {
    const a = await fserra();
    // Roberto ha ricevuto il collegamento di Laura (è sua origine): non conferma ciò che la riguarda. Giro 26 (T-234 a):
    // Roberto è comunque una seconda persona ATTIVA → la proposta resta in attesa, mai applicata con il periodo di attesa
    const p = await req('POST', `/users/${USER.laura}/admin`, { ...a, body: { admin: true, rationale: R } });
    expect(p.status, p.raw).toBe(202);
    expect(p.body.proposal.confirmers).toEqual([]);
    expect(p.body.proposal.waitingFor.reason).toBeTruthy();
    expect((await q(`select summary from audit_events where action = 'role.proposed' and entity_id = $1 order by chain_seq desc limit 1`, [USER.laura]))[0].summary).toMatch(/Roberto Lombardi è una seconda persona attiva/);
    expect((await q(`select 1 from notifications where user_id = $1 and urgent and title like 'Proposta senza chi possa confermarla%'`, [USER.roberto])).length).toBeGreaterThanOrEqual(1);
    expect((await q(`select is_admin from auth_accounts where user_id = $1`, [USER.laura]))[0].is_admin).toBe(false);
    expect((await req('POST', `/role-proposals/${p.body.proposal.id}/reject`, { ...a, body: { rationale: 'Fine della prova' } })).status).toBe(200);
    const b = await fserra();
    const x = await req('POST', `/users/${USER.chiara}/role`, { ...b, body: { role: 'compliance', rationale: R } });
    expect(x.status, x.raw).toBe(202);
    expect(x.body.proposal.confirmers.map((y: any) => y.id)).toEqual([USER.roberto]);
    expect((await req('POST', `/role-proposals/${x.body.proposal.id}/reject`, { ...b, body: { rationale: 'Fine della prova' } })).body.proposal.status).toBe('cancelled');
  });
});

describe('T-217: la modalità «nessuna seconda persona» non si apre per chi toglie l’ultima', () => {
  it('disattivato il vertice (seconda persona negli ultimi 90 giorni), la nomina resta in attesa e dice perché e che fare', async () => {
    const a = await fserra();
    // giro 27: disattivare il vertice è ora in due persone (risposta 202); qui la disattivazione è simulata nel database
    // senza evento di registro, così vale solo la finestra dei 90 giorni (il caso «disattivata da chi propone» è in giro27-matrix)
    await q(`update auth_accounts set disabled_at = now() where user_id = $1`, [USER.roberto]);
    await q(`update users set active = false where id = $1`, [USER.roberto]);
    try {
      const r = await req('POST', `/users/${USER.chiara}/role`, { ...a, body: { role: 'caio', rationale: R } });
      expect(r.status, r.raw).toBe(202);
      expect(r.body.proposal.confirmers).toEqual([]);
      expect(r.body.proposal.waitingFor.reason).toMatch(/nessuna seconda persona ammessa può confermare/);
      expect((await q(`select role::text as role from users where id = $1`, [USER.chiara]))[0].role).toBe('procurement');
      expect((await q(`select summary from audit_events where action = 'role.proposed' and entity_id = $1 order by chain_seq desc limit 1`, [USER.chiara]))[0].summary).toMatch(/Roberto Lombardi .*negli ultimi 90 giorni/);
      expect((await req('POST', `/role-proposals/${r.body.proposal.id}/reject`, { ...a, body: {} })).status).toBe(200);
    } finally {
      await q(`update users set active = true where id = $1`, [USER.roberto]);
      await q(`update auth_accounts set disabled_at = null where user_id = $1`, [USER.roberto]);
    }
  });

  it('cambiare il ruolo dell’ultima persona che può confermare resta in attesa (non la conferma la persona interessata)', async () => {
    const a = await fserra();
    const r = await req('POST', `/users/${USER.roberto}/role`, { ...a, body: { role: 'compliance', rationale: R, acknowledgeUncovered: true } });
    expect(r.status, r.raw).toBe(202);
    expect(r.body.proposal.confirmers).toEqual([]);
    expect(r.body.proposal.waitingFor).toBeTruthy();
    expect((await q(`select role::text as role from users where id = $1`, [USER.roberto]))[0].role).toBe('board');
    const rob = await roberto();
    expect((await req('POST', `/role-proposals/${r.body.proposal.id}/confirm`, { ...rob, body: {} })).status).toBe(403);
    expect((await req('POST', `/role-proposals/${r.body.proposal.id}/reject`, { ...a, body: {} })).status).toBe(200);
  });
});

describe('debito: scadenza delle proposte, secondo fattore di chi conferma', () => {
  it('una proposta non decisa scade dopo 14 giorni, con evento e avviso a chi l’ha fatta', async () => {
    const a = await fserra();
    const r = await req('POST', `/users/${USER.davide}/role`, { ...a, body: { role: 'auditor', rationale: R } });
    expect(r.status, r.raw).toBe(202);
    try {
      setReferenceDate('2026-12-20');
      const b = await fserra();
      const list = await req('GET', '/role-proposals', b);
      expect(list.body.items.find((x: any) => x.id === r.body.proposal.id).status).toBe('expired');
      // giro 24 (voce 4): la lettura la mostra già scaduta ma non scrive; la chiude il giro automatico
      expect((await q(`select 1 from audit_events where action = 'role.proposal_expired' and entity_id = $1`, [USER.davide])).length).toBe(0);
      const { expireProposals } = await import('../src/domain/role-governance.js');
      expect(await withTenant(appDb.db, TENANT.alfa, (tx) => expireProposals(tx, TENANT.alfa))).toBeGreaterThanOrEqual(1);
      expect((await q(`select 1 from audit_events where action = 'role.proposal_expired' and entity_id = $1`, [USER.davide])).length).toBe(1);
      expect((await q(`select 1 from notifications where event = 'role.proposal_expired' and user_id = $1`, [USER.fserra])).length).toBeGreaterThanOrEqual(1);
      const rob = await roberto();
      const late = await req('POST', `/role-proposals/${r.body.proposal.id}/confirm`, { ...rob, body: {} });
      expect([late.status, late.body.error?.code]).toEqual([409, 'ROLE_PROPOSAL_DECIDED']);
    } finally {
      setReferenceDate(REF);
    }
  });

  it('ROLE_CONFIRM_REQUIRE_MFA è acceso per impostazione predefinita: chi conferma senza secondo fattore riceve un errore che dice come attivarlo', async () => {
    const a = await fserra();
    const r = await req('POST', `/users/${USER.davide}/role`, { ...a, body: { role: 'auditor', rationale: R } });
    expect(r.status, r.raw).toBe(202);
    delete process.env.ROLE_CONFIRM_REQUIRE_MFA; // valore predefinito, in qualunque NODE_ENV
    try {
      const rob = await roberto();
      const c = await req('POST', `/role-proposals/${r.body.proposal.id}/confirm`, { ...rob, body: {} });
      expect([c.status, c.body.error?.code]).toEqual([403, 'MFA_REQUIRED_TO_CONFIRM']);
      expect(c.body.error.message).toMatch(/attivalo da «Il mio accesso»/);
      process.env.ROLE_CONFIRM_REQUIRE_MFA = 'true';
      const c2 = await req('POST', `/role-proposals/${r.body.proposal.id}/confirm`, { ...rob, body: {} });
      expect(c2.status).toBe(403);
    } finally {
      process.env.ROLE_CONFIRM_REQUIRE_MFA = 'false';
    }
    expect((await req('POST', `/role-proposals/${r.body.proposal.id}/reject`, { ...a, body: {} })).status).toBe(200);
  });

  it('il rifiuto porta il motivo nel corpo dell’avviso role.proposal_rejected', async () => {
    const a = await fserra();
    const r = await req('POST', `/users/${USER.davide}/role`, { ...a, body: { role: 'auditor', rationale: R } });
    const rob = await roberto();
    expect((await req('POST', `/role-proposals/${r.body.proposal.id}/reject`, { ...rob, body: { rationale: 'Non serve un secondo auditor' } })).status).toBe(200);
    expect((await q(`select body from notifications where event = 'role.proposal_rejected' and user_id = $1 order by created_at desc limit 1`, [USER.fserra]))[0].body).toBe('Motivo: Non serve un secondo auditor');
  });
});

describe('debito: testi delle persone, tabelle protette, evento all’inserimento', () => {
  it('la frase di presentazione toglie i codici solo dal modello del server, non dal testo di una persona', () => {
    const t = readableSummary('Prova caricata: Report al board: evidenza del ticket INC-2031-007, il sistema Alfa (v1) per il controllo "Ticket INC-2031-008"', []);
    expect(t.text).toContain('ticket INC-2031-007');
    expect(t.text).toContain('Ticket INC-2031-008');
    expect(readableSummary('Azione chiusa · AZ-0042', []).text).toBe('Azione chiusa');
    // le voci scritte dal database (T-214) dicono il ruolo in parole, il codice resta in `codes`
    const d = readableSummary('Cambio registrato dal database per Franco De Luca: nuova persona con ruolo board (utente del database: agh_owner, fuori dal punto unico)', []);
    expect(d.text).toContain('nuova persona con ruolo vertice');
    expect(d.codes).toContain('board');
    expect(readableSummary('Cambio registrato dal database per Anna: ruolo da caio a board (utente del database: agh_app)', []).text).toContain('ruolo da CAIO a vertice');
  });

  it('agh_app non scrive a mano origini, nomine né il punto di ripresa della catena', async () => {
    const c = await appDb.pool.connect();
    try {
      for (const sqlText of [
        `insert into account_origins (tenant_id, user_id, origin_user_id, kind) values ('${TENANT.alfa}', '${USER.davide}', '${USER.fserra}', 'create')`,
        `insert into role_appointments (tenant_id, user_id, role, via) values ('${TENANT.alfa}', '${USER.davide}', 'hr', 'ordinary')`,
        `update event_chain_progress set through_seq = run_head_seq`,
        `insert into event_chain_progress (tenant_id, chain_table, run_head_seq) values ('${TENANT.alfa}', 'audit_events', 1)`,
      ]) {
        await c.query('begin');
        await c.query(`select set_config('app.tenant_id', $1, true)`, [TENANT.alfa]);
        await expect(c.query(sqlText), sqlText).rejects.toThrow();
        await c.query('rollback');
      }
      // la funzione di nomina «in due persone» esige una proposta confermata dalle stesse persone
      await c.query('begin');
      await c.query(`select set_config('app.tenant_id', $1, true)`, [TENANT.alfa]);
      await expect(c.query(`select agh_record_appointment($1, 'caio', 'hr', false, false, $2::uuid[], now(), null, 'two_person', null)`, [USER.davide, `{${USER.fserra},${USER.roberto}}`])).rejects.toThrow(/proposta confermata/);
      await c.query('rollback');
      // il punto di ripresa avanza solo dentro la verifica in corso e solo su un tratto integro
      await c.query('begin');
      await c.query(`select set_config('app.tenant_id', $1, true)`, [TENANT.alfa]);
      const [{ to_seq }] = (await c.query(`select to_seq::int from agh_chain_progress_begin('audit_events', false)`)).rows;
      await expect(c.query(`select agh_chain_progress_advance('audit_events', $1)`, [to_seq + 5])).rejects.toThrow(/non valido/);
      await c.query('rollback');
    } finally {
      c.release();
    }
  });

  it('una verifica della catena ripresa a metà non è registrata come completa', async () => {
    const { verifyChainSegmented, saveCheck } = await import('../src/audit/chain.js');
    await withTenant(appDb.db, TENANT.alfa, async (tx) => {
      const [b] = (await tx.execute(`select to_seq::int as t from agh_chain_progress_begin('audit_events', false)` as never)).rows as { t: number }[];
      await tx.execute(`select agh_chain_progress_advance('audit_events', ${Math.max(1, b.t - 3)})` as never);
    });
    const c = await verifyChainSegmented(appDb.db, TENANT.alfa, 'audit_events', { resume: true, segmentRows: 2 });
    expect(c.ok).toBe(true);
    expect(c.verifiedFrom).toBeGreaterThan(1);
    await withTenant(appDb.db, TENANT.alfa, (tx) => saveCheck(tx, TENANT.alfa, c));
    const [row] = await q(`select verified_from from event_chain_checks where tenant_id = $1 order by checked_at desc, verified_from desc limit 1`, [TENANT.alfa]);
    expect(Number(row.verified_from)).toBeGreaterThan(1);
  });

  it('T-214: l’inserimento di una persona con ruolo di governo lascia l’evento, con l’utente del database e l’autore non verificato', async () => {
    const id = await person('Gina Governo', 'caio');
    const [e] = await q(`select summary, after from audit_events where action = 'db.role_or_admin_changed' and entity_id = $1`, [id]);
    expect(e.summary).toMatch(/nuova persona con ruolo caio/);
    expect(e.after).toMatchObject({ actorVerified: false, dbSessionUser: expect.any(String) });
  });
});

describe('prima non provato: annotazione via HTTP, tetto per organizzazione', () => {
  it('deciderRoleNote arriva nella risposta HTTP di chi decide con un ruolo da poco', async () => {
    // giro 23: le prove prima hanno legato Franco ad altre persone: si usa la prima decisione di cui l'assegnatario non è parte
    const rows = await q(`select id, assignee_id, allowed_actions from tasks where tenant_id = $1 and status = 'open' and kind = 'decision' and assignee_id is not null and category is not null order by created_at limit 20`, [TENANT.alfa]);
    expect(rows.length).toBeGreaterThan(0);
    let r: any = null;
    for (const t of rows) {
      await q(`insert into role_appointments (tenant_id, user_id, role, appointed_by, appointed_at, via) values ($1, $2, (select role::text from users where id = $2), '{}', now(), 'ordinary')`, [TENANT.alfa, t.assignee_id]);
      const action = (t.allowed_actions ?? ['approve'])[0];
      r = await call(app, 'POST', `/tasks/${t.id}/decision`, t.assignee_id, { action, rationale: R });
      if (r.body?.error?.code !== 'SEGREGATION_OF_DUTIES') break;
    }
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.deciderRoleNote).toMatch(/^Ha questo ruolo dal /);
  });

  it('tetto per organizzazione: oltre 50 inviti nelle 24 ore → 429 con scope tenant', async () => {
    await asOwner(async (c) => {
      await c.query(`select set_config('app.tenant_id', $1, true)`, [TENANT.alfa]);
      for (let i = 0; i < 50; i++) {
        await c.query(`insert into audit_events (tenant_id, actor_id, actor_name, action, entity_type, entity_id, summary) values ($1, $2, 'Prova', 'auth.invite_issued', 'user', $2, 'invito di prova')`, [TENANT.alfa, USER.roberto]);
      }
    });
    const a = await fserra();
    const r = await req('POST', '/users', { ...a, body: { name: 'Oltre Tetto', email: 'oltre.tetto@alfa.example', role: 'security' } });
    expect([r.status, r.body.error?.code, r.body.error?.details?.scope]).toEqual([429, 'INVITE_RATE_LIMITED', 'tenant']);
  });
});

describe('richieste del frontend', () => {
  it('GET /people?purpose=system_owner&systemId=: un auditor è escluso con il motivo; impiego di un altro tenant → 404', async () => {
    const r = await call(app, 'GET', `/people?purpose=system_owner&systemId=${SYSTEM.smartHub}`, USER.fserra);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const el = r.body.items.find((x: any) => x.id === USER.elena);
    expect([el.excluded, el.excludedReason]).toEqual([true, 'Un auditor non può essere responsabile di impieghi']);
    expect(r.body.items.find((x: any) => x.id === USER.marco).excluded).toBe(false);
    expect((await call(app, 'GET', `/people?purpose=system_owner&systemId=${SYSTEM.betaChatbot}`, USER.fserra)).status).toBe(404);
  });

  it('dove una risposta porta systemId e systemName arriva anche systemShortName', async () => {
    const r = await call(app, 'GET', '/tasks', USER.fserra);
    expect(r.status).toBe(200);
    const found: any[] = [];
    const walk = (v: any) => {
      if (!v || typeof v !== 'object') return;
      if (Array.isArray(v)) return v.forEach(walk);
      if (typeof v.systemId === 'string' && 'systemName' in v) found.push(v);
      Object.values(v).forEach(walk);
    };
    walk(r.body);
    expect(found.length).toBeGreaterThan(0);
    expect(found.filter((x) => typeof x.systemShortName !== 'string' || !x.systemShortName)).toEqual([]);
  });
});

describe('scansione: ogni atto per conto di un dovere passa dalla chiusura delle origini', () => {
  /** Primitive della chiusura (origins.ts tramite role-governance.ts / policy.ts / mondo delle verifiche). */
  const PRIMITIVES = ['withInheritedParties', 'withOrigins', 'verifiedPartiesOf', 'actorOrigins', 'originsInWorld', 'excludedWithOrigins', 'originsOfActor'];
  /** Atti senza parti in causa (motivo scritto). */
  const EXEMPT: Record<string, string> = {
    decideProposalResolve: 'una proposta del Navigator cambia solo il proprio stato: nessun obbligo, nessuna parte in causa',
    'POST /worker-data-collections/:id/suspend': 'sospendere una scheda AUMENTA la tutela: ammesso a chiunque ne abbia il ruolo, anche alla parte in causa',
  };
  it('il gestore di ogni atto `duty` raggiunge una primitiva delle origini (o è esente con motivo)', () => {
    const { routes } = scanRoutesStrict();
    const bad: string[] = [];
    let n = 0;
    for (const [key, e] of Object.entries(ACTS)) {
      if (e.kind !== 'duty' || !e.policy || EXEMPT[e.policy.fn] || EXEMPT[key]) continue;
      for (const r of routes.filter((x) => x.key === key)) {
        n++;
        if (!PRIMITIVES.some((p) => reaches(r, p, 12))) bad.push(`${key} (${e.policy.fn})`);
      }
    }
    expect(n).toBeGreaterThan(40);
    expect(bad, 'atti per conto di un dovere che non passano dalle origini').toEqual([]);
  });
});
