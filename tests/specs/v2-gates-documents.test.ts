/**
 * Gate basati su documenti (contratto, modifiche del 1/12/2026): un documento vale solo se la versione
 * corrente è approvata da una persona diversa da chi l'ha caricata e non è scaduta; la valutazione del
 * rischio deve essere caricata dall'owner dell'impiego.
 *
 * Scenario del seed: task "Approvare il rischio residuo dopo il cambio modello" (Analisi Documenti,
 * assegnato a Franco, workflow modifica rilevante). Condizioni: risk_assessment_updated (firmata
 * dall'owner Marco), test_report_after_change, segregation, dpia_updated (DPIA verificata dopo l'avvio).
 *
 * Ogni test stabilisce da sé lo stato che verifica caricando una nuova versione (la "versione corrente"
 * è sempre l'ultima), quindi l'ordine dei test è irrilevante. Nessun test chiama `approve` mentre il
 * gate può essere soddisfatto. Richiede l'ambiente dedicato (AGH_ALLOW_DESTRUCTIVE=1).
 */
import { describe, expect, test } from 'vitest';
import { api, asList, describe as d, errorCode } from '../src/http.js';
import { addDays, condition, controlOf, needSeed, referenceDate, review, SYS, TASK, U, upload } from '../src/v2.js';

const TASK_ID = TASK.analisiApproval;
const SYSTEM = SYS.analisiDocumenti;

async function ctl(kind: string, systemId = SYSTEM, user = U.fserra) {
  const id = await controlOf(user, systemId, kind);
  if (!id) throw new Error(`controllo ${kind} assente su ${systemId}`);
  return id;
}

async function expectApproveBlocked(key: string) {
  const res = await api('POST', `/tasks/${TASK_ID}/decision`, {
    user: U.fserra,
    json: { action: 'approve', rationale: 'Tentativo di approvazione con documento non valido' },
  });
  expect(res.status, d(res)).toBe(409);
  expect(errorCode(res)).toBe('GATE_NOT_SATISFIED');
  expect(JSON.stringify(res.body?.error?.details?.unmet ?? []), `la condizione ${key} non è tra quelle mancanti`).toContain(key);
}

/** Porta la DPIA in uno stato "non verificato" (nuova versione caricata dall'owner, non revisionata). */
async function dpiaPending(label: string) {
  const r = await upload(U.marco, SYSTEM, await ctl('EVT-DPIA'), label);
  expect(r.res.status, d(r.res)).toBe(201);
  return r.id!;
}

