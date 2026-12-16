/**
 * Giro 22 — ventunesima riprova di sicurezza (docs/sicurezza/06-verifica-owasp.md §0): T-225 (verificatore scelto dal
 * punto unico; nessuno ammesso → rapporto emesso e attività «manca un verificatore ammesso»; stesso schema negli altri
 * punti che assegnano da soli), T-226 (primo riferimento dopo un ritiro), T-227 (codice di recupero non vale come prova
 * del secondo fattore della sessione), T-228 (origini: l'azzeramento del secondo fattore da solo non conta), migrazione
 * 0052 (attesa delle nomine di almeno 24 ore; trigger del confronto).
 *
 * I test condividono lo stato e girano in ordine.
 */
import pg from 'pg';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { call, freshApp, multipart, SYSTEM, TEST_ADMIN_DB, TEST_DB, TEST_STORAGE, TENANT, USER } from './helpers.js';
import { DEMO_PASSWORD } from '../src/seed/auth-demo.js';
import { currentStep, totpAt } from '../src/auth/totp.js';
import { createDb, withTenant, type Db } from '../src/db/client.js';
import { withOrigins } from '../src/domain/policy.js';
import { expirePilots } from '../src/domain/jobs.js';
import { countingEdges, loadOriginEdges, type OriginEdge } from '../src/domain/origins.js';
import { upgradeOversight } from '../src/seed/oversight-demo.js';
import { upgradeAssurance } from '../src/seed/assurance-demo.js';
import { ASSURANCE_IDS as AU } from '../src/seed/assurance.js';
import { setReferenceDate } from '../src/util/dates.js';

const R = 'Motivazione di prova sufficientemente lunga.';
const EMAIL = { fserra: 'franco.serra@alfa.example', roberto: 'roberto.lombardi@alfa.example' };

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
/** Accesso con password; il secondo fattore si attiva al volo (all'accesso o da «Il mio accesso»): segreto e codici di recupero. */
async function login(email: string, userId: string) {
  await q(`update auth_accounts set mfa_secret_enc = null, mfa_enabled_at = null, mfa_last_step = null where user_id = $1`, [userId]);
  await q('delete from auth_throttle');
  const r = await req('POST', '/auth/login', { body: { email, password: DEMO_PASSWORD } });
  let en: Res;
  let secret: string;
  if (r.body?.status === 'mfa_setup_required') {
    const setup = await req('POST', '/auth/mfa/setup', { body: { challengeId: r.body.challengeId } });
    secret = setup.body.secret;
    en = await req('POST', '/auth/mfa/enable', { body: { challengeId: r.body.challengeId, code: totpAt(secret, currentStep() - 1) } });
  } else {
    expect(r.status, r.raw).toBe(200);
    const cookie = cookieOf(r);
    const csrf = (await req('GET', '/auth/session', { cookie })).body.csrfToken;
    const setup = await req('POST', '/auth/mfa/setup', { cookie, csrf, body: {} });
    secret = setup.body.secret;
    en = await req('POST', '/auth/mfa/enable', { cookie, csrf, body: { code: totpAt(secret, currentStep() - 1), currentPassword: DEMO_PASSWORD } });
  }
  expect(en.status, en.raw).toBe(200);
  const cookie = cookieOf(en);
  const s = await req('GET', '/auth/session', { cookie });
  return { cookie, csrf: s.body.csrfToken as string, secret, recovery: en.body.recoveryCodes as string[] };
}
const edge = (user: string, origin: string, kind = 'create', at = '2026-11-20T10:00:00Z') =>
  q(`insert into account_origins (tenant_id, user_id, origin_user_id, kind, created_at) values ($1, $2, $3, $4, $5)`, [TENANT.alfa, user, origin, kind, at]);
async function person(name: string, role = 'compliance'): Promise<string> {
  const [u] = await q(`insert into users (tenant_id, name, email, role) values ($1, $2, $3, $4::user_role) returning id`, [TENANT.alfa, name, `${name.toLowerCase().replace(/\W+/g, '.')}@alfa.example`, role]);
  return u.id;
}
async function dbRejects(fn: () => Promise<unknown>, text: RegExp) {
  let err: any = null;
  try {
    await fn();
  } catch (e) {
    err = e;
  }
  expect(err, 'il database doveva rifiutare').toBeTruthy();
  expect(String(err?.cause?.message ?? err?.message)).toMatch(text);
}

beforeAll(async () => {
  app = await freshApp();
  admin = new pg.Pool({ connectionString: TEST_ADMIN_DB, max: 3 });
  appDb = createDb(TEST_DB);
  await upgradeOversight(TEST_ADMIN_DB, TEST_STORAGE);
  setReferenceDate('2026-12-03');
  await upgradeAssurance(TEST_ADMIN_DB, TEST_STORAGE);
}, 240_000);
afterAll(async () => {
  await appDb?.pool.end();
  await admin?.end();
  await app?.close();
});

