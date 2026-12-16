/**
 * Ventiduesimo giro: prima verifica di sicurezza del presidio «Sorveglianza umana» (contratto sorv-0.2.0,
 * docs/contratto-api-sorveglianza.md) e riprova di T-173 / T-164. Rapporto: docs/sicurezza/06-verifica-owasp.md §0.
 *
 * Istanza 3100 dopo `sec-env.ps1 seed` + seed del presidio (`npm run db:seed:oversight`, con le variabili di
 * sec-env) + `start`. Senza il seed del presidio (GET /oversight → 409 per Franco) i test si saltano.
 * Difetti nuovi da T-174; i test `[DIFETTO T-nnn]` falliscono finché il difetto c'è.
 * Sesta riprova (sorv-0.2.1): T-174…T-179 diventano `[T-nnn riprova]`; nuovo `[DIFETTO T-180]`; prove delle
 * osservazioni (attivazione con seconda approvazione, lettura della policy interna, quota dei documenti).
 * Settima tornata (sorv-0.2.2): T-180 diventa `[T-180 riprova]`; nuovo `[DIFETTO T-181]` (ciclo del custode dopo il
 * rimando); tetto delle versioni dei dati mensili e SoD-7 in parallelo. Le prove del presidio «Verifiche
 * indipendenti» sono in v23-assurance.test.ts.
 * Ottava riprova (sorv-0.2.3): T-181 diventa `[T-181 riprova]`; nuovo `[DIFETTO T-190]` (il giro di progettazione
 * azzerato dal rimando del custode gli permette di approvare il proprio progetto).
 * Nona riprova (sorv-0.3.0): l'approvazione senza approvatore ordinario va al vertice di riserva (Roberto). Riscritte
 * `[T-180/T-190 riprova]`, `[T-190 riprova]` (anche senza vertice: custode che può solo rimandare, con la sessione
 * dell'amministratore) e `[T-181 riprova]`; le prove che dipendono dall'incarico di Davide lo ricreano (T-191).
 *
 * Utenti (modalità dimostrativa): Franco CAIO, Laura Compliance (anche responsabile di «Supporto Clienti»), Marco e
 * Giulia responsabili, Sara responsabile di altri impieghi, Paolo Security, Chiara Procurement, Elena Auditor,
 * Davide HR (revisore su DP-011-01), Roberto Board; Beta: Anna CAIO, Marta Compliance (presidio spento).
 * Sessione vera solo per Laura (password + TOTP di sviluppo), per le prove CSRF.
 */
import { describe, expect, test } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEMO_PASSWORD, EMAIL, LAURA_TOTP, adminSession, code, freshCode, raw, sessionCookieOf, sessionOf, show, type Raw } from '../src/v19.js';
import { INSTANCE_ONLY_KEYS } from '../src/prod-env.js';
import { disableGovernanceOrSkip } from '../src/disable27.js';
import { enableConfirmed } from '../src/enable28.js';

