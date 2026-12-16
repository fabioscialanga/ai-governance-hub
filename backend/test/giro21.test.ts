/**
 * Giro 21 — ventesima riprova di sicurezza (docs/sicurezza/06-verifica-owasp.md §0): T-219 (sostituire un riferimento
 * del confronto con un altro tipo o un'altra fonte passa dalla seconda persona), T-220 (chi modifica un beneficio è
 * parte in causa; il valore di partenza non si sovrascrive), T-221 (origini nei due versi), T-222 (avvisi di sicurezza
 * alla persona interessata), T-223 (intestazione dimostrativa: mai fuori dalla modalità dimostrativa, su ogni rotta di
 * scrittura; collegamenti solo con sessione), T-224 (codici di seguito non fissi), residuo A (la SESSIONE deve aver
 * provato il secondo fattore per confermare), §0.7 (testa firmata vecchia, funzioni del database con parametri
 * arbitrari, autore della testimonianza fuori dal registro).
 *
 * I test condividono lo stato e girano in ordine.
 */
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { call, freshApp, TEST_ADMIN_DB, TEST_DB, TEST_STORAGE, TENANT, USER } from './helpers.js';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { DEMO_PASSWORD } from '../src/seed/auth-demo.js';
import { currentStep, totpAt } from '../src/auth/totp.js';
import { createDb, withTenant, type Db } from '../src/db/client.js';
import { decideBoardReportAct } from '../src/domain/policy.js';
import { expandWithEdges, type OriginEdge } from '../src/domain/origins.js';
import { DEMO_CODES, upgradeShadow } from '../src/seed/shadow-demo.js';
import type { EmailConfig } from '../src/email/config.js';
import { scanRoutesStrict, SRC } from './person-fields-scan.js';

const EMAIL_ON: EmailConfig = {
  transport: 'file', enabled: true, appBaseUrl: 'https://hub.ente-di-prova.example', from: 'avvisi@ente-di-prova.example', smtp: null,
  fileDir: TEST_STORAGE + '/mail-mai-usata', maxPerRecipientHour: 100, maxPerTenantHour: 1000, digestHour: 0,
};
const EMAIL = { fserra: 'franco.serra@alfa.example', roberto: 'roberto.lombardi@alfa.example', marco: 'marco.rinaldi@alfa.example' };
const R = 'Motivazione di prova sufficientemente lunga.';

let app: FastifyInstance;
let admin: pg.Pool;
let appDb: { db: Db; pool: pg.Pool };
const q = async (text: string, params: unknown[] = []) => (await admin.query(text, params)).rows;
const inAlfa = <T>(fn: (tx: any) => Promise<T>) => withTenant(appDb.db, TENANT.alfa, fn);

