/**
 * Dati dimostrativi della tappa 1 (`01` §8), costruiti con i SERVIZI veri (stesse regole, stessi eventi) e l'orologio
 * fissato su ciascun momento della storia:
 * - Alfa: politica incidenti v1 approvata (proposta da Laura il 20/11, approvata da Franco il 21/11);
 *   INC-2026-000 · Analisi Documenti, chiuso a settembre con due azioni verificate da Laura (storico per gli indicatori);
 *   INC-2026-001 · Supporto Clienti, S2, contenuto, fermo all'analisi delle cause (manca la seconda metà);
 *   INC-2026-002 · Selezione CV, da classificare (segnalato da Giulia un'ora e venti prima del seed).
 * - Beta: INC-2026-001 «Errore di instradamento CANARY-BETA-91d2», chiuso (canarino per i test di isolamento).
 */
import { and, eq, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.js';
import type { Principal } from '../auth/types.js';
import { tasks } from '../db/schema.js';
import { incidents, tenantPolicies } from '../db/schema-mvp2.js';
import type { EvidenceStorage } from '../storage/storage.js';
import { recordEvent } from '../audit/audit.js';
import { completeTask, decide, presetStepTaskId } from '../workflow/engine.js';
import {
  addContainment,
  confirmContainment,
  liftContainment,
  markContained,
  putRca,
  reportIncident,
  submitRca,
  triageIncident,
} from '../incidents/service.js';
import { addProof, createAction, declareDone, verifyAction } from '../actions/service.js';
import { bumpCounter } from '../domain/counters.js';
import { DEFAULT_INCIDENT_POLICY } from '../incidents/policy.js';
import { MINUTE, now, withFixedClock } from '../util/clock.js';
import { SYSTEM, TASK, TENANT, USER, WORKFLOW } from './ids.js';
import '../incidents/obligation-service.js';
import '../incidents/policy-service.js';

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
const marco = P(USER.marco, 'Marco Rinaldi', 'system_owner');
const giulia = P(USER.giulia, 'Giulia Moretti', 'system_owner');
const paolo = P(USER.paolo, 'Paolo Greco', 'security');
const elena = P(USER.elena, 'Elena Marchi', 'auditor');

/** Istante con il fuso di Roma (settembre: +02:00; novembre: +01:00). */
const at = (s: string) => new Date(s);
const TXT = (s: string) => Buffer.from(s, 'utf8');

async function openTask(tx: Tx, incidentWorkflowId: string, category: string) {
  const [t] = await tx
    .select()
    .from(tasks)
    .where(and(eq(tasks.tenantId, TENANT.alfa), eq(tasks.workflowInstanceId, incidentWorkflowId), eq(tasks.category, category), eq(tasks.status, 'open')));
  if (!t) throw new Error(`seed incidenti: attività ${category} assente`);
  return t;
}

export async function seedIncidentsDemo(db: Db, storage: EvidenceStorage, opts: { fixedIds?: boolean } = {}): Promise<void> {
  const fixedIds = opts.fixedIds ?? true;
  const seedNow = now();
  await db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.tenant_id', ${TENANT.alfa}, true)`);
    const ctx = (p: Principal) => ({ db: tx, tenantId: TENANT.alfa, actor: p });

    // ---------------- politica incidenti v1 di Alfa: proposta da Laura, approvata da Franco (valori predefiniti)
    const [pol] = await withFixedClock(at('2026-11-20T10:00:00+01:00'), async () => {
      const r = await tx
        .insert(tenantPolicies)
        .values({ tenantId: TENANT.alfa, kind: 'incident', version: 1, content: DEFAULT_INCIDENT_POLICY, status: 'pending', rationale: 'Adozione dei valori predefiniti della politica incidenti proposti dal progetto', proposedBy: USER.laura, proposedAt: now() })
        .returning();
      await recordEvent(tx, laura, TENANT.alfa, { action: 'policy.proposed', entityType: 'tenant_policy', entityId: r[0].id, summary: 'Proposta la politica incidenti versione 1', rationale: r[0].rationale, after: { version: 1 } });
      return r;
    });
    await withFixedClock(at('2026-11-21T11:00:00+01:00'), async () => {
      await tx.update(tenantPolicies).set({ status: 'active', approvedBy: USER.fserra, approvedAt: now(), approvalRationale: 'Valori coerenti con la procedura incidenti interna', effectiveFrom: now() }).where(eq(tenantPolicies.id, pol.id));
      await recordEvent(tx, fserra, TENANT.alfa, { action: 'policy.approved', entityType: 'tenant_policy', entityId: pol.id, summary: 'Politica incidenti versione 1 approvata: vale per i nuovi incidenti', rationale: 'Valori coerenti con la procedura incidenti interna', after: { version: 1, status: 'active' } });
    });

    // ---------------- INC-2026-000 · Analisi Documenti (chiuso a settembre, storico per gli indicatori)
    const inc0 = await withFixedClock(at('2026-09-03T10:00:00+02:00'), () =>
      reportIncident(
        ctx(marco),
        {
          systemId: SYSTEM.analisiDocumenti,
          title: 'Risposte troncate su documenti oltre 80 pagine',
          whatHappened: 'Sui contratti più lunghi di 80 pagine l’estrazione delle clausole si interrompe a metà documento e le clausole finali non compaiono nel riepilogo.',
          detectedAt: '2026-09-03T09:00:00+02:00',
          firstEffectAt: '2026-09-02T15:00:00+02:00',
          firstEffectEstimated: true,
          detectedBy: 'user_report',
          urgencyHint: 'no',
        },
        { code: 'INC-2026-000' },
      ),
    );
    const i0 = inc0.incident.id;
    const w0 = inc0.workflowId;
    await withFixedClock(at('2026-09-03T11:00:00+02:00'), () =>
      triageIncident(ctx(paolo), i0, {
        family: 'degradation',
        harmLevel: 2,
        extent: 2,
        reversibility: 1,
        seriousIncidentCandidate: 'no',
        personalDataBreach: 'no',
        incidentManagerId: USER.paolo,
        rationale: 'Riepiloghi incompleti su pochi contratti lunghi, nessun dato esposto: le clausole si recuperano rileggendo il documento.',
      }),
    );
    const c0 = await withFixedClock(at('2026-09-04T09:00:00+02:00'), () =>
      addContainment(ctx(paolo), i0, {
        level: 'c0',
        description: 'Controllo a campione dei riepiloghi dei documenti oltre 60 pagine prima dell’invio agli uffici.',
        proportionalityRationale: 'Il problema riguarda solo i documenti lunghi e si vede rileggendo il riepilogo.',
        appliedAt: '2026-09-04T09:00:00+02:00',
      }),
    );
    await withFixedClock(at('2026-09-04T10:00:00+02:00'), () => markContained(ctx(paolo), i0, { containedAt: '2026-09-04T09:00:00+02:00', rationale: 'Il controllo a campione intercetta i riepiloghi incompleti.' }));
    await withFixedClock(at('2026-09-04T11:00:00+02:00'), async () => completeTask(ctx(laura), (await openTask(tx, w0, 'incident_obligations')).id, 'Nessuna comunicazione dovuta: niente dati esposti, sistema non ad alto rischio.'));
    await withFixedClock(at('2026-09-08T10:00:00+02:00'), async () => {
      await putRca(ctx(paolo), i0, {
        causeText: 'Il servizio di estrazione tronca l’input oltre il limite di contesto del modello senza segnalarlo: i documenti oltre 80 pagine vengono elaborati solo in parte.',
        rootCauses: [{ text: 'Nessuna suddivisione dei documenti lunghi prima dell’invio al modello', canAct: true }],
        detectionText: 'Nessun controllo confrontava la lunghezza del documento con la parte effettivamente elaborata, e il riepilogo non indicava di essere parziale.',
        detectionGaps: [{ text: 'Manca un controllo automatico di completezza del riepilogo' }],
      });
      await submitRca(ctx(paolo), i0);
    });
    await withFixedClock(at('2026-09-09T10:00:00+02:00'), async () =>
      decide(ctx(laura), (await openTask(tx, w0, 'rca')).id, { action: 'approve', rationale: 'Causa concreta e lacuna di controllo chiara: si può agire su entrambe.', conditions: [] }),
    );
    const [rca0] = await tx.execute(sql`select root_causes, detection_gaps from incident_rcas where incident_id = ${i0}`).then((r) => r.rows as { root_causes: { id: string }[]; detection_gaps: { id: string }[] }[]);
    const a01 = await withFixedClock(at('2026-09-09T11:00:00+02:00'), () =>
      createAction(ctx(paolo), {
        originType: 'incident',
        originId: i0,
        kind: 'corrective',
        addresses: 'cause',
        addressesRef: rca0.root_causes[0].id,
        title: 'Suddividere i documenti lunghi in parti prima dell’estrazione',
        ownerId: USER.marco,
        dueDate: '2026-09-20',
        closureCriterion: 'Per due settimane nessun riepilogo incompleto sui documenti oltre 80 pagine nel campione di controllo.',
        expectedEvidence: 'Nota di rilascio e campione di 20 riepiloghi',
        verifierId: USER.laura,
      }),
    );
    const a02 = await withFixedClock(at('2026-09-09T11:10:00+02:00'), () =>
      createAction(ctx(paolo), {
        originType: 'incident',
        originId: i0,
        kind: 'detective',
        addresses: 'detection_gap',
        addressesRef: rca0.detection_gaps[0].id,
        title: 'Segnalare nel riepilogo quando una parte del documento non è stata elaborata',
        ownerId: USER.marco,
        dueDate: '2026-09-20',
        closureCriterion: 'Ogni riepilogo parziale riporta l’avviso, verificato su 10 documenti di prova.',
        expectedEvidence: 'Esito della prova sui 10 documenti',
        verifierId: USER.laura,
      }),
    );
    await withFixedClock(at('2026-09-14T10:00:00+02:00'), async () => {
      for (const [a, name] of [[a01, 'nota-di-rilascio.txt'], [a02, 'esito-prova.txt']] as const) {
        const st = await storage.put(TENANT.alfa, TXT(`Prova dimostrativa per ${a.code}: ${a.title}.\n`));
        await addProof(ctx(marco), a.id, { storageKey: st.storageKey, sha256: st.sha256, mimeType: 'text/plain', sizeBytes: st.sizeBytes, filename: name }, null);
        await declareDone(ctx(marco), a.id, { rationale: 'Modifica rilasciata in produzione e controllata sul campione.' });
      }
    });
    await withFixedClock(at('2026-09-14T11:00:00+02:00'), () => liftContainment(ctx(paolo), i0, c0.containment.id, { mode: 'lifted', rationale: 'Analisi validata e correzione rilasciata: il controllo a campione non serve più.' }));
    await withFixedClock(at('2026-09-14T12:00:00+02:00'), async () => completeTask(ctx(paolo), (await openTask(tx, w0, 'incident_actions')).id, 'Azioni eseguite con le prove allegate.'));
    await withFixedClock(at('2026-09-28T12:00:00+02:00'), async () => {
      await verifyAction(ctx(laura), a01.id, { outcome: 'effective', rationale: 'Nel campione di due settimane nessun riepilogo incompleto.' });
      await verifyAction(ctx(laura), a02.id, { outcome: 'effective', rationale: 'I 10 documenti di prova riportano l’avviso quando serve.' });
    });
    await withFixedClock(at('2026-09-28T15:00:00+02:00'), async () =>
      decide(ctx(elena), (await openTask(tx, w0, 'incident_closure')).id, { action: 'approve', rationale: 'Azioni verificate efficaci da Compliance, misura revocata, nessuna comunicazione dovuta.', conditions: [] }),
    );

    // ---------------- INC-2026-001 · Supporto Clienti (S2, fermo all'analisi delle cause)
    if (fixedIds) presetStepTaskId(WORKFLOW.supportoIncident, 'rca', TASK.incidentRca);
    const inc1 = await withFixedClock(at('2026-11-24T09:20:00+01:00'), () =>
      reportIncident(
        ctx(laura),
        {
          systemId: SYSTEM.supportoClienti,
          title: 'Date di consegna sbagliate nelle risposte del chatbot',
          whatHappened: 'Dal mattino del 24 novembre il chatbot indica ai clienti date di consegna non aggiornate per le spedizioni con il nuovo corriere. Il customer care se ne è accorto al terzo reclamo.',
          detectedAt: '2026-11-24T09:00:00+01:00',
          firstEffectAt: '2026-11-24T07:00:00+01:00',
          firstEffectEstimated: true,
          becameAwareAt: '2026-11-24T09:00:00+01:00',
          detectedBy: 'complaint',
          urgencyHint: 'unknown',
        },
        { code: 'INC-2026-001', workflowId: fixedIds ? WORKFLOW.supportoIncident : undefined },
      ),
    );
    const i1 = inc1.incident.id;
    const w1 = inc1.workflowId;
    await withFixedClock(at('2026-11-24T10:10:00+01:00'), () =>
      triageIncident(ctx(paolo), i1, {
        family: 'degradation',
        harmLevel: 2,
        extent: 3,
        reversibility: 2,
        seriousIncidentCandidate: 'no',
        personalDataBreach: 'no',
        incidentManagerId: USER.paolo,
        rationale: 'Circa 340 clienti hanno ricevuto date di consegna sbagliate: disagio, nessun dato personale esposto, si rimedia ricontattandoli.',
      }),
    );
    const c1 = await withFixedClock(at('2026-11-24T14:00:00+01:00'), () =>
      addContainment(ctx(paolo), i1, {
        level: 'c2',
        description: 'Le domande su consegne e spedizioni passano a un operatore.',
        proportionalityRationale: 'Il resto delle risposte non usa i dati di consegna.',
        appliedAt: '2026-11-24T14:00:00+01:00',
      }),
    );
    await withFixedClock(at('2026-11-24T14:05:00+01:00'), () => markContained(ctx(paolo), i1, { containedAt: '2026-11-24T14:00:00+01:00', rationale: 'Da quando le domande sulle consegne vanno all’operatore non arrivano nuovi reclami.' }));
    await withFixedClock(at('2026-11-24T14:30:00+01:00'), () => confirmContainment(ctx(fserra), i1, c1.containment.id, 'Verificato con il customer care: nessuna nuova risposta sbagliata dalle 14.'));
    await withFixedClock(at('2026-11-25T09:00:00+01:00'), async () =>
      completeTask(ctx(fserra), (await openTask(tx, w1, 'incident_obligations')).id, 'Nessuna comunicazione obbligatoria: il CAIO è stato informato, nessuna violazione di dati, sistema non ad alto rischio.'),
    );
    await withFixedClock(at('2026-11-26T09:00:00+01:00'), () =>
      putRca(ctx(paolo), i1, {
        causeText:
          'L’archivio da cui il chatbot prende le informazioni sulle consegne non è stato aggiornato dopo il cambio di corriere del 15 novembre: il nuovo listino dei tempi di consegna era stato pubblicato solo sul portale clienti.',
        rootCauses: [{ text: 'Nessuna procedura collega le modifiche dei listini all’aggiornamento dell’archivio del chatbot', canAct: true }],
        detectionText: '',
        detectionGaps: [],
      }),
    );
    // scadenze del copione della demo (01 §8): scrivere entro il 10/12, validare entro il 12/12
    await tx
      .update(tasks)
      .set({ dueDate: '2026-12-10', dueAt: at('2026-12-10T18:00:00+01:00') })
      .where(and(eq(tasks.tenantId, TENANT.alfa), eq(tasks.workflowInstanceId, w1), eq(tasks.category, 'rca_write'), eq(tasks.status, 'open')));
    await tx
      .update(tasks)
      .set({ dueDate: '2026-12-12', dueAt: at('2026-12-12T18:00:00+01:00') })
      .where(and(eq(tasks.tenantId, TENANT.alfa), eq(tasks.workflowInstanceId, w1), eq(tasks.category, 'rca'), eq(tasks.status, 'open')));

    // ---------------- INC-2026-002 · Selezione CV (da classificare, segnalato un'ora e venti fa)
    const reportedAt = new Date(seedNow.getTime() - 80 * MINUTE);
    await withFixedClock(reportedAt, () =>
      reportIncident(
        ctx(giulia),
        {
          systemId: SYSTEM.selezioneCv,
          title: 'Punteggi più bassi per le candidature con titoli di studio esteri',
          whatHappened: 'Nell’ultima settimana 38 candidature su 41 con titolo estero sono finite sotto la soglia di colloquio.',
          detectedAt: new Date(reportedAt.getTime() - 30 * MINUTE).toISOString(),
          detectedBy: 'control',
          urgencyHint: 'unknown',
        },
        { code: 'INC-2026-002' },
      ),
    );
    await bumpCounter(tx, TENANT.alfa, 'incident', 2026, 2);
  });

  // ---------------- Beta: incidente chiuso con il canarino (isolamento)
  await db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.tenant_id', ${TENANT.beta}, true)`);
    const luca = P(USER.luca, 'Luca Bianchi', 'system_owner', TENANT.beta);
    const [b] = await tx
      .insert(incidents)
      .values({
        tenantId: TENANT.beta,
        code: 'INC-2026-001',
        systemId: SYSTEM.betaChatbot,
        title: 'Errore di instradamento CANARY-BETA-91d2',
        whatHappened: 'Le richieste sullo stato delle spedizioni verso l’estero venivano instradate al servizio sbagliato (CANARY-BETA-91d2).',
        family: 'degradation',
        detectedBy: 'monitoring',
        reporterId: USER.luca,
        firstEffectAt: at('2026-10-10T08:00:00+02:00'),
        detectedAt: at('2026-10-10T09:00:00+02:00'),
        becameAwareAt: at('2026-10-10T09:00:00+02:00'),
        reportedAt: at('2026-10-10T09:15:00+02:00'),
        urgencyHint: 'no',
        classifierId: USER.stefano,
        incidentManagerId: USER.stefano,
        harmLevel: 2,
        extent: 2,
        reversibility: 1,
        severity: 's3',
        severityAtTriage: 's3',
        seriousIncidentCandidate: 'no',
        personalDataBreach: 'no',
        triagedAt: at('2026-10-10T10:00:00+02:00'),
        containedAt: at('2026-10-10T12:00:00+02:00'),
        closedAt: at('2026-11-02T12:00:00+01:00'),
        containmentDueAt: at('2026-10-17T09:00:00+02:00'),
        closureDueAt: at('2026-12-09T09:00:00+01:00'),
        causeKnown: true,
        status: 'closed',
        createdAt: at('2026-10-10T09:15:00+02:00'),
        updatedAt: at('2026-11-02T12:00:00+01:00'),
      })
      .returning();
    await recordEvent(tx, luca, TENANT.beta, { action: 'incident.reported', entityType: 'incident', entityId: b.id, systemId: SYSTEM.betaChatbot, summary: `Segnalato ${b.code} (CANARY-BETA-91d2)`, occurredAt: b.reportedAt });
    await bumpCounter(tx, TENANT.beta, 'incident', 2026, 1);
  });
}