describe('T-225 verificatore della verifica anticipata: prima persona AMMESSA; nessuno → rapporto emesso e attività', () => {
  const extra: string[] = [];
  it('nessun CAIO né vertice ammesso (tutti legati per origine al responsabile dell’impiego): il rapporto si emette comunque', async () => {
    const [sys] = await q(`select owner_id from ai_systems where id = $1`, [SYSTEM.selezioneCv]);
    const governing = await q(`select id from users where tenant_id = $1 and role in ('caio', 'board') and active`, [TENANT.alfa]);
    expect(governing.length).toBeGreaterThan(0);
    for (const g of governing) await edge(g.id, sys.owner_id, 'create', '2026-11-25T10:00:00Z');
    extra.push(...governing.map((g: any) => g.id));
    // passi fino al rapporto (criteri, campione, documenti, esiti tutti soddisfatti)
    expect((await call(app, 'POST', `/audit/engagements/${AU.engCv}/criteria/communicate`, USER.elena, {})).status).toBe(200);
    const s = await call(app, 'PUT', `/audit/engagements/${AU.engCv}/sample`, USER.elena, {
      strata: [
        { stratum: 'ordinary', size: 20, selectionRule: 'Esclusioni estratte a caso dal mese' },
        { stratum: 'edge', size: 5, selectionRule: 'Esclusioni con punteggio tra 38 e 40' },
      ],
      techniques: ['document_review', 'real_case_test'],
    });
    expect(s.status, s.raw).toBe(200);
    const cc = await call(app, 'POST', `/tasks/${AU.taskCvCriteria}/complete`, USER.elena, {});
    expect(cc.status, cc.raw).toBe(200);
    const mp = multipart({ title: 'Procedura del controllo (prova)' }, { name: 'procedura.txt', content: Buffer.from('Documento di prova (fittizio).\n') });
    const up = await app.inject({ method: 'POST', url: `/api/v1/audit/engagements/${AU.engCv}/documents`, headers: { 'x-demo-user': USER.elena, 'content-type': mp.contentType }, payload: mp.payload });
    expect(up.statusCode, up.body).toBe(201);
    const doc = JSON.parse(up.body).documentId;
    const crit = (await call(app, 'GET', `/audit/engagements/${AU.engCv}`, USER.elena)).body.criteria.map((c: any) => c.key) as string[];
    for (const k of crit) expect((await call(app, 'PUT', `/audit/engagements/${AU.engCv}/criteria/${k}/outcome`, USER.elena, { outcome: 'met', evidenceDocumentIds: [doc] })).status, k).toBe(200);
    const [fw] = await q(`select id from tasks where status = 'open' and subject_id = $1 and category = 'audit_step_fieldwork'`, [AU.engCv]);
    expect((await call(app, 'POST', `/tasks/${fw.id}/complete`, USER.elena, {})).status).toBe(200);
    const r = await call(app, 'POST', `/audit/engagements/${AU.engCv}/report`, USER.elena, { conclusions: 'Il controllo umano è effettivo: decisioni proprie e tempi adeguati.', effectivenessJudgement: 'effective' });
    expect(r.status, r.raw).toBe(200);
    // la verifica anticipata resta aperta (nessuno può verificarla) e nasce l'attività con il motivo in parole
    const [early] = await q(`select a.id, a.status from actions a join audit_engagements e on e.origin_ref = a.id where e.id = $1`, [AU.engCv]);
    expect(early.status).toBe('open');
    const [t] = await q(`select assignee_id, status, note, resolves_condition from tasks where category = 'audit_verifier_missing' and subject_id = $1`, [AU.engCv]);
    expect(t).toMatchObject({ assignee_id: USER.elena, status: 'open', resolves_condition: `early_verifier:${early.id}` });
    expect(t.note).toMatch(/Il rapporto è emesso\. Oggi nessuno può verificarne l’esecuzione: serve un CAIO/);
    expect(await q(`select 1 from audit_events where action = 'audit.early_verifier_missing' and entity_id = $1`, [AU.engCv])).toHaveLength(1);
  });

  it('una persona nominata NON ammessa (CAIO legato per origine) è rifiutata; una ammessa sblocca e chiude l’attività', async () => {
    const [early] = await q(`select a.id from actions a join audit_engagements e on e.origin_ref = a.id where e.id = $1`, [AU.engCv]);
    const bad = await call(app, 'POST', `/actions/${early.id}/declare-done`, USER.elena, { rationale: R, verifierId: USER.fserra });
    expect(bad.status, bad.raw).toBe(403);
    const fresh = await person('Zeno Verificatore', 'caio');
    const ok = await call(app, 'POST', `/actions/${early.id}/declare-done`, USER.elena, { rationale: R, verifierId: fresh });
    expect(ok.status, ok.raw).toBe(200);
    const [a] = await q(`select status, verifier_id from actions where id = $1`, [early.id]);
    expect(a).toMatchObject({ status: 'declared_done', verifier_id: fresh });
    const [t] = await q(`select status from tasks where category = 'audit_verifier_missing' and subject_id = $1`, [AU.engCv]);
    expect(t.status).toBe('done');
    // le righe delle origini non si cancellano (solo aggiunta, anche per il proprietario)
    await expect(q(`delete from account_origins where tenant_id = $1 and user_id = any($2)`, [TENANT.alfa, extra])).rejects.toThrow();
  });

  it('stesso schema altrove: sperimentazione scaduta → decide il primo CAIO AMMESSO (mai l’origine del responsabile), altrimenti il vertice', async () => {
    const owner = await person('Ines Responsabile', 'system_owner');
    await edge(owner, USER.fserra, 'create'); // Franco ha creato la responsabile dell'impiego
    await q(`update ai_systems set owner_id = $1, lifecycle_status = 'pilot', pilot_ends_on = '2026-11-01' where id = $2`, [owner, SYSTEM.forecastVendite]);
    expect(await inAlfa((tx) => expirePilots(tx, TENANT.alfa))).toBeGreaterThanOrEqual(1);
    const [t] = await q(`select assignee_id from tasks where category = 'pilot_expired' and system_id = $1 and status = 'open'`, [SYSTEM.forecastVendite]);
    expect(t.assignee_id).not.toBe(USER.fserra);
    expect(t.assignee_id).not.toBe(owner);
    expect(t.assignee_id).toBeTruthy();
  });
});

