/**
 * Dati dimostrativi del presidio «Sorveglianza umana» (sorv-0.2.0, S.10), equivalenti allo scenario del mock del
 * frontend. Costruiti con i SERVIZI veri dove contano le regole (dati mensili → segnali, verifica anticipata e
 * attività d'allarme; azioni dalle condizioni «in parte»; passo 1 del percorso; promemoria) e con l'orologio fissato
 * su ciascun momento della storia. Dati inventati: persone, numeri e documenti sono fittizi.
 *
 * Alfa (presidio attivo):
 * - Selezione CV (Giulia): DP-011-01 «Esclusione automatica sotto soglia», A, nel ciclo, approvato da Franco il 20/11
 *   con condizioni (competenza e tempo «in parte» → due azioni a Davide e Giulia); dati del mese di riferimento 310 su
 *   310, 1 esito cambiato, mediana 9 s contro 45 → allarmi, verifica anticipata a Elena, valutazione a Giulia;
 *   DP-011-02 «Ordine delle candidature mostrato al selezionatore», al passo 1 per Giulia.
 * - Supporto Clienti (Laura; nel perimetro per la policy interna dell'organizzazione): DP-012-01, C, a campione, operante.
 * - Scoring affidabilità clienti (Marco): nel perimetro, nessun punto.
 * - Base per i tempi per tutta l'organizzazione, registrata da Laura il 2/10/2026.
 * Beta (presidio spento): policy sul Chatbot Spedizioni e un punto canarino `CANARY-BETA-91d2`.
 */
import { and, eq } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.js';
import { withTenant } from '../db/client.js';
import type { Principal } from '../auth/types.js';
import { aiSystems, tenantModules } from '../db/schema.js';
import { decisionPoints, decisionPointVersions, oversightAssessments, oversightAssignments, oversightSettings, type PointRow } from '../db/schema-oversight.js';
import type { EvidenceStorage } from '../storage/storage.js';
import { withFixedClock } from '../util/clock.js';
import { createAction } from '../actions/service.js';
import { addDocument, ensureMetricsTask, pointEvent, recordMetrics, registerTimeBasis, startStep, type OvCtx } from '../oversight/service.js';
import { CATEGORY_LABEL, ovToday, referencePeriod, snapshotOf } from '../oversight/rules.js';
import { SYSTEM, TENANT, USER } from './ids.js';

export const OVERSIGHT_IDS = {
  cv01: 'b1000000-0000-4000-8000-000000000001',
  cv02: 'b1000000-0000-4000-8000-000000000002',
  sc01: 'b1000000-0000-4000-8000-000000000003',
  beta: 'b1000000-0000-4000-8000-000000000091',
};

const P = (userId: string, name: string, role: Principal['role'], tenantId = TENANT.alfa): Principal => ({
  userId,
  name,
  role,
  tenantId,
  tenantName: tenantId === TENANT.alfa ? 'Alfa S.p.A.' : 'Beta S.r.l.',
  authMethod: 'demo',
});
const fserra = P(USER.fserra, 'Franco Serra', 'caio');
const laura = P(USER.laura, 'Laura Conti', 'compliance');
const giulia = P(USER.giulia, 'Giulia Moretti', 'system_owner');
const paolo = P(USER.paolo, 'Paolo Greco', 'security');
const anna = P(USER.anna, 'Anna Ricci', 'caio', TENANT.beta);
const at = (s: string) => new Date(s);
const ctxOf = (tx: Tx, actor: Principal): OvCtx => ({ db: tx, tenantId: actor.tenantId, actor });

async function system(tx: Tx, tenantId: string, id: string) {
  const [s] = await tx.select().from(aiSystems).where(and(eq(aiSystems.tenantId, tenantId), eq(aiSystems.id, id)));
  if (!s) throw new Error(`seed sorveglianza: impiego ${id} assente`);
  return s;
}

async function setModule(tx: Tx, tenantId: string, active: boolean, log: string[], label: string) {
  const [m] = await tx.select().from(tenantModules).where(and(eq(tenantModules.tenantId, tenantId), eq(tenantModules.module, 'oversight')));
  if (m) {
    log.push(`${label}: presidio «Sorveglianza umana» già ${m.active ? 'attivo' : 'spento'} (lasciato com’è)`);
    return m.active;
  }
  await tx.insert(tenantModules).values({ tenantId, module: 'oversight', active, changedAt: at('2026-10-01T09:00:00Z') });
  log.push(`${label}: presidio «Sorveglianza umana» ${active ? 'attivato' : 'registrato come spento'}`);
  return active;
}

