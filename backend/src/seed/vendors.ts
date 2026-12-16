/**
 * Dati dimostrativi della tappa 2 — Fornitori (`03-fornitori.md` §8), costruiti con i SERVIZI veri (stesse regole,
 * stessi eventi) e l'orologio fissato su ciascun momento della storia. I dati sono FITTIZI: non descrivono condizioni
 * contrattuali reali dei fornitori citati.
 *
 * Alfa: Altavela AI (contratto «Servizi API 2025–2027», clausole, DPA v1.0, due livelli, misure di settembre–novembre con
 * la violazione di novembre da contestare entro il 15/12, piano d'uscita, verifica SmartHub Assist × Altavela in
 * decisione a Roberto, rinnovo al passo «Fascicolo» a Chiara entro il 30/12); Cirrolux Cloud con il cambio di
 * modello senza preavviso su Analisi Documenti; HR Tech S.r.l. verificato per Risposte HR, da verificare per Selezione CV.
 * Beta: «Altavela AI» con nota CANARY-BETA-91d2 (record separato, per i test di isolamento).
 */
import { and, eq, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.js';
import type { Principal } from '../auth/types.js';
import { applications, auditEvents, evidence, tasks } from '../db/schema.js';
import { vendorAssessments, vendorContracts, vendorSlas, vendors } from '../db/schema-vendors.js';
import type { EvidenceStorage } from '../storage/storage.js';
import { completeTask, decide } from '../workflow/engine.js';
import { withFixedClock } from '../util/clock.js';
import { APPLICATION, SYSTEM, TASK, TENANT, USER } from './ids.js';
import { createAssessment, createVendor, linkSystem, patchAssessment, patchVendor, putAnswers, registerOpinion, storeDocument, type Ctx } from '../vendors/core.js';
import { createContract, createSla, putClauses, putDpa, recordMeasurement } from '../vendors/contracts.js';
import { reportVendorEvent } from '../vendors/disputes.js';
import { maybeStartRenewal, putExitPlan } from '../vendors/renewal.js';
import '../vendors/renewal.js';

const P = (userId: string, name: string, role: Principal['role'], tenantId = TENANT.alfa): Principal => ({
  userId,
  name,
  role,
  tenantId,
  tenantName: tenantId === TENANT.alfa ? 'Alfa S.p.A.' : 'Beta S.r.l.',
  authMethod: 'demo',
});
const chiara = P(USER.chiara, 'Chiara Bassi', 'procurement');
const paolo = P(USER.paolo, 'Paolo Greco', 'security');
const laura = P(USER.laura, 'Laura Conti', 'compliance');
const marco = P(USER.marco, 'Marco Rinaldi', 'system_owner');
const roberto = P(USER.roberto, 'Roberto Lombardi', 'board');
const irene = P(USER.irene, 'Irene Costa', 'procurement', TENANT.beta);

const at = (s: string) => new Date(s);
const TXT = (s: string) => Buffer.from(`${s}\n(Documento dimostrativo: dati fittizi)\n`, 'utf8');

async function doc(c: Ctx, storage: EvidenceStorage, vendor: typeof vendors.$inferSelect, title: string, kind: string, provenance: string, purpose: string, ownerId: string | null = null) {
  const stored = await storage.put(c.tenantId, TXT(title));
  return storeDocument(c, vendor, { ...stored, mimeType: 'text/plain', filename: `${title.replace(/[^A-Za-z0-9]+/g, '_').slice(0, 60)}.txt` }, { purpose, kind, provenance, title, ownerId });
}

async function openTask(tx: Tx, tenantId: string, where: { workflowInstanceId: string; stepKey: string }) {
  const [t] = await tx.select().from(tasks).where(and(eq(tasks.tenantId, tenantId), eq(tasks.workflowInstanceId, where.workflowInstanceId), eq(tasks.stepKey, where.stepKey), eq(tasks.isStepTask, true), eq(tasks.status, 'open')));
  if (!t) throw new Error(`seed fornitori: attività del passo ${where.stepKey} assente`);
  return t;
}

/** Restituisce l'elenco di ciò che ha creato; non fa nulla se i dati ci sono già (idempotente). */
export async function seedVendorsDemo(db: Db, storage: EvidenceStorage): Promise<string[]> {
  const log: string[] = [];
  await db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.tenant_id', ${TENANT.alfa}, true)`);
    const [exists] = await tx.select({ id: vendors.id }).from(vendors).where(and(eq(vendors.tenantId, TENANT.alfa), sql`lower(${vendors.name}) = 'altavela ai'`));
    if (exists) {
      log.push('Alfa: fornitori dimostrativi già presenti (nessuna modifica)');
      return;
    }
    const c = (p: Principal): Ctx => ({ db: tx, tenantId: TENANT.alfa, actor: p });

    // ---------------- anagrafica (Chiara, 1 settembre 2025 — prima del censimento dei collegamenti)
    const [altavela0, cirrolux0, hrtech0] = await withFixedClock(at('2026-09-01T09:00:00+02:00'), async () => [
      await createVendor(c(chiara), { name: 'Altavela AI', legalName: 'Altavela AI SAS', country: 'FR', kind: 'model_provider', relationshipOwnerId: USER.chiara }),
      await createVendor(c(chiara), { name: 'Cirrolux Cloud', legalName: 'Cirrolux Europe Ltd', country: 'IE', kind: 'cloud', relationshipOwnerId: USER.chiara }),
      await createVendor(c(chiara), { name: 'HR Tech S.r.l.', legalName: 'HR Tech S.r.l.', country: 'IT', kind: 'saas_vendor', relationshipOwnerId: USER.chiara }),
    ]);
    // l'applicativo «Cirrolux Modelli» dichiara «Cirrolux»: collegamento confermato a mano (§8)
    await withFixedClock(at('2026-09-01T09:10:00+02:00'), async () => {
      await tx.update(applications).set({ vendorId: cirrolux0.id }).where(and(eq(applications.tenantId, TENANT.alfa), eq(applications.id, APPLICATION.cirroluxModelli)));
      await tx.insert(auditEvents).values({ tenantId: TENANT.alfa, actorId: USER.chiara, actorName: 'Chiara Bassi', actorRole: 'procurement', authMethod: 'seed', action: 'application.vendor_linked', entityType: 'application', entityId: APPLICATION.cirroluxModelli, summary: 'Applicativo Cirrolux Modelli (tenant aziendale) collegato al fornitore Cirrolux Cloud: confermato a mano', after: { vendorId: cirrolux0.id }, occurredAt: at('2026-09-01T09:10:00+02:00') });
    });

    // ---------------- collegamenti agli impieghi (1 settembre): ogni nuovo uso chiede una verifica
    await withFixedClock(at('2026-09-01T10:00:00+02:00'), async () => {
      await linkSystem(c(chiara), altavela0, { systemId: SYSTEM.smartHub, role: 'model_provider', solutionName: 'Altavela Grande', solutionVersion: '2.1', rationale: 'SmartHub Assist usa il modello Altavela Grande tramite API.' });
      await linkSystem(c(chiara), cirrolux0, { systemId: SYSTEM.supportoClienti, role: 'solution_provider', solutionName: 'Cirrolux Modelli', solutionVersion: 'Lumen (versione di novembre 2026)', rationale: 'Supporto Clienti usa il servizio Cirrolux Modelli.' });
      await linkSystem(c(chiara), cirrolux0, { systemId: SYSTEM.analisiDocumenti, role: 'solution_provider', solutionName: 'Cirrolux Modelli', solutionVersion: 'Lumen (versione di novembre 2026)', rationale: 'Analisi Documenti usa il servizio Cirrolux Modelli.' });
      await linkSystem(c(chiara), hrtech0, { systemId: SYSTEM.risposteHr, role: 'solution_provider', solutionName: 'HR Tech Suite', solutionVersion: '5.2', rationale: 'Risposte HR è un modulo della HR Tech Suite.' });
      await linkSystem(c(chiara), hrtech0, { systemId: SYSTEM.selezioneCv, role: 'solution_provider', solutionName: 'HR Tech Suite', solutionVersion: '5.2', rationale: 'Selezione CV è un modulo della HR Tech Suite.' });
    });
    // criticità confermate dopo i collegamenti (Altavela medium = proposta; Cirrolux high con motivazione; HR Tech high = proposta)
    const [altavela, cirrolux, hrtech] = await withFixedClock(at('2026-09-01T11:00:00+02:00'), async () => {
      const ld = async (id: string) => (await tx.select().from(vendors).where(and(eq(vendors.tenantId, TENANT.alfa), eq(vendors.id, id))))[0];
      return [
        await patchVendor(c(chiara), await ld(altavela0.id), { criticality: 'medium' }),
        await patchVendor(c(chiara), await ld(cirrolux0.id), { criticality: 'high', criticalityRationale: 'Serve Analisi Documenti, con rischio organizzativo alto e documenti contrattuali riservati: criticità alzata rispetto alla proposta.' }),
        await patchVendor(c(chiara), await ld(hrtech0.id), { criticality: 'high' }),
      ];
    });

    // ---------------- verifica Risposte HR × HR Tech: decisa «adeguata» a settembre (Roberto: HR Tech è ad alta criticità)
    const rh = await withFixedClock(at('2026-09-02T09:00:00+02:00'), () => createAssessment(c(chiara), hrtech, { systemId: SYSTEM.risposteHr, phase: 'initial' }));
    await withFixedClock(at('2026-09-04T10:00:00+02:00'), async () => {
      const d1 = await doc(c(chiara), storage, hrtech, 'Manuale HR Tech Suite 5.2 — limiti del modulo risposte', 'document', 'vendor', 'assessment', rh.assessment.id);
      const d2 = await doc(c(chiara), storage, hrtech, 'Allegato sicurezza HR Tech: notifica incidenti entro 24 ore', 'document', 'vendor', 'assessment', rh.assessment.id);
      const d3 = await doc(c(chiara), storage, hrtech, 'Elenco sub-fornitori e luoghi di trattamento HR Tech', 'document', 'vendor', 'assessment', rh.assessment.id);
      const d4 = await doc(c(chiara), storage, hrtech, 'Impegno scritto a non addestrare modelli sui dati del cliente', 'document', 'vendor', 'assessment', rh.assessment.id);
      const d5 = await doc(c(chiara), storage, hrtech, 'Procedura di rilascio con preavviso e ambiente di prova', 'document', 'vendor', 'assessment', rh.assessment.id);
      const d6 = await doc(c(chiara), storage, hrtech, 'Prova di esportazione dei dati in CSV', 'test_report', 'own', 'assessment', rh.assessment.id);
      await putAnswers(c(chiara), rh.assessment, [
        { questionKey: 'limits', answer: 'yes', evidenceDocumentId: d1.id },
        { questionKey: 'own_test', answer: 'not_applicable', note: 'Risposte informative ai dipendenti: nessuna decisione su persone.' },
        { questionKey: 'incident_notice', answer: 'yes', evidenceDocumentId: d2.id },
        { questionKey: 'locations_subprocessors', answer: 'yes', evidenceDocumentId: d3.id },
        { questionKey: 'no_training', answer: 'yes', evidenceDocumentId: d4.id },
        { questionKey: 'change_notice', answer: 'yes', evidenceDocumentId: d5.id },
        { questionKey: 'export', answer: 'yes', evidenceDocumentId: d6.id },
      ]);
      const [a] = await tx.select().from(vendorAssessments).where(eq(vendorAssessments.id, rh.assessment.id));
      await patchAssessment(c(chiara), a, { verifiabilityLevel: 'questionnaire_and_own_tests' });
      await completeTask(c(chiara), (await openTask(tx, TENANT.alfa, { workflowInstanceId: rh.workflowId, stepKey: 'questionnaire' })).id, 'Risposte raccolte con i documenti del fornitore.');
    });
    await withFixedClock(at('2026-09-08T11:00:00+02:00'), () => registerOpinion(c(paolo), { type: 'vendor_assessment', id: rh.assessment.id, workflowInstanceId: rh.workflowId, servedSystemIds: [SYSTEM.risposteHr] }, { outcome: 'favourable', text: 'Notifica degli incidenti in 24 ore e accessi gestiti con il nostro SSO: adeguato.' }));
    await withFixedClock(at('2026-09-09T11:00:00+02:00'), () => registerOpinion(c(laura), { type: 'vendor_assessment', id: rh.assessment.id, workflowInstanceId: rh.workflowId, servedSystemIds: [SYSTEM.risposteHr] }, { outcome: 'favourable', text: 'Dati dei dipendenti trattati in UE, sub-fornitori noti, impegno a non addestrare: favorevole.' }));
    await withFixedClock(at('2026-09-15T15:00:00+02:00'), async () => {
      const t = await openTask(tx, TENANT.alfa, { workflowInstanceId: rh.workflowId, stepKey: 'decision' });
      await decide(c(roberto), t.id, { action: 'approve', rationale: 'Uso informativo per i dipendenti, prove complete e pareri favorevoli: adeguata per questo impiego.', conditions: [] });
    });

    // ---------------- contratto Altavela «Servizi API 2025–2027», clausole, DPA, livelli
    const contract = await withFixedClock(at('2026-09-10T09:00:00+02:00'), () =>
      createContract(c(chiara), altavela, { title: 'Servizi API 2025–2027', reference: 'MIS-API-2025', startDate: '2025-07-01', endDate: '2027-06-30', noticeDeadline: null, autoRenew: false }),
    );
    await withFixedClock(at('2026-09-10T10:00:00+02:00'), async () => {
      await putClauses(c(chiara), contract, [
        { family: 'change_notice', present: 'yes', numericTerms: { noticeDays: 30 }, articleRef: 'art. 7.2' },
        { family: 'audit_rights', present: 'yes', numericTerms: null, articleRef: 'art. 11', note: 'Solo tramite certificazioni del fornitore' },
        { family: 'security_incident_notice', present: 'yes', numericTerms: { notificationHours: 48 }, articleRef: 'art. 9.4' },
        { family: 'service_levels', present: 'yes', numericTerms: { availability: '99,5%' }, articleRef: 'allegato B' },
        { family: 'exit', present: 'yes', numericTerms: null, articleRef: 'art. 14', note: 'Restituzione dei dati senza formato né tempi' },
        { family: 'documentation_cooperation', present: 'unknown' },
      ]);
      await createSla(c(chiara), contract, altavela, {
        family: 'technical',
        metric: 'Disponibilità mensile dell’API',
        definition: 'Percentuale dei minuti del mese in cui l’API risponde correttamente',
        threshold: { value: 99.5, unit: '%', direction: 'min' },
        method: 'Rendiconto mensile del fornitore e nostra sonda ogni 5 minuti',
        sourceType: 'mixed',
        window: 'month',
        exclusions: [{ label: 'Manutenzione annunciata 72 h prima', maxDurationMinutes: 240, noticeHours: 72 }],
        consequence: 'Credito del 10% del canone mensile',
        contestDeadlineDays: 15,
      });
      await createSla(c(chiara), contract, altavela, {
        family: 'contractual_obligation',
        metric: 'Preavviso delle modifiche al modello',
        definition: 'Giorni tra l’annuncio scritto di una nuova versione del modello e il suo rilascio',
        threshold: { value: 30, unit: 'giorni', direction: 'min' },
        method: 'Confronto tra la data dell’annuncio ricevuto e la data di rilascio osservata',
        sourceType: 'own',
        window: 'event',
        exclusions: [],
        consequence: 'Ripristino della versione precedente e facoltà di recesso senza penali',
        contestDeadlineDays: 15,
      });
    });
    // DPA v1.0: è il documento già presente come prova GDPR-28 di SmartHub (stesso file, stessa impronta)
    await withFixedClock(at('2026-09-10T11:00:00+02:00'), async () => {
      const [ev] = await tx.select().from(evidence).where(and(eq(evidence.tenantId, TENANT.alfa), eq(evidence.systemId, SYSTEM.smartHub), eq(evidence.title, 'DPA Altavela AI v1.0 firmato')));
      const stored = ev ? { storageKey: ev.storageKey, sha256: ev.sha256, sizeBytes: ev.sizeBytes, mimeType: ev.mimeType, filename: ev.originalFilename ?? 'dpa.pdf' } : { ...(await storage.put(TENANT.alfa, TXT('DPA Altavela AI v1.0'))), mimeType: 'text/plain', filename: 'DPA_Altavela_AI_v1.txt' };
      const d = await storeDocument(c(chiara), altavela, stored, { purpose: 'dpa', kind: 'dpa', provenance: 'vendor', title: 'DPA Altavela AI v1.0 firmato' });
      await putDpa(c(chiara), contract, altavela, {
        signedAt: '2026-03-03',
        documentId: d.id,
        art28Items: { a: 'yes', b: 'yes', c: 'yes', d: 'yes', e: 'yes', f: 'yes', g: 'yes', h: 'partial' },
        noTrainingOnOurData: 'yes',
        breachNoticeHours: 48,
        subprocessorNoticeDays: 30,
        objectionRight: true,
        transfers: [],
        subprocessors: [
          { name: 'Hosting (UE)', service: 'Infrastruttura di calcolo', country: 'FR' },
          { name: 'Assistenza tecnica (UE)', service: 'Supporto di secondo livello', country: 'DE' },
        ],
      });
    });
    // piano d'uscita riesaminato il 10 marzo 2026 (portabilità dichiarata 2, forzata a 3: esportazione mai provata)
    await withFixedClock(at('2026-03-10T10:00:00+01:00'), () =>
      putExitPlan(c(chiara), altavela, {
        factors: { exitCost: 2, alternatives: 2, portability: 2, integrationSpecificity: 2 },
        rationales: {
          exitCost: 'Integrazione tramite API standard: costo di migrazione contenuto',
          alternatives: 'Cirrolux Modelli è già in uso; un modello aperto ospitato è praticabile',
          portability: 'Prompt e configurazioni esportabili, ma la prova non è mai stata fatta',
          integrationSpecificity: 'Uso di funzioni comuni a più fornitori',
        },
        lastExportTestAt: null,
        alternativesList: [
          { name: 'Cirrolux Modelli (già in uso)', coverage: 'Completa per SmartHub Assist', cost: 'Simile', transitionTime: '2 mesi' },
          { name: 'Modello aperto ospitato', coverage: 'Parziale: qualità da provare sui nostri casi', cost: 'Più basso a regime', transitionTime: '4 mesi' },
        ],
      }),
    );

    // ---------------- misure della disponibilità: settembre e ottobre riconciliate, novembre sotto soglia per la nostra sonda
    const [avail] = await tx.select().from(vendorSlas).where(and(eq(vendorSlas.contractId, contract.id), eq(vendorSlas.family, 'technical')));
    const ms: [string, number, number, string][] = [
      ['2026-09', 99.7, 99.8, '2026-09-30T17:00:00+02:00'],
      ['2026-10', 99.6, 99.7, '2026-10-31T17:00:00+01:00'],
      // misurata nelle prime ore del 30/11: la bozza di contestazione nasce prima di qualunque invio registrato quel giorno
      ['2026-11', 99.7, 99.1, '2026-11-30T00:30:00+01:00'],
    ];
    let disputeId: string | null = null;
    for (const [period, vendorValue, ownValue, when] of ms) {
      const r = await withFixedClock(at(when), () =>
        recordMeasurement(c(paolo), avail, contract, altavela, { period, vendorValue, ownValue, measuredAt: when, sourceNote: 'Rendiconto mensile del fornitore e nostra sonda ogni 5 minuti' }),
      );
      if (r.disputeDraftId) disputeId = r.disputeDraftId;
    }

    // ---------------- verifica SmartHub Assist × Altavela AI: istruita da Chiara, pareri di Paolo e Laura, decide Roberto
    const sh = await withFixedClock(at('2026-11-10T09:00:00+01:00'), () => createAssessment(c(chiara), altavela, { systemId: SYSTEM.smartHub, phase: 'initial' }));
    await withFixedClock(at('2026-11-17T10:00:00+01:00'), async () => {
      const id = sh.assessment.id;
      const d = async (title: string, kind = 'document', prov = 'vendor') => (await doc(c(chiara), storage, altavela, title, kind, prov, 'assessment', id)).id;
      await putAnswers(c(chiara), sh.assessment, [
        { questionKey: 'limits', answer: 'yes', evidenceDocumentId: await d('Scheda tecnica Altavela Grande 2.1: limiti noti e casi di degrado') },
        { questionKey: 'own_test', answer: 'not_applicable', note: 'Prova propria non richiesta: l’impiego non decide su persone.' },
        { questionKey: 'incident_notice', answer: 'yes', evidenceDocumentId: await d('Certificazione ISO/IEC 27001 di Altavela AI', 'management_system_certification') },
        { questionKey: 'locations_subprocessors', answer: 'yes', evidenceDocumentId: await d('Elenco dei sub-fornitori e dei luoghi di trattamento (allegato al DPA)') },
        { questionKey: 'no_training', answer: 'yes', evidenceDocumentId: await d('Termini API: nessun uso dei dati del cliente per l’addestramento') },
        { questionKey: 'training_provenance', answer: 'partial', evidenceDocumentId: await d('Nota del fornitore sulle fonti dei dati di addestramento') },
        { questionKey: 'change_notice', answer: 'yes', evidenceDocumentId: await d('Politica di rilascio delle versioni con 30 giorni di preavviso') },
        { questionKey: 'export', answer: 'partial', evidenceDocumentId: await d('Documentazione dell’esportazione di prompt e configurazioni') },
        { questionKey: 'gpai_info', answer: 'yes', evidenceDocumentId: await d('Documentazione per chi integra il modello (informazioni a valle)') },
      ]);
      const [a] = await tx.select().from(vendorAssessments).where(eq(vendorAssessments.id, id));
      await patchAssessment(c(chiara), a, { verifiabilityLevel: 'third_party_by_vendor' });
      await completeTask(c(chiara), (await openTask(tx, TENANT.alfa, { workflowInstanceId: sh.workflowId, stepKey: 'questionnaire' })).id, 'Risposte raccolte: una sola prova debole (certificazione).');
    });
    await withFixedClock(at('2026-11-24T11:00:00+01:00'), () => registerOpinion(c(paolo), { type: 'vendor_assessment', id: sh.assessment.id, workflowInstanceId: sh.workflowId, servedSystemIds: [SYSTEM.smartHub] }, { outcome: 'favourable_with_notes', text: 'La certificazione ISO 27001 riguarda il sistema di gestione, non la soluzione: chiedere il rapporto di prova di penetrazione al rinnovo.' }));
    await withFixedClock(at('2026-11-26T11:00:00+01:00'), () => registerOpinion(c(laura), { type: 'vendor_assessment', id: sh.assessment.id, workflowInstanceId: sh.workflowId, servedSystemIds: [SYSTEM.smartHub] }, { outcome: 'favourable', text: 'DPA firmato, trattamento in UE, impegno a non addestrare sui nostri dati: favorevole.' }));

    // ---------------- rinnovo: avviato il 30 settembre (preparazione = riferimento − 9 mesi), fascicolo a Chiara entro il 30/12
    await withFixedClock(at('2026-09-30T08:00:00+02:00'), async () => {
      const [cur] = await tx.select().from(vendorContracts).where(eq(vendorContracts.id, contract.id));
      await maybeStartRenewal({ db: tx, tenantId: TENANT.alfa, actor: null }, cur);
      // sostituisce l'attività dimostrativa di MVP 1 «Avviare la preparazione del rinnovo con Altavela AI»
      const [legacy] = await tx.select().from(tasks).where(and(eq(tasks.tenantId, TENANT.alfa), eq(tasks.id, TASK.altavelaRenewal), eq(tasks.status, 'open')));
      if (legacy) {
        await tx.update(tasks).set({ status: 'cancelled', outcome: 'replaced_by_vendor_renewal', completedAt: at('2026-09-30T08:00:00+02:00') }).where(eq(tasks.id, legacy.id));
        await tx.insert(auditEvents).values({ tenantId: TENANT.alfa, actorName: 'Sistema', action: 'task.cancelled', entityType: 'task', entityId: legacy.id, summary: 'Attività dimostrativa sul rinnovo Altavela AI sostituita dal percorso «Rinnovo del contratto» del presidio Fornitori', before: { status: 'open' }, after: { status: 'cancelled' }, occurredAt: at('2026-09-30T08:00:00+02:00') });
      }
    });

    // ---------------- Cirrolux: modello cambiato senza preavviso su Analisi Documenti (segnalato da Marco il 12/11)
    await withFixedClock(at('2026-11-12T10:30:00+01:00'), () =>
      reportVendorEvent(c(marco), cirrolux, {
        vendorId: cirrolux.id,
        systemId: SYSTEM.analisiDocumenti,
        occurredAt: '2026-11-10T09:00:00+01:00',
        becameAwareAt: '2026-11-12T09:30:00+01:00',
        what: 'Nuova versione del modello Lumenra in uso dal 10 novembre su Analisi Documenti, senza il preavviso di 30 giorni.',
        affected: 'Tutte le analisi di contratti dal 10 novembre',
        personalDataInvolved: 'no',
        changeWithoutNotice: true,
      }),
    );
    log.push(`Alfa: fornitori Altavela AI, Cirrolux Cloud, HR Tech S.r.l.; contestazione in bozza ${disputeId ? 'creata' : 'NON creata'}; rinnovo e verifica SmartHub avviati`);
  });

  // ---------------- Beta: «Altavela AI» con canarino (stesso nome, record separato)
  await db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.tenant_id', ${TENANT.beta}, true)`);
    const [exists] = await tx.select({ id: vendors.id }).from(vendors).where(and(eq(vendors.tenantId, TENANT.beta), sql`lower(${vendors.name}) = 'altavela ai'`));
    if (exists) return;
    const c: Ctx = { db: tx, tenantId: TENANT.beta, actor: irene };
    await withFixedClock(at('2026-10-01T09:00:00+02:00'), async () => {
      const v = await createVendor(c, { name: 'Altavela AI', country: 'FR', kind: 'model_provider', relationshipOwnerId: USER.irene, note: 'CANARY-BETA-91d2' });
      await linkSystem(c, v, { systemId: SYSTEM.betaChatbot, role: 'model_provider', solutionName: 'Altavela Piccolo CANARY-BETA-91d2', solutionVersion: '3', rationale: 'Chatbot Spedizioni usa Altavela Piccolo.' });
      const [v2] = await tx.select().from(vendors).where(eq(vendors.id, v.id));
      const contract = await createContract(c, v2, { title: 'Contratto API CANARY-BETA-91d2', startDate: '2026-01-01', endDate: '2028-12-31', autoRenew: false, noticeDeadline: null });
      const { sla } = await createSla(c, contract, v2, {
        family: 'technical',
        metric: 'Disponibilità CANARY-BETA-91d2',
        definition: 'Minuti disponibili sul totale',
        threshold: { value: 99, unit: '%', direction: 'min' },
        method: 'Sonda interna',
        sourceType: 'own',
        window: 'month',
        exclusions: [],
        consequence: 'Credito del 5%',
        contestDeadlineDays: 10,
      });
      await recordMeasurement(c, sla, contract, v2, { period: '2026-09', vendorValue: 99.9, ownValue: 99.9, measuredAt: '2026-10-01T08:00:00+02:00', sourceNote: 'CANARY-BETA-91d2' });
    });
    log.push('Beta: fornitore «Altavela AI» con canarino CANARY-BETA-91d2');
  });
  return log;
}