const uid = (n: number) => `20000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const U = {
  fserra: uid(1), laura: uid(2), marco: uid(3), giulia: uid(4), sara: uid(5), paolo: uid(6), chiara: uid(7), elena: uid(8), davide: uid(9), roberto: uid(10),
  anna: uid(101), marta: uid(103),
};
const DP1 = 'b1000000-0000-4000-8000-000000000001'; // DP-011-01, approvato, cat. A (Giulia)
const DP2 = 'b1000000-0000-4000-8000-000000000002'; // DP-011-02, passo 1 (Giulia)
const DP3 = 'b1000000-0000-4000-8000-000000000003'; // DP-012-01, cat. C (Laura)
const BETA_DP = 'b1000000-0000-4000-8000-000000000091'; // DP-002-01, canarino di Beta
const BETA_SYS = '30000000-0000-4000-8000-000000000102';
const SYS11 = '30000000-0000-4000-8000-000000000011'; // Selezione CV (Giulia)
const SYS07 = '30000000-0000-4000-8000-000000000007'; // Scoring affidabilità clienti (Marco), nessun punto
const NOPE = '7a1d2c3b-0000-4000-8000-00000000abcd';
const CANARY = /CANARY-BETA|DP-002-01|b1000000-0000-4000-8000-000000000091/;
const H = 'pointCode,period,totalCritical,reviewed,autoWithoutReview,deviations';

const list = (r: Raw): any[] => [].concat(r.body?.items ?? r.body ?? []);
const csv = (user: string, text: string, name = 'dati.csv') => {
  const f = new FormData();
  f.append('file', new Blob([text], { type: 'text/csv' }), name);
  return raw('POST', '/oversight/metrics/import', { user, body: f });
};
const doc = (user: string, content: string, name: string, title = '[SEC-TEST v22] informativa') => {
  const f = new FormData();
  f.append('title', title);
  f.append('file', new Blob([content]), name);
  return raw('POST', '/oversight/documents', { user, body: f });
};
const PDF = '%PDF-1.4\n% v22\ntrailer <<>>\n%%EOF\n';
const metrics = (user: string, point: string, o: Record<string, unknown> = {}) =>
  raw('POST', `/decision-points/${point}/metrics`, { user, json: { period: '2026-09', totalCritical: 10, reviewed: 10, autoWithoutReview: 0, deviations: 1, ...o } });
const openTask = async (user: string, pointId: string, category: string) =>
  list(await raw('GET', '/tasks', { user })).find((t) => t.decisionPointId === pointId && t.category === category && t.status !== 'done');

/**
 * Davide (HR) revisore attivo di DP-011-01, come nel seed. Una prova di accesso (v19) lo disattiva e lo riattiva: per
 * T-191 il suo incarico si chiude e non torna. Le prove che dipendono dall'incarico lo ricreano: indipendenti dall'ordine.
 */
async function ensureDavideReviewer() {
  const d = (await raw('GET', `/decision-points/${DP1}`, { user: U.fserra })).body;
  const ok = (d?.assignments ?? []).some((a: any) => a.userId === U.davide && a.active !== false && a.userActive !== false && (!a.validUntil || a.validUntil >= '2026-12-01'));
  if (ok) return;
  const r = await raw('POST', `/decision-points/${DP1}/assignments`, { user: U.fserra, json: { userId: U.davide, oversightRole: 'primary_reviewer', tier: 'all', authority: 'Può cambiare l’esito', validFrom: '2026-11-01', qualificationRequired: false } });
  expect([200, 201], show(r)).toContain(r.status);
}

let t174: Promise<{ id: string; out: Record<string, string> }> | null = null; // percorso della prova T-174, usato da T-180
let ready: boolean | null = null;
async function seeded(): Promise<boolean> {
  if (ready === null) ready = (await raw('GET', '/oversight', { user: U.fserra })).status === 200 && (await raw('GET', `/decision-points/${DP1}`, { user: U.fserra })).status === 200;
  return ready;
}
const SKIP = 'presidio non attivo o seed del presidio assente — eseguire il seed della sorveglianza su agh_sec';

/* ==================================================================================================================== */
describe('[v22] Isolamento tra organizzazioni', () => {
  test('Alfa → Beta: ogni rotta con l’ID del canarino → 404 identico all’inesistente; ID annidati di Beta → 400 generico', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    const calls: Array<[string, string, unknown?]> = [
      ['GET', `/decision-points/{id}`],
      ['PATCH', `/decision-points/{id}`, { name: 'Presa di controllo' }],
      ['PUT', `/decision-points/{id}/design`, { controlModel: 'in_the_loop', doubleValidation: false }],
      ['POST', `/decision-points/{id}/assignments`, { userId: U.davide, oversightRole: 'primary_reviewer', tier: 'all', authority: 'Prova', validFrom: '2026-11-01', qualificationRequired: false }],
      ['PUT', `/decision-points/{id}/assessment`, {}],
      ['POST', `/decision-points/{id}/metrics`, { period: '2026-10', totalCritical: 1, reviewed: 1, autoWithoutReview: 0, deviations: 0 }],
    ];
    for (const [m, p, j] of calls) {
      const beta = await raw(m, p.replace('{id}', BETA_DP), { user: U.fserra, json: j });
      const none = await raw(m, p.replace('{id}', NOPE), { user: U.fserra, json: j });
      expect([beta.status, beta.text], `${m} ${p}`).toEqual([404, none.text]);
    }
    expect((await raw('GET', `/systems/${BETA_SYS}/oversight`, { user: U.fserra })).status).toBe(404);
    expect((await raw('POST', `/systems/${BETA_SYS}/decision-points`, { user: U.fserra, json: { name: 'xxx', whereFormed: 'xxxxxxxxxxxx', affects: 'xx', effectType: 'minor', reversibility: 1 } })).status).toBe(404);
    // persone, impieghi e punti di Beta dentro i corpi
    const asg = await raw('POST', `/decision-points/${DP1}/assignments`, { user: U.fserra, json: { userId: U.marta, oversightRole: 'primary_reviewer', tier: 'all', authority: 'Prova', validFrom: '2026-11-01', qualificationRequired: false } });
    expect([asg.status, asg.body?.error?.details?.field]).toEqual([400, 'userId']);
    expect((await raw('PUT', '/settings/oversight/internal-policy', { user: U.laura, json: { systemIds: [BETA_SYS] } })).status).toBe(400);
    const basis = await raw('PUT', '/settings/oversight/time-data-basis', { user: U.laura, json: { scope: 'system', systemId: BETA_SYS, documentId: NOPE, workersInformedAt: '2026-10-01' } });
    expect(basis.status).toBe(400);
    const c = await csv(U.laura, `${H}\nDP-002-01,2026-08,10,10,0,1\n`);
    expect([c.status, c.body?.imported, c.body?.rejected?.[0]?.reason]).toEqual([200, 0, 'Punto decisionale non trovato']);
  });

  test('il canarino di Beta non compare in nessuna vista di Alfa (panoramica, dashboard, attività, registro)', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    for (const [p, u] of [['/oversight', U.fserra], ['/dashboard', U.fserra], ['/tasks', U.fserra], ['/actions', U.elena], ['/audit-trail?limit=100', U.fserra], [`/systems/${SYS11}/audit-trail`, U.fserra]] as const) {
      const r = await raw('GET', p, { user: u });
      expect(r.status, p).toBe(200);
      expect(CANARY.test(r.text), p).toBe(false);
    }
  });

  test('presidio spento (Beta): 409 MODULE_INACTIVE senza dati su ogni rotta, anche con ID di Alfa; nessun riquadro in dashboard', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    const st = (await raw('GET', '/modules', { user: U.anna })).body?.find?.((m: any) => m.key === 'oversight');
    if (st?.active) return skip('presidio di Beta acceso da una prova precedente');
    for (const [m, p] of [['GET', '/oversight'], ['GET', `/decision-points/${BETA_DP}`], ['GET', `/decision-points/${DP1}`], ['GET', `/systems/${BETA_SYS}/oversight`], ['PUT', '/settings/oversight/internal-policy'], ['POST', '/oversight/documents'], ['POST', '/oversight/metrics/import']]) {
      const r = await raw(m, p, { user: U.anna, json: m === 'PUT' ? { systemIds: [] } : undefined });
      expect([r.status, code(r), r.body?.error?.details?.module], `${m} ${p}`).toEqual([409, 'MODULE_INACTIVE', 'oversight']);
      expect(CANARY.test(r.text)).toBe(false);
    }
    const d = await raw('GET', '/dashboard', { user: U.anna });
    expect(d.body?.oversight ?? null).toBeNull();
    expect(CANARY.test((await raw('GET', '/tasks', { user: U.anna })).text)).toBe(false);
  });
});

/* ==================================================================================================================== */
describe('[v22] Autorizzazione per ruolo, oggetto e proprietà (S.2)', () => {
  test('matrice di lettura: board solo sintesi, HR solo i punti dove è revisore, procurement nulla, responsabile solo i propri', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    await ensureDavideReviewer();
    const st = async (u: string, p: string) => (await raw('GET', p, { user: u })).status;
    const m: Record<string, number[]> = {};
    for (const [who, u] of Object.entries({ board: U.roberto, hr: U.davide, procurement: U.chiara, auditor: U.elena, sara: U.sara })) {
      m[who] = [await st(u, '/oversight'), await st(u, `/systems/${SYS11}/oversight`), await st(u, `/decision-points/${DP1}`), await st(u, `/decision-points/${DP3}`)];
    }
    expect(m).toEqual({ board: [200, 200, 403, 403], hr: [403, 403, 200, 404], procurement: [403, 403, 403, 403], auditor: [200, 200, 200, 200], sara: [200, 404, 404, 404] });
    const b = await raw('GET', '/oversight', { user: U.roberto });
    expect([b.body.todo, b.body.permissions.canOpenPoints]).toEqual([[], false]);
    // punto altrui e inesistente: stessa risposta (nessun oracolo d'esistenza per il responsabile)
    expect((await raw('GET', `/decision-points/${DP1}`, { user: U.sara })).text).toBe((await raw('GET', `/decision-points/${NOPE}`, { user: U.sara })).text);
    // HR non riceve l'elenco delle persone né permessi di scrittura sul punto
    const hr = await raw('GET', `/decision-points/${DP1}`, { user: U.davide });
    expect([hr.body.candidates.length, hr.body.permissions.canAssign, hr.body.permissions.canEditDesign]).toEqual([0, false, false]);
    // dashboard: HR e procurement senza riquadro; Sara vede solo i propri impieghi
    expect((await raw('GET', '/dashboard', { user: U.davide })).body?.oversight ?? null).toBeNull();
    expect((await raw('GET', '/dashboard', { user: U.chiara })).body?.oversight ?? null).toBeNull();
  });

  test('scritture negate: auditor, HR, board, procurement e responsabili di altri impieghi', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    // diciassettesima riprova: indipendente dall'ordine (v19 disattiva e riattiva Davide; l'incarico chiuso non torna per
    // contratto): si ricrea l'incarico come nelle altre prove che ne dipendono
    await ensureDavideReviewer();
    const r = {
      auditorMetrics: (await metrics(U.elena, DP1, { period: '2026-10' })).status,
      hrMetrics: (await metrics(U.davide, DP1, { period: '2026-10' })).status,
      boardPolicy: (await raw('PUT', '/settings/oversight/internal-policy', { user: U.roberto, json: { systemIds: [] } })).status,
      procurementCsv: (await csv(U.chiara, `${H}\n`)).status,
      auditorDoc: (await doc(U.elena, PDF, 'a.pdf')).status,
      boardDoc: (await doc(U.roberto, PDF, 'a.pdf')).status,
      saraDesign: (await raw('PUT', `/decision-points/${DP2}/design`, { user: U.sara, json: { controlModel: 'in_the_loop', doubleValidation: false } })).status,
      saraCreate: (await raw('POST', `/systems/${SYS11}/decision-points`, { user: U.sara, json: { name: 'xxx', whereFormed: 'xxxxxxxxxxxx', affects: 'xx', effectType: 'minor', reversibility: 1 } })).status,
      securityDesign: (await raw('PATCH', `/decision-points/${DP2}`, { user: U.paolo, json: { name: 'Ordine delle candidature' } })).status,
      boardAssigned: (await raw('POST', `/decision-points/${DP1}/assignments`, { user: U.fserra, json: { userId: U.roberto, oversightRole: 'primary_reviewer', tier: 'all', authority: 'Prova', validFrom: '2026-11-01', qualificationRequired: false } })).status,
    };
    expect(r).toEqual({ auditorMetrics: 403, hrMetrics: 403, boardPolicy: 403, procurementCsv: 403, auditorDoc: 403, boardDoc: 403, saraDesign: 404, saraCreate: 404, securityDesign: 403, boardAssigned: 400 });
  });

  test('schema chiuso: campi calcolati dal server (category alla creazione, status, designerId, createdBy, nomi nei dati) → 400 con details.field', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    const base = { name: 'xxx', whereFormed: 'xxxxxxxxxxxx', affects: 'xx', effectType: 'minor', reversibility: 1 };
    const field = async (r: Promise<Raw>) => {
      const x = await r;
      return `${x.status}:${x.body?.error?.details?.field ?? code(x)}`;
    };
    expect({
      category: await field(raw('POST', `/systems/${SYS11}/decision-points`, { user: U.fserra, json: { ...base, category: 'C' } })),
      status: await field(raw('POST', `/systems/${SYS11}/decision-points`, { user: U.fserra, json: { ...base, status: 'approved' } })),
      designer: await field(raw('PATCH', `/decision-points/${DP2}`, { user: U.giulia, json: { designerId: U.giulia } })),
      proto: (await raw('PATCH', `/decision-points/${DP2}`, { user: U.giulia, body: '{"__proto__":{"step":"design"}}', headers: { 'content-type': 'application/json' } })).status,
      reviewer: await field(metrics(U.fserra, DP1, { reviewerName: 'Davide' })),
      createdBy: await field(raw('POST', `/decision-points/${DP1}/assignments`, { user: U.fserra, json: { userId: U.paolo, oversightRole: 'escalation_authority', tier: 'all', authority: 'Prova', validFrom: '2026-11-01', qualificationRequired: false, createdBy: U.elena } })),
      docField: await field((async () => { const f = new FormData(); f.append('title', 'x'); f.append('uploadedBy', U.elena); f.append('file', new Blob([PDF]), 'a.pdf'); return raw('POST', '/oversight/documents', { user: U.davide, body: f }); })()),
    }).toEqual({ category: '400:category', status: '400:status', designer: '400:designerId', proto: 400, reviewer: '400:reviewerName', createdBy: '400:createdBy', docField: '400:uploadedBy' });
  });
});

/* ==================================================================================================================== */
describe('[v22] Separazione dei compiti e passi del percorso', () => {
  test('attività del percorso: solo l’assegnatario completa; gate lato server; approvazione solo con decisione; promemoria solo dall’oggetto', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    const t = await openTask(U.giulia, DP2, 'oversight_identify');
    if (!t) return skip('attività del passo 1 di DP-011-02 assente');
    expect((await raw('POST', `/tasks/${t.id}/complete`, { user: U.fserra, json: {} })).status).toBe(403);
    expect((await raw('POST', `/tasks/${t.id}/complete`, { user: U.sara, json: {} })).status).toBe(404);
    expect((await raw('POST', `/tasks/${t.id}/decision`, { user: U.giulia, json: { action: 'approve', rationale: 'Scorciatoia verso l’approvazione' } })).status).not.toBe(200);
    const m = await openTask(U.giulia, DP1, 'oversight_metrics');
    if (m) expect(code(await raw('POST', `/tasks/${m.id}/complete`, { user: U.giulia, json: {} }))).toBe('COMPLETE_FROM_OBJECT');
  });

  test('[T-174 riprova] SoD-OVS-1/2 su tutti i progettisti: chi ha progettato non verifica (Laura) né approva (Franco) anche se il responsabile risalva il progetto', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    const { out } = await (t174 ??= t174Flow());
    // Laura e Franco hanno salvato il progetto (storia del punto): non devono verificare né approvare
    expect(out).toEqual({ lauraAssess: '403:SEGREGATION_OF_DUTIES', fserraApprove: expect.stringMatching(/^(403:SEGREGATION_OF_DUTIES|non assegnata a Franco)$/), lauraCanAssess: 'false' });
  });

  /** Percorso della prova T-174 (usato anche da T-180; le prove girano in ordine casuale). */
  async function t174Flow(): Promise<{ id: string; out: Record<string, string> }> {
    const cr = await raw('POST', `/systems/${SYS07}/decision-points`, {
      user: U.fserra,
      json: { name: `[SEC-TEST v22] rifiuto automatico ${Date.now()}`, whereFormed: 'Il motore nega il fido sotto soglia senza intervento umano', affects: 'Clienti', effectType: 'legal_or_similar', reversibility: 3, automatedWithoutReview: true },
    });
    expect(cr.status, show(cr)).toBe(201);
    const id = cr.body.decisionPoint.id as string;
    expect(cr.body.categoryProposal.category).toBe('A');
    expect((await raw('PATCH', `/decision-points/${id}`, { user: U.marco, json: { category: 'A', categoryRationale: 'Come la proposta: effetti giuridici senza esame' } })).status).toBe(200);
    expect((await raw('POST', `/tasks/${(await openTask(U.marco, id, 'oversight_identify')).id}/complete`, { user: U.marco, json: {} })).status).toBe(200);
    const design = { controlModel: 'in_the_loop', doubleValidation: false, suspensionHolderId: U.marco, technicalDisableAvailable: 'yes', minReviewSeconds: { ordinary: 60 }, minReviewSource: 'Prova a tempo sul campione', knownErrorRate: 0.05, knownErrorSource: 'Validazione del fornitore' };
    for (const u of [U.fserra, U.laura, U.marco]) expect((await raw('PUT', `/decision-points/${id}/design`, { user: u, json: design })).status).toBe(200);
    // incarico che inizia domani: non conta oggi (gate reviewers)
    await raw('POST', `/decision-points/${id}/assignments`, { user: U.marco, json: { userId: U.davide, oversightRole: 'primary_reviewer', tier: 'all', authority: 'Può cambiare l’esito', validFrom: '2026-12-01', qualificationRequired: true } });
    const dt = await openTask(U.marco, id, 'oversight_design');
    const early = await raw('POST', `/tasks/${dt.id}/complete`, { user: U.marco, json: {} });
    expect([early.status, code(early)]).toEqual([409, 'GATE_NOT_SATISFIED']);
    await raw('POST', `/decision-points/${id}/assignments`, { user: U.marco, json: { userId: U.davide, oversightRole: 'primary_reviewer', tier: 'all', authority: 'Può cambiare l’esito', validFrom: '2026-11-01', qualificationRequired: true } });
    expect((await raw('POST', `/tasks/${dt.id}/complete`, { user: U.marco, json: {} })).status).toBe(200);
    const note = { result: 'satisfied', note: 'Riscontro verificato sui documenti e sul colloquio con il revisore incaricato.' };
    const body = { competence: note, authority: note, timeAndLoad: note, traceability: note };
    const out: Record<string, string> = {};
    const byLaura = await raw('PUT', `/decision-points/${id}/assessment`, { user: U.laura, json: body });
    out.lauraAssess = `${byLaura.status}:${code(byLaura) ?? ''}`;
    // per arrivare all'approvazione anche dopo la correzione: verifica di Security (non ha progettato)
    const assessor = byLaura.status === 200 ? U.laura : U.paolo;
    if (byLaura.status !== 200) expect((await raw('PUT', `/decision-points/${id}/assessment`, { user: U.paolo, json: body })).status).toBe(200);
    const at = (await openTask(U.laura, id, 'oversight_assessment')) ?? (await openTask(U.paolo, id, 'oversight_assessment'));
    if (at) await raw('POST', `/tasks/${at.id}/complete`, { user: at.assigneeId ?? assessor, json: {} });
    const ap = await openTask(U.fserra, id, 'oversight_approval');
    if (ap) {
      const d = await raw('POST', `/tasks/${ap.id}/decision`, { user: U.fserra, json: { action: 'approve', rationale: 'Approvo il controllo come progettato e verificato.' } });
      out.fserraApprove = `${d.status}:${code(d) ?? ''}`;
    } else out.fserraApprove = 'non assegnata a Franco';
    out.lauraCanAssess = String((await raw('GET', `/decision-points/${id}`, { user: U.laura })).body?.permissions?.canAssess);
    return { id, out };
  }

  /** Punto di categoria A su Scoring (SYS07, responsabile Marco) progettato da chi indica `designers`, revisore Davide. */
  async function pointA(label: string, designers: string[]) {
    const cr = await raw('POST', `/systems/${SYS07}/decision-points`, {
      user: U.fserra,
      json: { name: `[SEC-TEST v22] ${label} ${Date.now()}`, whereFormed: 'Il motore nega il fido sotto soglia senza intervento umano', affects: 'Clienti', effectType: 'legal_or_similar', reversibility: 3, automatedWithoutReview: true },
    });
    expect(cr.status, show(cr)).toBe(201);
    const id = cr.body.decisionPoint.id as string;
    expect((await raw('PATCH', `/decision-points/${id}`, { user: U.marco, json: { category: 'A', categoryRationale: 'Come la proposta: effetti giuridici senza esame' } })).status).toBe(200);
    expect((await raw('POST', `/tasks/${(await openTask(U.marco, id, 'oversight_identify')).id}/complete`, { user: U.marco, json: {} })).status).toBe(200);
    const design = { controlModel: 'in_the_loop', doubleValidation: false, suspensionHolderId: U.marco, technicalDisableAvailable: 'yes', minReviewSeconds: { ordinary: 60 }, minReviewSource: 'Prova a tempo sul campione', knownErrorRate: 0.05, knownErrorSource: 'Validazione del fornitore' };
    for (const u of designers) expect((await raw('PUT', `/decision-points/${id}/design`, { user: u, json: design })).status).toBe(200);
    expect((await raw('POST', `/decision-points/${id}/assignments`, { user: U.marco, json: { userId: U.davide, oversightRole: 'primary_reviewer', tier: 'all', authority: 'Può cambiare l’esito', validFrom: '2026-11-01', qualificationRequired: true } })).status).toBe(201);
    return id;
  }
  /** Marco chiude il passo «progetta» (senza salvare), verifica chi ha l'attività; ritorna l'attività di approvazione aperta. */
  async function toApproval(id: string) {
    const note = { result: 'satisfied', note: 'Riscontro verificato sui documenti e sul colloquio con il revisore incaricato.' };
    const dt = await openTask(U.marco, id, 'oversight_design');
    expect((await raw('POST', `/tasks/${dt.id}/complete`, { user: U.marco, json: {} })).status).toBe(200);
    const at = (await openTask(U.laura, id, 'oversight_assessment')) ?? (await openTask(U.paolo, id, 'oversight_assessment'));
    const assessor = at?.assigneeId ?? U.paolo;
    expect((await raw('PUT', `/decision-points/${id}/assessment`, { user: assessor, json: { competence: note, authority: note, timeAndLoad: note, traceability: note } })).status).toBe(200);
    if (at) expect((await raw('POST', `/tasks/${at.id}/complete`, { user: assessor, json: {} })).status).toBe(200);
    for (const u of [U.roberto, U.fserra, U.laura]) {
      const t = await openTask(u, id, 'oversight_approval');
      if (t) return t;
    }
    return undefined;
  }
  const decideTask = async (taskId: string, u: string, action: string) => {
    const r = await raw('POST', `/tasks/${taskId}/decision`, { user: u, json: { action, rationale: 'Decisione di prova sull’approvazione del controllo umano.', ...(action === 'approve_with_conditions' ? { conditions: ['Condizione di prova'] } : {}) } });
    return `${r.status}:${code(r) ?? ''}`;
  };
  /** I fatti e le azioni ammesse sono nel dettaglio dell'attività (GET /tasks/:id), non nell'elenco. */
  const taskDetail = async (t: any, u = t?.assigneeId) => (t ? (await raw('GET', `/tasks/${t.id}`, { user: u })).body : undefined);
  const isBoardTask = (t: any) => (t?.facts ?? []).some((f: any) => f.raw === 'board_fallback');

  test('[T-180/T-190 riprova] categoria A progettata dal CAIO: approva il vertice di riserva; chi ha progettato o verificato non decide; riepilogo solo al vertice assegnatario; ricalcolo solo dal CAIO', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    const id = (await (t174 ??= t174Flow())).id;
    const d = await raw('GET', `/decision-points/${id}`, { user: U.fserra });
    if (d.body?.status !== 'in_approval') return skip(`punto non in approvazione: ${d.body?.status}`);
    const task = await taskDetail(await openTask(U.roberto, id, 'oversight_approval'));
    expect([!!task, task?.assigneeId, isBoardTask(task)]).toEqual([true, U.roberto, true]);
    // progettisti (Franco, Laura, Marco) e verificatore (Paolo) non decidono, nemmeno rimandando
    for (const u of [U.fserra, U.laura, U.marco, U.paolo]) expect(await decideTask(task.id, u, 'approve')).toMatch(/^(403|404):/);
    expect(await decideTask(task.id, U.fserra, 'request_integration')).toMatch(/^(403|404):/);
    // riepilogo: al vertice assegnatario sì (senza documenti), su altri punti no; il dettaglio resta negato al vertice
    const b = await raw('GET', `/decision-points/${id}/approval-brief`, { user: U.roberto });
    expect(b.status, show(b)).toBe(200);
    expect([b.body.approval?.mode, b.body.contributors.designers.length >= 3, b.body.contributors.designers.some((n: string) => /Franco/.test(n))]).toEqual(['board', true, true]);
    expect((b.body.assessment?.conditions ?? []).every((c: any) => c.evidenceDocumentId === null)).toBe(true);
    expect(JSON.stringify(b.body)).not.toMatch(/"rationale"|"documentId"|"storageKey"/);
    expect({
      detailBoard: (await raw('GET', `/decision-points/${id}`, { user: U.roberto })).status,
      briefBoardOther: (await raw('GET', `/decision-points/${DP1}/approval-brief`, { user: U.roberto })).status,
      briefProcurement: (await raw('GET', `/decision-points/${id}/approval-brief`, { user: U.chiara })).status,
      briefBeta: (await raw('GET', `/decision-points/${BETA_DP}/approval-brief`, { user: U.roberto })).status,
    }).toEqual({ detailBoard: 403, briefBoardOther: 403, briefProcurement: 403, briefBeta: 404 });
    const rc = (u: string, json: unknown = {}) => raw('POST', `/decision-points/${id}/recompute-approver`, { user: u, json });
    expect([(await rc(U.laura)).status, (await rc(U.roberto)).status, (await rc(U.anna)).status, (await rc(U.fserra, { assigneeId: U.fserra })).status, (await rc(U.fserra)).status]).toEqual([403, 403, 409, 400, 200]);
    expect((await openTask(U.roberto, id, 'oversight_approval'))?.id).toBe(task.id);
    // il vertice decide; la storia del punto dice che ha approvato il vertice di riserva
    expect(await decideTask(task.id, U.roberto, 'approve')).toBe('200:');
    const after = await raw('GET', `/decision-points/${id}/approval-brief`, { user: U.fserra });
    expect(after.body.status).toBe('approved');
    expect(after.body.history.map((h: any) => h.action)).toContain('oversight.approver_board_fallback');
  });

  test('[T-190 riprova] il CAIO che da solo ha progettato non approva in nessun giro: dopo il rimando e un giro senza di lui l’approvazione resta al vertice', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    const id = await pointA('T-190 riprova', [U.fserra]);
    const ap1 = await taskDetail(await toApproval(id));
    expect([ap1?.assigneeId, isBoardTask(ap1)]).toEqual([U.roberto, true]);
    expect(await decideTask(ap1.id, U.fserra, 'approve')).toMatch(/^(403|404):/);
    // il vertice rimanda: giro 2, nessuno risalva il progetto (Marco completa soltanto il passo)
    expect(await decideTask(ap1.id, U.roberto, 'request_integration')).toBe('200:');
    const ap2 = await taskDetail(await toApproval(id));
    expect([ap2?.assigneeId, isBoardTask(ap2)], JSON.stringify(ap2?.facts)).toEqual([U.roberto, true]);
    expect(await openTask(U.fserra, id, 'oversight_approval')).toBeUndefined();
    for (const a of ['approve', 'approve_with_conditions', 'reject']) expect(await decideTask(ap2.id, U.fserra, a)).toMatch(/^(403|404):/);
    // ricalcolo del CAIO: l'approvazione non torna a lui
    expect((await raw('POST', `/decision-points/${id}/recompute-approver`, { user: U.fserra, json: {} })).status).toBe(200);
    expect((await openTask(U.roberto, id, 'oversight_approval'))?.id).toBe(ap2.id);
    const brief = (await raw('GET', `/decision-points/${id}/approval-brief`, { user: U.roberto })).body;
    expect([brief.designRound, brief.contributors.designers.some((n: string) => /Franco/.test(n))]).toEqual([2, true]);
  });

  test('[T-190 riprova] senza un membro del vertice ammesso: il CAIO che ha progettato custodisce l’approvazione e può solo rimandare (vertice disattivato dall’amministratore)', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    const s = await adminSession();
    if (!s) return skip('nessuna sessione dell’amministratore (secondo fattore di Franco non disponibile in questo processo)');
    const id = await pointA('T-190 custode', [U.fserra]);
    // giro 27: nel seme la disattivazione del vertice non vale subito (seconda persona o 72 ore): proposta annullata, salto
    const dis = await disableGovernanceOrSkip(s, U.roberto);
    if (!dis.disabled) return skip(dis.skip);
    try {
      const ap = await taskDetail(await toApproval(id));
      expect([ap?.assigneeId, (ap?.facts ?? []).some((f: any) => f.raw === 'approver_missing'), ap?.allowedActions]).toEqual([U.fserra, true, ['request_integration']]);
      for (const a of ['approve', 'approve_with_conditions', 'reject']) expect(await decideTask(ap.id, U.fserra, a)).toBe('403:SEGREGATION_OF_DUTIES');
      expect(await decideTask(ap.id, U.fserra, 'request_integration')).toBe('200:');
      const p = (await raw('GET', `/decision-points/${id}`, { user: U.fserra })).body;
      expect([p.status === 'approved', !!(await openTask(U.marco, id, 'oversight_design'))]).toEqual([false, true]);
    } finally {
      // giro 28 (T-237): riattivare il vertice vuole una seconda persona (nel seme non c'è: resta in attesa, lo dice il risultato)
      const back = await enableConfirmed(s, U.roberto, '[SEC-TEST v22] rientro del vertice.');
      expect(back.active || back.via === 'in_attesa', JSON.stringify(back)).toBe(true);
    }
  });

  test('[T-181 riprova] dopo il rimando, con progetto rifatto dal solo responsabile: chi aveva progettato resta escluso, decide il vertice e il punto esce dal ciclo', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    const id = await pointA('ciclo del custode', [U.fserra, U.marco]);
    const ap1 = await toApproval(id);
    expect(ap1?.assigneeId).toBe(U.roberto);
    expect(await decideTask(ap1.id, U.roberto, 'request_integration')).toBe('200:');
    expect((await raw('PUT', `/decision-points/${id}/design`, { user: U.marco, json: { controlModel: 'in_the_loop', doubleValidation: false, suspensionHolderId: U.marco, technicalDisableAvailable: 'yes', minReviewSeconds: { ordinary: 90 }, minReviewSource: 'Prova a tempo sul campione', knownErrorRate: 0.05, knownErrorSource: 'Validazione del fornitore' } })).status).toBe(200);
    const ap2 = await toApproval(id);
    expect(ap2?.assigneeId).toBe(U.roberto);
    expect(await decideTask(ap2.id, U.fserra, 'approve')).toMatch(/^(403|404):/);
    expect(await decideTask(ap2.id, U.roberto, 'approve')).toBe('200:');
    expect((await raw('GET', `/decision-points/${id}`, { user: U.fserra })).body.status).toBe('approved');
  });

  test('[sorv-0.2.2] SoD-7 in parallelo: primo e secondo revisore chiesti nello stesso istante per la stessa persona → uno solo passa', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    const before = (await raw('GET', `/decision-points/${DP1}`, { user: U.fserra })).body.assignments as any[];
    if (before.some((a) => a.userId === U.sara && a.active)) return skip('Sara già incaricata su DP-011-01');
    const add = (role: string) => raw('POST', `/decision-points/${DP1}/assignments`, { user: U.giulia, json: { userId: U.sara, oversightRole: role, tier: 'all', authority: 'Esame dei casi', validFrom: '2026-11-01', qualificationRequired: false } });
    const [a, b] = await Promise.all([add('primary_reviewer'), add('second_reviewer')]);
    expect([a.status, b.status].sort()).toEqual([201, 400]);
    expect(code(a.status === 400 ? a : b)).toBe('SAME_PERSON_DOUBLE_VALIDATION');
    const after = (await raw('GET', `/decision-points/${DP1}`, { user: U.fserra })).body.assignments as any[];
    expect(after.filter((x) => x.userId === U.sara && x.active).length).toBe(1);
  });

  test('[T-175 riprova] SoD-7: un incarico chiuso non si riapre, la fine non si allunga né va nel passato', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    const add = (role: string, o: Record<string, unknown> = {}) =>
      raw('POST', `/decision-points/${DP1}/assignments`, { user: U.giulia, json: { userId: U.paolo, oversightRole: role, tier: 'all', authority: 'Esame dei casi', validFrom: '2026-11-01', qualificationRequired: false, ...o } });
    const sec = await add('second_reviewer');
    if (sec.status !== 201) return skip(`Paolo già incaricato su DP-011-01: ${show(sec)}`);
    expect(code(await add('primary_reviewer'))).toBe('SAME_PERSON_DOUBLE_VALIDATION');
    const patch = (validUntil: string) => raw('PATCH', `/oversight-assignments/${sec.body.assignment.id}`, { user: U.giulia, json: { validUntil } });
    expect([(await patch('2026-11-02')).body?.error?.details?.field, (await patch('2026-12-31')).status, code(await patch('2027-06-30'))]).toEqual(['validUntil', 200, 'ASSIGNMENT_END_NOT_EXTENDABLE']);
    expect((await add('escalation_authority', { validUntil: '2026-11-15' })).status).toBe(400);
    expect((await raw('PATCH', `/oversight-assignments/${sec.body.assignment.id}`, { user: U.giulia, json: { validUntil: '2026-11-30' } })).status).toBe(200);
    expect((await add('primary_reviewer')).status).toBe(201);
    const reopen = await raw('PATCH', `/oversight-assignments/${sec.body.assignment.id}`, { user: U.giulia, json: { validUntil: '2099-12-31' } });
    const d = await raw('GET', `/decision-points/${DP1}`, { user: U.fserra });
    const roles = (d.body.assignments as any[]).filter((a) => a.userId === U.paolo && a.active).map((a) => a.oversightRole).sort();
    // atteso: la riapertura è rifiutata e Paolo non è insieme primo e secondo revisore
    expect({ reopen: `${reopen.status}:${code(reopen)}`, roles }).toEqual({ reopen: '400:ASSIGNMENT_CLOSED', roles: ['primary_reviewer'] });
  });
});

/* ==================================================================================================================== */
describe('[v22] Dati mensili: solo in aggiunta, controlli di coerenza', () => {
  test('mesi non chiusi, negativi, decimali, enormi, stringhe, somme incoerenti → 400; un secondo invio crea la versione 2', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    const st = async (o: Record<string, unknown>) => {
      const r = await metrics(U.laura, DP3, o);
      return `${r.status}:${r.body?.error?.details?.field ?? ''}`;
    };
    expect({
      open: await st({ period: '2026-11' }),
      future: await st({ period: '2027-01' }),
      neg: await st({ deviations: -1 }),
      dec: await st({ totalCritical: 10.5, reviewed: 10.5 }),
      huge: await st({ totalCritical: 1e12, reviewed: 1e12 }),
      str: await st({ totalCritical: '10' }),
      sum: await st({ totalCritical: 11 }),
      dev: await st({ deviations: 11 }),
    }).toEqual({ open: '400:period', future: '400:period', neg: '400:deviations', dec: '400:totalCritical', huge: '400:totalCritical', str: '400:totalCritical', sum: '400:totalCritical', dev: '400:deviations' });
    const p = `2026-0${1 + Math.floor(Math.random() * 8)}`;
    const v1 = await metrics(U.laura, DP3, { period: p });
    const v2 = await metrics(U.laura, DP3, { period: p, deviations: 2 });
    expect([v1.status, v2.status, v2.body.metrics.version - v1.body.metrics.version]).toEqual([201, 201, 1]);
  });

  test('[sorv-0.2.2] tetto di 5 versioni per punto e mese, anche con 7 invii in parallelo: oltre → 409 METRICS_VERSION_LIMIT', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    const par = await Promise.all(Array.from({ length: 7 }, (_, n) => metrics(U.laura, DP3, { period: '2025-12', totalCritical: 10 + n, reviewed: 10 + n })));
    const ok = par.filter((r) => r.status === 201);
    const over = par.filter((r) => r.status !== 201);
    expect(ok.length).toBeLessThanOrEqual(5);
    expect(over.map((r) => `${r.status}:${code(r)}`)).toEqual(over.map(() => '409:METRICS_VERSION_LIMIT'));
    expect(over.length).toBeGreaterThanOrEqual(2);
    expect(Math.max(0, ...ok.map((r) => r.body.metrics.version))).toBeLessThanOrEqual(5);
  });

  test('[T-176 riprova] periodi assurdi rifiutati: 0001-01, 1999-01 e oltre 24 mesi chiusi (anche da CSV)', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    const st = async (period: string) => {
      const r = await metrics(U.laura, DP3, { period });
      return `${r.status}:${r.body?.error?.details?.field ?? ''}`;
    };
    expect({ y1: await st('0001-01'), y1999: await st('1999-01'), m25: await st('2024-10') }).toEqual({ y1: '400:period', y1999: '400:period', m25: '400:period' });
    const c = await csv(U.laura, `${H}\nDP-012-01,1999-01,1,1,0,0\n`);
    expect([c.status, c.body?.imported]).toEqual([200, 0]);
  });
});

/* ==================================================================================================================== */
describe('[v22] Import CSV e documenti', () => {
  test('CSV: colonne con nomi di persone → 400 e nulla importato; formule e righe malformate rifiutate senza eco; limiti di righe e dimensione', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    const names = await csv(U.laura, `${H},reviewerName\nDP-012-01,2026-08,10,10,0,1,Mario Rossi\n`);
    expect([names.status, names.body?.error?.details?.field, names.text.includes('Mario Rossi')]).toEqual([400, 'columns', false]);
    const formula = await csv(U.laura, `${H}\n=HYPERLINK(1),2026-08,10,10,0,1\nDP-012-01,2026-08,=1+9,10,0,1\n@SUM(1),2026-08,+1,1,0,0\n`);
    expect([formula.status, formula.body?.imported]).toEqual([200, 0]);
    expect(/HYPERLINK|SUM|=1\+9/.test(formula.text)).toBe(false);
    expect((await csv(U.laura, `${H}\n"DP-012-01,2026-08,10,10,0,1\n`)).status).toBe(400);
    expect((await csv(U.laura, `${H}\n${Array.from({ length: 501 }, () => 'DP-012-01,2026-08,10,10,0,1').join('\n')}\n`)).status).toBe(400);
    expect((await csv(U.laura, `${H}\nDP-012-01,2026-08,10,10,0,1\n${' '.repeat(600 * 1024)}`)).status).toBe(400);
    const sara = await csv(U.sara, `${H}\nDP-011-01,2026-08,10,10,0,1\nDP-999-99,2026-08,10,10,0,1\n`);
    expect(sara.body?.rejected?.map((x: any) => x.reason)).toEqual(['Punto decisionale non trovato', 'Punto decisionale non trovato']);
  });

  test('[T-177 riprova] CSV con lo stesso punto e mese ripetuto (anche cambiando maiuscole o spazi): nulla importato, un motivo per riga', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    const r = await csv(U.laura, `${H}\n${Array.from({ length: 30 }, () => 'DP-012-01,2026-07,10,10,0,1').join('\n')}\n`);
    expect([r.status, r.body.imported, r.body.rejected?.length]).toEqual([200, 0, 30]);
    const v = await csv(U.laura, `${H}\nDP-012-01,2026-07,10,10,0,1\n dp-012-01 , 2026-07 ,10,10,0,1\n`);
    expect([v.status, v.body.imported]).toEqual([200, 0]);
  });

  test('allarmi a raffica via CSV: una sola attività di valutazione aperta e una sola verifica anticipata per punto', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    // sorv-0.2.1 (T-177): una riga per punto e mese, quindi 10 mesi diversi tutti in allarme
    const months = ['2025-11', '2025-12', '2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08'];
    const r = await csv(U.giulia, `${H}\n${months.map((m) => `DP-011-01,${m},10,5,5,0`).join('\n')}\n`);
    expect([r.status, r.body.imported]).toEqual([200, 10]);
    const alarms = list(await raw('GET', '/tasks', { user: U.giulia })).filter((t) => t.decisionPointId === DP1 && t.category === 'oversight_alarm' && t.status !== 'done');
    expect(alarms.length).toBeLessThanOrEqual(1);
    const d = await raw('GET', `/decision-points/${DP1}`, { user: U.fserra });
    expect(d.body.earlyVerification).not.toBeNull();
  });

  test('documenti: solo tipi ammessi riconosciuti dal contenuto; HTML, SVG, eseguibili travestiti → 415', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    await ensureDavideReviewer();
    const r = {
      pdf: (await doc(U.davide, PDF, 'informativa.pdf')).status,
      html: (await doc(U.davide, '<html><script>alert(1)</script></html>', 'x.html')).status,
      svg: (await doc(U.davide, '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>', 'x.svg')).status,
      htmlAsTxt: (await doc(U.davide, '<html><script>alert(1)</script></html>', 'x.txt')).status,
      exeAsPdf: (await doc(U.davide, 'MZ\x90\x00\x03\x00', 'x.pdf')).status,
      emptyTitle: (await doc(U.davide, PDF, 'a.pdf', '')).status,
    };
    expect(r).toEqual({ pdf: 201, html: 415, svg: 415, htmlAsTxt: 415, exeAsPdf: 415, emptyTitle: 400 });
  });
});

