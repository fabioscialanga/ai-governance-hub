/**
 * Dati dimostrativi del presidio «Verifiche indipendenti» (audit-0.2.0, V.11), equivalenti allo scenario del mock del
 * frontend. Costruiti con i SERVIZI veri (verifiche, dichiarazioni, criteri, esiti, rilievi, rapporto, decisione,
 * azione verificata, piano) con l'orologio fissato su ciascun momento della storia. Dati inventati: persone, numeri
 * e documenti sono fittizi.
 *
 * Alfa (presidio attivo):
 * - coinvolgimenti registrati a mano (quelli che il registro non contiene): Laura su Selezione CV (parere sulla
 *   classificazione, 20/11/2026), Elena sul sistema 007 (approvazione della valutazione del rischio, 3/3/2026);
 * - VER-2026-001 su Analisi Documenti: seconda parte, conduce Elena, finestra 7–17 aprile 2026, tre criteri, campione
 *   20 ordinari + 5 limite, rapporto del 24/4 con due rilievi: la non conformità (C-1) decisa da Marco il 5/5, azione
 *   eseguita e verificata efficace da Elena il 30/6; l'osservazione (C-2) ancora da decidere (termine 15/5, scaduto);
 * - VER-2026-002 su Selezione CV: effettività della sorveglianza, dalla verifica anticipata del punto DP-011-01
 *   (serve il seed della Sorveglianza umana), indipendenza dichiarata, al passo «Criteri» (10 criteri, non comunicati);
 * - piano 2027 in bozza generato da Elena l'1/12/2026, proposta da completare entro il 22/12.
 * Beta (presidio spento): piano 2027 con il canarino `CANARY-BETA-91d2`.
 */
import { and, eq } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.js';
import { withTenant } from '../db/client.js';
import type { Principal } from '../auth/types.js';
import { tenantModules } from '../db/schema.js';
import { actions } from '../db/schema-mvp2.js';
import { auditCriteria, auditDocuments, auditEngagements, auditFindings, auditInvolvements, auditPlanItems, auditPlans, type EngagementRow } from '../db/schema-assurance.js';
import type { EvidenceStorage } from '../storage/storage.js';
import { withFixedClock } from '../util/clock.js';
import { addProof, declareDone, verifyAction } from '../actions/service.js';
import {
  closeTask,
  communicateCriteria,
  createEngagement,
  decideFinding,
  declareIndependence,
  defineSample,
  draftFinding,
  engagementEvent,
  generatePlan,
  issueReport,
  openProposeTask,
  planEvent,
  recordOutcome,
  startStep,
  type AuCtx,
} from '../assurance/service.js';
import { OVERSIGHT_IDS } from './oversight.js';
import { SYSTEM, TENANT, USER } from './ids.js';

export const ASSURANCE_IDS = {
  plan2027: 'c1000000-0000-4000-8000-000000000001',
  planBeta: 'c1000000-0000-4000-8000-000000000091',
  engCv: 'c2000000-0000-4000-8000-000000000001',
  engAnalisi: 'c2000000-0000-4000-8000-000000000002',
  findingNc: 'c3000000-0000-4000-8000-000000000001',
  findingObs: 'c3000000-0000-4000-8000-000000000002',
  taskPropose: 'c4000000-0000-4000-8000-000000000001',
  taskCvCriteria: 'c4000000-0000-4000-8000-000000000002',
  taskAnalisiFollowUp: 'c4000000-0000-4000-8000-000000000003',
  docs: ['c5000000-0000-4000-8000-000000000001', 'c5000000-0000-4000-8000-000000000002', 'c5000000-0000-4000-8000-000000000003'],
};

const P = (userId: string, name: string, role: Principal['role'], tenantId = TENANT.alfa): Principal => ({
  userId,
  name,
  role,
  tenantId,
  tenantName: tenantId === TENANT.alfa ? 'Alfa S.p.A.' : 'Beta S.r.l.',
  authMethod: 'demo',
});
const elena = P(USER.elena, 'Elena Marchi', 'auditor');
const marco = P(USER.marco, 'Marco Rinaldi', 'system_owner');
const nicola = P(USER.nicola, 'Nicola Serra', 'auditor', TENANT.beta);
const at = (s: string) => new Date(s);
const ctxOf = (tx: Tx, actor: Principal): AuCtx => ({ db: tx, tenantId: actor.tenantId, actor });