describe('[contratto] gate documentale: il documento non verificato non apre il gate', () => {
  test('documento solo caricato (submitted) → condizione non soddisfatta, approve → 409', async ({ skip }) => {
    await needSeed(skip);
    await dpiaPending('DPIA solo caricata');
    const c = await condition(U.fserra, TASK_ID, 'dpia_updated');
    expect(c?.satisfied, JSON.stringify(c)).toBe(false);
    await expectApproveBlocked('dpia_updated');
  });

  test('documento respinto → condizione non soddisfatta, approve → 409', async ({ skip }) => {
    await needSeed(skip);
    const id = await dpiaPending('DPIA da respingere');
    const r = await review(U.laura, id, 'rejected', 'DPIA incompleta: manca la valutazione delle misure');
    expect(r.status, d(r)).toBe(200);
    expect((await condition(U.fserra, TASK_ID, 'dpia_updated'))?.satisfied).toBe(false);
    await expectApproveBlocked('dpia_updated');
  });

  test('approvazione da parte di chi l\'ha caricata → 403 SEGREGATION_OF_DUTIES e gate chiuso', async ({ skip }) => {
    await needSeed(skip);
    // security può sia caricare sia revisionare: il 403 dipende dalla segregazione, non dal ruolo
    const r = await upload(U.paolo, SYSTEM, await ctl('EVT-DPIA'), 'DPIA caricata e autoapprovata');
    expect(r.res.status, d(r.res)).toBe(201);
    const rev = await review(U.paolo, r.id!, 'approved', 'Autoapprovazione: deve essere respinta');
    expect(rev.status, d(rev)).toBe(403);
    expect(errorCode(rev)).toBe('SEGREGATION_OF_DUTIES');
    expect((await condition(U.fserra, TASK_ID, 'dpia_updated'))?.satisfied).toBe(false);
    await expectApproveBlocked('dpia_updated');
  });

  test('documento approvato ma scaduto → condizione non soddisfatta, approve → 409', async ({ skip }) => {
    await needSeed(skip);
    const ref = await referenceDate();
    const r = await upload(U.marco, SYSTEM, await ctl('EVT-DPIA'), 'DPIA scaduta', {
      evidenceDate: addDays(ref, -400),
      validUntil: addDays(ref, -1),
    });
    if (r.res.status === 400) return; // un documento già scaduto non si carica: comportamento accettabile
    expect(r.res.status, d(r.res)).toBe(201);
    const rev = await review(U.laura, r.id!, 'approved', 'Approvazione di un documento scaduto');
    expect(rev.status, d(rev)).toBe(200);
    const c = await condition(U.fserra, TASK_ID, 'dpia_updated');
    expect(c?.satisfied, JSON.stringify(c)).toBe(false);
    await expectApproveBlocked('dpia_updated');
  });

  test('versione superata: approvata (gate aperto) e poi sostituita da una nuova versione → gate di nuovo chiuso', async ({ skip }) => {
    await needSeed(skip);
    const vA = await dpiaPending('DPIA versione A');
    const rev = await review(U.laura, vA, 'approved', 'DPIA aggiornata verificata da Compliance');
    expect(rev.status, d(rev)).toBe(200);
    // controllo positivo: la versione approvata da un'altra persona soddisfa la condizione
    expect((await condition(U.fserra, TASK_ID, 'dpia_updated'))?.satisfied, 'versione approvata e valida non riconosciuta').toBe(true);
    await dpiaPending('DPIA versione B (sostituisce A)');
    expect((await condition(U.fserra, TASK_ID, 'dpia_updated'))?.satisfied, 'la versione superata apre ancora il gate').toBe(false);
    await expectApproveBlocked('dpia_updated');
  });
});

describe('[contratto] valutazione del rischio firmata dall\'owner', () => {
  test('caricata da chi non è il responsabile dell\'impiego → condizione non soddisfatta, approve → 409', async ({ skip }) => {
    await needSeed(skip);
    const ra = await ctl('EVT-RISK-ASSESSMENT');
    const r = await upload(U.laura, SYSTEM, ra, 'Valutazione del rischio caricata da Compliance');
    expect(r.res.status, d(r.res)).toBe(201);
    try {
      expect((await condition(U.fserra, TASK_ID, 'risk_assessment_updated'))?.satisfied).toBe(false);
      await dpiaPending('DPIA non verificata (isola il caso)');
      await expectApproveBlocked('risk_assessment_updated');
    } finally {
      // ripristino: nuova versione firmata dall'owner
      await upload(U.marco, SYSTEM, ra, 'Valutazione del rischio firmata dall\'owner (ripristino)');
    }
  });

  test('caricata dall\'owner ma respinta → condizione non soddisfatta', async ({ skip }) => {
    await needSeed(skip);
    const ra = await ctl('EVT-RISK-ASSESSMENT');
    const r = await upload(U.marco, SYSTEM, ra, 'Valutazione del rischio da respingere');
    expect(r.res.status, d(r.res)).toBe(201);
    try {
      // revisore: Paolo (security), che non carica mai valutazioni del rischio in questi test
      const rev = await review(U.paolo, r.id!, 'rejected', 'Valutazione incompleta');
      expect(rev.status, d(rev)).toBe(200);
      expect((await condition(U.fserra, TASK_ID, 'risk_assessment_updated'))?.satisfied).toBe(false);
    } finally {
      await upload(U.marco, SYSTEM, ra, 'Valutazione del rischio firmata dall\'owner (ripristino)');
    }
    expect((await condition(U.fserra, TASK_ID, 'risk_assessment_updated'))?.satisfied, 'ripristino non riuscito').toBe(true);
  });
});