/* ==================================================================================================================== */
describe('[v22] Sessione vera e CSRF; registro dell’impiego', () => {
  test('con la sessione vera di Laura: documenti, base dei tempi e dati mensili senza token o con Origin estranea → 403 CSRF_INVALID', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    const l = await raw('POST', '/auth/login', { json: { email: EMAIL.laura, password: DEMO_PASSWORD } });
    if (l.body?.status !== 'mfa_required') return skip(`Laura non accede: ${l.status}`);
    const v = await raw('POST', '/auth/mfa/verify', { json: { challengeId: l.body.challengeId, code: (await freshCode(LAURA_TOTP)).code } });
    const c = sessionCookieOf(v);
    if (!c) return skip(`secondo fattore di Laura non accettato: ${v.status}`);
    const s = await sessionOf(c);
    const form = () => { const f = new FormData(); f.append('title', '[SEC-TEST v22] csrf'); f.append('file', new Blob([PDF]), 'a.pdf'); return f; };
    expect(code(await raw('POST', '/oversight/documents', { cookie: s.cookie, body: form() }))).toBe('CSRF_INVALID');
    expect(code(await raw('POST', '/oversight/documents', { cookie: s.cookie, csrf: s.csrf, body: form(), headers: { origin: 'https://evil.example' } }))).toBe('CSRF_INVALID');
    expect(code(await raw('PUT', '/settings/oversight/time-data-basis', { cookie: s.cookie, json: { scope: 'tenant', documentId: NOPE, workersInformedAt: '2026-10-01' } }))).toBe('CSRF_INVALID');
    expect(code(await raw('POST', `/decision-points/${DP3}/metrics`, { cookie: s.cookie, json: { period: '2026-04', totalCritical: 1, reviewed: 1, autoWithoutReview: 0, deviations: 0 } }))).toBe('CSRF_INVALID');
    expect((await raw('POST', '/oversight/documents', { cookie: s.cookie, csrf: s.csrf, body: form() })).status).toBe(201);
    // la sessione vince sull'intestazione dimostrativa
    expect((await raw('GET', '/me', { cookie: s.cookie, user: U.fserra })).body?.user?.name ?? (await raw('GET', '/me', { cookie: s.cookie, user: U.fserra })).body?.name).toBe('Laura Conti');
  });

  test('[T-178 riprova] il registro dell’impiego non espone la storia dei punti a chi S.2 la nega, nemmeno a pagine piccole', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    await ensureDavideReviewer();
    const leak: Record<string, number> = {};
    // voci del presidio (non «Operatore di sorveglianza» delle persone, che ha `oversight` nel ruolo)
    const ovRe = /"action":"oversight\.|"entityType":"decision_point"|DP-011-0|controllo umano|Verifica anticipata/;
    // giro 23: dopo T-225 il vertice può essere il verificatore LEGITTIMO della verifica anticipata collegata al punto
    // (quando nessun CAIO è ammesso, per esempio se v19 ha reso Franco origine di Davide). Le voci dell'AZIONE che verifica
    // gli servono e restano ammesse (come per HR quelle del punto dove è revisore); le voci del PUNTO (`oversight.*`,
    // `decision_point`) restano vietate. Decisione del tester: non è una fuga, è la vista dell'assegnatario.
    const verifiesAction = async (u: string, e: any) => {
      if (e?.entityType !== 'action' || !e?.entityId) return false;
      const a = (await raw('GET', `/actions/${e.entityId}`, { user: u })).body;
      return a?.verifierId === u;
    };
    const hide = async (u: string, entries: any[]) => {
      const out: any[] = [];
      for (const e of entries) if (!(await verifiesAction(u, e))) out.push(e);
      return out;
    };
    for (const [who, u] of Object.entries({ procurement: U.chiara, sara: U.sara, hr: U.davide, board: U.roberto })) {
      const r = await raw('GET', `/systems/${SYS11}/audit-trail?limit=100`, { user: u });
      expect(r.status).toBe(200);
      const ov = list(r).filter((e) => /^oversight\./.test(e.action ?? ''));
      leak[who] = (who === 'hr' ? ov.filter((e) => e.entityId !== DP1) : ov).length;
      // pagine da 3 voci fino in fondo (nextBefore anche con pagine «bucate»): nessun riferimento al presidio
      if (who !== 'hr') {
        let before: string | null = null;
        let pages = 0;
        do {
          const p = await raw('GET', `/systems/${SYS11}/audit-trail?limit=3${before ? `&before=${before}` : ''}`, { user: u });
          const visible = await hide(u, list(p));
          expect(ovRe.test(JSON.stringify(visible)), `${who} pagina ${pages}: ${JSON.stringify(visible.filter((e) => ovRe.test(JSON.stringify(e))).map((e) => [e.action, e.entityType]))}`).toBe(false);
          before = p.body?.nextBefore ?? null;
        } while (before && ++pages < 200);
      }
    }
    // atteso: nessuna voce del presidio per chi non vede i punti (HR: solo quelle del punto dove è revisore)
    expect(leak).toEqual({ procurement: 0, sara: 0, hr: 0, board: 0 });
    expect((await raw('GET', '/audit-trail', { user: U.chiara })).status).toBe(403);
  });
});