async function setModule(tx: Tx, tenantId: string, active: boolean, log: string[], label: string) {
  const [m] = await tx.select().from(tenantModules).where(and(eq(tenantModules.tenantId, tenantId), eq(tenantModules.module, 'assurance')));
  if (m) {
    log.push(`${label}: presidio «Verifiche indipendenti» già ${m.active ? 'attivo' : 'spento'} (lasciato com’è)`);
    return;
  }
  await tx.insert(tenantModules).values({ tenantId, module: 'assurance', active, changedAt: at('2026-12-01T09:00:00Z') });
  log.push(`${label}: presidio «Verifiche indipendenti» ${active ? 'attivato' : 'registrato come spento'}`);
}

async function reload(tx: Tx, id: string): Promise<EngagementRow> {
  const [e] = await tx.select().from(auditEngagements).where(eq(auditEngagements.id, id));
  return e;
}
/** Chiude il passo corrente e apre il successivo (come il completamento dell'attività, senza passare dalle rotte). */
async function nextStep(ctx: AuCtx, id: string, step: string, o: { id?: string; createdAt?: Date; dueDate?: string } = {}) {
  const e = await reload(ctx.db as Tx, id);
  await closeTask(ctx, e.stepTaskId);
  return startStep(ctx, e, step, o);
}

