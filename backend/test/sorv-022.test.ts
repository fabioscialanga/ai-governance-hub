/**
 * Sorveglianza umana, sorv-0.2.2: T-180 (approvazione senza persona ammessa), residui della verifica di sicurezza
 * (tetti di AUTH_LOCK_MAX_SECONDS e AUTH_FAILURE_WINDOW_SECONDS, sslmode=disable verso un database remoto, tetto alle
 * versioni dei dati di un mese, SoD-7 nel database) e difetti dei testi (elisione davanti alle date, dueDate).
 */
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { call, freshApp, SYSTEM, TEST_ADMIN_DB, TEST_DB, TEST_STORAGE, TENANT, USER } from './helpers.js';
import { createDb } from '../src/db/client.js';
import { upgradeOversight } from '../src/seed/oversight-demo.js';
import { OVERSIGHT_IDS as PT } from '../src/seed/oversight.js';
import { MAX_METRICS_VERSIONS } from '../src/oversight/service.js';
import { assertSafeStartup, loadConfig, PROD_LIMITS } from '../src/config.js';
import { elideDateArticles, elideDeep } from '../src/util/dates.js';
import { runDeadlineJob } from '../src/jobs/deadlines.js';

let app: FastifyInstance;
let admin: pg.Pool;
const LONG = 'Riscontro documentato con colloqui, procedure e registri: la condizione è verificata sul campo.';
const cond = () => ({ result: 'satisfied', note: LONG });
const allSatisfied = { competence: cond(), authority: cond(), timeAndLoad: cond(), traceability: cond() };
const NEW_CAIO = '20000000-0000-4000-8000-0000000000c1';

async function sql(q: string, params: unknown[] = []) {
  return (await admin.query(q, params)).rows;
}
async function openTask(pointId: string, category: string) {
  const [t] = await sql(`select id, assignee_id, facts from tasks where status = 'open' and subject_type = 'decision_point' and subject_id = $1 and category = $2`, [pointId, category]);
  return t as { id: string; assignee_id: string | null; facts: { raw?: string }[] } | undefined;
}

/** Categoria A su SISTEMA-007: Franco (unico CAIO), Laura e Marco progettano; Paolo verifica → nessuno ammesso ad approvare. */
async function stuckFlow(name: string) {
  const cr = await call(app, 'POST', `/systems/${SYSTEM.sistema007}/decision-points`, USER.fserra, {
    name,
    whereFormed: 'Il motore nega il fido sotto soglia senza intervento umano',
    affects: 'Clienti',
    effectType: 'legal_or_similar',
    reversibility: 3,
    automatedWithoutReview: true,
  });
  expect(cr.status).toBe(201);
  const id = cr.body.decisionPoint.id as string;
  expect((await call(app, 'PATCH', `/decision-points/${id}`, USER.marco, { category: 'A', categoryRationale: 'Come la proposta: effetti giuridici senza esame' })).status).toBe(200);
  expect((await call(app, 'POST', `/tasks/${(await openTask(id, 'oversight_identify'))!.id}/complete`, USER.marco, {})).status).toBe(200);
  const design = { controlModel: 'in_the_loop', doubleValidation: false, suspensionHolderId: USER.marco, technicalDisableAvailable: 'yes', minReviewSeconds: { ordinary: 60 }, minReviewSource: 'Prova a tempo', knownErrorRate: 0.05, knownErrorSource: 'Fornitore' };
  for (const u of [USER.fserra, USER.laura, USER.marco]) expect((await call(app, 'PUT', `/decision-points/${id}/design`, u, design)).status).toBe(200);
  expect((await call(app, 'POST', `/decision-points/${id}/assignments`, USER.marco, { userId: USER.davide, oversightRole: 'primary_reviewer', tier: 'all', authority: 'Può cambiare l’esito', validFrom: '2026-11-01', qualificationRequired: true })).status).toBe(201);
  expect((await call(app, 'POST', `/tasks/${(await openTask(id, 'oversight_design'))!.id}/complete`, USER.marco, {})).status).toBe(200);
  expect((await call(app, 'PUT', `/decision-points/${id}/assessment`, USER.paolo, allSatisfied)).status).toBe(200);
  expect((await call(app, 'POST', `/tasks/${(await openTask(id, 'oversight_assessment'))!.id}/complete`, USER.paolo, {})).status).toBe(200);
  return id;
}