type Res = { status: number; body: any; headers: Record<string, any>; raw: string };
async function req(method: string, url: string, o: { cookie?: string | null; csrf?: string; body?: unknown; demo?: string } = {}, on = app): Promise<Res> {
  const headers: Record<string, string> = {};
  if (o.cookie) headers.cookie = o.cookie;
  if (o.csrf) headers['x-csrf-token'] = o.csrf;
  if (o.demo) headers['x-demo-user'] = o.demo;
  if (o.body !== undefined) headers['content-type'] = 'application/json';
  const r = await on.inject({ method: method as any, url: `/api/v1${url}`, headers, payload: o.body !== undefined ? JSON.stringify(o.body) : undefined });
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
/** Accesso con password e secondo fattore attivato al volo; restituisce anche il segreto per i codici successivi. */
async function login(email: string, userId: string) {
  await q(`update auth_accounts set mfa_secret_enc = null, mfa_enabled_at = null, mfa_last_step = null where user_id = $1`, [userId]);
  const r = await req('POST', '/auth/login', { body: { email, password: DEMO_PASSWORD } });
  let cookie: string;
  let secret: string | null = null;
  if (r.body?.status === 'mfa_setup_required') {
    const setup = await req('POST', '/auth/mfa/setup', { body: { challengeId: r.body.challengeId } });
    secret = setup.body.secret;
    const en = await req('POST', '/auth/mfa/enable', { body: { challengeId: r.body.challengeId, code: totpAt(secret!, currentStep() - 1) } });
    expect(en.status, en.raw).toBe(200);
    cookie = cookieOf(en);
  } else {
    expect(r.status, r.raw).toBe(200);
    cookie = cookieOf(r);
  }
  const s = await req('GET', '/auth/session', { cookie });
  return { cookie, csrf: s.body.csrfToken as string, secret };
}
const edge = (user: string, origin: string, kind = 'create', at = '2026-11-20T10:00:00Z') =>
  q(`insert into account_origins (tenant_id, user_id, origin_user_id, kind, created_at) values ($1, $2, $3, $4, $5)`, [TENANT.alfa, user, origin, kind, at]);
async function person(name: string, role = 'compliance'): Promise<string> {
  const [u] = await q(`insert into users (tenant_id, name, email, role) values ($1, $2, $3, $4::user_role) returning id`, [TENANT.alfa, name, `${name.toLowerCase().replace(/\W+/g, '.')}@alfa.example`, role]);
  return u.id;
}
/** Errore del database atteso (il messaggio contiene il testo dato). */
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
  await (await freshApp()).close();
  // invio delle e-mail acceso (solo coda e trasporto su file mai usato: nessuna e-mail esce dalla macchina)
  app = await buildApp(
    loadConfig({ nodeEnv: 'test', authMode: 'demo', databaseUrl: TEST_DB, storageDir: TEST_STORAGE, logLevel: 'silent', referenceDate: '2026-11-30', rateLimitMax: 100_000, email: EMAIL_ON }),
  );
  admin = new pg.Pool({ connectionString: TEST_ADMIN_DB, max: 3 });
  appDb = createDb(TEST_DB);
}, 180_000);
afterAll(async () => {
  await appDb?.pool.end();
  await admin?.end();
  await app?.close();
});

describe('T-219 confronto: sostituire un riferimento approvato passa dalla seconda persona', () => {
  it('obiettivo interno → fonte esterna di pari valore: 202 in attesa; resta in vigore l’obiettivo interno', async () => {
    await q(`insert into tenant_modules (tenant_id, module, active, changed_at) values ($1, 'benchmark', true, now()) on conflict (tenant_id, module) do update set active = true`, [TENANT.alfa]);
    const a = await call(app, 'POST', '/comparison/references', USER.fserra, { indicatorKey: 'risk_approved', kind: 'internal_target', value: 95, sourceText: 'Piano di governo 2026', rationale: R });
    expect(a.status, a.raw).toBe(201);
    const b = await call(app, 'POST', '/comparison/references', USER.laura, { indicatorKey: 'risk_approved', kind: 'external_cited', value: 95, sourceText: 'Rapporto di settore 2026', rationale: R });
    expect([b.status, b.body.status], b.raw).toEqual([202, 'awaiting_decision']);
    const [act] = await q(`select kind, value::float as value from comparison_references where tenant_id = $1 and indicator_key = 'risk_approved' and status = 'active'`, [TENANT.alfa]);
    expect(act).toMatchObject({ kind: 'internal_target', value: 95 });
  });

  it('stesso tipo e valore, altra fonte: 202; conferma identica e valore più severo dello stesso tipo: subito', async () => {
    const same = await call(app, 'POST', '/comparison/references', USER.fserra, { indicatorKey: 'inventory', kind: 'internal_target', value: 80, sourceText: 'Piano di governo A', rationale: R });
    expect(same.status, same.raw).toBe(201);
    const src = await call(app, 'POST', '/comparison/references', USER.laura, { indicatorKey: 'inventory', kind: 'internal_target', value: 80, sourceText: 'Piano di governo B', rationale: R });
    expect(src.status, src.raw).toBe(202);
    const stricter = await call(app, 'POST', '/comparison/references', USER.laura, { indicatorKey: 'human_oversight', kind: 'internal_target', value: 50, sourceText: 'Piano di governo A', rationale: R });
    expect(stricter.status).toBe(201);
    expect((await call(app, 'POST', '/comparison/references', USER.laura, { indicatorKey: 'human_oversight', kind: 'internal_target', value: 60, sourceText: 'Piano di governo A', rationale: R })).status).toBe(201);
  });

  it('nel database: un riferimento «attivo» che cambia tipo è rifiutato (anche dritto, da agh_app)', async () => {
    await dbRejects(
      () => inAlfa((tx) => tx.execute(sql`insert into comparison_references (tenant_id, indicator_key, kind, value, source_text, rationale, proposed_by, status, action) values (${TENANT.alfa}, 'human_oversight', 'external_cited', 60, 'Fonte esterna di settore', ${R}, ${USER.laura}, 'active', 'set')`)),
      /lo decide un'altra persona/,
    );
  });
});