describe('T-228 origini: diventa «origine» solo un atto che può dare il controllo dell’account o del ruolo', () => {
  const e = (user: string, origin: string, kind: string, at: string): OriginEdge => ({ userId: user, originId: origin, kind, at: new Date(at) }) as unknown as OriginEdge;
  it('unità: l’azzeramento del secondo fattore da solo non conta; seguito entro 72 ore dallo stesso autore da un atto dell’elenco sì', () => {
    const a = '00000000-0000-4000-8000-0000000022a1';
    const b = '00000000-0000-4000-8000-0000000022b1';
    expect(countingEdges([e(a, b, 'mfa_reset', '2026-11-01T10:00:00Z')])).toEqual([]);
    const within = countingEdges([e(a, b, 'mfa_reset', '2026-11-01T10:00:00Z'), e(a, b, 'link_delivered', '2026-11-03T09:00:00Z')]);
    expect(within.map((x: any) => x.kind).sort()).toEqual(['link_delivered', 'mfa_reset']);
    const late = countingEdges([e(a, b, 'mfa_reset', '2026-11-01T10:00:00Z'), e(a, b, 'link_delivered', '2026-11-05T11:00:00Z')]);
    expect(late.map((x: any) => x.kind)).toEqual(['link_delivered']);
  });

  it('nel database: una riga «mfa_reset» già registrata resta (non si cancella) ma non rende parte in causa', async () => {
    const target = await person('Ugo Azzerato');
    const actor = await person('Vera Amministratrice');
    await edge(target, actor, 'mfa_reset', '2026-11-28T10:00:00Z');
    expect(await q(`select 1 from account_origins where user_id = $1 and origin_user_id = $2 and kind = 'mfa_reset'`, [target, actor])).toHaveLength(1);
    const alone = await inAlfa((tx) => withOrigins(tx, TENANT.alfa, new Map([[target, 'parte']])));
    expect(alone.has(actor)).toBe(false);
    // poi lo stesso autore consegna a sé il collegamento di accesso: conta (e le parti lo includono)
    await edge(target, actor, 'link_delivered', '2026-11-29T10:00:00Z');
    const after = await inAlfa((tx) => withOrigins(tx, TENANT.alfa, new Map([[target, 'parte']])));
    expect(after.has(actor)).toBe(true);
    const edges = await inAlfa((tx) => loadOriginEdges(tx, TENANT.alfa));
    expect(edges.filter((x: any) => x.userId === target).map((x: any) => x.kind).sort()).toEqual(['link_delivered', 'mfa_reset']);
  });
});