beforeAll(async () => {
  app = await freshApp();
  admin = new pg.Pool({ connectionString: TEST_ADMIN_DB, max: 2 });
  await upgradeOversight(TEST_ADMIN_DB, TEST_STORAGE);
});
afterAll(async () => {
  await admin?.end();
  await app?.close();
});

describe('T-180 approvazione senza persona ammessa', () => {
  // sorv-0.3.0 (T-190): con un membro del vertice ammesso approva il vertice come riserva; il custode resta per quando
  // non c'è nemmeno lui → qui il vertice è disattivato
  beforeAll(async () => {
    await sql(`update users set active = false where id = $1`, [USER.roberto]);
  });
  afterAll(async () => {
    await sql(`update users set active = true where id = $1`, [USER.roberto]);
  });
  it('la custodisce il CAIO: la vede, capisce il blocco, non può approvare, può solo rimandare (con voce di registro)', async () => {
    const id = await stuckFlow('Rifiuto automatico del fido (T-180)');
    const ap = await openTask(id, 'oversight_approval');
    expect(ap!.assignee_id).toBe(USER.fserra);
    expect(ap!.facts.some((f) => f.raw === 'approver_missing')).toBe(true);
    // giro 23: chi governa gli accessi riceve anche l'attività «manca una persona ammessa a decidere»
    const [m] = await sql(`select category, title from tasks where resolves_condition = $1 and status = 'open'`, [`decider:${ap!.id}`]);
    expect(m).toMatchObject({ category: 'decider_missing' });
    expect(m.title).toMatch(/^Manca una persona ammessa a decidere/);
    // compare tra le attività di Franco, con la sola azione ammessa
    const todo = (await call(app, 'GET', '/tasks?filter=todo', USER.fserra)).body as any[];
    expect(todo.some((t) => t.id === ap!.id)).toBe(true);
    const det = (await call(app, 'GET', `/tasks/${ap!.id}`, USER.fserra)).body;
    expect(det.allowedActions).toEqual(['request_integration']);
    expect(det.actionLabels.request_integration).toBe('Rimanda alla progettazione');
    expect(det.note).toMatch(/Manca chi approva/);
    const pv = (await call(app, 'GET', `/decision-points/${id}`, USER.fserra)).body;
    expect(pv.nextStep.heading).toBe('Manca chi approva questo controllo');
    expect(pv.nextStep.sentence).toMatch(/Puoi solo rimandarlo alla progettazione.*resterai escluso.*persona ammessa \(un altro CAIO/);
    expect(pv.nextStep.primaryAction).toMatchObject({ kind: 'open_decision', taskId: ap!.id });
    expect(pv.nextStep.dueDate).toBeTruthy();
    const forLaura = (await call(app, 'GET', `/decision-points/${id}`, USER.laura)).body;
    expect([forLaura.nextStep.heading, forLaura.nextStep.primaryAction]).toEqual(['Manca chi approva', null]);
    for (const action of ['approve', 'reject']) {
      const r = await call(app, 'POST', `/tasks/${ap!.id}/decision`, USER.fserra, { action, rationale: 'Provo a decidere io il controllo.' });
      expect([r.status, r.body.error?.code, r.body.error?.details?.rule], action).toEqual([403, 'SEGREGATION_OF_DUTIES', 'SoD-OVS-2']);
    }
    expect((await call(app, 'POST', `/tasks/${ap!.id}/decision`, USER.laura, { action: 'request_integration', rationale: 'Rimando io alla progettazione.' })).status).toBe(403);
    const back = await call(app, 'POST', `/tasks/${ap!.id}/decision`, USER.fserra, { action: 'request_integration', rationale: 'Manca chi approva: la progettazione la rifà un’altra persona.' });
    expect(back.status).toBe(200);
    expect((await sql('select step from decision_points where id = $1', [id]))[0].step).toBe('design');
    const ev = (await sql(`select action from audit_events where entity_id = $1 order by seq`, [id])).map((r) => r.action);
    expect(ev).toEqual(expect.arrayContaining(['oversight.approver_missing', 'oversight.returned_to_design']));
  });

  it('con una persona ammessa nuova l’approvazione passa a lei (rotta del CAIO e orologio delle scadenze)', async () => {
    const id = await stuckFlow('Rifiuto automatico del fido (T-180, ricalcolo)');
    const ap = await openTask(id, 'oversight_approval');
    expect(ap!.assignee_id).toBe(USER.fserra);
    // ricalcolo senza cambiamenti: nulla cambia
    const same = await call(app, 'POST', `/decision-points/${id}/recompute-approver`, USER.fserra, {});
    expect([same.status, same.body.changed]).toEqual([200, false]);
    expect((await call(app, 'POST', `/decision-points/${id}/recompute-approver`, USER.laura, {})).status).toBe(403);
    // arriva un secondo CAIO (non ha progettato né verificato)
    await sql(`insert into users (id, tenant_id, name, email, role) values ($1, $2, 'Carla Bianchi', 'carla.bianchi@alfa.example', 'caio')`, [NEW_CAIO, TENANT.alfa]);
    // l'orologio delle scadenze ricalcola da solo (ogni giro, idempotente)
    const { db, pool } = createDb(TEST_DB);
    try {
      await runDeadlineJob(db, { at: new Date('2026-11-30T10:00:00Z'), tenantId: TENANT.alfa });
    } finally {
      await pool.end();
    }
    const after = await openTask(id, 'oversight_approval');
    expect(after!.id).toBe(ap!.id);
    expect(after!.assignee_id).toBe(NEW_CAIO);
    expect(after!.facts.some((f) => f.raw === 'approver_missing')).toBe(false);
    // giro 23: l'attività «manca una persona ammessa» si chiude da sola e la decisione non segna più «manca»
    expect((await sql(`select count(*)::int n from tasks where resolves_condition = $1 and status = 'open'`, [`decider:${ap!.id}`]))[0].n).toBe(0);
    expect(after!.facts.some((f) => f.raw === 'assignee_inactive')).toBe(false);
    const det = (await call(app, 'GET', `/tasks/${ap!.id}`, NEW_CAIO)).body;
    expect(det.allowedActions).toEqual(expect.arrayContaining(['approve', 'request_integration']));
    expect((await sql(`select count(*)::int n from audit_events where entity_id = $1 and action = 'oversight.approver_assigned'`, [id]))[0].n).toBe(1);
    // il ricalcolo è idempotente
    expect((await call(app, 'POST', `/decision-points/${id}/recompute-approver`, USER.fserra, {})).body.changed).toBe(false);
    // Carla approva (ammessa); Franco non può più
    expect((await call(app, 'POST', `/tasks/${ap!.id}/decision`, USER.fserra, { action: 'request_integration', rationale: 'Provo a rimandare io.' })).status).toBe(403);
    expect((await call(app, 'POST', `/tasks/${ap!.id}/decision`, NEW_CAIO, { action: 'approve', rationale: 'Approvo: progettato e verificato da altre persone.' })).status).toBe(200);
    await sql(`update users set active = false where id = $1`, [NEW_CAIO]);
  });
});

describe('residui della verifica', () => {
  const CLEAN = {
    AUTH_MODE: undefined, AUTH_DEMO_MODE: undefined, AUTH_DEMO_MODE_CONSENT: undefined, AUTH_COOKIE_SECURE: undefined, AUTH_MFA_ENCRYPTION_KEY: undefined, TRUST_PROXY: undefined,
    RATE_LIMIT_MAX: undefined, REFERENCE_DATE: undefined, LOG_LEVEL: undefined, MAX_UPLOAD_BYTES: undefined, SECURITY_EVENTS_RETENTION_DAYS: undefined, SECURITY_EVENTS_MAX_NEW_PER_BUCKET: undefined,
    CORS_ORIGINS: undefined, AUTH_TRUSTED_ORIGINS: undefined, AUTH_PUBLIC_BASE_URL: undefined, AUTH_MFA_REQUIRED_ROLES: undefined, AUTH_CHALLENGE_TTL_SECONDS: undefined, AUTH_INVITE_TTL_HOURS: undefined,
    AUTH_RESET_TTL_MINUTES: undefined, AUTH_LOCK_MAX_SECONDS: undefined, AUTH_LOCK_BASE_SECONDS: undefined, AUTH_FAILURE_WINDOW_SECONDS: undefined, DATABASE_URL: undefined, DATABASE_ADMIN_URL: undefined,
    WIZARD_AI_MAX_USD_SESSION: undefined, WIZARD_AI_MAX_CALLS_SESSION: undefined, WIZARD_AI_MAX_USD_TENANT_DAY: undefined, WIZARD_AI_MAX_CALLS_TENANT_DAY: undefined, WIZARD_AI_TIMEOUT_MS: undefined, WIZARD_AI_TURN_DEADLINE_MS: undefined,
  };
  const KEY = Buffer.alloc(32, 9).toString('base64');
  function withEnv(vars: Record<string, string | undefined>, fn: () => void) {
    const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
    try {
      for (const [k, v] of Object.entries(vars)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      fn();
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  }
  const prod = (extra: Record<string, string | undefined>) => ({ ...CLEAN, NODE_ENV: 'production', AUTH_MFA_ENCRYPTION_KEY: KEY, ...extra });

  it('AUTH_LOCK_MAX_SECONDS e AUTH_FAILURE_WINDOW_SECONDS hanno un tetto in produzione (24 ore)', () => {
    expect(PROD_LIMITS.lockMaxSecondsMax).toBe(86400);
    withEnv(prod({}), () => expect(() => assertSafeStartup(loadConfig())).not.toThrow());
    withEnv(prod({ AUTH_LOCK_MAX_SECONDS: '86400', AUTH_FAILURE_WINDOW_SECONDS: '86400' }), () => expect(() => assertSafeStartup(loadConfig())).not.toThrow());
    withEnv(prod({ AUTH_LOCK_MAX_SECONDS: String(90 * 86400) }), () => expect(() => assertSafeStartup(loadConfig())).toThrow(/AUTH_LOCK_MAX_SECONDS al più 86400/));
    withEnv(prod({ AUTH_FAILURE_WINDOW_SECONDS: String(30 * 86400) }), () => expect(() => assertSafeStartup(loadConfig())).toThrow(/AUTH_FAILURE_WINDOW_SECONDS al più 86400/));
    // in sviluppo ammessi (l'ambiente delle prove li usa liberamente)
    withEnv({ ...CLEAN, NODE_ENV: 'development', AUTH_LOCK_MAX_SECONDS: String(90 * 86400) }, () => expect(() => assertSafeStartup(loadConfig())).not.toThrow());
  });

  it('sslmode=disable verso un database remoto → avvio rifiutato in produzione; in locale ammesso', () => {
    withEnv(prod({ DATABASE_URL: 'postgres://app:segreto@db.interno.example:5432/agh?sslmode=disable' }), () => expect(() => assertSafeStartup(loadConfig())).toThrow(/DATABASE_URL: sslmode=disable/));
    withEnv(prod({ DATABASE_URL: 'postgres://app:segreto@db.interno.example:5432/agh?application_name=x&sslmode=disable' }), () => expect(() => assertSafeStartup(loadConfig())).toThrow(/sslmode=disable/));
    withEnv(prod({ DATABASE_ADMIN_URL: 'postgres://own:segreto@10.0.0.5/agh?sslmode=disable' }), () => expect(() => assertSafeStartup(loadConfig())).toThrow(/DATABASE_ADMIN_URL: sslmode=disable/));
    withEnv(prod({ DATABASE_URL: 'postgres://app:segreto@db.interno.example:5432/agh?sslmode=require' }), () => expect(() => assertSafeStartup(loadConfig())).not.toThrow());
    withEnv(prod({ DATABASE_URL: 'postgres://app:segreto@127.0.0.1:5432/agh?sslmode=disable' }), () => expect(() => assertSafeStartup(loadConfig())).not.toThrow());
    withEnv(prod({ DATABASE_URL: 'postgres://app:segreto@localhost/agh?sslmode=disable' }), () => expect(() => assertSafeStartup(loadConfig())).not.toThrow());
  });

  it('lo stesso mese caricato più volte: al più 5 versioni per punto, poi 409 METRICS_VERSION_LIMIT', async () => {
    const period = '2026-09';
    const body = { period, totalCritical: 10, reviewed: 10, autoWithoutReview: 0, deviations: 1 };
    const have = (await sql(`select count(*)::int n from oversight_metrics where decision_point_id = $1 and period = $2`, [PT.sc01, period]))[0].n as number;
    for (let i = have; i < MAX_METRICS_VERSIONS; i++) expect((await call(app, 'POST', `/decision-points/${PT.sc01}/metrics`, USER.laura, body)).status).toBe(201);
    const over = await call(app, 'POST', `/decision-points/${PT.sc01}/metrics`, USER.laura, body);
    expect([over.status, over.body.error.code, over.body.error.details.field, over.body.error.details.maxVersions]).toEqual([409, 'METRICS_VERSION_LIMIT', 'period', 5]);
    expect(over.body.error.message).toMatch(/settembre 2026.*5 volte/);
    expect((await sql(`select count(*)::int n from oversight_metrics where decision_point_id = $1 and period = $2`, [PT.sc01, period]))[0].n).toBe(5);
  });

  it('SoD-7 anche nel database: un inserimento diretto dello stesso revisore nei due ruoli è rifiutato', async () => {
    const [{ id: pointId }] = await sql(`select id from decision_points where id = $1`, [PT.cv01]);
    const ins = (role: string, from = '2026-11-01', until: string | null = null) =>
      sql(
        `insert into oversight_assignments (tenant_id, decision_point_id, user_id, oversight_role, tier, authority, valid_from, valid_until, qualification_required, created_by) values ($1, $2, $3, $4, 'all', 'Esame', $5, $6, false, $3)`,
        [TENANT.alfa, pointId, USER.chiara, role, from, until],
      );
    await ins('primary_reviewer');
    await expect(ins('second_reviewer')).rejects.toThrow(/SoD-7/);
    // un incarico già finito non conta; l'autorità di escalation non è un revisore
    await ins('escalation_authority');
    await sql(`update oversight_assignments set valid_until = '2026-11-02' where decision_point_id = $1 and user_id = $2 and oversight_role = 'primary_reviewer'`, [pointId, USER.chiara]);
    await expect(ins('second_reviewer', '2026-11-01', '2027-01-31')).resolves.toBeDefined();
  });
});

describe('testi: elisione davanti alle date e dueDate', () => {
  it('«il 11» → «l’11», «dal 8» → «dall’8», «al 1» → «all’1»; le altre date non cambiano', () => {
    expect(elideDateArticles('Entro il 11 dicembre. Bastano cinque numeri.')).toBe('Entro l’11 dicembre. Bastano cinque numeri.');
    expect(elideDateArticles('Da verificare dal 8 marzo')).toBe('Da verificare dall’8 marzo');
    expect(elideDateArticles('valida fino al 1 gennaio 2027')).toBe('valida fino all’1 gennaio 2027');
    expect(elideDateArticles('Il 1 ott 2026 e nel 11 novembre; del 8/3')).toBe('L’1 ott 2026 e nell’11 novembre; dell’8/3');
    expect(elideDateArticles('entro il 10 dicembre, il 18 marzo, il 1° turno, il 11 operatori')).toBe('entro il 10 dicembre, il 18 marzo, il 1° turno, il 11 operatori');
    // testo libero altrui: com'è stato scritto
    const o = elideDeep({ nextStep: { sentence: 'Entro il 8 gennaio.' }, rationale: 'Entro il 8 gennaio.', items: [{ summary: 'Dal 1 marzo' }] });
    // T-211: i campi memorizzati (riepiloghi, titoli) escono com'erano; si elide solo la frase calcolata
    expect(o).toEqual({ nextStep: { sentence: 'Entro l’8 gennaio.' }, rationale: 'Entro il 8 gennaio.', items: [{ summary: 'Dal 1 marzo' }] });
  });

  it('nessuna risposta del presidio contiene «il 1/8/11 + mese»; con una data nella frase dueDate è valorizzata', async () => {
    const bad = /\b(il|del|al|dal|nel|sul) (1|8|11) (gennaio|febbraio|marzo|aprile|maggio|giugno|luglio|agosto|settembre|ottobre|novembre|dicembre)\b/i;
    for (const u of [USER.fserra, USER.laura, USER.giulia, USER.paolo, USER.elena]) {
      const ov = await call(app, 'GET', '/oversight', u);
      if (ov.status === 200) expect(JSON.stringify(ov.body), u).not.toMatch(bad);
      for (const id of [PT.cv01, PT.cv02, PT.sc01]) {
        const r = await call(app, 'GET', `/decision-points/${id}`, u);
        if (r.status !== 200) continue;
        expect(JSON.stringify(r.body)).not.toMatch(bad);
        const ns = r.body.nextStep;
        if (/entro (il|l’) ?\d/i.test(ns.sentence)) expect(ns.dueDate, `${u} ${id} ${ns.sentence}`).toBeTruthy();
      }
    }
  });
});