describe('[contratto + SEC-05] tentativi di aggirare il gate documentale', () => {
  test('documento del tipo sbagliato (approvato) non soddisfa la condizione DPIA', async ({ skip }) => {
    await needSeed(skip);
    await dpiaPending('DPIA non verificata');
    const pbd = await ctl('EVT-PRIVACY-BY-DESIGN');
    const r = await upload(U.marco, SYSTEM, pbd, 'DPIA aggiornata (caricata sul controllo sbagliato)');
    expect(r.res.status, d(r.res)).toBe(201);
    expect((await review(U.laura, r.id!, 'approved', 'Approvazione su controllo diverso')).status).toBe(200);
    expect((await condition(U.fserra, TASK_ID, 'dpia_updated'))?.satisfied).toBe(false);
    await expectApproveBlocked('dpia_updated');
  });

  test('DPIA approvata su un altro impiego dello stesso tenant non soddisfa la condizione', async ({ skip }) => {
    await needSeed(skip);
    await dpiaPending('DPIA non verificata');
    const other = await controlOf(U.fserra, SYS.selezioneCv, 'EVT-DPIA');
    if (!other) skip('Selezione CV non ha un controllo DPIA');
    const r = await upload(U.giulia, SYS.selezioneCv, other!, 'DPIA di un altro impiego');
    expect(r.res.status, d(r.res)).toBe(201);
    expect((await review(U.laura, r.id!, 'approved', 'DPIA di Selezione CV verificata')).status).toBe(200);
    expect((await condition(U.fserra, TASK_ID, 'dpia_updated'))?.satisfied).toBe(false);
  });

  test('controlId di un altro impiego dello stesso tenant → 400', async ({ skip }) => {
    await needSeed(skip);
    const other = await controlOf(U.fserra, SYS.selezioneCv, 'EVT-DPIA');
    if (!other) skip('Selezione CV non ha un controllo DPIA');
    const r = await upload(U.marco, SYSTEM, other!, 'Controllo di un altro impiego');
    expect([400, 404], d(r.res)).toContain(r.res.status);
  });

  test('controlId di un altro tenant → 400/404', async ({ skip }) => {
    await needSeed(skip);
    const res = await api('GET', `/systems/${SYS.betaChatbot}/controls`, { user: U.anna });
    const foreign = asList(res.body)[0]?.id;
    if (!foreign) skip('nessun controllo nel tenant Beta');
    const r = await upload(U.marco, SYSTEM, foreign, 'Controllo di un altro tenant');
    expect([400, 404], d(r.res)).toContain(r.res.status);
  });

  test('revisioni concorrenti della stessa evidenza: una sola riesce, le altre 409', async ({ skip }) => {
    await needSeed(skip);
    const id = await dpiaPending('DPIA per revisioni concorrenti');
    try {
      const results = await Promise.all(
        [U.laura, U.fserra, U.laura, U.fserra].map((u) => review(u, id, 'approved', 'Revisione concorrente della stessa versione')),
      );
      const ok = results.filter((r) => r.status === 200);
      expect(ok.length, results.map((r) => r.status).join(',')).toBe(1);
      for (const r of results.filter((x) => x.status !== 200)) expect([409], d(r)).toContain(r.status);
    } finally {
      await dpiaPending('DPIA non verificata (ripristino)');
    }
  });

  test('decisioni concorrenti con gate chiuso: tutte 409, nessuna transizione', async ({ skip }) => {
    await needSeed(skip);
    await dpiaPending('DPIA non verificata');
    const before = await api('GET', `/tasks/${TASK_ID}`, { user: U.fserra });
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        api('POST', `/tasks/${TASK_ID}/decision`, { user: U.fserra, json: { action: 'approve', rationale: 'Approvazione concorrente' } }),
      ),
    );
    expect(results.map((r) => r.status)).toEqual([409, 409, 409, 409, 409]);
    const after = await api('GET', `/tasks/${TASK_ID}`, { user: U.fserra });
    expect(after.body?.status).toBe(before.body?.status);
    expect(after.body?.workflow?.currentStep).toBe(before.body?.workflow?.currentStep);
  });
});