describe('T-220 iniziative: chi modifica il beneficio è parte in causa; il valore di partenza non si sovrascrive', () => {
  let ini = '';
  let ben = '';
  it('Laura riscrive definizione e obiettivo → poi non rileva il valore di partenza (403 SoD-INI-2)', async () => {
    expect((await call(app, 'PATCH', '/modules/value', USER.fserra, { active: true, rationale: 'Avvio della misura del valore delle iniziative.' })).status).toBe(200);
    const c = await call(app, 'POST', '/initiatives', USER.marco, { title: 'Risposte ai clienti più rapide', objectiveText: 'Ridurre i tempi di risposta ai clienti.', processName: 'Assistenza', origin: 'planned', systemIds: [] });
    expect(c.status, c.raw).toBe(201);
    ini = c.body.id;
    const b = await call(app, 'POST', `/initiatives/${ini}/benefits`, USER.marco, { family: 'operational', metric: 'Tempo di risposta', unit: 'ore', definition: 'Ore medie tra richiesta e risposta.', direction: 'decrease', targetValue: 10, comparisonMethod: 'adjusted_periods', firstMeasureOn: '2027-06-30', measuredOnStaff: false, isPrimary: true });
    expect(b.status, b.raw).toBe(201);
    ben = b.body.id;
    const p = await call(app, 'PATCH', `/initiatives/${ini}/benefits/${ben}`, USER.laura, { definition: 'Ore medie, solo richieste semplici.', targetValue: 1 });
    expect(p.status, p.raw).toBe(200);
    expect((await q(`select edited_by from initiative_benefits where id = $1`, [ben]))[0].edited_by).toEqual([USER.laura]);
    const bl = await call(app, 'POST', `/initiatives/${ini}/benefits/${ben}/baseline`, USER.laura, { value: 20, period: '2026-Q3', source: 'Registro interno' });
    expect([bl.status, bl.body.error?.code, bl.body.error?.details?.rule], bl.raw).toEqual([403, 'SEGREGATION_OF_DUTIES', 'SoD-INI-2']);
    expect(bl.body.error.details.partyReason).toMatch(/modificato/);
  });

  it('un’altra persona rileva; un secondo rilevamento → 409 BASELINE_ALREADY_RECORDED; anche dritto nel database', async () => {
    const ok = await call(app, 'POST', `/initiatives/${ini}/benefits/${ben}/baseline`, USER.fserra, { value: 20, period: '2026-Q3', source: 'Registro interno' });
    expect(ok.status, ok.raw).toBe(200);
    const again = await call(app, 'POST', `/initiatives/${ini}/benefits/${ben}/baseline`, USER.fserra, { value: 2, period: '2026-Q3', source: 'Altra fonte' });
    expect([again.status, again.body.error?.code], again.raw).toEqual([409, 'BASELINE_ALREADY_RECORDED']);
    await dbRejects(() => inAlfa((tx) => tx.execute(sql`update initiative_benefits set baseline_value = 2 where id = ${ben}`)), /BASELINE_ALREADY_RECORDED/);
    await dbRejects(() => inAlfa((tx) => tx.execute(sql`update initiative_benefits set edited_by = '{}' where id = ${ben}`)), /cresce soltanto/);
    // chi ha modificato non è nemmeno chi misura né chi decide: è parte in causa dell'iniziativa
    expect((await q(`select baseline_value::float as v from initiative_benefits where id = $1`, [ben]))[0].v).toBe(20);
  });
});