describe('T-226 confronto: il primo riferimento dopo un ritiro', () => {
  const ref = (user: string, key: string, value: number) => call(app, 'POST', '/comparison/references', user, { indicatorKey: key, kind: 'internal_target', value, sourceText: 'Piano di governo 2026', rationale: R });
  async function withdrawn(key: string) {
    const set = await ref(USER.fserra, key, 90);
    expect(set.status, set.raw).toBe(201);
    const wd = await call(app, 'POST', `/comparison/references/${set.body.id}/withdraw`, USER.laura, { rationale: R });
    expect(wd.status, wd.raw).toBe(202);
    const [t] = await q(`select assignee_id from tasks where id = $1`, [wd.body.taskId]);
    const ap = await call(app, 'POST', `/comparison/references/${wd.body.id}/decision`, t?.assignee_id ?? USER.fserra, { decision: 'approve', rationale: R });
    expect(ap.status, ap.raw).toBe(200);
  }
  it('chi ha chiesto il ritiro imposta subito un valore (anche più alto): lo decide un’altra persona (202)', async () => {
    await q(`insert into tenant_modules (tenant_id, module, active, changed_at) values ($1, 'benchmark', true, now()) on conflict (tenant_id, module) do update set active = true`, [TENANT.alfa]);
    await withdrawn('fully_documented');
    const low = await ref(USER.laura, 'fully_documented', 1);
    expect([low.status, low.body.status], low.raw).toEqual([202, 'awaiting_decision']);
  });
  it('un’altra persona: più basso dell’ultimo ritirato → 202; più alto → subito (201)', async () => {
    await withdrawn('inventory');
    const low = await ref(USER.fserra, 'inventory', 50);
    expect(low.status, low.raw).toBe(202);
    await withdrawn('risk_approved');
    const high = await ref(USER.fserra, 'risk_approved', 95);
    expect(high.status, high.raw).toBe(201);
  });
  it('nel database: un riferimento attivo più basso del ritirato, scritto dritto da agh_app, è rifiutato', async () => {
    await withdrawn('human_oversight');
    await dbRejects(
      () => inAlfa((tx) => tx.execute(sql`insert into comparison_references (tenant_id, indicator_key, kind, value, source_text, rationale, proposed_by, status, action) values (${TENANT.alfa}, 'human_oversight', 'internal_target', 10, 'Piano di governo 2026', ${R}, ${USER.paolo}, 'active', 'set')`)),
      /lo decide un'altra persona/,
    );
  });
});

describe('T-227 un codice di recupero non vale come prova del secondo fattore della sessione', () => {
  it('riautenticazione con un codice di recupero → la conferma resta 403; con il codice dell’app → 200', async () => {
    const fab = await login(EMAIL.fserra, USER.fserra);
    const p = await req('POST', `/users/${USER.davide}/role`, { ...fab, body: { role: 'auditor', rationale: R } });
    expect(p.status, p.raw).toBe(202);
    const rob = await login(EMAIL.roberto, USER.roberto);
    expect(rob.recovery.length).toBeGreaterThan(1);
    await q(`update auth_sessions set mfa_at = null where user_id = $1 and revoked_at is null`, [USER.roberto]);
    const re1 = await req('POST', '/auth/reauthenticate', { ...rob, body: { password: DEMO_PASSWORD, code: rob.recovery[0] } });
    expect(re1.status, re1.raw).toBe(200);
    const c1 = await req('POST', `/role-proposals/${p.body.proposal.id}/confirm`, { ...rob, body: {} });
    expect([c1.status, c1.body.error?.details?.reason], c1.raw).toEqual([403, 'session_without_mfa']);
    const re2 = await req('POST', '/auth/reauthenticate', { ...rob, body: { password: DEMO_PASSWORD, code: totpAt(rob.secret, currentStep()) } });
    expect(re2.status, re2.raw).toBe(200);
    const c2 = await req('POST', `/role-proposals/${p.body.proposal.id}/confirm`, { ...rob, body: {} });
    expect(c2.status, c2.raw).toBe(200);
    const [ev] = await q(`select after from audit_events where action = 'auth.reauthenticated' and actor_id = $1 order by occurred_at limit 1`, [USER.roberto]);
    expect(ev.after).toMatchObject({ method: 'recovery' });
  });
});

describe('migrazione 0052: attesa delle nomine di almeno 24 ore', () => {
  it('agh_record_appointment con un’attesa di un’ora (o di un secondo) è rifiutata', async () => {
    const rec = (wait: string) =>
      inAlfa((tx) => tx.execute(sql`select agh_record_appointment(${USER.davide}::uuid, 'caio', 'hr', false, false, ARRAY[${USER.fserra}::uuid], null::timestamptz, (now() + ${wait}::interval), 'waiting_period', null::uuid)`));
    await dbRejects(() => rec('1 second'), /almeno 24 ore/);
    await dbRejects(() => rec('1 hour'), /almeno 24 ore/);
  });
});
