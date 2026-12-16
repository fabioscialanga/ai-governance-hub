/**
 * Sorveglianza umana, sorv-0.2.1: correzioni della verifica di sicurezza (docs/sicurezza/06-verifica-owasp.md §0,
 * T-174 … T-179) e osservazioni (attivazione con seconda approvazione, policy interna leggibile e con conferma
 * dell'identità, quota dei documenti, prossimo passo coerente).
 */
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { call, freshApp, multipart, SYSTEM, TENANT, TEST_ADMIN_DB, TEST_STORAGE, USER } from './helpers.js';
import { upgradeOversight } from '../src/seed/oversight-demo.js';
import { OVERSIGHT_IDS as PT } from '../src/seed/oversight.js';
import { metricsProblem } from '../src/oversight/service.js';
import { firstAllowedPeriod } from '../src/oversight/rules.js';
import { DOC_QUOTA } from '../src/routes/oversight.js';
import { DEMO_PASSWORD } from '../src/seed/auth-demo.js';
import { currentStep, totpAt } from '../src/auth/totp.js';

let app: FastifyInstance;
let admin: pg.Pool;
const LONG = 'Riscontro documentato con colloqui, procedure e registri: la condizione è verificata sul campo.';
const cond = () => ({ result: 'satisfied', note: LONG });
const allSatisfied = { competence: cond(), authority: cond(), timeAndLoad: cond(), traceability: cond() };
const H = 'pointCode,period,totalCritical,reviewed,autoWithoutReview,deviations';