describe('T-221 origini nei due versi (chiusura transitiva, 12 mesi)', () => {
  const at = new Date('2026-11-30T12:00:00Z');
  const e = (userId: string, originId: string, when = '2026-06-01T00:00:00Z'): OriginEdge => ({ userId, originId, at: new Date(when), kind: 'create' });
  it('unità: parte A creata da B creato da C → B e C sono parti; chi A ha creato pure; un anello di 13 mesi fa no', () => {
    const edges = [e('A', 'B'), e('B', 'C'), e('D', 'A'), e('C', 'Z', '2025-10-01T00:00:00Z')];
    const out = expandWithEdges(edges, new Map([['A', 'ha preparato']]), at, null, (x) => x);
    expect([...out.keys()].sort()).toEqual(['A', 'B', 'C', 'D']);
    expect(out.get('B')).toMatch(/^è origine di A/);
    expect(out.get('C')).toMatch(/^è origine di A \(catena di 2 anelli/);
    expect(out.get('D')).not.toMatch(/^è origine/);
  });

  it('relazione al vertice: chi ha creato chi prepara non rivede (SoD-BRD-1); chi ha nominato chi ha creato chi prepara non decide (SoD-BRD-2)', async () => {
    // persone nuove (senza account): le origini di Franco e Roberto restano quelle del seme
    const prep = await person('Ottavia Preparatrice');
    const caio = await person('Carlo Creatore', 'caio');
    const board = await person('Bianca Nominatrice', 'board');
    await edge(prep, caio); // il CAIO ha creato la preparatrice
    await edge(caio, board, 'appointment'); // il vertice ha nominato il CAIO
    const lite = { id: '00000000-0000-4000-8000-0000000021aa', status: 'in_review', preparedBy: prep, reviewerId: caio, approverId: board };
    const rv = await inAlfa((tx) => decideBoardReportAct(tx, TENANT.alfa, { userId: caio, role: 'caio' }, lite, { act: 'review' }));
    expect(rv).toMatchObject({ allowed: false, rule: 'SoD-BRD-1' });
    expect(rv.reason).toMatch(/deriva da te/);
    const dc = await inAlfa((tx) => decideBoardReportAct(tx, TENANT.alfa, { userId: board, role: 'board' }, { ...lite, status: 'awaiting_decision' }, { act: 'decide' }));
    expect(dc).toMatchObject({ allowed: false, rule: 'SoD-BRD-2' });
    // il verso di prima resta: chi la preparatrice ha creato non rivede
    const child = await person('Pietro Creatura', 'caio');
    await edge(child, prep, 'invite');
    expect(await inAlfa((tx) => decideBoardReportAct(tx, TENANT.alfa, { userId: child, role: 'caio' }, { ...lite, reviewerId: child }, { act: 'review' }))).toMatchObject({ allowed: false, rule: 'SoD-BRD-1' });
    // chi non è legato rivede
    expect(await inAlfa((tx) => decideBoardReportAct(tx, TENANT.alfa, { userId: USER.laura, role: 'compliance' }, { ...lite, reviewerId: USER.laura }, { act: 'review' }))).toMatchObject({ allowed: true });
  });
});

describe('T-222 avvisi di sicurezza alla persona interessata', () => {
  it('azzeramento del secondo fattore da parte di un amministratore: notifica sempre, e-mail anche con preferenza «none»', async () => {
    expect((await call(app, 'PUT', '/me/notification-preferences', USER.marco, { email: 'none' })).status).toBe(200);
    const a = await login(EMAIL.fserra, USER.fserra);
    const r = await req('POST', `/users/${USER.marco}/mfa/reset`, { ...a, body: {} });
    expect(r.status, r.raw).toBe(204);
    expect((await q(`select urgent from notifications where user_id = $1 and event = 'auth.mfa_reset'`, [USER.marco])).map((x) => x.urgent)).toEqual([true]);
    const mail = await q(`select security from email_outbox where user_id = $1`, [USER.marco]);
    expect(mail.map((x) => x.security)).toEqual([true]);
  });

  it('cambio della password: notifica e e-mail di sicurezza (preferenza «none»)', async () => {
    const before = (await q(`select count(*)::int n from email_outbox where user_id = $1 and security`, [USER.marco]))[0].n;
    const s = await login('marco.rinaldi@alfa.example', USER.marco);
    const r = await req('POST', '/auth/password/change', { ...s, body: { currentPassword: DEMO_PASSWORD, newPassword: 'Lampione-Verde-Settembre-41' } });
    expect(r.status, r.raw).toBeLessThan(300);
    expect((await q(`select 1 from notifications where user_id = $1 and event = 'auth.password_changed'`, [USER.marco])).length).toBe(1);
    expect((await q(`select count(*)::int n from email_outbox where user_id = $1 and security`, [USER.marco]))[0].n).toBe(before + 1);
  });
});

describe('T-223 intestazione dimostrativa', () => {
  it('fuori dalla modalità dimostrativa OGNI rotta di scrittura risponde 401 alla sola intestazione', async () => {
    const off = await buildApp(
      loadConfig({ nodeEnv: 'test', authMode: '', authDemoMode: false, databaseUrl: TEST_DB, storageDir: TEST_STORAGE, logLevel: 'silent', referenceDate: '2026-11-30', rateLimitMax: 100_000 }),
    );
    try {
      const { routes, unreadable } = scanRoutesStrict(SRC);
      expect(unreadable).toEqual([]);
      const keys = [...new Set(routes.map((r) => r.key))].filter((k) => !k.startsWith('GET '));
      // le rotte nuove ci sono tutte
      for (const p of ['POST /integrations', 'POST /shadow-ai/reports', 'POST /board/reports', 'POST /initiatives', 'POST /comparison/references']) expect(keys, p).toContain(p);
      const notRejected: string[] = [];
      for (const k of keys) {
        const [method, route] = k.split(' ');
        const url = route.replace(/:[A-Za-z]+/g, '00000000-0000-4000-8000-000000000001');
        if (!url.startsWith('/') || url === '/health') continue;
        const r = await req(method, url, { demo: USER.fserra, body: {} }, off);
        if (r.status !== 401) notRejected.push(`${k} → ${r.status}`);
      }
      expect(keys.length).toBeGreaterThan(100);
      expect(notRejected).toEqual([]);
    } finally {
      await off.close();
    }
  });

  it('in modalità dimostrativa la gestione dei collegamenti chiede comunque una sessione (403 session_required)', async () => {
    const r = await call(app, 'POST', '/integrations', USER.fserra, { provider: 'slack', label: 'Prova', destinationUrl: 'https://hooks.slack.com/services/TDEMO/BDEMO/x', events: [] });
    expect([r.status, r.body.error?.details?.reason], r.raw).toEqual([403, 'session_required']);
  });
});

describe('T-224 codici di seguito del seme', () => {
  it('nessun codice fisso nei sorgenti; i codici del seme sono casuali e lunghi', async () => {
    await upgradeShadow(TEST_ADMIN_DB);
    const src = fs.readFileSync(path.join(SRC, 'seed', 'shadow-demo.ts'), 'utf8');
    expect(src).not.toMatch(/DEMO-SA0\d-/);
    expect(DEMO_CODES.sa1).not.toBe('');
    expect(DEMO_CODES.sa1).not.toBe(DEMO_CODES.sa2);
    expect(DEMO_CODES.sa1.replace(/-/g, '').length).toBeGreaterThanOrEqual(32);
  });
});

describe('residuo A: confermare una nomina richiede una SESSIONE aperta con il secondo fattore', () => {
  it('sessione senza prova del secondo fattore → 403 session_without_mfa; dopo password e codice → conferma', async () => {
    const a = await login(EMAIL.fserra, USER.fserra);
    const p = await req('POST', `/users/${USER.davide}/role`, { ...a, body: { role: 'auditor', rationale: R } });
    expect(p.status, p.raw).toBe(202);
    let rob = await login(EMAIL.roberto, USER.roberto);
    if (!rob.secret) {
      // il vertice non è obbligato al secondo fattore all'accesso: lo attiva da «Il mio accesso»
      const setup = await req('POST', '/auth/mfa/setup', { ...rob, body: {} });
      expect(setup.status, setup.raw).toBe(200);
      const en = await req('POST', '/auth/mfa/enable', { ...rob, body: { code: totpAt(setup.body.secret, currentStep() - 1), currentPassword: DEMO_PASSWORD } });
      expect(en.status, en.raw).toBe(200);
      const cookie = cookieOf(en);
      rob = { cookie, csrf: (await req('GET', '/auth/session', { cookie })).body.csrfToken, secret: setup.body.secret };
    }
    // la sessione nata con il codice lo ricorda; una sessione di prima (o aperta senza codice) no
    expect((await q(`select count(*)::int n from auth_sessions where user_id = $1 and revoked_at is null and mfa_at is not null`, [USER.roberto]))[0].n).toBe(1);
    await q(`update auth_sessions set mfa_at = null where user_id = $1 and revoked_at is null`, [USER.roberto]);
    const c = await req('POST', `/role-proposals/${p.body.proposal.id}/confirm`, { ...rob, body: {} });
    expect([c.status, c.body.error?.code, c.body.error?.details?.reason], c.raw).toEqual([403, 'MFA_REQUIRED_TO_CONFIRM', 'session_without_mfa']);
    const re = await req('POST', '/auth/reauthenticate', { ...rob, body: { password: DEMO_PASSWORD, code: totpAt(rob.secret!, currentStep()) } });
    expect(re.status, re.raw).toBe(200);
    const c2 = await req('POST', `/role-proposals/${p.body.proposal.id}/confirm`, { ...rob, body: {} });
    expect(c2.status, c2.raw).toBe(200);
  });
});

describe('§0.7 funzioni del database chiamabili da agh_app: parametri incoerenti rifiutati', () => {
  it('agh_record_appointment: aumento registrato come revoca, attesa senza scadenza, modo sconosciuto, data fuori finestra', async () => {
    const call4 = (via: string, o: { role?: string; prev?: string; admin?: boolean; wait?: string | null; at?: string | null} = {}) =>
      inAlfa((tx) =>
        tx.execute(sql`select agh_record_appointment(${USER.davide}::uuid, ${o.role ?? 'caio'}, ${o.prev ?? 'hr'}, ${o.admin ?? false}, false, ARRAY[${USER.fserra}::uuid], ${o.at ?? null}::timestamptz, ${o.wait ?? null}::timestamptz, ${via}, null::uuid)`),
      );
    await dbRejects(() => call4('revocation'), /non si registra come revoca/);
    await dbRejects(() => call4('waiting_period'), /almeno 24 ore/);
    await dbRejects(() => call4('ordinary'), /modo non ammesso/);
    await dbRejects(() => call4('waiting_period', { at: '2024-01-01T00:00:00Z', wait: '2024-02-01T00:00:00Z' }), /finestra/);
    await dbRejects(() => call4('two_person'), /proposta confermata/);
  });

  it('agh_record_origin: tipo sconosciuto e data retrodatata rifiutati', async () => {
    await dbRejects(() => inAlfa((tx) => tx.execute(sql`select agh_record_origin(${USER.davide}::uuid, ${USER.fserra}::uuid, 'friend', null, null)`)), /tipo non ammesso/);
    await dbRejects(() => inAlfa((tx) => tx.execute(sql`select agh_record_origin(${USER.davide}::uuid, ${USER.fserra}::uuid, 'create', null, '2024-01-01T00:00:00Z'::timestamptz)`)), /finestra/);
  });

  it('agh_comparison_snapshot_write: ripresa del trimestre in corso, numeri incoerenti, gruppi negativi rifiutati', async () => {
    const w = (period: string, num: number, den: number, groups: unknown, source = 'quarter_end') =>
      inAlfa((tx) => tx.execute(sql`select agh_comparison_snapshot_write(${period}, 'inventory', 'r', ${num}, ${den}, ${JSON.stringify(groups)}::jsonb, ${source})`));
    const [{ cur }] = await q(`select to_char(now() at time zone 'Europe/Rome', 'YYYY') || '-Q' || to_char(now() at time zone 'Europe/Rome', 'Q') as cur`);
    await dbRejects(() => w(cur, 1, 2, {}, 'governance_snapshot'), /trimestri passati/);
    await dbRejects(() => w('2025-Q1', 5, 2, {}), /numeri non coerenti/);
    await dbRejects(() => w('2025-Q1', 1, 2, { area: [{ key: 'x', numerator: -1, denominator: 2, systems: 2, owners: 1 }] }), /non coerenti/);
    await dbRejects(() => w('2025-Q1', 1, 2, { area: [{ key: 'x', numerator: 1, denominator: 2, systems: 1, owners: 3 }] }), /non coerenti/);
  });
});

describe('§0.7 catena: una testa firmata vecchia non vale come prova attuale', () => {
  it('con --max-age-days la testa oltre l’età massima non è valida; dice quante righe sono venute dopo', async () => {
    const { generateHeadKeys } = await import('../src/audit/head-signature.js');
    const { runSignedHead, runSignedVerify } = await import('../src/audit/chain-cli.js');
    const k = generateHeadKeys('ml-dsa-65');
    const signed = await runSignedHead(TEST_DB, TENANT.alfa, k.privatePem);
    await q(`insert into audit_events (tenant_id, actor_name, action, entity_type, summary) values ($1, 'Sistema', 'prova.evento', 'tenant', 'Evento dopo la firma')`, [TENANT.alfa]);
    const now = await runSignedVerify(TEST_DB, signed, k.publicPem, { maxAgeDays: 7 });
    expect(now.ok, JSON.stringify(now.freshness)).toBe(true);
    expect(now.chains.find((c) => c.table === 'audit_events')!.rowsAfter).toBeGreaterThanOrEqual(1);
    const later = new Date(Date.parse(now.generatedAt!) + 30 * 86_400_000);
    const old = await runSignedVerify(TEST_DB, signed, k.publicPem, { maxAgeDays: 7, now: later });
    expect(old).toMatchObject({ ok: false, signature: { ok: true }, freshness: { fresh: false, maxAgeDays: 7 } });
    // senza età massima resta una prova (vera) di uno stato passato
    expect((await runSignedVerify(TEST_DB, signed, k.publicPem, { now: later })).ok).toBe(true);
  });
});

describe('§0.7 cultura: l’autore della testimonianza non entra nel registro', () => {
  it('nessuna voce experience.* del registro contiene un riferimento all’autore', async () => {
    const src = fs.readFileSync(path.join(SRC, 'domain', 'culture-service.ts'), 'utf8');
    expect(src).not.toMatch(/after:\s*\{\s*authorRef/);
  });
});