/* ==================================================================================================================== */
describe('[v22] T-173 e T-164 riprova; parametri ancora senza limiti', () => {
  process.env.DOTENV_CONFIG_PATH = 'C:/nonexistent-agh/.env';
  const startRejected = async (vars: Record<string, string>) => {
    const mod: any = await import(/* @vite-ignore */ new URL('../../backend/src/config.ts', import.meta.url).href);
    // diciassettesima riprova: le variabili del solo sviluppo dell'ambiente di chi lancia i test (REFERENCE_DATE di
    // sec-env.ps1) non devono entrare nella prova «produzione con i valori predefiniti»: si tolgono per la durata
    // giro 21: tutte le variabili della sola istanza di prova (src/prod-env.ts), non solo REFERENCE_DATE: la shell che ha
    // avviato l'istanza portava anche RATE_LIMIT_MAX=20000, rifiutato in produzione (fallimento che dipendeva dall'ordine)
    const devOnly = [...INSTANCE_ONLY_KEYS];
    const keys = ['NODE_ENV', 'AUTH_MFA_ENCRYPTION_KEY', 'AUTH_DEMO_MODE', 'AUTH_MODE', ...devOnly, ...Object.keys(vars)];
    const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    try {
      for (const k of devOnly) delete process.env[k];
      Object.assign(process.env, { NODE_ENV: 'production', AUTH_MFA_ENCRYPTION_KEY: 'a'.repeat(64), ...vars });
      delete process.env.AUTH_DEMO_MODE;
      delete process.env.AUTH_MODE;
      mod.assertSafeStartup(mod.loadConfig());
      return false;
    } catch {
      return true;
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  };

  test('[T-173 riprova] in produzione rifiutati coda 1 e 15, attesa 4999 ms, scadenze oltre 8 h / 24 h, Argon2 debole, recupero > 20', async () => {
    expect({
      defaults: await startRejected({}),
      queue1: await startRejected({ AUTH_IP_SLOWDOWN_QUEUE: '1' }),
      queue15: await startRejected({ AUTH_IP_SLOWDOWN_QUEUE: '15' }),
      wait: await startRejected({ AUTH_IP_SLOWDOWN_QUEUE_WAIT_MS: '4999' }),
      idle: await startRejected({ AUTH_IDLE_TIMEOUT_SECONDS: '28801' }),
      abs: await startRejected({ AUTH_ABSOLUTE_TIMEOUT_SECONDS: '86401' }),
      argon: await startRejected({ AUTH_ARGON2_MEMORY_KIB: '8', AUTH_ARGON2_PASSES: '1' }),
      argonWork: await startRejected({ AUTH_ARGON2_MEMORY_KIB: '7168', AUTH_ARGON2_PASSES: '4' }),
      forgot: await startRejected({ AUTH_FORGOT_MAX_PER_WINDOW: '21' }),
    }).toEqual({ defaults: false, queue1: true, queue15: true, wait: true, idle: true, abs: true, argon: true, argonWork: true, forgot: true });
  });

  test('[T-179 riprova] in produzione rifiutati: nessun ruolo con secondo fattore, collegamenti di un anno, indirizzo pubblico in http, CORS *, tetti enormi', async () => {
    expect({
      noMfaRoles: await startRejected({ AUTH_MFA_REQUIRED_ROLES: ' ' }),
      boardOnly: await startRejected({ AUTH_MFA_REQUIRED_ROLES: 'board' }),
      resetYear: await startRejected({ AUTH_RESET_TTL_MINUTES: String(365 * 24 * 60) }),
      inviteYears: await startRejected({ AUTH_INVITE_TTL_HOURS: String(10 * 365 * 24) }),
      challengeMonth: await startRejected({ AUTH_CHALLENGE_TTL_SECONDS: String(30 * 86400) }),
      httpBase: await startRejected({ AUTH_PUBLIC_BASE_URL: 'http://agh.example.com' }),
      corsStar: await startRejected({ CORS_ORIGINS: '*' }),
      trustedHttp: await startRejected({ AUTH_TRUSTED_ORIGINS: 'http://evil.example' }),
      rate: await startRejected({ RATE_LIMIT_MAX: '1000000000' }),
      upload: await startRejected({ MAX_UPLOAD_BYTES: String(10 * 1024 ** 3) }),
      retention: await startRejected({ SECURITY_EVENTS_RETENTION_DAYS: '0' }),
    }).toEqual({ noMfaRoles: true, boardOnly: true, resetYear: true, inviteYears: true, challengeMonth: true, httpBase: true, corsStar: true, trustedHttp: true, rate: true, upload: true, retention: true });
  });

  test('[T-164 riprova] frontend: CSP nel <meta> senza origini esterne; nessun riferimento a Google Fonts nei sorgenti', () => {
    const fe = fileURLToPath(new URL('../../frontend/', import.meta.url));
    const html = readFileSync(join(fe, 'index.html'), 'utf8');
    expect(html).toMatch(/http-equiv="Content-Security-Policy"/);
    expect(html).toMatch(/script-src 'self';/);
    expect(/https?:\/\//.test(html.replace(/<!--[\s\S]*?-->/g, ''))).toBe(false);
    const hits: string[] = [];
    const walk = (d: string) => {
      for (const n of readdirSync(d)) {
        const p = join(d, n);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(tsx?|css|html|json)$/.test(n) && /fonts\.googleapis|fonts\.gstatic/.test(readFileSync(p, 'utf8'))) hits.push(p);
      }
    };
    walk(join(fe, 'src'));
    for (const f of ['vite.config.ts', 'index.html']) if (/fonts\.googleapis|fonts\.gstatic/.test(readFileSync(join(fe, f), 'utf8'))) hits.push(f);
    expect(hits).toEqual([]);
  });
});

/* ==================================================================================================================== */
describe('[v22] Osservazioni corrette in sorv-0.2.1: attivazione, policy interna, quota dei documenti', () => {
  test('attivazione del presidio con seconda approvazione: 202 pendingChange, presidio ancora spento; ritiro della richiesta', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    const st = (await raw('GET', '/modules', { user: U.anna })).body?.find?.((m: any) => m.key === 'oversight');
    if (st?.active || st?.pendingChange) return skip('presidio di Beta acceso o con una richiesta in attesa');
    const a = await raw('PATCH', '/modules/oversight', { user: U.anna, json: { active: true, rationale: '[SEC-TEST v22] richiesta di attivazione' } });
    expect([a.status, a.body?.active, a.body?.pendingChange?.active]).toEqual([202, false, true]);
    expect(code(await raw('GET', '/oversight', { user: U.anna }))).toBe('MODULE_INACTIVE');
    // chi chiede non conferma: l'attività è di Marta (Compliance)
    const mine = list(await raw('GET', '/tasks', { user: U.anna })).filter((t) => t.category === 'module_change');
    const marta = list(await raw('GET', '/tasks', { user: U.marta })).find((t) => t.category === 'module_change');
    expect([mine.length, !!marta]).toEqual([0, true]);
    expect((await raw('POST', `/tasks/${marta.id}/decision`, { user: U.anna, json: { action: 'approve', rationale: 'Confermo da sola la mia richiesta.' } })).status).toBe(403);
    expect((await raw('POST', `/tasks/${marta.id}/decision`, { user: U.fserra, json: { action: 'approve', rationale: 'Conferma da un’altra organizzazione.' } })).status).toBe(404);
    // ritiro: chiedere di nuovo lo stato corrente
    await raw('PATCH', '/modules/oversight', { user: U.anna, json: { active: false, rationale: '[SEC-TEST v22] ritiro della richiesta' } });
    const after = (await raw('GET', '/modules', { user: U.anna })).body?.find?.((m: any) => m.key === 'oversight');
    expect([after?.active, after?.pendingChange ?? null]).toEqual([false, null]);
  });

  test('policy interna: la leggono CAIO, Compliance, Security e Auditor; la scrivono solo CAIO e Compliance', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    const r: Record<string, string> = {};
    for (const [who, u] of Object.entries({ caio: U.fserra, compliance: U.laura, security: U.paolo, auditor: U.elena, owner: U.marco, hr: U.davide, procurement: U.chiara, board: U.roberto })) {
      const g = await raw('GET', '/settings/oversight/internal-policy', { user: u });
      const o = await raw('GET', '/oversight', { user: u });
      r[who] = `${g.status}/${o.status === 200 ? (o.body?.internalPolicy ? 'blocco' : 'null') : o.status}`;
    }
    expect(r).toEqual({ caio: '200/blocco', compliance: '200/blocco', security: '200/blocco', auditor: '200/blocco', owner: '403/null', hr: '403/403', procurement: '403/403', board: '403/null' });
    expect((await raw('PUT', '/settings/oversight/internal-policy', { user: U.paolo, json: { systemIds: [] } })).status).toBe(403);
    expect((await raw('PUT', '/settings/oversight/internal-policy', { user: U.elena, json: { systemIds: [] } })).status).toBe(403);
  });

  test('quota dei documenti: al più 30 file al giorno per persona, poi 429 UPLOAD_QUOTA_EXCEEDED; altre persone non bloccate', async ({ skip }) => {
    if (!(await seeded())) return skip(SKIP);
    const up = (u: string, i: number) => doc(u, `${PDF}% ${i}\n`, `q${i}.pdf`, `[SEC-TEST v22] quota ${i}`);
    let ok = 0;
    let last: Raw | null = null;
    for (let i = 0; i < 32; i++) {
      last = await up(U.paolo, i);
      if (last.status !== 201) break;
      ok++;
    }
    expect([last?.status, code(last!), ok <= 30]).toEqual([429, 'UPLOAD_QUOTA_EXCEEDED', true]);
    expect((await up(U.laura, 99)).status).toBe(201);
  });
});