type PointSeed = Omit<typeof decisionPoints.$inferInsert, 'tenantId'> & { id: string };
async function insertPoint(tx: Tx, tenantId: string, p: PointSeed): Promise<PointRow> {
  const [row] = await tx.insert(decisionPoints).values({ tenantId, ...p }).returning();
  return row;
}

/** Restituisce l'elenco di ciò che ha creato; non fa nulla se i punti dimostrativi ci sono già (idempotente). */
export async function seedOversightDemo(db: Db, storage: EvidenceStorage): Promise<string[]> {
  const log: string[] = [];
  const day = ovToday();
  const ref = referencePeriod(day);

  await withTenant(db, TENANT.alfa, async (tx) => {
    const [exists] = await tx.select({ id: decisionPoints.id }).from(decisionPoints).where(eq(decisionPoints.tenantId, TENANT.alfa)).limit(1);
    if (exists) {
      log.push('Alfa: punti decisionali già presenti, nessun dato aggiunto');
      return;
    }
    await setModule(tx, TENANT.alfa, true, log, 'Alfa');
    // policy interna dell'organizzazione (D2): Supporto Clienti nel perimetro anche se non incide su persone
    await tx
      .insert(oversightSettings)
      .values({ tenantId: TENANT.alfa, internalPolicySystemIds: [SYSTEM.supportoClienti], internalPolicyNote: 'Policy interna dimostrativa: sorveglianza anche sui canali con i clienti.', updatedBy: USER.fserra, updatedAt: at('2026-10-01T09:00:00Z') })
      .onConflictDoNothing();
    const cv = await system(tx, TENANT.alfa, SYSTEM.selezioneCv);
    const sc = await system(tx, TENANT.alfa, SYSTEM.supportoClienti);

    /* Base per i tempi (2/10/2026, Laura) */
    await withFixedClock(at('2026-10-02T09:00:00Z'), async () => {
      const stored = await storage.put(TENANT.alfa, Buffer.from('Informativa ai selezionatori sulla raccolta dei tempi d’esame.\n(Documento dimostrativo: dati fittizi)\n', 'utf8'));
      const d = await addDocument(ctxOf(tx, laura), { ...stored, mimeType: 'text/plain', filename: 'informativa-tempi-esame.txt' }, 'Informativa ai selezionatori sulla raccolta dei tempi d’esame (esempio)');
      await withFixedClock(at('2026-10-02T09:10:00Z'), () => registerTimeBasis(ctxOf(tx, laura), { scope: 'tenant', documentId: d.id, workersInformedAt: '2026-09-30' }));
    });

    /* DP-012-01 · Supporto Clienti (C, a campione, operante) */
    const scp = await insertPoint(tx, TENANT.alfa, {
      id: OVERSIGHT_IDS.sc01,
      systemId: sc.id,
      code: 'DP-012-01',
      name: 'Risposte informative sullo stato delle richieste',
      whereFormed: 'Il chatbot risponde da solo alle domande sullo stato di ordini e richieste; i reclami passano a un operatore.',
      affects: 'Clienti',
      effectType: 'minor',
      reversibility: 1,
      volumePerMonth: 1200,
      category: 'C',
      categoryBasis: 'none',
      categoryRationale: 'Risposte informative, senza effetti rilevanti: confermata la proposta.',
      controlModel: 'sampling',
      tiers: { sample: { frequency: 'settimanale', size: 15 } },
      suspensionHolderId: USER.laura,
      technicalDisableAvailable: 'yes',
      minReviewSeconds: { ordinary: 30 },
      minReviewSource: 'Stima di ottobre 2026 del customer care',
      knownErrorRate: 0.05,
      knownErrorSource: 'Controllo a campione di settembre 2026 su 100 risposte',
      status: 'approved',
      proposerId: USER.laura,
      designerId: USER.laura,
      approvedBy: USER.fserra,
      approvedAt: at('2026-10-20T11:00:00Z'),
      createdAt: at('2026-10-08T09:00:00Z'),
      updatedAt: at('2026-10-20T11:00:00Z'),
    });
    await withFixedClock(at('2026-10-08T09:00:00Z'), () => pointEvent(ctxOf(tx, laura), scp, 'oversight.point_created', `Punto decisionale indicato; proposta ${CATEGORY_LABEL.C}`));
    await tx.insert(oversightAssessments).values({
      tenantId: TENANT.alfa,
      decisionPointId: scp.id,
      pointVersion: 1,
      assessedBy: USER.paolo,
      assessedAt: at('2026-10-15T10:00:00Z'),
      conditions: {
        competence: { result: 'satisfied', note: 'Il customer care conosce i flussi degli ordini e ha ricevuto una nota sui limiti del chatbot e sulle risposte da non dare.', evidenceDocumentId: null },
        authority: { result: 'satisfied', note: 'L’operatore corregge la risposta e richiama il cliente senza autorizzazioni; nessuna conseguenza per chi corregge.', evidenceDocumentId: null },
        time_and_load: { result: 'satisfied', note: 'Quindici risposte a settimana da controllare, in un’ora dedicata del venerdì: il tempo basta.', evidenceDocumentId: null, shiftMinutes: 60, targetPerShift: 15 },
        traceability: { result: 'satisfied', note: 'Domanda, risposta del chatbot ed eventuale correzione restano nello storico del ticket per dodici mesi.', evidenceDocumentId: null },
      },
    });
    await withFixedClock(at('2026-10-15T10:00:00Z'), () => pointEvent(ctxOf(tx, paolo), scp, 'oversight.conditions_assessed', 'Quattro condizioni: 4 soddisfatte, 0 in parte, 0 non soddisfatte'));
    await tx.insert(oversightAssignments).values({
      tenantId: TENANT.alfa,
      decisionPointId: scp.id,
      userId: USER.paolo,
      oversightRole: 'primary_reviewer',
      tier: 'sample',
      authority: 'Corregge le risposte sbagliate e segnala i casi ricorrenti',
      validFrom: '2026-10-20',
      validUntil: null,
      qualificationRequired: false,
      createdBy: USER.laura,
      createdAt: at('2026-10-20T10:00:00Z'),
    });
    await tx.insert(decisionPointVersions).values({ tenantId: TENANT.alfa, decisionPointId: scp.id, version: 1, approvedBy: USER.fserra, approvedAt: at('2026-10-20T11:00:00Z'), decisionAction: 'approve', snapshot: snapshotOf(scp) });
    await withFixedClock(at('2026-10-20T11:00:00Z'), () =>
      pointEvent(ctxOf(tx, fserra), scp, 'oversight.point_approved', 'Approvato (versione 1)', { rationale: 'Controllo a campione proporzionato a risposte solo informative.' }),
    );
    await withFixedClock(at('2026-11-28T09:00:00Z'), () =>
      recordMetrics(ctxOf(tx, laura), scp, sc, { period: ref, totalCritical: 1180, reviewed: 60, autoWithoutReview: 1120, deviations: 2, medianReviewSeconds: { ordinary: 40 } }, 'manual'),
    );
    await ensureMetricsTask({ db: tx, tenantId: TENANT.alfa, actor: null }, scp, sc);
    log.push('Alfa: DP-012-01 (Supporto Clienti) approvato, a campione, con i dati del mese di riferimento');

    /* DP-011-01 · Esclusione automatica sotto soglia (A, approvato con condizioni, allarme) */
    const cv1 = await insertPoint(tx, TENANT.alfa, {
      id: OVERSIGHT_IDS.cv01,
      systemId: cv.id,
      code: 'DP-011-01',
      name: 'Esclusione automatica sotto soglia',
      whereFormed: 'Le candidature con punteggio sotto 40 non arrivano al selezionatore: la soglia decide.',
      affects: 'Candidati',
      effectType: 'legal_or_similar',
      reversibility: 3,
      volumePerMonth: 300,
      automatedWithoutReview: true,
      category: 'A',
      categoryBasis: 'gdpr_art22',
      categoryRationale: 'Confermata la proposta: l’esclusione sotto soglia è decisa solo dal sistema e preclude il colloquio.',
      controlModel: 'in_the_loop',
      doubleValidation: false,
      suspensionHolderId: USER.giulia,
      technicalDisableAvailable: 'yes',
      minReviewSeconds: { ordinary: 45 },
      minReviewSource: 'Stima di settembre 2026 su 40 casi cronometrati, approvata da Laura Conti',
      knownErrorRate: 0.04,
      knownErrorSource: 'Prova su 200 candidature, settembre 2026',
      status: 'approved',
      proposerId: USER.giulia,
      designerId: USER.giulia,
      approvedBy: USER.fserra,
      approvedAt: at('2026-11-20T15:00:00Z'),
      approvalConditions: ['Formazione sui limiti del sistema per i selezionatori non formati', 'Riportare l’obiettivo di casi per turno entro la capacità'],
      createdAt: at('2026-11-03T10:00:00Z'),
      updatedAt: at('2026-11-20T15:00:00Z'),
    });
    await withFixedClock(at('2026-11-03T10:00:00Z'), () => pointEvent(ctxOf(tx, giulia), cv1, 'oversight.point_created', `Punto decisionale indicato; proposta ${CATEGORY_LABEL.A}`));
    await withFixedClock(at('2026-11-10T10:00:00Z'), () =>
      pointEvent(ctxOf(tx, giulia), cv1, 'oversight.design_saved', 'Controllo nel ciclo: il selezionatore esamina ogni esclusione prima della comunicazione'),
    );
    await tx.insert(oversightAssessments).values({
      tenantId: TENANT.alfa,
      decisionPointId: cv1.id,
      pointVersion: 1,
      assessedBy: USER.laura,
      assessedAt: at('2026-11-18T16:00:00Z'),
      conditions: {
        competence: { result: 'partial', note: 'Due selezionatori su cinque non hanno seguito la formazione sui limiti del sistema e sul rischio di fidarsi troppo del punteggio.', evidenceDocumentId: null },
        authority: { result: 'satisfied', note: 'Il selezionatore può riammettere la candidatura senza autorizzazioni; la procedura interna non prevede conseguenze per chi cambia l’esito.', evidenceDocumentId: null },
        time_and_load: { result: 'partial', note: 'Turno di 420 minuti con obiettivo di 600 casi: con 45 secondi a caso l’esame reale arriva al massimo a 560 casi.', evidenceDocumentId: null, shiftMinutes: 420, targetPerShift: 600 },
        traceability: { result: 'satisfied', note: 'Il sistema registra punteggio proposto, decisione del selezionatore e motivo, per ogni candidatura, conservati dodici mesi.', evidenceDocumentId: null },
      },
    });
    await withFixedClock(at('2026-11-18T16:00:00Z'), () => pointEvent(ctxOf(tx, laura), cv1, 'oversight.conditions_assessed', 'Quattro condizioni: 2 soddisfatte, 2 in parte, 0 non soddisfatte'));
    await tx.insert(oversightAssignments).values({
      tenantId: TENANT.alfa,
      decisionPointId: cv1.id,
      userId: USER.davide,
      oversightRole: 'primary_reviewer',
      tier: 'all',
      authority: 'Conferma, modifica o annulla l’esclusione; può rinviare il caso al responsabile',
      validFrom: '2026-11-20',
      validUntil: null,
      qualificationRequired: true,
      createdBy: USER.giulia,
      createdAt: at('2026-11-20T09:00:00Z'),
    });
    await tx.insert(decisionPointVersions).values({ tenantId: TENANT.alfa, decisionPointId: cv1.id, version: 1, approvedBy: USER.fserra, approvedAt: at('2026-11-20T15:00:00Z'), decisionAction: 'approve_with_conditions', snapshot: snapshotOf(cv1) });
    await withFixedClock(at('2026-11-20T15:00:00Z'), async () => {
      await pointEvent(ctxOf(tx, fserra), cv1, 'oversight.point_approved', 'Approvato con condizioni (versione 1)', { rationale: 'Il controllo è nel ciclo; competenza e carico vanno corretti con le due azioni.' });
      // condizioni «in parte» → azioni (D9)
      for (const a of [
        { title: 'Formare sui limiti del sistema i selezionatori non ancora formati', ownerId: USER.davide, dueDate: '2027-01-31', closureCriterion: 'Tutti i selezionatori che esaminano le esclusioni hanno completato la formazione', expectedEvidence: 'Registro presenze della formazione', cond: 'competenza' },
        { title: 'Riportare l’obiettivo di casi per turno entro la capacità', ownerId: USER.giulia, dueDate: '2027-01-20', closureCriterion: 'Obiettivo per turno non oltre 560 casi, comunicato ai selezionatori', expectedEvidence: 'Nuova disposizione organizzativa', cond: 'tempo' },
      ]) {
        const r = await createAction(ctxOf(tx, fserra), { originType: 'oversight', originId: cv1.id, systemId: cv.id, kind: 'corrective', title: a.title, ownerId: a.ownerId, dueDate: a.dueDate, closureCriterion: a.closureCriterion, expectedEvidence: a.expectedEvidence }, { skipChecks: true });
        await pointEvent(ctxOf(tx, fserra), cv1, 'oversight.action_created', `Azione ${r.code} per la condizione «${a.cond}»`, { after: { actionId: r.id, code: r.code } });
      }
    });
    // dati del mese di riferimento: 310 su 310, mediana 9 s → allarme tempo e allarme scostamenti
    await withFixedClock(at('2026-11-30T10:00:00Z'), () =>
      recordMetrics(ctxOf(tx, giulia), cv1, cv, { period: ref, totalCritical: 310, reviewed: 310, autoWithoutReview: 0, deviations: 1, medianReviewSeconds: { ordinary: 9 } }, 'manual'),
    );
    await ensureMetricsTask({ db: tx, tenantId: TENANT.alfa, actor: null }, cv1, cv);
    log.push('Alfa: DP-011-01 (Selezione CV) approvato con condizioni, due azioni, dati in allarme, verifica anticipata e valutazione dell’allarme');

    /* DP-011-02 · Ordine delle candidature (proposta B, passo 1 a Giulia) */
    const cv2 = await insertPoint(tx, TENANT.alfa, {
      id: OVERSIGHT_IDS.cv02,
      systemId: cv.id,
      code: 'DP-011-02',
      name: 'Ordine delle candidature mostrato al selezionatore',
      whereFormed: 'Il selezionatore vede le candidature in ordine di punteggio: chi è in fondo alla lista rischia di non essere mai letto.',
      affects: 'Candidati',
      effectType: 'significant',
      reversibility: 2,
      status: 'draft',
      proposerId: USER.giulia,
      createdAt: at('2026-11-27T09:30:00Z'),
      updatedAt: at('2026-11-27T09:30:00Z'),
    });
    await withFixedClock(at('2026-11-27T09:30:00Z'), async () => {
      await pointEvent(ctxOf(tx, giulia), cv2, 'oversight.point_created', `Punto decisionale indicato; proposta ${CATEGORY_LABEL.B}`);
      await startStep(ctxOf(tx, giulia), cv2, 'identify', cv);
    });
    log.push('Alfa: DP-011-02 (Selezione CV) al passo «Quale decisione» per Giulia');
  });

  /* Beta: presidio spento, policy sul chatbot, punto canarino */
  await withTenant(db, TENANT.beta, async (tx) => {
    const [exists] = await tx.select({ id: decisionPoints.id }).from(decisionPoints).where(eq(decisionPoints.tenantId, TENANT.beta)).limit(1);
    if (exists) {
      log.push('Beta: punti decisionali già presenti, nessun dato aggiunto');
      return;
    }
    await setModule(tx, TENANT.beta, false, log, 'Beta');
    await tx.insert(oversightSettings).values({ tenantId: TENANT.beta, internalPolicySystemIds: [SYSTEM.betaChatbot], updatedBy: USER.anna, updatedAt: at('2026-10-01T09:00:00Z') }).onConflictDoNothing();
    const ch = await system(tx, TENANT.beta, SYSTEM.betaChatbot);
    const b = await insertPoint(tx, TENANT.beta, {
      id: OVERSIGHT_IDS.beta,
      systemId: ch.id,
      code: `DP-${ch.code}-01`,
      name: 'Instradamento automatico dei reclami CANARY-BETA-91d2',
      whereFormed: 'Il chatbot decide a quale ufficio inoltrare il reclamo.',
      affects: 'Clienti',
      effectType: 'minor',
      reversibility: 1,
      volumePerMonth: 400,
      category: 'C',
      categoryBasis: 'none',
      categoryRationale: 'Smistamento interno senza effetti sulle persone.',
      controlModel: 'sampling',
      tiers: { sample: { frequency: 'mensile', size: 20 } },
      suspensionHolderId: USER.luca,
      technicalDisableAvailable: 'yes',
      minReviewSeconds: { ordinary: 20 },
      minReviewSource: 'Stima interna',
      status: 'approved',
      proposerId: USER.luca,
      designerId: USER.luca,
      approvedBy: USER.anna,
      approvedAt: at('2026-11-02T10:00:00Z'),
      createdAt: at('2026-10-25T10:00:00Z'),
      updatedAt: at('2026-11-02T10:00:00Z'),
    });
    await tx.insert(oversightAssignments).values({
      tenantId: TENANT.beta,
      decisionPointId: b.id,
      userId: USER.marta,
      oversightRole: 'primary_reviewer',
      tier: 'sample',
      authority: 'Corregge l’instradamento',
      validFrom: '2026-11-02',
      validUntil: null,
      qualificationRequired: false,
      createdBy: USER.luca,
      createdAt: at('2026-11-02T09:00:00Z'),
    });
    await tx.insert(decisionPointVersions).values({ tenantId: TENANT.beta, decisionPointId: b.id, version: 1, approvedBy: USER.anna, approvedAt: at('2026-11-02T10:00:00Z'), decisionAction: 'approve', snapshot: snapshotOf(b) });
    await withFixedClock(at('2026-11-02T10:00:00Z'), () => pointEvent(ctxOf(tx, anna), b, 'oversight.point_approved', 'Approvato (versione 1)', { rationale: 'Controllo a campione per uno smistamento interno.' }));
    log.push('Beta: presidio spento; punto canarino DP-002-01 (CANARY-BETA-91d2)');
  });
  return log;
}