async function sql(q: string, params: unknown[] = []) {
  return (await admin.query(q, params)).rows;
}
async function openTask(pointId: string, category: string) {
  const [t] = await sql(`select id, assignee_id from tasks where status = 'open' and subject_type = 'decision_point' and subject_id = $1 and category = $2`, [pointId, category]);
  return t as { id: string; assignee_id: string | null } | undefined;
}
async function importCsv(user: string, text: string) {
  const mp = multipart({}, { name: 'dati.csv', content: Buffer.from(text, 'utf8'), type: 'text/csv' });
  const res = await app.inject({ method: 'POST', url: '/api/v1/oversight/metrics/import', headers: { 'x-demo-user': user, 'content-type': mp.contentType }, payload: mp.payload });
  return { status: res.statusCode, body: JSON.parse(res.body) };
}
async function uploadDoc(user: string) {
  const mp = multipart({ title: 'Documento di prova' }, { name: 'nota.txt', content: Buffer.from('Documento di prova (fittizio).\n') });
  const res = await app.inject({ method: 'POST', url: '/api/v1/oversight/documents', headers: { 'x-demo-user': user, 'content-type': mp.contentType }, payload: mp.payload });
  return { status: res.statusCode, body: JSON.parse(res.body) };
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

describe('T-174 separazione dei compiti su TUTTI i contributori della versione', () => {
  it('chi ha salvato il progetto (anche non per ultimo) non verifica né approva; chi ha verificato non approva', async () => {
    const cr = await call(app, 'POST', `/systems/${SYSTEM.sistema007}/decision-points`, USER.fserra, {
      name: 'Rifiuto automatico del fido',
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
    expect((await sql('select designer_id from decision_points where id = $1', [id]))[0].designer_id).toBe(USER.marco);
    expect((await sql(`select user_id from oversight_contributions where decision_point_id = $1 and kind = 'design' order by created_at`, [id])).map((r) => r.user_id)).toEqual([USER.fserra, USER.laura, USER.marco]);
    expect((await call(app, 'POST', `/decision-points/${id}/assignments`, USER.marco, { userId: USER.davide, oversightRole: 'primary_reviewer', tier: 'all', authority: 'Può cambiare l’esito', validFrom: '2026-11-01', qualificationRequired: true })).status).toBe(201);
    expect((await call(app, 'POST', `/tasks/${(await openTask(id, 'oversight_design'))!.id}/complete`, USER.marco, {})).status).toBe(200);
    // il verificatore scelto dal server non è Laura (ha progettato): Security
    const at = await openTask(id, 'oversight_assessment');
    expect(at!.assignee_id).toBe(USER.paolo);
    const d = (await call(app, 'GET', `/decision-points/${id}`, USER.laura)).body;
    expect(d.permissions.canAssess).toBe(false);
    const byLaura = await call(app, 'PUT', `/decision-points/${id}/assessment`, USER.laura, allSatisfied);
    expect([byLaura.status, byLaura.body.error?.code, byLaura.body.error?.details?.rule]).toEqual([403, 'SEGREGATION_OF_DUTIES', 'SoD-OVS-1']);
    expect((await call(app, 'PUT', `/decision-points/${id}/assessment`, USER.paolo, allSatisfied)).status).toBe(200);
    expect((await call(app, 'POST', `/tasks/${at!.id}/complete`, USER.paolo, {})).status).toBe(200);
    // per A approva il CAIO, ma Franco ha progettato: (sorv-0.3.0, T-190) approva il vertice come riserva
    const ap = await openTask(id, 'oversight_approval');
    expect(ap!.assignee_id).toBe(USER.roberto);
    // anche forzando l'assegnazione dal database: Franco (progettista) e Paolo (verificatore) → SoD-OVS-2
    for (const u of [USER.fserra, USER.paolo]) {
      await sql('update tasks set assignee_id = $1 where id = $2', [u, ap!.id]);
      const r = await call(app, 'POST', `/tasks/${ap!.id}/decision`, u, { action: 'approve', rationale: 'Approvo il controllo come progettato.' });
      expect([r.status, r.body.error?.code, r.body.error?.details?.rule], u).toEqual([403, 'SEGREGATION_OF_DUTIES', 'SoD-OVS-2']);
    }
  });

  it('le voci di contributo sono in sola aggiunta (il database rifiuta modifiche e cancellazioni)', async () => {
    await expect(sql(`update oversight_contributions set user_id = $1`, [USER.elena])).rejects.toThrow();
    await expect(sql(`delete from oversight_contributions`)).rejects.toThrow();
  });
});

describe('T-175 un incarico chiuso non si riapre; niente fine nel passato', () => {
  it('chiudere, poi riaprire → 400 ASSIGNMENT_CLOSED; allungare → 400; fine nel passato → 400; SoD-7 regge', async () => {
    const add = (role: string, extra: Record<string, unknown> = {}) =>
      call(app, 'POST', `/decision-points/${PT.cv01}/assignments`, USER.giulia, { userId: USER.paolo, oversightRole: role, tier: 'all', authority: 'Esame dei casi', validFrom: '2026-11-01', qualificationRequired: false, ...extra });
    const sec = await add('second_reviewer', { validUntil: '2027-03-31' });
    expect(sec.status).toBe(201);
    const id = sec.body.assignment.id;
    expect((await add('primary_reviewer')).body.error.code).toBe('SAME_PERSON_DOUBLE_VALIDATION');
    expect((await add('primary_reviewer', { validUntil: '2026-11-15' })).body.error.details.field).toBe('validUntil'); // fine nel passato
    const ext = await call(app, 'PATCH', `/oversight-assignments/${id}`, USER.giulia, { validUntil: '2027-06-30' });
    expect([ext.status, ext.body.error.code]).toEqual([400, 'ASSIGNMENT_END_NOT_EXTENDABLE']);
    const past = await call(app, 'PATCH', `/oversight-assignments/${id}`, USER.giulia, { validUntil: '2026-11-29' });
    expect([past.status, past.body.error.code, past.body.error.details.field]).toEqual([400, 'VALIDATION_ERROR', 'validUntil']);
    expect((await call(app, 'PATCH', `/oversight-assignments/${id}`, USER.giulia, { validUntil: '2026-11-30' })).status).toBe(200);
    expect((await add('primary_reviewer')).status).toBe(201);
    const reopen = await call(app, 'PATCH', `/oversight-assignments/${id}`, USER.giulia, { validUntil: '2099-12-31' });
    expect([reopen.status, reopen.body.error.code]).toEqual([400, 'ASSIGNMENT_CLOSED']);
    const roles = (await call(app, 'GET', `/decision-points/${PT.cv01}`, USER.fserra)).body.assignments.filter((a: any) => a.userId === USER.paolo && a.active).map((a: any) => a.oversightRole);
    expect(roles).toEqual(['primary_reviewer']);
    // seconda linea: il database non lascia riaprire né allungare
    await expect(sql(`update oversight_assignments set valid_until = '2099-12-31' where id = $1`, [id])).rejects.toThrow(/non si riapre/);
    await expect(sql(`update oversight_assignments set valid_until = null where id = $1`, [id])).rejects.toThrow(/non si riapre/);
  });
});

describe('T-176 periodi dei dati mensili', () => {
  it('anno 1, 1999 e oltre 24 mesi → 400 period; mai prima dell’entrata in esercizio', async () => {
    for (const period of ['0001-01', '1999-01', '2024-10']) {
      const r = await call(app, 'POST', `/decision-points/${PT.sc01}/metrics`, USER.laura, { period, totalCritical: 1, reviewed: 1, autoWithoutReview: 0, deviations: 0 });
      expect([r.status, r.body.error?.details?.field], period).toEqual([400, 'period']);
    }
    expect((await call(app, 'POST', `/decision-points/${PT.sc01}/metrics`, USER.laura, { period: '2024-11', totalCritical: 1, reviewed: 1, autoWithoutReview: 0, deviations: 0 })).status).toBe(201);
    expect(firstAllowedPeriod('2026-11-30')).toBe('2024-11');
    expect(firstAllowedPeriod('2026-11-30', '2026-03-15')).toBe('2026-03');
    expect(metricsProblem({ period: '2026-02', totalCritical: 1, reviewed: 1, autoWithoutReview: 0, deviations: 0 }, true, '2026-11-30', '2026-03-15')?.field).toBe('period');
    expect(metricsProblem({ period: '2026-03', totalCritical: 1, reviewed: 1, autoWithoutReview: 0, deviations: 0 }, true, '2026-11-30', '2026-03-15')).toBeNull();
  });
});

describe('T-177 una riga per punto e mese in ogni file', () => {
  it('righe ripetute → nulla importato, ogni riga con il motivo (solo numeri di riga)', async () => {
    const before = (await sql(`select count(*)::int n from oversight_metrics where decision_point_id = $1`, [PT.sc01]))[0].n;
    const r = await importCsv(USER.laura, `${H}\n${Array.from({ length: 30 }, () => 'DP-012-01,2026-07,10,10,0,1').join('\n')}\nDP-012-01,2026-06,10,10,0,1\n`);
    expect([r.status, r.body.imported, r.body.rejected.length]).toEqual([200, 0, 31]);
    expect(r.body.rejected[1].reason).toMatch(/già presenti alla riga 2/);
    expect(r.body.rejected[30].reason).toMatch(/righe ripetute/);
    expect((await sql(`select count(*)::int n from oversight_metrics where decision_point_id = $1`, [PT.sc01]))[0].n).toBe(before);
    // codice in minuscolo = stesso punto
    expect((await importCsv(USER.laura, `${H}\nDP-012-01,2026-05,10,10,0,1\ndp-012-01,2026-05,10,10,0,1\n`)).body.imported).toBe(0);
    expect((await importCsv(USER.laura, `${H}\nDP-012-01,2026-05,10,10,0,1\nDP-012-01,2026-04,10,10,0,1\n`)).body.imported).toBe(2);
  });
});

describe('T-178 registri: le voci del presidio seguono la visibilità S.2', () => {
  it('registro dell’impiego: nulla del presidio a procurement, board e responsabili di altri impieghi; HR solo dove è revisore', async () => {
    const ov = async (u: string) => {
      const r = await call(app, 'GET', `/systems/${SYSTEM.selezioneCv}/audit-trail?limit=100`, u);
      expect(r.status).toBe(200);
      return r.body.items as any[];
    };
    const isOv = (e: any) => /^oversight\./.test(e.action) || e.entityType === 'decision_point' || e.entityType === 'time_data_basis';
    const caio = await ov(USER.fserra);
    expect(caio.filter(isOv).length).toBeGreaterThan(5);
    for (const u of [USER.chiara, USER.sara, USER.roberto]) expect((await ov(u)).filter(isOv), u).toEqual([]);
    const hr = (await ov(USER.davide)).filter(isOv);
    expect(hr.length).toBeGreaterThan(0);
    expect(hr.every((e) => e.entityId === PT.cv01)).toBe(true);
    // attività e decisioni dei punti (motivazioni): non a chi non vede l'attività
    const decisionIds = (await sql(`select id from decisions where task_id in (select id from tasks where subject_type = 'decision_point')`)).map((r) => r.id);
    if (decisionIds.length) for (const u of [USER.chiara, USER.sara]) expect((await ov(u)).some((e) => decisionIds.includes(e.entityId))).toBe(false);
    // Giulia (responsabile di Selezione CV) vede tutto il presidio del suo impiego
    expect((await ov(USER.giulia)).filter(isOv).length).toBe(caio.filter(isOv).length);
  });
});

describe('Attivazione con seconda approvazione (S.1)', () => {
  it('attivare oversight → 202 con richiesta; la conferma di una seconda persona lo accende', async () => {
    const mod = (await call(app, 'GET', '/modules', USER.anna)).body.find((m: any) => m.key === 'oversight');
    expect(mod).toMatchObject({ active: false, requiresSecondApproval: true, activationRequiresSecondApproval: true });
    const r = await call(app, 'PATCH', '/modules/oversight', USER.anna, { active: true, rationale: 'Avviamo la sorveglianza umana dei punti decisionali.' });
    expect(r.status).toBe(202);
    expect(r.body).toMatchObject({ active: false, pendingChange: { active: true } });
    expect((await call(app, 'GET', '/me', USER.anna)).body.activeModules).not.toContain('oversight');
    const taskId = r.body.pendingChange.taskId;
    const [t] = await sql('select assignee_id, title from tasks where id = $1', [taskId]);
    expect(t.title).toMatch(/attivazione/);
    expect(t.assignee_id).not.toBe(USER.anna);
    const ok = await call(app, 'POST', `/tasks/${taskId}/decision`, t.assignee_id, { action: 'approve', rationale: 'Confermo l’attivazione del presidio.' });
    expect(ok.status).toBe(200);
    expect((await call(app, 'GET', '/me', USER.anna)).body.activeModules).toContain('oversight');
    // ripristino (Beta: presidio spento nel seed)
    await sql(`update tenant_modules set active = false where tenant_id = $1 and module = 'oversight'`, [TENANT.beta]);
  });
});

describe('Policy interna: lettura, permesso, conferma dell’identità', () => {
  it('GET con elenco completo, nota, chi e quando; permesso calcolato; HR e board → 403', async () => {
    const put = await call(app, 'PUT', '/settings/oversight/internal-policy', USER.laura, { systemIds: [SYSTEM.selezioneCv, SYSTEM.forecastVendite], note: 'Policy di prova' });
    expect(put.status).toBe(200);
    expect(put.body.internalPolicy).toMatchObject({ systemIds: [SYSTEM.selezioneCv, SYSTEM.forecastVendite], note: 'Policy di prova', updatedByName: 'Laura Conti' });
    // Selezione CV è già nel perimetro per legge: resta nell'elenco della policy
    const g = await call(app, 'GET', '/settings/oversight/internal-policy', USER.elena);
    expect(g.status).toBe(200);
    expect(g.body.internalPolicy.systems.map((s: any) => s.id)).toEqual([SYSTEM.selezioneCv, SYSTEM.forecastVendite]);
    expect(g.body.permissions.canEditInternalPolicy).toBe(false);
    for (const u of [USER.davide, USER.roberto, USER.chiara]) expect((await call(app, 'GET', '/settings/oversight/internal-policy', u)).status).toBe(403);
    const o = (await call(app, 'GET', '/oversight', USER.fserra)).body;
    expect(o.permissions.canEditInternalPolicy).toBe(true);
    expect(o.internalPolicy.note).toBe('Policy di prova');
    expect((await call(app, 'GET', '/oversight', USER.roberto)).body.internalPolicy).toBeNull();
    await call(app, 'PUT', '/settings/oversight/internal-policy', USER.laura, { systemIds: [] });
  });

  it('con una sessione vera non recente → 403 REAUTH_REQUIRED; appena autenticato → 200', async () => {
    await sql('delete from auth_throttle');
    await sql(`update auth_accounts set mfa_secret_enc = null, mfa_enabled_at = null, mfa_last_step = null where user_id = $1`, [USER.fserra]);
    const inject = async (method: string, url: string, o: { cookie?: string; csrf?: string; body?: unknown } = {}) => {
      const headers: Record<string, string> = {};
      if (o.cookie) headers.cookie = o.cookie;
      if (o.csrf) headers['x-csrf-token'] = o.csrf;
      if (o.body !== undefined) headers['content-type'] = 'application/json';
      const r = await app.inject({ method: method as any, url: `/api/v1${url}`, headers, payload: o.body !== undefined ? JSON.stringify(o.body) : undefined });
      return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null, headers: r.headers };
    };
    const l = await inject('POST', '/auth/login', { body: { email: 'franco.serra@alfa.example', password: DEMO_PASSWORD } });
    const setup = await inject('POST', '/auth/mfa/setup', { body: { challengeId: l.body.challengeId } });
    const en = await inject('POST', '/auth/mfa/enable', { body: { challengeId: l.body.challengeId, code: totpAt(setup.body.secret, currentStep() - 1) } });
    expect(en.status).toBe(200);
    const sc = en.headers['set-cookie'];
    const cookie = (Array.isArray(sc) ? sc : [String(sc)]).find((x) => /agh_session=/.test(x))!.split(';')[0];
    const csrf = (await inject('GET', '/auth/session', { cookie })).body.csrfToken;
    expect((await inject('PUT', '/settings/oversight/internal-policy', { cookie, csrf, body: { systemIds: [] } })).status).toBe(200);
    await sql(`update auth_sessions set created_at = now() - interval '10 minutes', reauthenticated_at = null where user_id = $1`, [USER.fserra]);
    const r = await inject('PUT', '/settings/oversight/internal-policy', { cookie, csrf, body: { systemIds: [] } });
    expect([r.status, r.body.error.code]).toEqual([403, 'REAUTH_REQUIRED']);
  });
});

describe('Quota dei documenti', () => {
  it('oltre i file per persona nelle 24 ore → 429 UPLOAD_QUOTA_EXCEEDED, prima di scrivere il file', async () => {
    await sql(
      `insert into oversight_documents (tenant_id, title, storage_key, sha256, mime_type, size_bytes, filename, uploaded_by, uploaded_at)
       select $1, 'Riempitivo', 'quota-' || g, repeat('0', 64), 'text/plain', 10, 'x.txt', $2, now() from generate_series(1, $3) g`,
      [TENANT.alfa, USER.davide, DOC_QUOTA.perUserPerDay],
    );
    const r = await uploadDoc(USER.davide);
    expect([r.status, r.body.error.code, r.body.error.details.scope]).toEqual([429, 'UPLOAD_QUOTA_EXCEEDED', 'user']);
    expect((await uploadDoc(USER.laura)).status).toBe(201);
  });
});

describe('Prossimo passo coerente quando il passo è di un altro', () => {
  it('CAIO su un punto al passo 1 di Giulia: può correggere, ma «In attesa di Giulia» senza pulsante', async () => {
    const d = (await call(app, 'GET', `/decision-points/${PT.cv02}`, USER.fserra)).body;
    expect(d.permissions.canEditIdentify).toBe(true);
    expect(d.nextStep).toMatchObject({ heading: 'In attesa di Giulia Moretti', primaryAction: null });
    expect(d.nextStep.sentence).toMatch(/Puoi correggere la descrizione, ma chiude il passo Giulia Moretti/);
    const g = (await call(app, 'GET', `/decision-points/${PT.cv02}`, USER.giulia)).body;
    expect(g.nextStep.primaryAction).toMatchObject({ kind: 'open_step' });
  });
});