/** Restituisce l'elenco di ciò che ha creato; non fa nulla se il piano dimostrativo c'è già (idempotente). */
export async function seedAssuranceDemo(db: Db, storage: EvidenceStorage): Promise<string[]> {
  const log: string[] = [];

  await withTenant(db, TENANT.alfa, async (tx) => {
    const [exists] = await tx.select({ id: auditPlans.id }).from(auditPlans).where(eq(auditPlans.tenantId, TENANT.alfa)).limit(1);
    const [eng] = await tx.select({ id: auditEngagements.id }).from(auditEngagements).where(eq(auditEngagements.tenantId, TENANT.alfa)).limit(1);
    if (exists || eng) {
      log.push('Alfa: verifiche o piano già presenti, nessun dato aggiunto');
      return;
    }
    await setModule(tx, TENANT.alfa, true, log, 'Alfa');
    const ctx = ctxOf(tx, elena);

    /* Coinvolgimenti che il registro dimostrativo non contiene */
    await tx.insert(auditInvolvements).values([
      { tenantId: TENANT.alfa, systemId: SYSTEM.selezioneCv, userId: USER.laura, kind: 'classification_proposer_or_assessor', label: 'ha dato il parere sulla classificazione', occurredOn: '2026-11-20', recordedBy: USER.fserra, recordedAt: at('2026-12-01T08:30:00Z') },
      { tenantId: TENANT.alfa, systemId: SYSTEM.sistema007, userId: USER.elena, kind: 'approver', label: 'ha approvato la valutazione del rischio', occurredOn: '2026-03-03', recordedBy: USER.fserra, recordedAt: at('2026-12-01T08:30:00Z') },
    ]);
    log.push('Alfa: due coinvolgimenti registrati a mano (Laura su Selezione CV, Elena sul sistema 007)');

    /* VER-2026-001 · Analisi Documenti */
    const A = ASSURANCE_IDS.engAnalisi;
    await withFixedClock(at('2026-03-30T09:00:00Z'), async () => {
      const e = await createEngagement(ctx, { systemId: SYSTEM.analisiDocumenti, leadAuditorId: USER.elena, verificationType: 'second_party', windowFrom: '2026-04-07', windowTo: '2026-04-17' }, { id: A, code: 'VER-2026-001' });
      // criteri della verifica (al posto di quelli proposti dalla matrice dei controlli), prima della comunicazione
      await tx.delete(auditCriteria).where(and(eq(auditCriteria.tenantId, TENANT.alfa), eq(auditCriteria.engagementId, A)));
      const crit = [
        ['C-1', 'Le prove di accuratezza rappresentano i documenti in uso, anche i più lunghi', 'Report delle prove di accuratezza'],
        ['C-2', 'Il registro delle modifiche è aggiornato a ogni cambio di versione del modello', 'Registro delle modifiche'],
        ['C-3', 'Gli utenti hanno istruzioni d’uso con i limiti del sistema', 'Istruzioni d’uso pubblicate'],
      ];
      for (const [i, [key, description, expectedEvidence]] of crit.entries()) {
        await tx.insert(auditCriteria).values({ tenantId: TENANT.alfa, engagementId: A, key, description, expectedEvidence, position: i + 1 });
      }
      await engagementEvent(ctx, e, 'audit.criteria_declared', 'Criteri dichiarati: 3', { after: { keys: ['C-1', 'C-2', 'C-3'] } });
      await startStep(ctx, e, 'independence');
    });
    await withFixedClock(at('2026-04-01T09:00:00Z'), async () => {
      await declareIndependence(ctx, await reload(tx, A), { otherLinks: 'nessuno', competence: 'adequate', dataAccessTitle: 'internal_designation', dataAccessReference: 'Designazione interna del 1 aprile 2026', dataAccessDatedAt: '2026-04-01' });
      await nextStep(ctx, A, 'criteria');
    });
    await withFixedClock(at('2026-04-03T10:00:00Z'), async () => {
      await communicateCriteria(ctx, await reload(tx, A));
      await defineSample(ctx, await reload(tx, A), {
        strata: [
          { stratum: 'ordinary', size: 20, selectionRule: 'Documenti estratti a caso da marzo 2026' },
          { stratum: 'edge', size: 5, selectionRule: 'Documenti oltre 60 pagine' },
        ],
        techniques: ['document_review', 'real_case_test'],
      });
      await nextStep(ctx, A, 'fieldwork');
    });
    const docs: [string, string, string, string][] = [
      ['Report delle prove di accuratezza (marzo 2026)', 'prove-accuratezza-marzo.txt', USER.marco, '2026-04-08T10:00:00Z'],
      ['Registro delle modifiche del sistema', 'registro-modifiche.txt', USER.marco, '2026-04-09T10:00:00Z'],
      ['Istruzioni d’uso per gli utenti', 'istruzioni-uso.txt', USER.elena, '2026-04-09T11:00:00Z'],
    ];
    for (const [i, [title, filename, by, when]] of docs.entries()) {
      await withFixedClock(at(when), async () => {
        const buf = Buffer.from(`${title}\n(Documento dimostrativo: dati fittizi)\n`, 'utf8');
        const stored = await storage.put(TENANT.alfa, buf);
        const [d] = await tx
          .insert(auditDocuments)
          .values({ id: ASSURANCE_IDS.docs[i], tenantId: TENANT.alfa, engagementId: A, title, filename, ...stored, mimeType: 'text/plain', uploadedBy: by, uploadedAt: at(when) })
          .returning();
        await engagementEvent(ctxOf(tx, by === USER.marco ? marco : elena), await reload(tx, A), 'audit.document_uploaded', `Documento caricato: «${title}»`, { after: { documentId: d.id, sha256: d.sha256, sizeBytes: d.sizeBytes } });
      });
    }
    const [d1, d2, d3] = ASSURANCE_IDS.docs;
    await withFixedClock(at('2026-04-15T10:00:00Z'), async () => recordOutcome(ctx, await reload(tx, A), 'C-1', { outcome: 'not_met', evidenceDocumentIds: [d1], note: 'Nessuna prova su documenti oltre 40 pagine.' }));
    await withFixedClock(at('2026-04-15T11:00:00Z'), async () => recordOutcome(ctx, await reload(tx, A), 'C-2', { outcome: 'not_met', evidenceDocumentIds: [d2], note: 'Ultima riga di gennaio, versione cambiata a marzo.' }));
    await withFixedClock(at('2026-04-16T10:00:00Z'), async () => {
      await recordOutcome(ctx, await reload(tx, A), 'C-3', { outcome: 'met', evidenceDocumentIds: [d3], note: 'Istruzioni presenti con i limiti principali.' });
    });
    await withFixedClock(at('2026-04-20T09:00:00Z'), () => nextStep(ctx, A, 'reporting'));
    await withFixedClock(at('2026-04-22T10:00:00Z'), async () =>
      draftFinding(
        ctx,
        await reload(tx, A),
        {
          criterionKey: 'C-1',
          title: 'Prove di accuratezza solo su documenti brevi',
          fact: 'Le prove di accuratezza di marzo usano solo documenti sotto le 40 pagine, mentre in esercizio un quinto dei documenti è più lungo.',
          evidenceDocumentIds: [d1],
          grade: 'nc',
          proposedClosureCriterion: 'Prove ripetute con almeno il 20% di documenti oltre 40 pagine, con esito registrato',
        },
        { id: ASSURANCE_IDS.findingNc },
      ),
    );
    await withFixedClock(at('2026-04-22T11:00:00Z'), async () =>
      draftFinding(
        ctx,
        await reload(tx, A),
        {
          criterionKey: 'C-2',
          title: 'Registro modifiche non aggiornato dopo il cambio di versione',
          fact: 'Il registro delle modifiche si ferma a gennaio 2026; a marzo il fornitore ha cambiato versione del modello e non ne resta traccia.',
          evidenceDocumentIds: [d2],
          grade: 'observation',
          proposedClosureCriterion: 'Registro aggiornato con il cambio di marzo e una regola scritta per i cambi futuri',
        },
        { id: ASSURANCE_IDS.findingObs },
      ),
    );
    await withFixedClock(at('2026-04-24T15:00:00Z'), async () => {
      await issueReport(
        ctx,
        await reload(tx, A),
        {
          conclusions: 'Il sistema è usato come previsto; le prove di accuratezza non coprono i documenti lunghi e il registro delle modifiche non segue i cambi di versione.',
          limitations: 'Campione limitato a marzo 2026; nessun accesso ai registri del fornitore.',
        },
        async (text) => ({ ...(await storage.put(TENANT.alfa, Buffer.from(text, 'utf8'))), mimeType: 'text/plain', filename: 'rapporto-VER-2026-001.txt' }),
      );
    });
    // il passo «Seguito» aperto dal rapporto prende l'ID fisso del mock
    const afterReport = await reload(tx, A);
    if (afterReport.stepTaskId && afterReport.stepTaskId !== ASSURANCE_IDS.taskAnalisiFollowUp) {
      await withFixedClock(at('2026-04-24T15:00:00Z'), async () => {
        await closeTask(ctx, afterReport.stepTaskId, 'superseded', 'cancelled');
        await startStep(ctx, afterReport, 'follow_up', { id: ASSURANCE_IDS.taskAnalisiFollowUp, createdAt: at('2026-04-24T15:00:00Z'), dueDate: '2026-05-22' });
      });
    }
    // la non conformità: decisione di Marco, azione eseguita, verificata efficace da Elena
    await withFixedClock(at('2026-05-05T09:00:00Z'), async () => {
      const [f] = await tx.select().from(auditFindings).where(eq(auditFindings.id, ASSURANCE_IDS.findingNc));
      await decideFinding(ctxOf(tx, marco), f, { decision: 'action', ownerId: USER.marco, dueDate: '2026-06-20', rationale: 'Ripetiamo le prove con un campione rappresentativo.' });
    });
    await withFixedClock(at('2026-06-18T10:00:00Z'), async () => {
      const stored = await storage.put(TENANT.alfa, Buffer.from('Prove ripetute con 30 documenti oltre 40 pagine: esiti registrati.\n(Documento dimostrativo: dati fittizi)\n', 'utf8'));
      await addProof(ctxOf(tx, marco), ASSURANCE_IDS.findingNc, { ...stored, mimeType: 'text/plain', filename: 'prove-documenti-lunghi.txt' }, null);
      await declareDone(ctxOf(tx, marco), ASSURANCE_IDS.findingNc, { rationale: 'Prove ripetute con 30 documenti lunghi' });
    });
    await withFixedClock(at('2026-06-30T10:00:00Z'), () => verifyAction(ctx, ASSURANCE_IDS.findingNc, { outcome: 'effective', rationale: 'Le nuove prove coprono i documenti lunghi; esiti registrati.' }));
    log.push('Alfa: VER-2026-001 (Analisi Documenti) con rapporto del 24/4/2026: non conformità chiusa e verificata, osservazione da decidere');

    /* VER-2026-002 · Selezione CV, dalla verifica anticipata della Sorveglianza umana */
    const earlyAction = (await tx.select().from(actions).where(and(eq(actions.tenantId, TENANT.alfa), eq(actions.originId, OVERSIGHT_IDS.cv01)))).find((a) => a.dutyKind === 'early_verification' && a.status === 'open');
    let cvEngagement: EngagementRow | null = null;
    if (!earlyAction) {
      log.push('Alfa: nessuna verifica anticipata aperta su DP-011-01 (manca il seed della Sorveglianza umana?): VER-2026-002 non creata');
    } else {
      const C = ASSURANCE_IDS.engCv;
      await withFixedClock(at('2026-12-01T10:00:00Z'), async () => {
        const e = await createEngagement(ctx, { originRef: earlyAction.id, leadAuditorId: USER.elena, verificationType: 'first_party', windowFrom: '2026-12-07', windowTo: '2026-12-18' }, { id: C, code: 'VER-2026-002' });
        await startStep(ctx, e, 'independence');
      });
      await withFixedClock(at('2026-12-01T11:00:00Z'), async () => {
        await declareIndependence(ctx, await reload(tx, C), { otherLinks: 'nessuno', competence: 'adequate', dataAccessTitle: 'internal_designation', dataAccessReference: 'Designazione interna del 1 dicembre 2026', dataAccessDatedAt: '2026-12-01' });
      });
      await withFixedClock(at('2026-12-02T09:00:00Z'), () => nextStep(ctx, C, 'criteria', { id: ASSURANCE_IDS.taskCvCriteria, createdAt: at('2026-12-02T09:00:00Z'), dueDate: '2026-12-16' }));
      cvEngagement = await reload(tx, C);
      log.push(`Alfa: VER-2026-002 (Selezione CV) dalla verifica anticipata ${earlyAction.code}, al passo «Criteri» per Elena`);
    }

    /* Piano 2027 in bozza */
    await withFixedClock(at('2026-12-01T09:00:00Z'), async () => {
      const plan = await generatePlan(ctx, 2027, { id: ASSURANCE_IDS.plan2027, at: at('2026-12-01T09:00:00Z') });
      await openProposeTask(ctx, plan, { id: ASSURANCE_IDS.taskPropose, dueDate: '2026-12-22', createdAt: at('2026-12-01T09:00:00Z') });
    });
    if (cvEngagement) {
      await tx.update(auditPlanItems).set({ engagementId: cvEngagement.id }).where(and(eq(auditPlanItems.tenantId, TENANT.alfa), eq(auditPlanItems.planId, ASSURANCE_IDS.plan2027), eq(auditPlanItems.systemId, SYSTEM.selezioneCv)));
    }
    log.push('Alfa: piano 2027 in bozza, proposta da completare entro il 22/12/2026 (Elena)');
  });

  /* Beta: presidio spento, piano con il canarino */
  await withTenant(db, TENANT.beta, async (tx) => {
    const [exists] = await tx.select({ id: auditPlans.id }).from(auditPlans).where(eq(auditPlans.tenantId, TENANT.beta)).limit(1);
    if (exists) {
      log.push('Beta: piano già presente, nessun dato aggiunto');
      return;
    }
    await setModule(tx, TENANT.beta, false, log, 'Beta');
    await withFixedClock(at('2026-12-01T09:00:00Z'), async () => {
      const ctx = ctxOf(tx, nicola);
      const plan = await generatePlan(ctx, 2027, { id: ASSURANCE_IDS.planBeta, at: at('2026-12-01T09:00:00Z') });
      await planEvent(ctx, plan, 'audit_plan.note', 'Piano di prova CANARY-BETA-91d2');
    });
    log.push('Beta: presidio spento; piano 2027 canarino (CANARY-BETA-91d2)');
  });
  return log;
}
