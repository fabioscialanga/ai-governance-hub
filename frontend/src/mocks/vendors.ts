/**
 * Dati simulati del presidio «Fornitori» (contratto 0.9.0, sezione AF) con lo scenario dimostrativo di AF.12:
 * Altavela AI (rinnovo da preparare entro il 30/12/2026, disponibilità di novembre 99,1% nostra contro 99,7% del
 * fornitore, contestazione CONT-2026-001 da inviare entro il 15/12/2026, verifica SmartHub Assist da decidere da
 * Roberto), Cirrolux Cloud (modello cambiato senza preavviso il 10/11), HR Tech S.r.l. (adeguata per
 * Risposte HR, da verificare per Selezione CV). Beta: «Altavela AI» con nota CANARY-BETA-91d2, presidio spento.
 * Regole riprodotte: visibilità per ruolo (AF.1), 409 MODULE_INACTIVE, corpi stretti, segregazione sulla decisione
 * della verifica, porta dell'invio (cinque elementi, prova propria), misure con violazione → bozza di contestazione.
 * Semplificazioni dichiarate: le azioni del piano di rientro restano nella contestazione (non nel registro unico);
 * l'esito della contestazione e il rinnovo dopo i pareri si chiudono con le decisioni generiche.
 */
import { http, HttpResponse } from 'msw';
import { activeModules, db, shortOfName, newId, onReset, SYS, U, userById, USERS, type MockTask } from './data';
import { requestUser } from './auth';
import { withPresentation } from './presentation';
import { createIncidentFromVendor } from './incidents';
import { mt, mtc, mtp } from './i18n';
import { locale } from '../i18n';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any;
type User = NonNullable<ReturnType<typeof userById>>;

const API = '*/api/v1';
const ALFA = '10000000-0000-4000-8000-000000000001';
const BETA = '10000000-0000-4000-8000-000000000002';

export const VEN = {
  altavela: 'a1000000-0000-4000-8000-000000000001',
  cirrolux: 'a1000000-0000-4000-8000-000000000002',
  hrtech: 'a1000000-0000-4000-8000-000000000003',
  beta: 'a1000000-0000-4000-8000-000000000091',
};
export const CON = { altavela: 'a2000000-0000-4000-8000-000000000001' };
export const SLA_ID = { availability: 'a3000000-0000-4000-8000-000000000001', changeNotice: 'a3000000-0000-4000-8000-000000000002' };
export const ASM = { smarthub: 'a4000000-0000-4000-8000-000000000001', risposteHr: 'a4000000-0000-4000-8000-000000000002' };
export const DSP = { november: 'a5000000-0000-4000-8000-000000000001' };
export const VTASK = {
  dispute: '40000000-0000-4000-8000-0000000000a1',
  dossier: '40000000-0000-4000-8000-0000000000a2',
  assessDecision: '40000000-0000-4000-8000-0000000000a3',
  newUse: '40000000-0000-4000-8000-0000000000a4',
};
const RISPOSTE_HR = '30000000-0000-4000-8000-000000000009';

/* ---------- Utilità ---------- */

const nowIso = () => new Date().toISOString();
const today = () => nowIso().slice(0, 10);
function fail(status: number, code: string, message: string, details: Record<string, unknown> = {}) {
  return HttpResponse.json({ error: { code, message, details } }, { status });
}
const auth = (r: Request) => requestUser(r);
const unauthorized = () => fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta'));
const notFound = () => fail(404, 'NOT_FOUND', mt('Risorsa non trovata'));
const forbidden = (m = mt('Operazione non consentita per il tuo ruolo')) => fail(403, 'FORBIDDEN', m);
const badField = (field: string, message: string, extra: Record<string, unknown> = {}) => fail(400, 'VALIDATION_ERROR', message, { field, ...extra });
const validRationale = (r: unknown) => typeof r === 'string' && r.trim().length >= 10 && r.trim().length <= 5000;
const isOn = (tid: string) => activeModules(tid).includes('vendors');
const name = (id: string | null | undefined) => (id ? userById(id)?.name ?? null : null);
const sysName = (id: string | null | undefined) => (id ? db.systems.get(id)?.listItem.name ?? null : null);
const sysOwner = (id: string) => db.systems.get(id)?.listItem.ownerId ?? null;
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
const fmtDay = (d: string | null | undefined) => (d ? new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${d.slice(0, 10)}T12:00:00Z`)) : '');
const fmtFull = (d: string | null | undefined) => (d ? new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${d.slice(0, 10)}T12:00:00Z`)) : '');
const monthName = (period: string) => new Intl.DateTimeFormat(locale(), { month: 'long', timeZone: 'UTC' }).format(new Date(`${period}-15T12:00:00Z`));
const addDays = (d: string, n: number) => new Date(Date.parse(`${d.slice(0, 10)}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to.slice(0, 10)}T12:00:00Z`) - Date.parse(`${from.slice(0, 10)}T12:00:00Z`)) / 86_400_000);
const pct = (n: number) => `${new Intl.NumberFormat(locale(), { maximumFractionDigits: 3 }).format(n)}%`;
async function body(request: Request): Promise<Json> {
  try {
    return await request.json();
  } catch {
    return null;
  }
}
function extra(b: Record<string, unknown>, allowed: string[]) {
  const x = Object.keys(b).filter((k) => !allowed.includes(k));
  return x.length ? badField(x[0], mt('Campo non previsto: {field}', { field: x[0] })) : null;
}

const KIND_LABEL: Record<string, string> = { model_provider: mt('Fornitore del modello'), saas_vendor: mt('Fornitore SaaS'), integrator: mt('Integratore'), cloud: mt('Cloud'), other: mt('Altro') };
const ROLE_LABEL: Record<string, string> = { solution_provider: mt('Soluzione'), model_provider: mt('Modello'), hosting: mt('Ospitalità (hosting)'), integrator: mt('Integrazione') };
const OUTCOME_LABEL: Record<string, string> = { fit: mt('Adeguata'), fit_with_conditions: mt('Adeguata con condizioni'), fit_for_limited_uses: mt('Adeguata solo per alcuni usi'), not_fit: mt('Non adeguata') };
const FAMILY_LABEL: Record<string, string> = { technical: mt('Tecnici'), outcome_quality: mt('Qualità delle risposte'), contractual_obligation: mt('Adempimenti') };
const CLAUSE_LABEL: Record<string, [string, string]> = {
  change_notice: [mt('Preavviso delle modifiche e facoltà di prova'), mt('giorni di preavviso')],
  audit_rights: [mt('Diritto di verifica'), mt('modalità e frequenza')],
  security_incident_notice: [mt('Sicurezza e notifica degli incidenti'), mt('ore di notifica')],
  service_levels: [mt('Livelli di servizio ed escalation'), mt('almeno un livello allegato al contratto')],
  exit: [mt('Uscita e restituzione dei dati'), mt('formato e tempi di restituzione')],
  documentation_cooperation: [mt('Documentazione dovuta e collaborazione'), mt('elenco dei documenti')],
};
const NON_WAIVABLE: [string, string][] = [
  ['outcome_quality_level', mt('Un livello sulla qualità degli esiti')],
  ['change_notice', mt('Il preavviso delle modifiche con facoltà di prova')],
  ['verifiability', mt('La verificabilità nella forma praticabile')],
  ['incident_notice_hours', mt('La notifica degli incidenti con termini in ore')],
  ['exit_data_return', mt('L’uscita con restituzione dei dati utilizzabile')],
];
const REQUESTS = ['restore', 'remediation_plan', 'penalty', 'cause_report', 'written_reply'];
const QUESTIONS: Record<string, { text: string; dimension: string; dimensionLabel: string; legallyDue?: boolean; note?: string }> = {
  limits: { text: mt('Il fornitore ha descritto per iscritto i limiti della soluzione e quando peggiora?'), dimension: 'technical', dimensionLabel: mt('Tecnica') },
  uncertainty: { text: mt('La soluzione indica quanto è sicura di ciascun risultato?'), dimension: 'technical', dimensionLabel: mt('Tecnica') },
  own_test: { text: mt('L’abbiamo provata su nostri casi reali, con criteri decisi prima?'), dimension: 'technical', dimensionLabel: mt('Tecnica') },
  incident_notice: { text: mt('Il fornitore ci avvisa degli incidenti di sicurezza entro un numero di ore stabilito?'), dimension: 'security', dimensionLabel: mt('Sicurezza') },
  locations_subprocessors: { text: mt('Sappiamo dove vengono trattati i dati e da quali sub-fornitori?'), dimension: 'subprocessors_transfers', dimensionLabel: mt('Sub-fornitori e trasferimenti') },
  no_training: { text: mt('Il fornitore si impegna a non usare i nostri dati per addestrare o migliorare modelli?'), dimension: 'data_use', dimensionLabel: mt('Uso dei dati') },
  training_provenance: { text: mt('Il fornitore ha documentato da dove vengono i dati di addestramento e a che titolo?'), dimension: 'data_provenance', dimensionLabel: mt('Provenienza dei dati') },
  change_notice: { text: mt('Il fornitore ci avvisa prima di cambiare il modello e ci lascia provare?'), dimension: 'change_and_exit', dimensionLabel: mt('Modifiche e uscita') },
  export: { text: mt('Possiamo esportare i nostri dati e configurazioni in un formato riusabile?'), dimension: 'change_and_exit', dimensionLabel: mt('Modifiche e uscita') },
  gpai_info: { text: mt('Per un modello per finalità generali di terzi, abbiamo le informazioni che il fornitore deve dare a chi lo integra?'), dimension: 'legal_documents', dimensionLabel: mt('Documenti'), note: mt('Da verificare con un legale: non è un obbligo nel catalogo.') },
};

/* ---------- Archivio ---------- */

interface Store {
  vendors: Map<string, Json>;
  contracts: Map<string, Json>;
  slas: Map<string, Json>;
  measurements: Json[];
  assessments: Map<string, Json>;
  disputes: Map<string, Json>;
  documents: Map<string, Json>;
  events: Json[];
  history: Json[];
  seqDispute: number;
  seqHistory: number;
}
export const venDb: Store = { vendors: new Map(), contracts: new Map(), slas: new Map(), measurements: [], assessments: new Map(), disputes: new Map(), documents: new Map(), events: [], history: [], seqDispute: 0, seqHistory: 0 };

function doc(vendorId: string, title: string, kind: string, provenance: string, uploadedBy: string, purpose = 'other', ownerId: string | null = null, uploadedAt = '2026-11-30T18:00:00.000Z') {
  const id = newId();
  venDb.documents.set(id, { id, vendorId, title, kind, provenance, purpose, ownerId, uploadedBy, uploadedAt, filename: `${title.slice(0, 40)}.pdf`, sha256: 'ab'.repeat(32) });
  return id;
}
/** Come GET /vendors/:id/documents (0.9.2). */
const docView = (d: Json) => ({ id: d.id, title: d.title, kind: d.kind, provenance: d.provenance, purpose: d.purpose ?? null, ownerId: d.ownerId ?? null, filename: d.filename ?? null, uploadedByName: name(d.uploadedBy), uploadedAt: d.uploadedAt ?? null });

/** Chi usa l'accordo sui dati come prova (POST /contracts/:id/dpa/use-as-evidence). */
const canUseDpa = (u: User) => ['caio', 'procurement', 'compliance'].includes(u.role);

/**
 * 0.9.3 (T-159): il responsabile di un impiego vede i documenti di verifiche e segnalazioni solo dei suoi impieghi, o
 * caricati da lui; lo stesso vale per il download per id (404, non più il file).
 */
function canSeeDoc(u: User, d: Json): boolean {
  if (u.role !== 'system_owner' || d.uploadedBy === u.id) return true;
  if (d.purpose !== 'assessment' && d.purpose !== 'event') return true;
  const sys = d.purpose === 'assessment' ? venDb.assessments.get(d.ownerId)?.systemId : venDb.events.find((e: Json) => e.id === d.ownerId)?.systemId;
  return !!sys && sysOwner(sys) === u.id;
}

/** Storia del fornitore (GET /vendors/:id/history): un fatto per scrittura, in ordine di registrazione. */
/**
 * 0.9.4: `recordedAt` è l'istante di registrazione. Per i fatti nuovi coincide con l'adesso; nella storia di partenza
 * vale `occurredAt` (registrazione non nota, come le righe di prima della migrazione) salvo dove è indicato.
 */
function hist(vendorId: string, actor: User | null, action: string, summary: string, rationale: string | null = null, occurredAt = nowIso(), recordedAt = occurredAt) {
  venDb.seqHistory += 1;
  venDb.history.push({ id: newId(), seq: venDb.seqHistory, vendorId, occurredAt, recordedAt, actorName: actor?.name ?? null, actorRole: actor?.role ?? null, action, summary, technicalSummary: null, codes: [], rationale });
}

interface TaskOpts { id?: string; kind?: string; category: string; title: string; summaryTitle?: string; assigneeId: string | null; dueDate?: string | null; vendorId: string; systemId?: string | null; vendorAssessmentId?: string | null; vendorDisputeId?: string | null; contractId?: string | null; allowedActions?: string[]; actionLabels?: Json; conditions?: Json[]; facts?: Json[]; consequenceIfIgnored?: string | null; note?: string | null; waitingFor?: string[]; assessedBy?: string | null; tenantId?: string }

/** Fornitore di ogni attività del presidio (0.9.2: `vendorId` valorizzato su tutte le attività del presidio). */
const taskVendor = new Map<string, string>();
function makeTask(o: TaskOpts): string {
  const id = o.id ?? newId();
  taskVendor.set(id, o.vendorId);
  const v = venDb.vendors.get(o.vendorId);
  const sid = o.systemId ?? null;
  db.tasks.set(id, {
    tenantId: o.tenantId ?? v?.tenantId ?? ALFA,
    waitingFor: new Set(o.waitingFor ?? []),
    doneFor: new Set(),
    assessedBy: o.assessedBy ?? null,
    detail: {
      id, kind: o.kind ?? 'action', category: o.category, module: 'vendors', title: o.title, summaryTitle: o.summaryTitle ?? null,
      context: mt('Fornitore · {name}{system}', { name: v?.name ?? '', system: sid ? ` · ${sysName(sid)}` : '' }), note: o.note ?? null, dueDate: o.dueDate ?? null, dueAt: null,
      status: 'open', outcome: null, systemId: sid, systemName: sysName(sid), systemShortName: shortOfName(sysName(sid)), workflowId: null, workflowType: null, currentStep: null, totalSteps: null,
      stepLabel: null, unmetConditions: 0, assigneeId: o.assigneeId, assigneeName: name(o.assigneeId), requestedByName: null, createdAt: nowIso(), completedAt: null,
      consequenceIfIgnored: o.consequenceIfIgnored ?? null, facts: o.facts ?? [], evidenceId: null, controlId: null, workflow: null,
      conditions: o.conditions ?? [], allowedActions: o.allowedActions ?? [], actionLabels: o.actionLabels ?? null,
      vendorId: o.vendorId, vendorAssessmentId: o.vendorAssessmentId ?? null, vendorDisputeId: o.vendorDisputeId ?? null, contractId: o.contractId ?? null,
      incidentId: null, actionId: null,
    },
  });
  return id;
}
function closeTask(id: string | null | undefined, outcome = 'completed') {
  const t = id ? db.tasks.get(id) : undefined;
  if (!t || t.detail.status !== 'open') return;
  t.detail.status = 'done';
  t.detail.outcome = outcome;
  t.detail.completedAt = nowIso();
  if (t.detail.assigneeId) t.doneFor.add(t.detail.assigneeId);
}
const openVendorTasks = (vendorId: string) =>
  [...db.tasks.values()].filter((t) => t.detail.module === 'vendors' && taskVendor.get(t.detail.id) === vendorId && t.detail.status === 'open').sort((a, b) => String(a.detail.dueDate ?? '9999').localeCompare(String(b.detail.dueDate ?? '9999')));
const cond = (key: string, label: string, satisfied: boolean, detail: string | null = null, waivable = false) => ({ key, label, satisfied, waivable, detail, evidenceId: null });

function seed() {
  for (const k of Object.keys(venDb) as (keyof Store)[]) {
    const x = venDb[k] as Json;
    if (x instanceof Map) x.clear();
    else if (Array.isArray(x)) x.length = 0;
  }
  venDb.seqDispute = 1;
  venDb.seqHistory = 0;

  /* Fornitori */
  venDb.vendors.set(VEN.altavela, {
    id: VEN.altavela, tenantId: ALFA, name: 'Altavela AI', legalName: 'Altavela AI SAS', vatCode: null, country: 'FR', kind: 'model_provider', status: 'active',
    criticality: 'medium', criticalityRationale: null, relationshipOwnerId: U.chiara, note: null,
    links: [{ linkId: newId(), systemId: SYS.smarthub, role: 'model_provider', solutionName: 'Altavela Grande', solutionVersion: '2.1', validFrom: '2025-07-01' }],
    exitPlan: {
      factors: { exitCost: 2, alternatives: 2, portability: 3, integrationSpecificity: 2 }, portabilityDeclared: 2, portabilityForced: true,
      rationales: { exitCost: mt('Integrazione tramite API standard: migrazione in poche settimane.'), alternatives: mt('Cirrolux Modelli è già in uso; in alternativa un modello aperto ospitato.'), portability: mt('Esportazione dei dati mai provata.'), integrationSpecificity: mt('Prompt e configurazioni in parte specifici del modello.') },
      lastExportTestAt: null, alternativesList: [{ name: mt('Cirrolux Modelli (già in uso)'), coverage: mt('completa'), cost: mt('simile'), transitionTime: mt('6–8 settimane') }, { name: mt('Modello aperto ospitato'), coverage: mt('parziale'), cost: mt('più basso'), transitionTime: mt('3 mesi') }],
      exitCostEstimate: 40000, reviewedAt: '2026-03-10', reviewedBy: 'Chiara Bassi', highDependency: false,
    },
  });
  venDb.vendors.set(VEN.cirrolux, {
    id: VEN.cirrolux, tenantId: ALFA, name: 'Cirrolux Cloud', legalName: 'Cirrolux Europe Ltd', vatCode: null, country: 'IE', kind: 'cloud', status: 'active',
    criticality: 'high', criticalityRationale: null, relationshipOwnerId: U.chiara, note: null,
    links: [
      { linkId: newId(), systemId: SYS.supportoClienti, role: 'solution_provider', solutionName: 'Cirrolux Modelli', solutionVersion: 'Lumen 4 2024-11', validFrom: '2025-03-01' },
      { linkId: newId(), systemId: SYS.analisi, role: 'solution_provider', solutionName: 'Cirrolux Modelli', solutionVersion: 'Lumen 4 2024-11', validFrom: '2025-09-01' },
    ],
    exitPlan: null,
  });
  venDb.vendors.set(VEN.hrtech, {
    id: VEN.hrtech, tenantId: ALFA, name: 'HR Tech S.r.l.', legalName: 'HR Tech S.r.l.', vatCode: null, country: 'IT', kind: 'saas_vendor', status: 'active',
    criticality: 'high', criticalityRationale: null, relationshipOwnerId: U.chiara, note: null,
    links: [
      { linkId: newId(), systemId: RISPOSTE_HR, role: 'solution_provider', solutionName: 'HR Tech Suite', solutionVersion: '5.2', validFrom: '2025-01-15' },
      { linkId: newId(), systemId: SYS.selezioneCv, role: 'solution_provider', solutionName: 'HR Tech Suite', solutionVersion: '5.2', validFrom: '2026-11-20' },
    ],
    exitPlan: null,
  });
  venDb.vendors.set(VEN.beta, {
    id: VEN.beta, tenantId: BETA, name: 'Altavela AI', legalName: null, vatCode: null, country: 'FR', kind: 'model_provider', status: 'active', criticality: 'medium',
    criticalityRationale: null, relationshipOwnerId: '20000000-0000-4000-8000-000000000104', note: 'CANARY-BETA-91d2',
    links: [{ linkId: newId(), systemId: '30000000-0000-4000-8000-000000000102', role: 'model_provider', solutionName: 'Altavela Piccolo', solutionVersion: '3', validFrom: '2025-05-01' }], exitPlan: null,
  });

  /* Documenti */
  const dProbe = doc(VEN.altavela, mt('Sonda di disponibilità: rapporto di novembre 2026'), 'own_measurement', 'own', U.chiara, 'dispute');
  const dReport = doc(VEN.altavela, mt('Rendiconto mensile del fornitore: novembre 2026'), 'vendor_report', 'vendor', U.chiara, 'sla');
  const dIso = doc(VEN.altavela, mt('Certificato ISO/IEC 27001'), 'management_system_certification', 'vendor', U.chiara, 'assessment', ASM.smarthub);
  const dDocs = doc(VEN.altavela, mt('Documentazione tecnica Altavela Grande 2.1'), 'document', 'vendor', U.chiara, 'assessment', ASM.smarthub);
  const dDpa = doc(VEN.altavela, mt('DPA Altavela AI v1.0'), 'dpa', 'vendor', U.chiara, 'dpa');
  const dMsShot = doc(VEN.cirrolux, mt('Schermata: versione del modello cambiata il 10 novembre'), 'own_measurement', 'own', U.rinaldi, 'event', null, '2026-11-12T09:30:00.000Z');

  /* Contratto Altavela */
  const clause = (family: string, present: string, numericTerms: Json, lastExercisedAt: string | null = null, articleRef: string | null = null) => ({ family, present, numericTerms, articleRef, enforceable: null, enforceableRationale: null, lastExercisedAt, note: null });
  venDb.contracts.set(CON.altavela, {
    id: CON.altavela, vendorId: VEN.altavela, title: mt('Servizi API 2025–2027'), reference: 'MAI-2025-014', startDate: '2025-07-01', endDate: '2027-06-30', noticeDeadline: null,
    autoRenew: false, status: 'active', documentId: null, renewalWorkflowId: 'wf-renewal-altavela', renewalStep: 'dossier',
    clauses: [
      clause('change_notice', 'yes', { noticeDays: 30 }, null, 'art. 9'),
      clause('audit_rights', 'partial', null, null, 'art. 12'),
      clause('security_incident_notice', 'yes', { ore: 48 }, null, 'art. 11'),
      clause('service_levels', 'yes', { 'livello allegato': 1 }, null, 'art. 7'), // i18n-ok: chiave del dato
      clause('exit', 'partial', null, null, 'art. 15'),
    ],
    dpa: {
      id: newId(), signedAt: '2026-03-03', documentId: dDpa, art28Items: { a: 'yes', b: 'yes', c: 'yes', d: 'yes', e: 'yes', f: 'yes', g: 'yes', h: 'partial' }, noTrainingOnOurData: 'yes',
      breachNoticeHours: 48, subprocessorNoticeDays: 30, objectionRight: true, transfers: [],
      subprocessors: [{ id: newId(), name: mt('Hosting (UE)'), service: mt('Infrastruttura di calcolo'), country: 'FR', notifiedAt: null }, { id: newId(), name: mt('Assistenza tecnica (UE)'), service: mt('Supporto di secondo livello'), country: 'DE', notifiedAt: null }],
    },
    renewal: { nonWaivable: {} as Record<string, string>, proposalDocumentId: null, noAlternativesRationale: null },
  });
  venDb.slas.set(SLA_ID.availability, {
    id: SLA_ID.availability, contractId: CON.altavela, systemId: null, family: 'technical', metric: mt('Disponibilità mensile dell’API'), definition: mt('Minuti di servizio disponibile sul totale del mese'),
    threshold: { value: 99.5, unit: '%', direction: 'min' }, method: mt('Rendiconto del fornitore e nostra sonda ogni 5 minuti'), sourceType: 'mixed', window: 'month',
    exclusions: [{ label: mt('Manutenzione annunciata 72 ore prima, al massimo 4 ore al mese'), maxDurationMinutes: 240, noticeHours: 72 }], consequence: mt('Credito del 10% del canone mensile'),
    contestDeadlineDays: 15, decadenceDays: null, active: true,
  });
  venDb.slas.set(SLA_ID.changeNotice, {
    id: SLA_ID.changeNotice, contractId: CON.altavela, systemId: null, family: 'contractual_obligation', metric: mt('Preavviso delle modifiche al modello'), definition: mt('Giorni tra l’avviso e la modifica'),
    threshold: { value: 30, unit: mt('giorni'), direction: 'min' }, method: mt('Registro degli avvisi ricevuti'), sourceType: 'own', window: 'event', exclusions: [], consequence: mt('Facoltà di recesso senza penale'),
    contestDeadlineDays: 15, decadenceDays: null, active: true,
  });
  const m = (period: string, vendorValue: number, ownValue: number, measuredAt: string) => {
    const id = newId();
    venDb.measurements.push({ id, slaId: SLA_ID.availability, period, vendorValue, ownValue, measuredAt, sourceNote: mt('Sonda interna ogni 5 minuti; rendiconto mensile del fornitore'), exclusionsApplied: [], disputeId: null });
    return id;
  };
  m('2026-09', 99.8, 99.7, '2026-09-30T18:00:00.000Z');
  m('2026-10', 99.7, 99.6, '2026-10-31T18:00:00.000Z');
  const nov = m('2026-11', 99.7, 99.1, '2026-11-30T18:00:00.000Z');

  /* Contestazione in bozza */
  venDb.disputes.set(DSP.november, {
    id: DSP.november, code: 'CONT-2026-001', vendorId: VEN.altavela, contractId: CON.altavela, slaMeasurementId: nov, vendorEventId: null,
    fact: mt('Disponibilità mensile dell’API di novembre 2026: 99,1% secondo la nostra sonda (una misura ogni 5 minuti), contro una soglia contrattuale di 99,5%. Il rendiconto del fornitore dichiara 99,7%.'),
    evidenceDocumentIds: [dProbe, dReport], clauseRef: mt('Livelli di servizio ed escalation · art. 7 · Disponibilità mensile dell’API ≥ 99,5%'), effect: '', requests: [], requestDueDate: null, penaltyAmount: null,
    contestDeadline: '2026-12-15', sentAt: null, sentChannel: null, sentLate: false, vendorReplyAt: null, vendorReplySummary: null, penaltyDecision: null, penaltyWaiverStatus: null,
    penaltyWaiverTaskId: null, status: 'draft', outcomeNote: null, plan: null, actions: [], createdAt: nowIso(),
  });
  venDb.measurements.find((x) => x.id === nov)!.disputeId = DSP.november;

  /* Verifiche */
  const ans = (key: string, answer: string, documentId: string | null, reliability: string, by = U.chiara) => ({ key, answer, documentId, reliability, reliabilityRationale: null, note: null, by });
  venDb.assessments.set(ASM.smarthub, {
    id: ASM.smarthub, vendorId: VEN.altavela, systemId: SYS.smarthub, solutionName: 'Altavela Grande', solutionVersion: '2.1', phase: 'initial', status: 'in_review',
    facts: { affectsPersons: false, highRisk: false, highRiskInForce: false, personalData: true, producesThirdPartyContent: true, vendorExtraEu: false, modelIsGpai: true },
    questionKeys: ['limits', 'own_test', 'incident_notice', 'locations_subprocessors', 'no_training', 'training_provenance', 'change_notice', 'export', 'gpai_info'],
    answers: [
      ans('limits', 'yes', dDocs, 'A'), ans('own_test', 'not_applicable', null, 'D'), ans('incident_notice', 'yes', dIso, 'B'), ans('locations_subprocessors', 'yes', dDpa, 'A'),
      ans('no_training', 'yes', dDpa, 'A'), ans('training_provenance', 'partial', dDocs, 'A'), ans('change_notice', 'yes', dDocs, 'A'), ans('export', 'partial', dDocs, 'A'), ans('gpai_info', 'yes', dDocs, 'A'),
    ],
    verifiabilityLevel: 'questionnaire_and_own_tests', ownTest: null, outcome: null, allowedUses: null, assessorId: U.chiara, decidedAt: null, validUntil: null,
    opinions: [
      { id: newId(), role: 'security', isDpo: false, outcome: 'favourable_with_notes', text: mt('Adeguata: la certificazione ISO copre il sistema di gestione, non la soluzione. Chiedere il rapporto dei test di sicurezza.'), authorId: U.paolo, createdAt: '2026-11-26T10:00:00.000Z' },
      { id: newId(), role: 'compliance', isDpo: true, outcome: 'favourable', text: mt('Accordo sul trattamento dei dati completo; sub-fornitori nell’Unione; impegno a non addestrare sui nostri dati.'), authorId: U.laura, createdAt: '2026-11-27T15:00:00.000Z' },
    ],
    step: 'decision', decisionTaskId: VTASK.assessDecision,
  });
  venDb.assessments.set(ASM.risposteHr, {
    id: ASM.risposteHr, vendorId: VEN.hrtech, systemId: RISPOSTE_HR, solutionName: 'HR Tech Suite', solutionVersion: '5.2', phase: 'initial', status: 'decided',
    facts: { affectsPersons: false, highRisk: false, highRiskInForce: false, personalData: true, producesThirdPartyContent: true, vendorExtraEu: false, modelIsGpai: false },
    questionKeys: ['limits', 'own_test', 'incident_notice', 'locations_subprocessors', 'no_training', 'change_notice', 'export'],
    answers: ['limits', 'incident_notice', 'locations_subprocessors', 'no_training', 'change_notice', 'export'].map((k) => ans(k, 'yes', null, 'D')).concat([ans('own_test', 'not_applicable', null, 'D')]),
    verifiabilityLevel: 'third_party_by_vendor', ownTest: null, outcome: 'fit', allowedUses: null, assessorId: U.chiara, decidedAt: '2026-05-15T10:00:00.000Z', validUntil: '2027-05-15', opinions: [], step: 'done', decisionTaskId: null,
  });

  /* Problema Cirrolux */
  venDb.events.push({
    id: newId(), vendorId: VEN.cirrolux, systemId: SYS.analisi, occurredAt: '2026-11-10T08:00:00.000Z', durationMinutes: null,
    what: mt('Nuova versione del modello Lumenra in uso dal 10 novembre su Analisi Documenti, senza il preavviso di 30 giorni.'), affected: mt('Tutte le analisi dal 10 novembre'),
    becameAwareAt: '2026-11-12T09:00:00.000Z', personalDataInvolved: 'no', changeWithoutNotice: true, slaId: null, promotedIncidentId: null,
    relevantChangeWorkflowId: db.systems.get(SYS.analisi)?.workflow?.id ?? null, contestDueDate: '2026-11-27', followUp: 'reconciliation', reportedBy: U.rinaldi, documentIds: [dMsShot],
  });

  /* Storia (in ordine di registrazione, come il registro: seq crescente) */
  const by = (id: string) => userById(id) ?? null;
  hist(VEN.altavela, by(U.chiara), 'vendor.created', mt('Registrato il fornitore Altavela AI'), null, '2025-06-20T09:00:00.000Z');
  // contratto firmato a fine giugno, registrato in piattaforma solo a luglio
  hist(VEN.altavela, by(U.chiara), 'vendor.contract_created', mt('Registrato il contratto «Servizi API 2025–2027»'), null, '2025-06-25T09:00:00.000Z', '2025-07-02T09:00:00.000Z');
  hist(VEN.altavela, by(U.chiara), 'vendor.dpa_updated', mt('Registrato l’accordo sul trattamento dei dati (firmato il 3 marzo 2026)'), null, '2026-03-04T10:00:00.000Z');
  hist(VEN.altavela, by(U.chiara), 'vendor.exit_plan_reviewed', mt('Riesaminato il piano d’uscita'), mt('Integrazione tramite API standard: migrazione in poche settimane.'), '2026-03-10T10:00:00.000Z');
  hist(VEN.altavela, by(U.chiara), 'vendor.sla_measured', mt('Misura di novembre 2026: disponibilità 99,1% (nostra) contro 99,7% (fornitore), sotto soglia'), null, '2026-11-30T18:00:00.000Z');
  hist(VEN.altavela, null, 'vendor.dispute_draft_opened', mt('Aperta la bozza di contestazione CONT-2026-001: contestare entro il 15 dicembre'), null, '2026-11-30T18:01:00.000Z');
  hist(VEN.cirrolux, by(U.rinaldi), 'vendor.event_reported', mt('Segnalato: nuova versione del modello senza preavviso su Analisi Documenti'), null, '2026-11-12T09:30:00.000Z');

  /* Attività */
  makeTask({
    id: VTASK.dispute, category: 'vendor_dispute', title: mt('Inviare la contestazione al fornitore entro il termine'), assigneeId: U.chiara, dueDate: '2026-12-15', vendorId: VEN.altavela,
    vendorDisputeId: DSP.november, contractId: CON.altavela, allowedActions: ['complete'], note: mt('Disponibilità di novembre sotto soglia secondo la nostra misura (99,1% contro 99,5%).'),
    consequenceIfIgnored: mt('Dopo il 15 dicembre il diritto a contestare rischia di perdersi.'),
  });
  makeTask({
    id: VTASK.dossier, category: 'vendor_renewal', title: mt('Preparare il fascicolo del rinnovo: storico, misure, alternative'), assigneeId: U.chiara, dueDate: '2026-12-30', vendorId: VEN.altavela,
    contractId: CON.altavela, allowedActions: ['complete'], waitingFor: [U.franco], note: mt('Contratto «Servizi API 2025–2027»: riferimento del rinnovo 30 giugno 2027.'),
    consequenceIfIgnored: mt('Senza fascicolo si arriva al rinnovo senza storico dei livelli né alternative.'),
  });
  makeTask({
    id: VTASK.assessDecision, kind: 'decision', category: 'vendor_assessment_decision', title: mt('Decidere se la soluzione è adeguata per questo impiego'),
    summaryTitle: mt('Decidere se {name} è adeguato per {system}', { name: 'Altavela AI', system: 'SmartHub Assist' }), assigneeId: U.roberto, dueDate: '2026-12-11', vendorId: VEN.altavela, systemId: SYS.smarthub,
    vendorAssessmentId: ASM.smarthub, allowedActions: ['approve', 'approve_with_conditions', 'restrict_scope', 'reject', 'request_integration'], assessedBy: U.chiara,
    actionLabels: { approve: mt('Adeguata per questo impiego'), approve_with_conditions: mt('Adeguata con condizioni'), restrict_scope: mt('Adeguata solo per alcuni usi'), reject: mt('Non adeguata'), request_integration: mt('Rimanda alla raccolta') },
    conditions: [
      cond('legal_documents', mt('Documenti dovuti per legge consegnati'), true),
      cond('dimension_gaps', mt('Nessuna dimensione giudicata inadeguata'), true, null, true),
      cond('segregation', mt('Chi decide non ha istruito la verifica né è responsabile dell’impiego'), true),
    ],
    facts: [
      { label: mt('Perché decidi tu'), value: mt('Franco Serra è responsabile di SmartHub Assist e Chiara Bassi ha istruito la verifica: nessuno dei due può decidere.') },
      { label: mt('Risposte'), value: mt('8 risposte su 9 con prove, una debole (certificazione di sistema di gestione). Nessun documento dovuto per legge mancante.') },
      { label: mt('Pareri'), value: mt('Security: favorevole con osservazioni. DPO: favorevole.') },
    ],
    consequenceIfIgnored: mt('Se non decidi, SmartHub Assist usa una soluzione non verificata per il suo impiego.'),
  });
  makeTask({
    id: VTASK.newUse, category: 'vendor_new_use', title: mt('Verificare HR Tech S.r.l. per Selezione CV'), assigneeId: U.chiara, dueDate: '2026-12-18', vendorId: VEN.hrtech,
    systemId: SYS.selezioneCv, allowedActions: ['complete'], note: mt('La verifica fatta per Risposte HR non vale per Selezione CV.'),
  });
  refreshConditions();
}

/* ---------- Calcoli ---------- */

const contractsOf = (vendorId: string) => [...venDb.contracts.values()].filter((c) => c.vendorId === vendorId);
const activeContract = (vendorId: string) => contractsOf(vendorId).find((c) => c.status === 'active') ?? null;
const slasOf = (contractId: string) => [...venDb.slas.values()].filter((s) => s.contractId === contractId);
const measuresOf = (slaId: string) => venDb.measurements.filter((x) => x.slaId === slaId).sort((a, b) => a.period.localeCompare(b.period));
const assessmentsOf = (vendorId: string) => [...venDb.assessments.values()].filter((a) => a.vendorId === vendorId);

function slaMissing(s: Json): string[] {
  const out: string[] = [];
  if (!s.metric) out.push(mt('grandezza'));
  if (!s.definition) out.push(mt('definizione'));
  if (!s.threshold) out.push(mt('soglia'));
  if (!s.method) out.push(mt('metodo'));
  if (!s.window) out.push(mt('finestra'));
  if (!Array.isArray(s.exclusions)) out.push(mt('esclusioni'));
  if (!s.consequence) out.push(mt('conseguenza'));
  if (s.contestDeadlineDays == null) out.push(mt('termine di contestazione'));
  return out;
}
function breachOf(s: Json, value: number) {
  return s.threshold.direction === 'min' ? value < s.threshold.value : value > s.threshold.value;
}
function measurementView(x: Json) {
  const s = venDb.slas.get(x.slaId);
  const basis = x.ownValue ?? x.vendorValue;
  const breach = s && basis != null ? breachOf(s, basis) : false;
  const vendorBreach = s && x.vendorValue != null ? breachOf(s, x.vendorValue) : null;
  return {
    ...x, breach, breachBasis: x.ownValue != null ? 'own' : 'vendor_declared',
    deviation: x.ownValue != null && x.vendorValue != null ? Math.round((x.ownValue - x.vendorValue) * 100) / 100 : null,
    reconciled: x.ownValue != null && x.vendorValue != null ? breach === vendorBreach : null,
    contestDueDate: breach && s?.contestDeadlineDays != null ? addDays(x.measuredAt, s.contestDeadlineDays) : null,
  };
}
function slaView(s: Json) {
  const missing = slaMissing(s);
  const usable = missing.length === 0;
  const last = measuresOf(s.id).at(-1);
  return {
    ...s, familyLabel: FAMILY_LABEL[s.family], usable,
    badge: !usable ? { code: 'incomplete', label: mt('Incompleto: manca {missing}', { missing: missing.join(', ') }) } : s.sourceType === 'vendor_only' ? { code: 'vendor_only', label: mt('Solo dichiarato dal fornitore') } : { code: 'usable', label: mt('Esigibile') },
    decadenceNote: s.decadenceDays ? mt('da verificare con un legale') : null, lastMeasurement: last ? measurementView(last) : null,
  };
}
function slaGroups(contractId: string | null) {
  const list = contractId ? slasOf(contractId).filter((s) => s.active).map(slaView) : [];
  const g = { technical: list.filter((s) => s.family === 'technical'), outcomeQuality: list.filter((s) => s.family === 'outcome_quality'), contractualObligation: list.filter((s) => s.family === 'contractual_obligation') };
  const warnings: string[] = [];
  if (contractId && g.outcomeQuality.length === 0) warnings.push(mt('Nessun livello sulla qualità degli esiti: se le risposte peggiorano non avete strumenti'));
  if (contractId && g.technical.length === 0) warnings.push(mt('Nessun livello tecnico: disponibilità e tempi di risposta non sono misurati'));
  if (contractId && g.contractualObligation.length === 0) warnings.push(mt('Nessun livello sugli adempimenti: preavvisi e documenti non sono misurati'));
  return { ...g, warnings };
}
/** Come rules.ts (proposeEnforceable): clausola presente e con numeri; per i livelli basta un livello esigibile. */
function proposeEnforceable(family: string, present: string, terms: Json, usableSlas: number) {
  if (present !== 'yes') return false;
  const nums = !!terms && Object.values(terms).some((x) => (typeof x === 'number' && Number.isFinite(x)) || (typeof x === 'string' && x.trim().length > 0));
  if (family === 'service_levels') return nums || usableSlas > 0;
  if (family === 'liability_insurance') return true;
  return nums;
}
const usableSlasOf = (contractId: string) => slasOf(contractId).filter((s) => s.active && slaMissing(s).length === 0).length;
/** Come clausesView: una riga per famiglia, anche quelle non ancora registrate (`recorded: false`). */
function clausesOf(c: Json, vendor: Json) {
  return Object.keys(CLAUSE_LABEL).map((f) => clauseView(c.clauses.find((x: Json) => x.family === f) ?? { family: f, present: 'unknown', numericTerms: null, articleRef: null, enforceable: null, enforceableRationale: null, lastExercisedAt: null, note: null, unrecorded: true }, vendor, c.id));
}
function clauseView(c: Json, vendor: Json, contractId?: string) {
  const [label, expectedNumbers] = CLAUSE_LABEL[c.family] ?? [c.family, ''];
  const enforceableProposed = proposeEnforceable(c.family, c.present, c.numericTerms, contractId ? usableSlasOf(contractId) : 0);
  const enforceable = c.unrecorded ? false : c.enforceable ?? enforceableProposed;
  const lastExercisedAt = c.family === 'exit' ? vendor.exitPlan?.lastExportTestAt ?? c.lastExercisedAt ?? null : c.lastExercisedAt;
  const neverExercised = !c.unrecorded && ['audit_rights', 'exit'].includes(c.family) && !['no', 'unknown'].includes(c.present) && !lastExercisedAt;
  const badge = c.present === 'unknown' ? { code: 'unknown', label: mt('Non noto') } : c.present === 'no' ? { code: 'missing', label: mt('Manca') } : enforceable ? { code: 'enforceable', label: mt('Esigibile') } : { code: 'no_numbers', label: mt('C’è ma senza numeri') };
  return {
    family: c.family, label, expectedNumbers, recorded: !c.unrecorded, present: c.present, numericTerms: c.numericTerms ?? null, articleRef: c.articleRef, enforceable, enforceableProposed: c.unrecorded ? false : enforceableProposed,
    enforceableRationale: c.enforceableRationale ?? null, lastExercisedAt, neverExercised, badge, badges: [badge.label, ...(neverExercised ? [mt('Mai esercitato')] : [])], note: c.note,
  };
}
function dpaView(c: Json | null) {
  if (!c) return null;
  if (!c.dpa) return { status: 'missing', warnings: [mt('Manca l’accordo sul trattamento dei dati: serve perché un impiego servito tratta dati personali.')] };
  const d = c.dpa;
  const warnings: string[] = [];
  if (d.breachNoticeHours == null || d.breachNoticeHours >= 72) warnings.push(mt('Il termine del fornitore non lascia tempo per le 72 ore del Garante'));
  if (d.noTrainingOnOurData !== 'yes') warnings.push(mt('Il fornitore non si impegna per iscritto a non addestrare modelli sui nostri dati'));
  const partial = Object.entries(d.art28Items).filter(([, x]) => x !== 'yes').map(([k]) => k);
  if (partial.length) warnings.push(mtp('Art. 28: la lettera {letters} non è coperta del tutto|Art. 28: le lettere {letters} non sono coperte del tutto', partial.length, { letters: partial.join(', ') }));
  return { status: 'present', ...d, contractId: c.id, warnings };
}
/** Nel dettaglio del fornitore il backend dà solo stato, avvisi, firma e id dell'accordo: i dettagli sono nel contratto. */
function dpaSummary(c: Json) {
  const d = dpaView(c)!;
  return { status: d.status, warnings: d.warnings, signedAt: c.dpa?.signedAt ?? null, id: c.dpa?.id ?? null };
}
function assessmentLabel(a: Json | undefined) {
  const st = assessmentStateOf(a);
  return st === 'decided' ? OUTCOME_LABEL[a.outcome] ?? STATE_LABEL.decided : STATE_LABEL[st];
}
/** Stato esplicito della verifica (0.9.2, come view.ts assessmentStateOf). */
const STATE_LABEL: Record<string, string> = { not_started: mt('Da fare'), in_progress: mt('In corso'), in_decision: mt('In decisione'), decided: mt('Decisa e valida'), expired: mt('Scaduta') };
function assessmentStateOf(a: Json | undefined) {
  if (!a) return 'not_started';
  if (a.status === 'draft') return 'in_progress';
  if (a.status === 'in_review') return [...db.tasks.values()].some((t) => t.detail.vendorAssessmentId === a.id && t.detail.category === 'vendor_assessment_decision' && t.detail.status === 'open') ? 'in_decision' : 'in_progress';
  if (a.status === 'decided') return a.validUntil && a.validUntil >= today() ? 'decided' : 'expired';
  return 'not_started';
}
const assessmentFor = (vendorId: string, systemId: string) => assessmentsOf(vendorId).filter((a) => a.systemId === systemId && a.status !== 'superseded').sort((a, b) => (a.status === 'decided' ? 1 : 0) - (b.status === 'decided' ? 1 : 0))[0];

function vendorEventView(e: Json) {
  const { documentIds, ...rest } = e;
  return { ...rest, systemName: sysName(e.systemId), systemShortName: shortOfName(sysName(e.systemId)), documents: (documentIds ?? []).map((id: string) => venDb.documents.get(id)).filter(Boolean).map((d: Json) => ({ id: d.id, title: d.title, kind: d.kind, provenance: d.provenance })) };
}

function disputeTask(d: Json) {
  return [...db.tasks.values()].find((t) => t.detail.vendorDisputeId === d.id && t.detail.status === 'open' && t.detail.category === 'vendor_dispute');
}

/** Frase dei «Prossimo passo» (AF.3, §7.8), calcolata per chi guarda. */
function vendorNext(v: Json, u: User) {
  const tasks = openVendorTasks(v.id);
  const mine = tasks.find((t) => t.detail.assigneeId === u.id);
  if (mine) return nextForTask(mine, v);
  const contract = activeContract(v.id);
  const ownsServed = u.role === 'system_owner' && v.links.some((l: Json) => sysOwner(l.systemId) === u.id);
  if (ownsServed && contract?.renewalStep === 'dossier') return { heading: mt('Il tuo sistema dipende da {name}', { name: v.name }), sentence: mt('Rinnovo in preparazione: ti verrà chiesto un parere.'), primaryAction: null };
  const other = tasks[0];
  if (other) return { heading: mt('In attesa di {name}', { name: other.detail.assigneeName ?? mt('un approvatore esterno') }), sentence: other.detail.dueDate ? mt('{title} entro il {date}.', { title: other.detail.title, date: fmtFull(other.detail.dueDate) }) : `${other.detail.title}.`, primaryAction: null };
  const ev = venDb.events.find((e) => e.vendorId === v.id && e.changeWithoutNotice && e.relevantChangeWorkflowId);
  if (ev) return { heading: mt('Modifica senza preavviso già in verifica'), sentence: `${ev.what} ${mt('La verifica prosegue nella modifica rilevante aperta su {name}.', { name: sysName(ev.systemId) })}`, primaryAction: null };
  const review = v.exitPlan?.reviewedAt ? new Intl.DateTimeFormat(locale(), { month: 'long', year: 'numeric' }).format(new Date(`${addDays(v.exitPlan.reviewedAt, 365)}T12:00:00Z`)) : null;
  return { heading: mt('In regola'), sentence: `${mt('Nessuna attività aperta su questo fornitore.')}${review ? mt(' Prossimo riesame del piano d’uscita: {date}.', { date: review }) : ''}`, primaryAction: null };
}

function nextForTask(t: MockTask, v: Json) {
  const d = t.detail;
  const due = d.dueDate ? fmtDay(d.dueDate) : null;
  if (d.category === 'vendor_dispute') {
    const dsp = venDb.disputes.get(d.vendorDisputeId);
    if (dsp && dsp.status === 'draft') {
      const mm = dsp.slaMeasurementId ? venDb.measurements.find((x) => x.id === dsp.slaMeasurementId) : null;
      const s = mm ? venDb.slas.get(mm.slaId) : null;
      const what = s && mm ? mt('La {metric} di {month} di {name} è sotto soglia secondo la nostra misura.', { metric: lower(s.metric), month: monthName(mm.period), name: v.name }) : mt('Il problema con {name} va contestato.', { name: v.name });
      return { heading: mt('Tocca a te: contestare'), sentence: `${what} ${mt('Hai tempo fino al {date}, poi il diritto rischia di perdersi.', { date: fmtDay(dsp.contestDeadline) })}`, primaryAction: { kind: 'prepare_dispute', label: mt('Prepara la contestazione'), disputeId: dsp.id } };
    }
    return { heading: mt('Tocca a te: contestazione {code}', { code: dsp?.code ?? '' }).trim(), sentence: due ? mt('{title} entro il {date}.', { title: d.title, date: due }) : `${d.title}.`, primaryAction: { kind: 'open_dispute', label: mt('Apri la contestazione'), disputeId: d.vendorDisputeId } };
  }
  if (d.category === 'vendor_renewal' && d.kind !== 'decision') {
    const c = venDb.contracts.get(d.contractId);
    const miss = c ? renewalMissing(c) : [];
    return { heading: mt('Tocca a te: fascicolo del rinnovo'), sentence: `${mt('Entro il {date}.', { date: due })}${miss.length ? mt(' Mancano: {list}.', { list: joinList(miss) }) : mt(' Il fascicolo è completo: puoi inviarlo per i pareri.')}`, primaryAction: { kind: 'open_renewal', label: mt('Apri il fascicolo'), contractId: d.contractId } };
  }
  if (d.category === 'vendor_renewal') return { heading: mt('Rinnovo con {name} da decidere', { name: v.name }), sentence: mt('Fascicolo pronto e pareri raccolti.'), primaryAction: { kind: 'open_decision', label: mt('Apri la decisione'), taskId: d.id, contractId: d.contractId } };
  if (d.category === 'vendor_new_use') return { heading: mt('Verifica il nuovo uso'), sentence: mt('{system} usa {name}: la verifica fatta per altri usi non vale per questo.', { system: d.systemName, name: v.name }), primaryAction: { kind: 'start_assessment', label: mtc('fornitore', 'Avvia la verifica'), systemId: d.systemId } };
  if (d.category === 'vendor_assessment') return { heading: mt('Tocca a te: raccogliere le risposte'), sentence: due ? mt('Verifica di {name} per {system}: entro il {date}.', { name: v.name, system: d.systemName, date: due }) : mt('Verifica di {name} per {system}.', { name: v.name, system: d.systemName }), primaryAction: { kind: 'open_assessment', label: mtc('fornitore', 'Apri la verifica'), assessmentId: d.vendorAssessmentId } };
  if (d.category === 'opinion') {
    const what = d.vendorAssessmentId ? mt('Verifica di {name} per {system}', { name: v.name, system: d.systemName }) : mt('Rinnovo con {name}', { name: v.name });
    return { heading: mt('Tocca a te: dare un parere'), sentence: due ? mt('{what}: servono le tue osservazioni entro il {date}.', { what, date: due }) : mt('{what}: servono le tue osservazioni.', { what }), primaryAction: { kind: 'give_opinion', label: mt('Dai il parere'), assessmentId: d.vendorAssessmentId, contractId: d.contractId, taskId: d.id } };
  }
  if (d.category === 'vendor_assessment_decision') {
    const a = venDb.assessments.get(d.vendorAssessmentId);
    return { heading: mt('Tocca a te: decidere'), sentence: mt('{name} per {system}: {summary}', { name: v.name, system: d.systemName, summary: a ? assessmentSummary(a) : '' }).trim(), primaryAction: { kind: 'open_decision', label: mt('Apri la decisione'), taskId: d.id, assessmentId: d.vendorAssessmentId } };
  }
  if (d.category === 'penalty_waiver') return { heading: mt('Rinuncia alla penale da decidere'), sentence: mt('{name} propone di non applicare la penale. Serve una tua decisione motivata.', { name: name(v.relationshipOwnerId) }), primaryAction: { kind: 'decide', label: mt('Decidi'), taskId: d.id } };
  return { heading: mt('Tocca a te'), sentence: due ? mt('{title} entro il {date}.', { title: d.title, date: due }) : `${d.title}.`, primaryAction: { kind: 'decide', label: mt('Apri l’attività'), taskId: d.id } };
}
const joinList = (xs: string[]) => (xs.length <= 1 ? xs.join('') : mt('{list} e {last}', { list: xs.slice(0, -1).join(', '), last: xs.at(-1) }));

function assessmentSummary(a: Json) {
  const answered = a.answers.filter((x: Json) => x.answer && x.answer !== 'no_answer');
  const withDoc = a.answers.filter((x: Json) => x.documentId);
  const weak = a.answers.filter((x: Json) => x.documentId && x.reliability === 'B').length;
  return `${mt('{n} risposte su {total} con prove', { n: withDoc.length, total: a.questionKeys.length })}${weak ? `, ${mtp('una debole (certificazione)|{count} deboli', weak)}` : ''}. ${mt('Nessun documento dovuto per legge mancante.')}${answered.length < a.questionKeys.length ? ` ${mt('{n} senza risposta.', { n: a.questionKeys.length - answered.length })}` : ''}`;
}

/** Elementi mancanti del fascicolo del rinnovo (frasi per «Mancano: …»). */
function renewalMissing(c: Json): string[] {
  const v = venDb.vendors.get(c.vendorId);
  const out: string[] = [];
  const groups = slaGroups(c.id);
  if (groups.outcomeQuality.length === 0) out.push(mt('un livello sulla qualità delle risposte'));
  const periodic = slasOf(c.id).filter((s) => s.window !== 'event');
  const short = periodic.find((s) => measuresOf(s.id).filter((x) => x.ownValue != null).length < 6);
  if (short) out.push(mt('le nostre misure per 6 mesi (ne abbiamo {n})', { n: measuresOf(short.id).filter((x) => x.ownValue != null).length }));
  if (!v?.exitPlan?.lastExportTestAt) out.push(mt('una prova di esportazione dei dati'));
  if (!(v?.exitPlan?.alternativesList?.length) && !c.renewal.noAlternativesRationale) out.push(mt('almeno un’alternativa valutata'));
  if (NON_WAIVABLE.some(([k]) => !c.renewal.nonWaivable[k])) out.push(mt('l’esito dei cinque requisiti non cedibili sulla proposta'));
  return out;
}
function renewalConditions(c: Json) {
  const v = venDb.vendors.get(c.vendorId);
  const own = Math.min(...slasOf(c.id).filter((s) => s.window !== 'event').map((s) => measuresOf(s.id).filter((x) => x.ownValue != null).length));
  const reviewed = v?.exitPlan?.reviewedAt && daysBetween(v.exitPlan.reviewedAt, today()) <= 365;
  return [
    cond('sla_history', mt('Storico dei livelli con nostre misure per almeno 6 mesi (o tutta la durata)'), own >= 6, own < 6 ? mt('Ne abbiamo {n}.', { n: Number.isFinite(own) ? own : 0 }) : null),
    cond('alternatives', mt('Almeno un’alternativa valutata, o assenza motivata'), !!(v?.exitPlan?.alternativesList?.length) || !!c.renewal.noAlternativesRationale),
    cond('exit_plan', mt('Piano d’uscita riesaminato negli ultimi 12 mesi'), !!reviewed),
    cond('non_waivable', mt('Verificati sulla proposta i cinque requisiti non cedibili'), NON_WAIVABLE.every(([k]) => !!c.renewal.nonWaivable[k])),
  ];
}
function questionnaireConditions(a: Json) {
  const answered = a.questionKeys.every((k: string) => a.answers.some((x: Json) => x.key === k && x.answer));
  return [
    cond('answers_complete', mt('Ogni domanda pertinente ha una risposta (anche «nessuna risposta»)'), answered),
    cond('verifiability', mt('Indicato quanto possiamo verificare la soluzione'), !!a.verifiabilityLevel),
    ...(a.facts.affectsPersons || a.facts.highRisk ? [cond('own_test', mt('Prova su nostri casi reali, con criteri fissati prima dei risultati'), !!(a.ownTest?.criteriaFrozenAt && a.ownTest?.resultsAt))] : []),
  ];
}
function refreshConditions() {
  for (const t of db.tasks.values()) {
    const d = t.detail;
    if (d.module !== 'vendors' || d.status !== 'open') continue;
    if (d.category === 'vendor_renewal' && d.kind !== 'decision' && d.contractId) d.conditions = renewalConditions(venDb.contracts.get(d.contractId));
    if (d.category === 'vendor_assessment' && d.vendorAssessmentId) d.conditions = questionnaireConditions(venDb.assessments.get(d.vendorAssessmentId));
    d.unmetConditions = (d.conditions ?? []).filter((c: Json) => !c.satisfied).length;
  }
}

/** Come il backend: la frase breve viene dall'attività aperta più urgente; senza attività «In regola» o «Piano d’uscita da compilare». */
function shortNext(v: Json, top: MockTask | undefined) {
  if (!top) return { label: v.exitPlan ? mt('In regola') : mt('Piano d’uscita da compilare'), dueDate: null, actorName: null };
  const d = top.detail;
  let label = d.title;
  if (d.vendorDisputeId) {
    const dsp = venDb.disputes.get(d.vendorDisputeId);
    const mm = dsp?.slaMeasurementId ? venDb.measurements.find((x) => x.id === dsp.slaMeasurementId) : null;
    const s = mm ? venDb.slas.get(mm.slaId) : null;
    if (dsp && !dsp.sentAt && mm && s) label = mt('{metric} di {month} sotto soglia secondo la nostra misura: contestare entro il {date}', { metric: s.metric, month: monthName(mm.period).split(' ')[0], date: fmtDay(dsp.contestDeadline) });
    else if (d.category === 'penalty_waiver') label = mt('Rinuncia alla penale da decidere');
  } else if (d.contractId && d.category === 'vendor_renewal') {
    const c = venDb.contracts.get(d.contractId);
    label = d.kind === 'decision' ? mt('Rinnovo da decidere entro il {date}', { date: fmtDay(refDate(c)) }) : mt('Rinnovo da preparare entro il {date}', { date: fmtDay(prepDue(c)) });
  } else if (d.vendorAssessmentId) {
    const a = venDb.assessments.get(d.vendorAssessmentId);
    label = mt('Verifica per {system}: {title}', { system: sysName(a?.systemId), title: lower(d.title) });
  } else if (d.category === 'vendor_new_use') label = mt('Verifica l’uso per {system}', { system: sysName(d.systemId) });
  return { label, dueDate: d.dueDate, actorName: d.assigneeName };
}
const refDate = (c: Json) => (c.noticeDeadline && c.noticeDeadline < c.endDate ? c.noticeDeadline : c.endDate);
const monthsBack = (d: string, n: number) => {
  const x = new Date(`${d}T12:00:00Z`);
  x.setUTCMonth(x.getUTCMonth() - n);
  return x.toISOString().slice(0, 10);
};
const prepDue = (c: Json) => monthsBack(refDate(c), 6);
const prepStart = (c: Json) => monthsBack(refDate(c), 9);

function badgesOf(v: Json) {
  const out: string[] = [];
  const c = activeContract(v.id);
  if (c?.renewalStep === 'dossier') out.push('renewal_due');
  if ([...venDb.disputes.values()].some((d) => d.vendorId === v.id && d.status === 'draft')) out.push('breach_to_contest');
  if (v.links.some((l: Json) => !assessmentFor(v.id, l.systemId))) out.push('assessment_missing');
  if (!c || !c.dpa) out.push('dpa_missing');
  if (c && clausesOf(c, v).some((x: Json) => x.neverExercised)) out.push('right_never_exercised');
  return out;
}

/* ---------- Visibilità (AF.1) ---------- */

function canSee(u: User, v: Json) {
  if (v.tenantId !== u.tenantId) return false;
  if (u.role === 'hr') return false;
  if (u.role === 'system_owner') return v.links.some((l: Json) => sysOwner(l.systemId) === u.id);
  return true;
}
const vendorFor = (u: User, id: string) => {
  const v = venDb.vendors.get(id);
  return v && canSee(u, v) ? v : undefined;
};
const canManage = (u: User) => ['caio', 'procurement'].includes(u.role);
const canMeasureFor = (u: User, v: Json) => ['caio', 'security', 'procurement'].includes(u.role) || (u.role === 'system_owner' && v.links.some((l: Json) => sysOwner(l.systemId) === u.id));

function guard(request: Request): User | Response {
  const u = auth(request);
  if (!u) return unauthorized();
  if (!isOn(u.tenantId)) return fail(409, 'MODULE_INACTIVE', mt('Il presidio Fornitori non è attivo'), { module: 'vendors' });
  return u;
}

/* ---------- Viste ---------- */

const BADGE_TASK: Record<string, string[]> = {
  breach_to_contest: ['vendor_dispute'],
  renewal_due: ['vendor_renewal'],
  assessment_missing: ['vendor_assessment', 'vendor_assessment_decision'],
};
const VENDOR_NEXT: Record<string, string> = {
  breach_to_contest: mt('Il fornitore riceve la contestazione e ha un termine per rispondere.'),
  renewal_due: mt('Si decide se rinnovare, rinegoziare o uscire, prima della scadenza del contratto.'),
  assessment_missing: mt('Con la verifica fatta il fornitore si può usare, o si sa che cosa manca.'),
  dpa_missing: mt('Con l’accordo sui dati firmato il fornitore può trattare dati personali.'),
  right_never_exercised: mt('Si sa se il diritto previsto dal contratto funziona davvero.'),
};

function listItem(v: Json, u: User) {
  const tasks = openVendorTasks(v.id);
  // come il backend: prima la contestazione da inviare, poi rinuncia/escalation, poi per scadenza (uguale per tutti)
  const rank = (t: MockTask) => (t.detail.category === 'vendor_dispute' && venDb.disputes.get(t.detail.vendorDisputeId)?.status === 'draft' ? 0 : ['penalty_waiver', 'plan_escalation'].includes(t.detail.category) ? 1 : 2);
  const top = [...tasks].sort((a, b) => rank(a) - rank(b))[0];
  const next = shortNext(v, top);
  const mine = tasks.filter((t) => t.detail.assigneeId === u.id);
  const visible = (sid: string) => u.role !== 'system_owner' || sysOwner(sid) === u.id;
  return {
    id: v.id, name: v.name, kind: v.kind, kindLabel: KIND_LABEL[v.kind], criticality: v.criticality, status: v.status, relationshipOwnerId: v.relationshipOwnerId,
    relationshipOwnerName: name(v.relationshipOwnerId),
    servedSystems: v.links.map((l: Json) => {
      const st = visible(l.systemId) ? assessmentStateOf(assessmentFor(v.id, l.systemId)) : null;
      return { systemId: l.systemId, name: sysName(l.systemId), assessmentState: st, assessmentStateLabel: st ? STATE_LABEL[st] : null };
    }),
    nextStep: { ...next, isMine: !!top && top.detail.assigneeId === u.id },
    statusSentence: `${v.name} · ${next.label}`, badges: badgesOf(v), hasOpenWork: tasks.length > 0,
    // 0.10.0: come il server — i segnali che toccano davvero a chi guarda, e il «dopo» dal segnale più urgente
    myBadges: badgesOf(v).filter((b: string) => (['dpa_missing', 'right_never_exercised'].includes(b) && v.relationshipOwnerId === u.id) || mine.some((t) => (BADGE_TASK[b] ?? []).includes(t.detail.category))),
    whatHappensNext: VENDOR_NEXT[Object.keys(VENDOR_NEXT).find((k) => badgesOf(v).includes(k)) ?? ''] ?? null,
    myTurn: mine.length > 0, myOpenTasks: mine.length,
  };
}

function contractSummary(c: Json, v: Json) {
  const clauses = clausesOf(c, v);
  const count = (code: string) => clauses.filter((x: Json) => x.badge.code === code).length;
  return {
    id: c.id, title: c.title, status: c.status, startDate: c.startDate, endDate: c.endDate, noticeDeadline: c.noticeDeadline, renewalReferenceDate: refDate(c),
    renewalPrepStart: prepStart(c), renewalPrepDue: prepDue(c), renewalWorkflowId: c.renewalWorkflowId,
    clausesSummary: { enforceable: count('enforceable'), no_numbers: count('no_numbers'), missing: count('missing'), unknown: count('unknown') },
  };
}

function vendorView(v: Json, u: User) {
  const c = activeContract(v.id);
  const disputes = [...venDb.disputes.values()].filter((d) => d.vendorId === v.id);
  return {
    id: v.id, name: v.name, legalName: v.legalName, vatCode: v.vatCode, country: v.country, isEu: v.country ? ['FR', 'IT', 'DE', 'IE', 'ES', 'NL'].includes(v.country) : null,
    kind: v.kind, kindLabel: KIND_LABEL[v.kind], status: v.status, note: v.note, relationshipOwnerId: v.relationshipOwnerId, relationshipOwnerName: name(v.relationshipOwnerId),
    criticality: { value: v.criticality, proposed: v.criticality, rationale: v.criticalityRationale, toReconfirm: false },
    systems: v.links.map((l: Json) => {
      const own = u.role !== 'system_owner' || sysOwner(l.systemId) === u.id;
      const a = own ? assessmentFor(v.id, l.systemId) : undefined;
      const st = own ? assessmentStateOf(a) : null;
      return {
        ...l, systemName: sysName(l.systemId), systemShortName: shortOfName(sysName(l.systemId)), roleLabel: ROLE_LABEL[l.role],
        assessment: a ? { id: a.id, outcome: a.outcome, outcomeLabel: a.outcome ? OUTCOME_LABEL[a.outcome] : mt('Da fare'), validUntil: a.validUntil, status: a.status } : null,
        assessmentLabel: st ? assessmentLabel(a) : mt('Da fare'),
        assessmentState: st, assessmentStateLabel: st ? STATE_LABEL[st] : null,
      };
    }),
    contracts: contractsOf(v.id).map((x) => contractSummary(x, v)),
    clauses: c ? clausesOf(c, v) : [],
    dpa: c ? dpaSummary(c) : null,
    dpaRequired: !!c,
    slas: slaGroups(c?.id ?? null),
    openDisputes: disputes.filter((d) => !['closed', 'escalated'].includes(d.status)).map((d) => ({ id: d.id, code: d.code, status: d.status, contestDeadline: d.contestDeadline, sentAt: d.sentAt, sentLate: d.sentLate, summary: disputeSummary(d.fact), ...disputeDescription(d) })),
    closedDisputes: disputes.filter((d) => ['closed', 'escalated'].includes(d.status)).map((d) => ({ id: d.id, code: d.code, status: d.status, outcomeNote: d.outcomeNote })),
    events: venDb.events.filter((e) => e.vendorId === v.id && (u.role !== 'system_owner' || (!!e.systemId && sysOwner(e.systemId) === u.id))).map(vendorEventView),
    exitPlan: v.exitPlan,
    badges: badgesOf(v),
    nextStep: vendorNext(v, u),
    permissions: {
      canManage: canManage(u),
      canDispute: u.role === 'procurement',
      canMeasure: canMeasureFor(u, v),
      // 0.9.3: come il server (useDpaAsEvidence con DPA presente; file a tutti tranne il board)
      canUseDpaAsEvidence: canUseDpa(u) && !!(c && dpaView(c)),
      canDownloadFiles: u.role !== 'board',
    },
  };
}

function assessmentView(a: Json, u: User) {
  const v = venDb.vendors.get(a.vendorId);
  const answered = a.answers.filter((x: Json) => x.answer).length;
  const stepN = { questionnaire: 2, opinions: 3, decision: 4, done: 5 }[a.step as string] ?? 2;
  const STEPS = [mt('Avvio'), mt('Raccolta delle risposte'), mt('Pareri'), mt('Decisione')];
  const KEYS = ['scope', 'questionnaire', 'opinions', 'decision'];
  const tasks = openVendorTasks(a.vendorId).filter((t) => t.detail.vendorAssessmentId === a.id);
  const mine = tasks.find((t) => t.detail.assigneeId === u.id);
  const other = tasks[0];
  const nextStep = a.status === 'decided'
    ? { heading: mt('Decisa: {outcome}', { outcome: OUTCOME_LABEL[a.outcome] ?? a.outcome }), sentence: `${mt('Valida fino al {date}.', { date: fmtFull(a.validUntil) })}${a.allowedUses ? mt(' Usi ammessi: {uses}.', { uses: a.allowedUses }) : ''}`, primaryAction: null }
    : mine ? nextForTask(mine, v)
    : other ? { heading: mt('In attesa di {name}', { name: other.detail.assigneeName ?? mt('un approvatore esterno') }), sentence: other.detail.dueDate ? mt('{title} entro il {date}.', { title: other.detail.title, date: fmtFull(other.detail.dueDate) }) : `${other.detail.title}.`, primaryAction: null }
    : { heading: mt('Nessuna attività aperta'), sentence: '', primaryAction: null };
  return {
    id: a.id, vendorId: a.vendorId, vendorName: v?.name, systemId: a.systemId, systemName: sysName(a.systemId), systemShortName: shortOfName(sysName(a.systemId)), solutionName: a.solutionName, solutionVersion: a.solutionVersion,
    phase: a.phase, status: a.status, facts: a.facts, questionnaireVersion: 'vendor-q-1.0',
    sentence: mt('Verifica di {name} per {system} · {n} domande · {answered} con risposta', { name: v?.name, system: sysName(a.systemId), n: a.questionKeys.length, answered }),
    questions: a.questionKeys.map((k: string) => {
      const q = QUESTIONS[k];
      const x = a.answers.find((y: Json) => y.key === k);
      const docu = x?.documentId ? venDb.documents.get(x.documentId) : null;
      const proposed = !docu ? 'D' : docu.kind === 'management_system_certification' ? 'B' : 'A';
      return {
        key: k, text: q.text, dimension: q.dimension, dimensionLabel: q.dimensionLabel, legallyDue: !!q.legallyDue, note: q.note ?? null, answer: x?.answer ?? null,
        reliability: x?.reliability ?? (x ? proposed : null), reliabilityProposed: proposed,
        reliabilityExplanation: proposed === 'D' ? mt('D – nessun documento') : proposed === 'B' ? mt('B – è una certificazione di sistema di gestione: favorevole, ma non prova la soluzione') : mt('A – documento allegato'),
        reliabilityRationale: x?.reliabilityRationale ?? null, evidence: docu ? { documentId: docu.id, title: docu.title, kind: docu.kind, provenance: docu.provenance } : null,
        answerNote: x?.note ?? null, answeredByName: x ? name(x.by) : null,
      };
    }),
    dimensionResults: [],
    ownTest: a.ownTest, ownTestRequired: !!(a.facts.affectsPersons || a.facts.highRisk), ownTestProblems: [], versionWarning: null,
    verifiabilityLevel: a.verifiabilityLevel, outcome: a.outcome, outcomeLabel: a.outcome ? OUTCOME_LABEL[a.outcome] : null, allowedUses: a.allowedUses,
    assessorId: a.assessorId, assessorName: name(a.assessorId), decisionId: null, decidedAt: a.decidedAt, validUntil: a.validUntil,
    opinions: a.opinions.map((o: Json) => ({ ...o, authorName: name(o.authorId) })),
    workflow: { id: `wf-${a.id}`, currentStep: stepN, steps: STEPS.map((label, i) => ({ n: i + 1, key: KEYS[i], label, state: i + 1 < stepN ? 'done' : i + 1 === stepN ? 'current' : 'todo' })) },
    nextStep,
    // 0.9.3
    permissions: { canRunOwnTest: !['decided', 'superseded'].includes(a.status) && canOwnTest(u, a), canDownloadFiles: u.role !== 'board' },
  };
}

function disputeView(d: Json, u: User) {
  const v = venDb.vendors.get(d.vendorId);
  const c = venDb.contracts.get(d.contractId);
  const mm = d.slaMeasurementId ? venDb.measurements.find((x) => x.id === d.slaMeasurementId) : null;
  const daysLeft = d.sentAt ? null : daysBetween(today(), d.contestDeadline);
  const countdownLabel = daysLeft === null ? null : daysLeft > 1 ? mt('Restano {n} giorni per contestare', { n: daysLeft }) : daysLeft === 1 ? mt('Resta un giorno per contestare') : daysLeft === 0 ? mt('Ultimo giorno per contestare') : mtp('Termine superato da {count} giorno|Termine superato da {count} giorni', -daysLeft);
  const STEPS = [mt('Violazione rilevata'), mt('Contestazione'), mt('Risposta del fornitore'), mt('Rimedio'), mt('Esito')];
  const KEYS = ['breach', 'contest', 'reply', 'remedy', 'outcome'];
  const stepN = { draft: 2, sent: 3, replied: 4, remedy_decided: 5, closed: 6, escalated: 6 }[d.status as string] ?? 2;
  const tasks = [...db.tasks.values()].filter((t) => t.detail.vendorDisputeId === d.id && t.detail.status === 'open');
  const mine = tasks.find((t) => t.detail.assigneeId === u.id);
  let nextStep: Json;
  if (mine && d.status === 'draft' && mine.detail.category === 'vendor_dispute') nextStep = { heading: mt('Tocca a te: contestare'), sentence: mt('Hai tempo fino al {date}, poi il diritto rischia di perdersi. Compila l’effetto e le richieste: fatto, prove e clausola sono già precompilati dove possibile.', { date: fmtDay(d.contestDeadline) }), primaryAction: { kind: 'copy_letter', label: mt('Copia il testo da inviare'), disputeId: d.id } };
  else if (mine?.detail.category === 'penalty_waiver') nextStep = nextForTask(mine, v);
  else if (mine) nextStep = { heading: mt('Tocca a te'), sentence: mine.detail.dueDate ? mt('{title} entro il {date}.', { title: mine.detail.title, date: fmtDay(mine.detail.dueDate) }) : `${mine.detail.title}.`, primaryAction: { kind: mine.detail.kind === 'decision' ? 'decide' : 'open_task', label: mine.detail.kind === 'decision' ? mt('Decidi') : mt('Apri l’attività'), taskId: mine.detail.id } };
  else if (tasks[0]) nextStep = { heading: mt('In attesa di {name}', { name: tasks[0].detail.assigneeName ?? mt('un approvatore esterno') }), sentence: tasks[0].detail.dueDate ? mt('{title} entro il {date}.', { title: tasks[0].detail.title, date: fmtFull(tasks[0].detail.dueDate) }) : `${tasks[0].detail.title}.`, primaryAction: null };
  else nextStep = { heading: d.status === 'closed' ? mt('Contestazione chiusa') : mt('Nessuna attività aperta'), sentence: d.outcomeNote ?? '', primaryAction: null };
  // 0.9.2: permessi per chi guarda, come view.ts (default-deny)
  const disputer = u.role === 'procurement';
  const closed = ['closed', 'escalated'].includes(d.status);
  const asked = d.requests.includes('penalty') || (d.penaltyAmount ?? 0) > 0;
  const waiverPending = d.penaltyWaiverStatus === 'pending';
  const penaltyOpen = !!d.sentAt && !closed && !waiverPending && (!d.penaltyDecision || (d.penaltyDecision === 'waived' && ['rejected', 'lapsed'].includes(d.penaltyWaiverStatus)));
  // contratto 0.9.6 (T-205): con la rinuncia in attesa si può sempre applicare la penale (supera la rinuncia)
  const canDecidePenalty = disputer && (penaltyOpen || (!!d.sentAt && !closed && waiverPending));
  const permissions = {
    canEdit: disputer && !d.sentAt,
    canSend: disputer && !d.sentAt && d.status === 'draft',
    canReadLetter: u.role !== 'board',
    canRecordReply: disputer && !!d.sentAt && !d.vendorReplyAt,
    canDecidePenalty,
    penaltyOptions: !canDecidePenalty ? [] : waiverPending ? ['applied'] : ['applied', 'waived', ...(asked ? [] : ['not_provided'])],
    canOpenPlan: disputer && !!d.sentAt && !closed && d.requests.includes('remediation_plan') && !d.plan,
    canEditPlan: disputer && !!d.plan && d.plan.status !== 'closed_verified',
    canExtendPlan: disputer && !!d.plan && d.plan.status !== 'closed_verified',
    canUploadDocuments: ['caio', 'procurement', 'security', 'compliance', 'system_owner'].includes(u.role),
    canDownloadFiles: u.role !== 'board',
  };
  return {
    id: d.id, code: d.code, vendorId: d.vendorId, vendorName: v?.name, contractId: d.contractId, contractTitle: c?.title ?? null, slaMeasurementId: d.slaMeasurementId,
    measurement: mm ? measurementView(mm) : null, vendorEventId: d.vendorEventId, fact: d.fact,
    evidenceDocuments: d.evidenceDocumentIds.map((id: string) => venDb.documents.get(id)).filter(Boolean).map((x: Json) => ({ id: x.id, title: x.title, provenance: x.provenance, kind: x.kind })),
    clauseRef: d.clauseRef, effect: d.effect, requests: d.requests, requestDueDate: d.requestDueDate, penaltyAmount: d.penaltyAmount, contestDeadline: d.contestDeadline, daysLeft, countdownLabel,
    sentAt: d.sentAt, sentChannel: d.sentChannel, sentLate: d.sentLate, vendorReplyAt: d.vendorReplyAt, vendorReplySummary: d.vendorReplySummary, penaltyDecision: d.penaltyDecision,
    penaltyWaiverStatus: d.penaltyWaiverStatus, penaltyWaiverTaskId: d.penaltyWaiverTaskId, status: d.status, outcomeNote: d.outcomeNote, relationshipOwnerId: v?.relationshipOwnerId,
    relationshipOwnerName: name(v?.relationshipOwnerId), plan: d.plan ? { ...d.plan, maxDueDate: planMaxDue(d.plan), internalReferentName: name(d.plan.internalReferentId) } : null, actions: d.actions,
    workflow: { id: `wf-${d.id}`, currentStep: stepN, steps: STEPS.map((label, i) => ({ n: i + 1, key: KEYS[i], label, state: i + 1 < stepN ? (i === 1 && d.sentLate ? 'blocked' : 'done') : i + 1 === stepN ? 'current' : 'todo' })) },
    nextStep,
    permissions,
  };
}

/** Tetto delle proroghe (disputes.ts planMaxDueDate): termine finale + durata del piano, tra 30 e 180 giorni. */
const planMaxDue = (p: Json) => addDays(p.finalDueDate, Math.min(180, Math.max(30, daysBetween(p.openedAt, p.finalDueDate))));

function contractView(c: Json, u: User) {
  const v = venDb.vendors.get(c.vendorId);
  return {
    id: c.id, vendorId: c.vendorId, vendorName: v?.name, title: c.title, reference: c.reference, startDate: c.startDate, endDate: c.endDate, noticeDeadline: c.noticeDeadline,
    autoRenew: c.autoRenew, renewalReferenceDate: refDate(c), renewalPrepStart: prepStart(c), renewalPrepDue: prepDue(c), status: c.status, documentId: u.role === 'board' ? null : c.documentId,
    clauses: clausesOf(c, v), dpa: dpaView(c), dpaRequired: true, slas: slaGroups(c.id),
    measurements: slasOf(c.id).flatMap((s) => measuresOf(s.id)).map(measurementView),
    renewal: {
      workflowId: c.renewalWorkflowId, workflowStatus: c.renewalStep === 'done' ? 'completed' : 'active',
      sentence: mt('Il contratto con {name} scade il {end}. Il fascicolo va completato entro il {due}; la decisione entro il {ref}.', { name: v?.name, end: fmtFull(c.endDate), due: fmtFull(prepDue(c)), ref: fmtFull(refDate(c)) }),
    },
    permissions: { canManage: canManage(u), canUseDpaAsEvidence: canUseDpa(u) && !!dpaView(c), canDownloadFiles: u.role !== 'board' },
  };
}

// come la definizione reale del percorso di rinnovo (4 passi: Avvio, Fascicolo, Pareri, Decisione)
const RENEWAL_STEPS: [string, string][] = [['start', mt('Avvio')], ['dossier', mt('Fascicolo')], ['opinions', mt('Pareri')], ['decision', mt('Decisione')]];
/** 0.9.2: stato del percorso, passo corrente, fascicolo modificabile e «Prossimo passo» per chi guarda (renewal.ts). */
function renewalFlow(c: Json, u: User) {
  if (!c.renewalWorkflowId) {
    return { workflowStatus: null, currentStep: null, editable: false, workflow: null, nextStep: { heading: mt('Rinnovo non ancora avviato'), sentence: mt('La preparazione del rinnovo parte il {date}.', { date: fmtFull(prepStart(c)) }), primaryAction: null } };
  }
  const done = c.renewalStep === 'done';
  const idx = done ? RENEWAL_STEPS.length : Math.max(0, RENEWAL_STEPS.findIndex(([k]) => k === c.renewalStep));
  const step = done ? null : RENEWAL_STEPS[idx];
  const editable = canManage(u) && !done && step?.[0] === 'dossier';
  const tasks = [...db.tasks.values()].filter((t) => t.detail.contractId === c.id && t.detail.status === 'open' && (t.detail.category === 'vendor_renewal' || (t.detail.category === 'opinion' && !t.detail.vendorAssessmentId)));
  const mine = (pred: (t: MockTask) => boolean) => tasks.find((t) => t.detail.assigneeId === u.id && pred(t));
  const decision = mine((t) => t.detail.kind === 'decision');
  const opinion = mine((t) => t.detail.category === 'opinion');
  const dossier = mine((t) => t.detail.category === 'vendor_renewal' && t.detail.kind !== 'decision');
  const missing = renewalMissing(c);
  let nextStep: Json;
  if (decision) nextStep = { heading: mt('Rinnovo da decidere'), sentence: mt('Decidi entro il {date}.', { date: fmtFull(refDate(c)) }), primaryAction: { kind: 'open_decision', label: mt('Apri la decisione'), taskId: decision.detail.id, contractId: c.id } };
  else if (opinion) nextStep = { heading: mt('Tocca a te: dare un parere'), sentence: opinion.detail.dueDate ? mt('Servono le tue osservazioni sul rinnovo entro il {date}.', { date: fmtFull(opinion.detail.dueDate) }) : mt('Servono le tue osservazioni sul rinnovo.'), primaryAction: { kind: 'give_opinion', label: mt('Dai il parere'), taskId: opinion.detail.id, contractId: c.id } };
  else if (dossier) nextStep = { heading: mt('Tocca a te: fascicolo del rinnovo'), sentence: `${mt('Entro il {date}.', { date: fmtFull(prepDue(c)) })}${missing.length ? mt(' Mancano: {list}.', { list: missing.join('; ') }) : mt(' Il fascicolo è completo: invialo per i pareri.')}`, primaryAction: { kind: 'complete_task', label: missing.length ? mt('Completa il fascicolo') : mt('Invia per i pareri'), taskId: dossier.detail.id, contractId: c.id } };
  else if (tasks[0]) nextStep = { heading: mt('In attesa di {name}', { name: tasks[0].detail.assigneeName ?? mt('una persona da assegnare') }), sentence: tasks[0].detail.dueDate ? mt('{step}: entro il {date}.', { step: step?.[1] ?? mt('Rinnovo'), date: fmtFull(tasks[0].detail.dueDate) }) : `${step?.[1] ?? mt('Rinnovo')}.`, primaryAction: null };
  else nextStep = { heading: done ? mt('Rinnovo deciso') : mt('Rinnovo in corso'), sentence: done ? mt('Il percorso di rinnovo è chiuso.') : mt('Passo corrente: {step}.', { step: step?.[1] ?? '' }), primaryAction: null };
  return {
    workflowStatus: done ? 'completed' : 'active',
    currentStep: step ? { key: step[0], label: step[1], index: idx + 1, total: RENEWAL_STEPS.length } : null,
    editable,
    workflow: { id: c.renewalWorkflowId, currentStep: done ? null : idx + 1, steps: RENEWAL_STEPS.map(([key, label], i) => ({ n: i + 1, key, label, state: done || i < idx ? 'done' : i === idx ? 'current' : 'todo' })) },
    nextStep,
  };
}

function renewalView(c: Json, u: User) {
  const v = venDb.vendors.get(c.vendorId);
  const history = slasOf(c.id).filter((s) => s.window !== 'event').map((s) => ({
    slaId: s.id, metric: s.metric, family: s.family, periods: measuresOf(s.id).map((x) => ({ period: x.period, vendorValue: x.vendorValue, ownValue: x.ownValue, breach: measurementView(x).breach })),
  }));
  const devs = slasOf(c.id).flatMap((s) => measuresOf(s.id)).map((x) => measurementView(x).deviation).filter((x): x is number => x != null);
  const disputes = [...venDb.disputes.values()].filter((d) => d.contractId === c.id);
  const currentHas: Record<string, boolean> = {
    outcome_quality_level: slaGroups(c.id).outcomeQuality.length > 0,
    change_notice: c.clauses.some((x: Json) => x.family === 'change_notice' && x.present === 'yes'),
    verifiability: c.clauses.some((x: Json) => x.family === 'audit_rights' && x.present === 'yes'),
    incident_notice_hours: c.clauses.some((x: Json) => x.family === 'security_incident_notice' && x.present === 'yes'),
    exit_data_return: c.clauses.some((x: Json) => x.family === 'exit' && x.present === 'yes'),
  };
  return {
    contractId: c.id, vendorId: c.vendorId, referenceDate: refDate(c), prepStart: prepStart(c), prepDue: prepDue(c), endDate: c.endDate, noticeDeadline: c.noticeDeadline, workflowId: c.renewalWorkflowId,
    slaHistory: history, ownMeasuresMonths: Math.min(...history.map((h) => h.periods.filter((p) => p.ownValue != null).length)),
    averageDeviation: devs.length ? Math.round((devs.reduce((a, b) => a + b, 0) / devs.length) * 100) / 100 : null,
    disputes: { sent: disputes.filter((d) => d.sentAt).length, late: disputes.filter((d) => d.sentLate).length, penaltiesApplied: disputes.filter((d) => d.penaltyDecision === 'applied').length, penaltiesWaived: disputes.filter((d) => d.penaltyDecision === 'waived').length },
    plans: disputes.filter((d) => d.plan).map((d) => ({ id: d.plan.id, disputeId: d.id, finalDueDate: d.plan.finalDueDate, currentDueDate: d.plan.currentDueDate, maxDueDate: planMaxDue(d.plan), extensionsUsed: d.plan.extensionsUsed, maxExtensions: d.plan.maxExtensions, status: d.plan.status })),
    nonWaivable: NON_WAIVABLE.map(([key, label]) => ({ key, label, inCurrentContract: currentHas[key], inProposal: c.renewal.nonWaivable[key] ?? null })),
    proposalDocumentId: c.renewal.proposalDocumentId, noAlternativesRationale: c.renewal.noAlternativesRationale, alternatives: v?.exitPlan?.alternativesList ?? [], exitPlan: v?.exitPlan ?? null,
    openActions: disputes.flatMap((d) => d.actions.filter((a: Json) => a.status === 'open')), missing: renewalMissing(c),
    ...renewalFlow(c, u),
  };
}

/* ---------- Blocchi su rotte esistenti (AF.9) ---------- */

export function vendorsDashboard(u: User) {
  if (!isOn(u.tenantId) || u.role === 'hr') return null;
  const list = [...venDb.vendors.values()].filter((v) => canSee(u, v));
  return {
    total: list.length,
    renewalsDue: list.filter((v) => activeContract(v.id)?.renewalStep === 'dossier').length,
    breachesToContest: [...venDb.disputes.values()].filter((d) => d.status === 'draft' && list.some((v) => v.id === d.vendorId)).length,
    assessmentsMissing: list.flatMap((v) => v.links.filter((l: Json) => assessmentFor(v.id, l.systemId)?.status !== 'decided')).length,
  };
}

export function systemVendors(u: User, systemId: string) {
  if (!isOn(u.tenantId)) return null;
  return [...venDb.vendors.values()]
    .filter((v) => v.tenantId === u.tenantId && v.links.some((l: Json) => l.systemId === systemId))
    .flatMap((v) =>
      v.links.filter((l: Json) => l.systemId === systemId).map((l: Json) => {
        const a = assessmentFor(v.id, systemId);
        const st = assessmentStateOf(a);
        return { vendorId: v.id, name: v.name, role: l.role, assessmentOutcome: st === 'decided' ? a.outcome : null, assessmentId: a?.id ?? null, assessmentState: st, assessmentStateLabel: STATE_LABEL[st] };
      }),
    );
}

/* ---------- Hook su /tasks/:id/decision e /tasks/:id/complete ---------- */

export function vendorCompleteGuard(t: MockTask): Response | null {
  const d = t.detail;
  if (d.module !== 'vendors') return null;
  if (d.kind === 'decision') return fail(409, 'DECISION_REQUIRED', mt('Questa attività è una decisione'));
  if (['vendor_new_use', 'vendor_dispute'].includes(d.category)) return fail(409, 'COMPLETE_FROM_OBJECT', mt('Questa attività si chiude dalla pagina del fornitore'));
  refreshConditions();
  return null;
}

export function vendorCompleted(t: MockTask) {
  const d = t.detail;
  if (d.module !== 'vendors') return;
  if (d.category === 'vendor_assessment') {
    const a = venDb.assessments.get(d.vendorAssessmentId);
    if (!a) return;
    a.status = 'in_review';
    a.step = 'opinions';
    makeTask({ category: 'opinion', title: mt('Dare il parere di sicurezza sulla soluzione'), assigneeId: USERS.find((x) => x.tenantId === t.tenantId && x.role === 'security')?.id ?? null, dueDate: addDays(today(), 14), vendorId: a.vendorId, systemId: a.systemId, vendorAssessmentId: a.id, allowedActions: ['complete'] });
  }
  if (d.category === 'vendor_renewal' && d.kind !== 'decision') {
    const c = venDb.contracts.get(d.contractId);
    if (!c) return;
    c.renewalStep = 'opinions';
    makeTask({ category: 'opinion', title: mt('Dare il parere di sicurezza sul rinnovo'), assigneeId: USERS.find((x) => x.tenantId === t.tenantId && x.role === 'security')?.id ?? null, dueDate: addDays(today(), 14), vendorId: c.vendorId, contractId: c.id, allowedActions: ['complete'] });
  }
}

/** Decisioni del presidio: verifica (segregazione SoD-VEN-1) e rinuncia alla penale. null = attività di altri presidi. */
export function vendorDecision(t: MockTask, u: User, action: string, rationale: string, conditions: unknown): Response | null {
  const d = t.detail;
  if (d.module !== 'vendors') return null;
  const respond = () => {
    closeTask(d.id, action);
    return HttpResponse.json({ decision: { id: newId(), action, rationale, conditions: Array.isArray(conditions) ? conditions.map(String) : [], decidedBy: u.id, decidedAt: nowIso() }, task: { id: d.id, status: 'done', outcome: action }, waivedConditions: [], workflow: null });
  };
  if (d.category === 'vendor_assessment_decision') {
    const a = venDb.assessments.get(d.vendorAssessmentId);
    if (!a) return notFound();
    if (u.id === a.assessorId || u.id === sysOwner(a.systemId)) return fail(403, 'SEGREGATION_OF_DUTIES', mt('Chi ha istruito la verifica o è responsabile dell’impiego non la decide'), { rule: 'SoD-VEN-1' });
    if (action === 'request_integration') {
      a.status = 'draft';
      a.step = 'questionnaire';
      makeTask({ category: 'vendor_assessment', title: mt('Raccogliere le risposte del fornitore con i documenti'), assigneeId: a.assessorId, dueDate: addDays(today(), 28), vendorId: a.vendorId, systemId: a.systemId, vendorAssessmentId: a.id, allowedActions: ['complete'] });
      refreshConditions();
      return respond();
    }
    const outcome = { approve: 'fit', approve_with_conditions: 'fit_with_conditions', restrict_scope: 'fit_for_limited_uses', reject: 'not_fit' }[action as 'approve'];
    for (const other of assessmentsOf(a.vendorId)) if (other.id !== a.id && other.systemId === a.systemId && other.status === 'decided') other.status = 'superseded';
    const c = activeContract(a.vendorId);
    const year = addDays(today(), 365);
    Object.assign(a, { status: 'decided', step: 'done', outcome, decidedAt: nowIso(), validUntil: c && refDate(c) < year ? refDate(c) : year, allowedUses: action === 'restrict_scope' && Array.isArray(conditions) ? conditions.join('; ') : null });
    return respond();
  }
  if (d.category === 'penalty_waiver') {
    const dsp = venDb.disputes.get(d.vendorDisputeId);
    if (dsp) {
      if (action === 'approve') Object.assign(dsp, { penaltyDecision: 'waived', penaltyWaiverStatus: 'approved' });
      else Object.assign(dsp, { penaltyDecision: null, penaltyWaiverStatus: 'rejected' });
    }
    return respond();
  }
  return respond();
}

seed();
onReset.push(seed);

/* ---------- Rotte ---------- */

const DOC_KINDS = ['document', 'management_system_certification', 'vendor_report', 'own_measurement', 'test_report', 'contract', 'dpa', 'letter', 'other'];
const DOC_PURPOSES = ['assessment', 'contract', 'dpa', 'sla', 'dispute', 'renewal', 'exit', 'event', 'other'];
const canUpload = (u: User, v: Json) => ['caio', 'procurement', 'security', 'compliance'].includes(u.role) || (u.role === 'system_owner' && v.links.some((l: Json) => sysOwner(l.systemId) === u.id));

/** Caricamento (multipart): titolo, tipo, provenienza, scopo; l'ownerId è l'oggetto a cui appartiene (es. la verifica). */
function storeUpload(form: FormData, u: User, v: Json, defaultPurpose: string, ownerId: string | null) {
  const title = String(form.get('title') ?? '').trim();
  if (!form.get('file') || !title) return badField('title', mt('Servono il file e il titolo'));
  const kind = String(form.get('kind') ?? 'document');
  const provenance = String(form.get('provenance') ?? 'vendor');
  const purpose = form.get('purpose') ? String(form.get('purpose')) : defaultPurpose;
  if (!DOC_KINDS.includes(kind)) return badField('kind', mt('Tipo non valido'));
  if (!['vendor', 'own', 'mixed'].includes(provenance)) return badField('provenance', mt('Provenienza non valida'));
  if (!DOC_PURPOSES.includes(purpose)) return badField('purpose', mt('Scopo non valido'));
  const f = form.get('file');
  const id = doc(v.id, title, kind, provenance, u.id, purpose, ownerId, nowIso());
  const d = venDb.documents.get(id);
  if (f && typeof f !== 'string') d.filename = f.name;
  hist(v.id, u, 'vendor.document_uploaded', mt('Caricato il documento «{title}»', { title }));
  return HttpResponse.json({ documentId: id, sha256: d.sha256, kind: d.kind, provenance: d.provenance, title }, { status: 201 });
}

const MEASURE_FIELDS = ['period', 'vendorValue', 'ownValue', 'measuredAt', 'sourceNote', 'exclusionsApplied'];
/** 0.9.8: prima riga del fatto contestato, al più 120 caratteri con «…» se tagliata. */
/** 0.10.0: come il server — «<metrica> di <mese> sotto soglia secondo la nostra misura | il rendiconto del fornitore». */
function disputeDescription(d: Json): { description: string | null; metric: string | null; period: string | null; periodLabel: string | null } {
  const m = d.slaMeasurementId ? venDb.measurements.find((x) => x.id === d.slaMeasurementId) : null;
  if (!m) return { description: null, metric: null, period: null, periodLabel: null };
  const sla = venDb.slas.get(m.slaId);
  const metric = sla?.metric ?? null;
  const periodLabel = `${monthName(m.period)} ${m.period.slice(0, 4)}`;
  const ours = m.ownValue !== null && m.ownValue !== undefined;
  return { description: ours ? mt('{metric} di {month} sotto soglia secondo la nostra misura', { metric: metric ?? mt('Livello di servizio'), month: monthName(m.period) }) : mt('{metric} di {month} sotto soglia secondo il rendiconto del fornitore', { metric: metric ?? mt('Livello di servizio'), month: monthName(m.period) }), metric, period: m.period, periodLabel };
}

function disputeSummary(fact: string | null | undefined): string | null {
  const l = (fact ?? '').split(String.fromCharCode(10))[0].trim();
  if (!l) return null;
  return l.length > 120 ? `${l.slice(0, 119).trimEnd()}…` : l;
}
const DISPUTE_FIELDS = ['fact', 'evidenceDocumentIds', 'clauseRef', 'effect', 'requests', 'requestDueDate', 'penaltyAmount'];

function openDraft(u: User, v: Json, contract: Json, measurementId: string | null, event: Json | null) {
  venDb.seqDispute += 1;
  const id = newId();
  const mm = measurementId ? venDb.measurements.find((x) => x.id === measurementId) : null;
  const s = mm ? venDb.slas.get(mm.slaId) : null;
  const mv = mm ? measurementView(mm) : null;
  const fact = mm && s
    ? `${mt('{metric} di {period}: {value}, contro una soglia contrattuale di {threshold}.', { metric: s.metric, period: `${monthName(mm.period)} ${mm.period.slice(0, 4)}`, value: mm.ownValue != null ? mt('{v} secondo la nostra misura', { v: pct(mm.ownValue) }) : mt('{v} dichiarato dal fornitore', { v: pct(mm.vendorValue) }), threshold: pct(s.threshold.value) })}${mm.ownValue != null && mm.vendorValue != null ? mt(' Il rendiconto del fornitore dichiara {v}.', { v: pct(mm.vendorValue) }) : ''}`
    : event ? mt('{what} (dal {date}).', { what: event.what, date: fmtFull(event.occurredAt) }) : '';
  venDb.disputes.set(id, {
    id, code: `CONT-2026-${String(venDb.seqDispute).padStart(3, '0')}`, vendorId: v.id, contractId: contract.id, slaMeasurementId: measurementId, vendorEventId: event?.id ?? null, fact,
    evidenceDocumentIds: [], clauseRef: s ? `${mt('Livelli di servizio ed escalation')} · ${s.metric} ${s.threshold.direction === 'min' ? '≥' : '≤'} ${pct(s.threshold.value)}` : event?.changeWithoutNotice ? mt('Preavviso delle modifiche e facoltà di prova') : '',
    effect: '', requests: [], requestDueDate: null, penaltyAmount: null, contestDeadline: mv?.contestDueDate ?? event?.contestDueDate ?? addDays(today(), 15), sentAt: null, sentChannel: null, sentLate: false,
    vendorReplyAt: null, vendorReplySummary: null, penaltyDecision: null, penaltyWaiverStatus: null, penaltyWaiverTaskId: null, status: 'draft', outcomeNote: null, plan: null, actions: [], createdAt: nowIso(),
  });
  if (mm) mm.disputeId = id;
  const d = venDb.disputes.get(id);
  makeTask({ category: 'vendor_dispute', title: mt('Inviare la contestazione al fornitore entro il termine'), assigneeId: v.relationshipOwnerId, dueDate: d.contestDeadline, vendorId: v.id, vendorDisputeId: id, contractId: contract.id, allowedActions: ['complete'], waitingFor: [u.id] });
  return d;
}

/** Date del contratto (contracts.ts checkDates): scadenza non prima dell'inizio; disdetta dentro la durata. */
function contractCheck(b: Json, v: Json, creating: boolean): Response | null {
  const day = (x: unknown) => typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x);
  if (creating || b.title !== undefined) if (typeof b.title !== 'string' || !b.title.trim() || b.title.length > 200) return badField('title', mt('Il titolo è obbligatorio (al massimo 200 caratteri)'));
  if (b.reference != null && (typeof b.reference !== 'string' || b.reference.length > 100)) return badField('reference', mt('Riferimento non valido'));
  if (!day(b.startDate)) return badField('startDate', mt('Data non valida'));
  if (!day(b.endDate)) return badField('endDate', mt('Data non valida'));
  if (b.endDate < b.startDate) return badField('endDate', mt('La scadenza non può precedere l’inizio'));
  if (b.noticeDeadline != null && (!day(b.noticeDeadline) || b.noticeDeadline < b.startDate || b.noticeDeadline > b.endDate)) return badField('noticeDeadline', mt('Il termine di disdetta deve cadere nella durata del contratto'));
  if (typeof b.autoRenew !== 'boolean') return badField('autoRenew', mt('Indica se si rinnova da solo'));
  if (b.documentId != null && venDb.documents.get(b.documentId)?.vendorId !== v.id) return badField('documentId', mt('Documento non valido: deve essere un documento di questo fornitore'));
  return null;
}
/** Corpo del livello di servizio (slaBody / slaPatch). */
function slaCheck(b: Json, v: Json, patch: boolean): Response | null {
  const ex = extra(b, ['systemId', 'family', 'metric', 'definition', 'threshold', 'method', 'sourceType', 'window', 'exclusions', 'consequence', 'contestDeadlineDays', 'decadenceDays', ...(patch ? ['active'] : [])]);
  if (ex) return ex;
  if ((!patch || b.family !== undefined) && !['technical', 'outcome_quality', 'contractual_obligation'].includes(b.family)) return badField('family', mt('Tipo non valido'));
  if ((!patch || b.metric !== undefined) && (typeof b.metric !== 'string' || !b.metric.trim() || b.metric.length > 200)) return badField('metric', mt('Indica che cosa si misura'));
  if ((!patch || b.sourceType !== undefined) && !['vendor_only', 'own', 'mixed'].includes(b.sourceType)) return badField('sourceType', mt('Fonte non valida'));
  if (b.systemId != null && !v.links.some((l: Json) => l.systemId === b.systemId)) return badField('systemId', mt('L’impiego non è servito da questo fornitore'));
  if (b.threshold != null) {
    const t = b.threshold;
    if (typeof t.value !== 'number' || Math.abs(t.value) > 1e9 || !['min', 'max'].includes(t.direction)) return badField('threshold', mt('Soglia non valida'));
    if (typeof t.unit !== 'string' || !t.unit.trim() || t.unit.length > 20) return badField('threshold.unit', mt('Indica l’unità della soglia'));
  }
  if (b.window != null && !['day', 'week', 'month', 'quarter', 'event'].includes(b.window)) return badField('window', mt('Finestra non valida'));
  if (b.exclusions != null && (!Array.isArray(b.exclusions) || b.exclusions.length > 20 || b.exclusions.some((x: Json) => !x.label))) return badField('exclusions', mt('Esclusioni non valide'));
  if (b.contestDeadlineDays != null && (!Number.isInteger(b.contestDeadlineDays) || b.contestDeadlineDays < 1 || b.contestDeadlineDays > 365)) return badField('contestDeadlineDays', mt('Da 1 a 365 giorni'));
  if (b.decadenceDays != null && (!Number.isInteger(b.decadenceDays) || b.decadenceDays < 1 || b.decadenceDays > 3650)) return badField('decadenceDays', mt('Da 1 a 3650 giorni'));
  if (b.active !== undefined && typeof b.active !== 'boolean') return badField('active', mt('Valore non valido'));
  return null;
}
/** Il server restituisce la riga del livello così com'è (senza badge né misure). */
const rawSla = (s: Json) => ({ ...s, usable: slaMissing(s).length === 0 });
/** Prova su nostri casi: chi istruisce (CAIO, Procurement, Security), l'istruttore, il responsabile dell'impiego. */
const canOwnTest = (u: User, a: Json) => ['caio', 'procurement', 'security'].includes(u.role) || u.id === a.assessorId || (u.role === 'system_owner' && sysOwner(a.systemId) === u.id);

export const vendorHandlers = [
  http.get(`${API}/vendors`, ({ request }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    if (u.role === 'hr') return forbidden();
    const url = new URL(request.url);
    const q = url.searchParams.get('q')?.toLowerCase();
    const list = [...venDb.vendors.values()]
      .filter((v) => canSee(u, v))
      .filter((v) => !q || v.name.toLowerCase().includes(q))
      .filter((v) => !url.searchParams.get('status') || v.status === url.searchParams.get('status'))
      .filter((v) => !url.searchParams.get('criticality') || v.criticality === url.searchParams.get('criticality'))
      .map((v) => listItem(v, u))
      .sort((a, b) => Number(b.hasOpenWork) - Number(a.hasOpenWork) || String(a.nextStep?.dueDate ?? '9999').localeCompare(String(b.nextStep?.dueDate ?? '9999')));
    return HttpResponse.json(list);
  }),

  http.get(`${API}/vendors/suggestions`, ({ request }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    if (!canManage(u)) return forbidden();
    const known = new Set([...venDb.vendors.values()].filter((v) => v.tenantId === u.tenantId).map((v) => v.name.toLowerCase()));
    const out = new Map<string, Json[]>();
    for (const s of db.systems.values()) {
      if (s.tenantId !== u.tenantId) continue;
      const raw = String(s.listItem.providerName ?? '');
      const nm = raw.replace(/^(Sviluppo interno su|In-house development on) /, '').trim();
      if (!nm || /^(Sviluppo interno|Da definire|In-house development|To be defined)$/i.test(nm) || known.has(nm.toLowerCase())) continue;
      out.set(nm, [...(out.get(nm) ?? []), { type: 'system', id: s.listItem.id, label: s.listItem.name, declared: raw }]);
    }
    return HttpResponse.json([...out.entries()].map(([n, sources]) => ({ name: n, sources })));
  }),

  http.get(`${API}/vendors/indicators`, ({ request }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    if (['system_owner', 'hr'].includes(u.role)) return forbidden();
    const list = [...venDb.vendors.values()].filter((v) => v.tenantId === u.tenantId);
    return HttpResponse.json({
      asOf: today(),
      indicators: [
        { code: 'I-FOR-1', label: mt('Fornitori presidiati'), numerator: 0, denominator: list.length, value: 0, note: mt('Il denominatore resta incompleto finché non c’è la riconciliazione con i fornitori pagati.'), denominatorComplete: false },
        { code: 'I-FOR-2', label: mt('Fornitori conformi ai livelli'), numerator: 0, denominator: 1, value: 0, note: mt('Altavela AI: manca un livello sulla qualità degli esiti e c’è una violazione da contestare.') },
        { code: 'I-FOR-3', label: mt('Rinnovi preparati in tempo'), numerator: 0, denominator: 1, value: 0, note: mt('Fascicolo Altavela AI in preparazione.') },
        { code: 'I-FOR-4', label: mt('Impieghi serviti senza verifica'), numerator: vendorsDashboard(u)?.assessmentsMissing ?? 0, denominator: null, value: vendorsDashboard(u)?.assessmentsMissing ?? 0, note: mt('Conteggio, non percentuale.') },
      ],
      averageDeviation: -0.27, disputesSent: [...venDb.disputes.values()].filter((d) => d.sentAt).length, uncontestedBreaches: 0, scoreImpact: 'none',
    });
  }),

  http.post(`${API}/vendors`, async ({ request }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    if (!canManage(u)) return forbidden();
    const b = await body(request);
    if (!b || typeof b !== 'object') return fail(400, 'VALIDATION_ERROR', mt('Corpo non valido'));
    const ex = extra(b, ['name', 'legalName', 'vatCode', 'country', 'kind', 'criticality', 'criticalityRationale', 'relationshipOwnerId', 'note']);
    if (ex) return ex;
    const nm = typeof b.name === 'string' ? b.name.trim() : '';
    if (!nm || nm.length > 200) return badField('name', mt('Il nome è obbligatorio'));
    if (!KIND_LABEL[b.kind]) return badField('kind', mt('Tipo non valido'));
    const owner = USERS.find((x) => x.id === b.relationshipOwnerId && x.tenantId === u.tenantId && ['caio', 'procurement', 'compliance', 'security', 'system_owner'].includes(x.role));
    if (!owner) return badField('relationshipOwnerId', mt('Scegli chi gestisce il rapporto'));
    if ([...venDb.vendors.values()].some((v) => v.tenantId === u.tenantId && v.name.toLowerCase() === nm.toLowerCase())) return fail(409, 'VENDOR_NAME_TAKEN', mt('Esiste già un fornitore con questo nome'));
    const proposed = 'medium';
    if (b.criticality && b.criticality !== proposed && !validRationale(b.criticalityRationale)) return badField('criticalityRationale', mt('Una criticità diversa dalla proposta va motivata'), { proposed });
    const id = newId();
    const links = [...db.systems.values()].filter((s) => s.tenantId === u.tenantId && String(s.listItem.providerName ?? '').toLowerCase().includes(nm.toLowerCase())).map((s) => ({ linkId: newId(), systemId: s.listItem.id, role: 'solution_provider', solutionName: nm, solutionVersion: mt('non indicata'), validFrom: today() }));
    venDb.vendors.set(id, { id, tenantId: u.tenantId, name: nm, legalName: b.legalName ?? null, vatCode: b.vatCode ?? null, country: b.country ?? null, kind: b.kind, status: 'active', criticality: b.criticality ?? proposed, criticalityRationale: b.criticalityRationale ?? null, relationshipOwnerId: owner.id, note: b.note ?? null, links, exitPlan: null });
    return HttpResponse.json(vendorView(venDb.vendors.get(id), u), { status: 201 });
  }),

  http.get(`${API}/vendors/:id`, ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const v = vendorFor(u, String(params.id));
    return v ? HttpResponse.json(vendorView(v, u)) : notFound();
  }),

  http.put(`${API}/vendors/:id/exit-plan`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const v = vendorFor(u, String(params.id));
    if (!v) return notFound();
    if (!canManage(u)) return forbidden();
    const b = await body(request);
    if (!b) return fail(400, 'VALIDATION_ERROR', mt('Corpo non valido'));
    const ex = extra(b, ['factors', 'rationales', 'lastExportTestAt', 'alternativesList', 'exitCostEstimate']);
    if (ex) return ex;
    const keys = ['exitCost', 'alternatives', 'portability', 'integrationSpecificity'];
    for (const k of keys) {
      const f = b.factors?.[k];
      if (!Number.isInteger(f) || f < 1 || f > 4) return badField(`factors.${k}`, mt('Ogni fattore va da 1 a 4'));
      const r = b.rationales?.[k];
      if (typeof r !== 'string' || r.trim().length < 3) return badField(`rationales.${k}`, mt('Scrivi il perché di ogni fattore'));
    }
    const forced = !b.lastExportTestAt && b.factors.portability < 3;
    v.exitPlan = {
      factors: { ...b.factors, portability: forced ? 3 : b.factors.portability }, portabilityDeclared: b.factors.portability, portabilityForced: forced, rationales: b.rationales,
      lastExportTestAt: b.lastExportTestAt ?? null, alternativesList: Array.isArray(b.alternativesList) ? b.alternativesList : [], exitCostEstimate: b.exitCostEstimate ?? null,
      reviewedAt: today(), reviewedBy: u.name, highDependency: keys.some((k) => b.factors[k] === 4),
    };
    refreshConditions();
    return HttpResponse.json({ exitPlan: v.exitPlan, portabilityForced: forced, explanation: forced ? mt('Senza una prova di esportazione la portabilità vale almeno 3.') : null });
  }),

  http.post(`${API}/vendors/:id/documents`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const v = vendorFor(u, String(params.id));
    if (!v) return notFound();
    if (!canUpload(u, v)) return forbidden();
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return fail(415, 'UNSUPPORTED_MEDIA_TYPE', mt('Serve multipart/form-data'));
    }
    return storeUpload(form, u, v, 'other', null);
  }),

  http.get(`${API}/vendors/:id/documents`, ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const v = vendorFor(u, String(params.id));
    if (!v) return notFound();
    if (u.role === 'board') return forbidden(mt('Il board vede la sintesi, non i documenti dei fornitori'));
    const url = new URL(request.url);
    const purpose = url.searchParams.get('purpose');
    const kind = url.searchParams.get('kind');
    if (purpose && !DOC_PURPOSES.includes(purpose)) return badField('purpose', mt('Scopo non valido'));
    if (kind && !DOC_KINDS.includes(kind)) return badField('kind', mt('Tipo non valido'));
    const list = [...venDb.documents.values()]
      .filter((d) => d.vendorId === v.id && (!purpose || d.purpose === purpose) && (!kind || d.kind === kind) && canSeeDoc(u, d))
      .sort((a, b) => String(b.uploadedAt).localeCompare(String(a.uploadedAt)))
      .map(docView);
    return HttpResponse.json(list);
  }),

  http.get(`${API}/vendors/:id/history`, ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const v = vendorFor(u, String(params.id));
    if (!v) return notFound();
    const url = new URL(request.url);
    const limit = url.searchParams.has('limit') ? Number(url.searchParams.get('limit')) : 50;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) return badField('limit', mt('Da 1 a 100'));
    const before = url.searchParams.has('before') ? Number(url.searchParams.get('before')) : null;
    // come il registro: ordine per seq decrescente (non per data del fatto)
    const all = venDb.history.filter((h) => h.vendorId === v.id && (before === null || h.seq < before)).sort((a, b) => b.seq - a.seq);
    const items = all.slice(0, limit).map(({ vendorId: _v, ...h }) => withPresentation(h));
    return HttpResponse.json({ items, nextBefore: all.length > limit ? items[items.length - 1].seq : null });
  }),

  /* Verifiche */
  http.post(`${API}/vendor-assessments`, async ({ request }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    if (!canManage(u)) return forbidden();
    const b = await body(request);
    if (!b) return fail(400, 'VALIDATION_ERROR', mt('Corpo non valido'));
    const ex = extra(b, ['vendorId', 'systemId', 'phase', 'assessorId']);
    if (ex) return ex;
    const v = typeof b.vendorId === 'string' ? vendorFor(u, b.vendorId) : undefined;
    if (!v) return badField('vendorId', mt('Fornitore non valido'));
    const link = v.links.find((l: Json) => l.systemId === b.systemId);
    if (!link) return badField('systemId', mt('L’impiego non è servito da questo fornitore'));
    if (!['initial', 'new_use', 'periodic', 'renewal'].includes(b.phase)) return badField('phase', mt('Fase non valida'));
    const open = assessmentsOf(v.id).find((a) => a.systemId === b.systemId && ['draft', 'in_review'].includes(a.status));
    if (open) return fail(409, 'ASSESSMENT_IN_PROGRESS', mt('C’è già una verifica aperta'), { assessmentId: open.id });
    const s = db.systems.get(b.systemId)!;
    const high = s.listItem.aiActCategory === 'high_risk';
    const facts = { affectsPersons: high, highRisk: high, highRiskInForce: false, personalData: true, producesThirdPartyContent: false, vendorExtraEu: false, modelIsGpai: v.kind === 'model_provider' };
    const keys = ['limits', ...(facts.affectsPersons ? ['uncertainty'] : []), 'own_test', 'incident_notice', 'locations_subprocessors', 'no_training', ...(facts.affectsPersons ? ['training_provenance'] : []), 'change_notice', 'export', ...(facts.modelIsGpai ? ['gpai_info'] : [])];
    const id = newId();
    const assessor = typeof b.assessorId === 'string' ? b.assessorId : u.id;
    venDb.assessments.set(id, { id, vendorId: v.id, systemId: b.systemId, solutionName: link.solutionName, solutionVersion: link.solutionVersion, phase: b.phase, status: 'draft', facts, questionKeys: keys, answers: [], verifiabilityLevel: null, ownTest: null, outcome: null, allowedUses: null, assessorId: assessor, decidedAt: null, validUntil: null, opinions: [], step: 'questionnaire', decisionTaskId: null });
    for (const t of db.tasks.values()) if (t.detail.category === 'vendor_new_use' && t.detail.vendorId === v.id && t.detail.systemId === b.systemId) closeTask(t.detail.id);
    makeTask({ category: 'vendor_assessment', title: mt('Raccogliere le risposte del fornitore con i documenti'), assigneeId: assessor, dueDate: addDays(today(), 28), vendorId: v.id, systemId: b.systemId, vendorAssessmentId: id, allowedActions: ['complete'] });
    refreshConditions();
    return HttpResponse.json({ assessment: assessmentView(venDb.assessments.get(id), u), workflowId: `wf-${id}` }, { status: 201 });
  }),

  http.get(`${API}/vendor-assessments/:id`, ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const a = venDb.assessments.get(String(params.id));
    if (!a || !vendorFor(u, a.vendorId) || (u.role === 'system_owner' && sysOwner(a.systemId) !== u.id)) return notFound();
    return HttpResponse.json(assessmentView(a, u));
  }),

  http.put(`${API}/vendor-assessments/:id/answers`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const a = venDb.assessments.get(String(params.id));
    if (!a || !vendorFor(u, a.vendorId)) return notFound();
    if (!['caio', 'procurement', 'security'].includes(u.role) && u.id !== a.assessorId) return forbidden();
    if (a.status !== 'draft') return fail(409, 'ASSESSMENT_NOT_EDITABLE', mt('La verifica non è in raccolta'));
    const rows = await body(request);
    if (!Array.isArray(rows) || rows.length < 1 || rows.length > 30) return fail(400, 'VALIDATION_ERROR', mt('Servono da 1 a 30 risposte'));
    for (const r of rows) {
      if (!a.questionKeys.includes(r.questionKey)) return badField('questionKey', mt('Domanda non pertinente'));
      if (!['yes', 'partial', 'no', 'not_applicable', 'no_answer'].includes(r.answer)) return badField('answer', mt('Risposta non valida'));
      // come il server: la risposta si riscrive per intero, `evidenceDocumentId` e `note` assenti o null = nessuno
      const documentId = r.evidenceDocumentId ?? null;
      const row = { key: r.questionKey, answer: r.answer, documentId, reliability: r.reliability ?? (documentId ? 'A' : 'D'), reliabilityRationale: r.reliabilityRationale ?? null, note: r.note ?? null, by: u.id };
      a.answers = [...a.answers.filter((x: Json) => x.key !== r.questionKey), row];
    }
    refreshConditions();
    return HttpResponse.json(assessmentView(a, u));
  }),

  http.patch(`${API}/vendor-assessments/:id`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const a = venDb.assessments.get(String(params.id));
    if (!a || !vendorFor(u, a.vendorId)) return notFound();
    if (!['caio', 'procurement', 'security'].includes(u.role) && u.id !== a.assessorId) return forbidden();
    if (a.status !== 'draft') return fail(409, 'ASSESSMENT_NOT_EDITABLE', mt('La verifica non è in raccolta'));
    const b = await body(request);
    const ex = b && extra(b, ['verifiabilityLevel', 'dimensions']);
    if (!b || ex) return ex ?? fail(400, 'VALIDATION_ERROR', mt('Corpo non valido'));
    if (b.verifiabilityLevel !== undefined) a.verifiabilityLevel = b.verifiabilityLevel;
    refreshConditions();
    return HttpResponse.json(assessmentView(a, u));
  }),

  http.post(`${API}/vendor-assessments/:id/opinions`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const a = venDb.assessments.get(String(params.id));
    if (!a || !vendorFor(u, a.vendorId)) return notFound();
    if (!['security', 'compliance'].includes(u.role)) return forbidden();
    if (a.step !== 'opinions') return fail(409, 'OPINION_NOT_OPEN', mt('La verifica non è al passo dei pareri'));
    const b = await body(request);
    if (!b || !['favourable', 'favourable_with_notes', 'unfavourable'].includes(b.outcome)) return badField('outcome', mt('Esito non valido'));
    if (!validRationale(b.text)) return badField('text', mt('Scrivi almeno una frase (10 caratteri)'));
    a.opinions.push({ id: newId(), role: u.role, isDpo: u.role === 'compliance', outcome: b.outcome, text: String(b.text).trim(), authorId: u.id, createdAt: nowIso() });
    for (const t of db.tasks.values()) if (t.detail.vendorAssessmentId === a.id && t.detail.category === 'opinion' && t.detail.assigneeId === u.id) closeTask(t.detail.id);
    const stepCompleted = a.opinions.some((o: Json) => o.role === 'security');
    if (stepCompleted) {
      a.step = 'decision';
      const v = venDb.vendors.get(a.vendorId);
      const pick = USERS.find((x) => x.tenantId === u.tenantId && x.role === (v.criticality === 'high' ? 'board' : 'caio') && x.id !== a.assessorId && x.id !== sysOwner(a.systemId));
      a.decisionTaskId = makeTask({
        kind: 'decision', category: 'vendor_assessment_decision', title: mt('Decidere se la soluzione è adeguata per questo impiego'), summaryTitle: mt('Decidere se {name} è adeguato per {system}', { name: v.name, system: sysName(a.systemId) }),
        assigneeId: pick?.id ?? null, dueDate: addDays(today(), 14), vendorId: a.vendorId, systemId: a.systemId, vendorAssessmentId: a.id, assessedBy: a.assessorId,
        allowedActions: ['approve', 'approve_with_conditions', 'restrict_scope', 'reject', 'request_integration'],
        actionLabels: { approve: mt('Adeguata per questo impiego'), approve_with_conditions: mt('Adeguata con condizioni'), restrict_scope: mt('Adeguata solo per alcuni usi'), reject: mt('Non adeguata'), request_integration: mt('Rimanda alla raccolta') },
        conditions: [cond('segregation', mt('Chi decide non ha istruito la verifica né è responsabile dell’impiego'), true)],
        note: pick ? null : mt('Nessuno può decidere senza conflitto: serve un approvatore esterno.'),
      });
    }
    return HttpResponse.json({ opinionId: newId(), isDpo: u.role === 'compliance', stepCompleted }, { status: 201 });
  }),

  /* Contratti e rinnovo */
  http.get(`${API}/contracts/:id`, ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const c = venDb.contracts.get(String(params.id));
    return c && vendorFor(u, c.vendorId) ? HttpResponse.json(contractView(c, u)) : notFound();
  }),

  http.get(`${API}/contracts/:id/renewal`, ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const c = venDb.contracts.get(String(params.id));
    return c && vendorFor(u, c.vendorId) ? HttpResponse.json(renewalView(c, u)) : notFound();
  }),

  http.put(`${API}/contracts/:id/renewal`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const c = venDb.contracts.get(String(params.id));
    if (!c || !vendorFor(u, c.vendorId)) return notFound();
    if (!canManage(u)) return forbidden();
    if (c.renewalStep !== 'dossier') return fail(409, 'RENEWAL_DOSSIER_FROZEN', mt('Il fascicolo è già passato ai pareri o alla decisione'));
    const b = await body(request);
    if (!b) return fail(400, 'VALIDATION_ERROR', mt('Corpo non valido'));
    const ex = extra(b, ['proposalDocumentId', 'nonWaivable', 'noAlternativesRationale']);
    if (ex) return ex;
    for (const [k, x] of Object.entries(b.nonWaivable ?? {})) {
      if (!NON_WAIVABLE.some(([key]) => key === k)) return badField('nonWaivable', mt('Requisito sconosciuto: {key}', { key: k }));
      if (x !== 'present' && x !== 'absent') return badField('nonWaivable', mt('Valore non valido'));
    }
    c.renewal.nonWaivable = { ...c.renewal.nonWaivable, ...(b.nonWaivable ?? {}) };
    if (b.noAlternativesRationale !== undefined) c.renewal.noAlternativesRationale = b.noAlternativesRationale || null;
    refreshConditions();
    hist(c.vendorId, u, 'vendor.renewal_updated', mt('Fascicolo del rinnovo aggiornato («{title}»)', { title: c.title }));
    return HttpResponse.json(renewalView(c, u));
  }),

  /* Misure */
  http.post(`${API}/slas/measurements/import`, async ({ request }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    if (!['caio', 'security', 'procurement', 'system_owner'].includes(u.role)) return forbidden();
    let text = '';
    try {
      const f = (await request.formData()).get('file');
      text = typeof f === 'string' ? f : f ? await f.text() : '';
    } catch {
      return fail(415, 'UNSUPPORTED_MEDIA_TYPE', mt('Serve multipart/form-data'));
    }
    const lines = text.split(/\r?\n/).filter((l) => l.trim());
    const rejected: Json[] = [];
    let imported = 0;
    if (lines[0]?.replace(/;/g, ',').trim() !== 'slaId,period,vendorValue,ownValue,measuredAt,sourceNote') return HttpResponse.json({ imported: 0, rejected: [{ line: 1, reason: mt('Intestazione diversa da quella attesa') }] });
    lines.slice(1, 501).forEach((l, i) => {
      const [slaId, period, vv, ov, at, note] = l.split(/[;,]/);
      const s = venDb.slas.get(slaId);
      if (!s) return rejected.push({ line: i + 2, reason: mt('Livello non trovato') });
      if (venDb.measurements.some((x) => x.slaId === slaId && x.period === period)) return rejected.push({ line: i + 2, reason: mt('Periodo già misurato') });
      venDb.measurements.push({ id: newId(), slaId, period, vendorValue: vv ? Number(vv) : null, ownValue: ov ? Number(ov) : null, measuredAt: at, sourceNote: note ?? '', exclusionsApplied: [], disputeId: null });
      imported += 1;
    });
    return HttpResponse.json({ imported, rejected });
  }),

  http.post(`${API}/slas/:id/measurements`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const s = venDb.slas.get(String(params.id));
    const c = s ? venDb.contracts.get(s.contractId) : null;
    const v = c ? vendorFor(u, c.vendorId) : undefined;
    if (!s || !v) return notFound();
    if (!canMeasureFor(u, v)) return forbidden();
    const b = await body(request);
    if (!b) return fail(400, 'VALIDATION_ERROR', mt('Corpo non valido'));
    const ex = extra(b, MEASURE_FIELDS);
    if (ex) return ex;
    if (typeof b.period !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(b.period)) return badField('period', mt('Il periodo va scritto come AAAA-MM'));
    if (b.vendorValue == null && b.ownValue == null) return badField('ownValue', mt('Serve almeno un valore'));
    if (typeof b.measuredAt !== 'string' || Number.isNaN(Date.parse(b.measuredAt))) return badField('measuredAt', mt('Data non valida'));
    if (b.measuredAt > nowIso()) return badField('measuredAt', mt('La misura non può essere nel futuro'));
    if (typeof b.sourceNote !== 'string' || !b.sourceNote.trim()) return badField('sourceNote', mt('Indica da dove viene il valore'));
    if (Array.isArray(b.exclusionsApplied) && b.exclusionsApplied.some((e: Json) => !(s.exclusions ?? []).some((x: Json) => x.label === e.label))) return fail(400, 'EXCLUSION_NOT_IN_CONTRACT', mt('Esclusione non prevista dal contratto'), { exclusions: b.exclusionsApplied });
    if (venDb.measurements.some((x) => x.slaId === s.id && x.period === b.period)) return fail(409, 'MEASUREMENT_EXISTS', mt('Periodo già misurato'));
    const m = { id: newId(), slaId: s.id, period: b.period, vendorValue: b.vendorValue ?? null, ownValue: b.ownValue ?? null, measuredAt: b.measuredAt, sourceNote: b.sourceNote.trim(), exclusionsApplied: b.exclusionsApplied ?? [], disputeId: null };
    venDb.measurements.push(m);
    const view = measurementView(m);
    const draft = view.breach ? openDraft(u, v, c, m.id, null) : null;
    hist(v.id, u, 'vendor.sla_measured', `${mt('Misura di {period} per «{metric}»', { period: `${monthName(m.period)} ${m.period.slice(0, 4)}`, metric: s.metric })}${view.breach ? mt(', sotto soglia') : ''}`);
    refreshConditions();
    return HttpResponse.json({ measurement: measurementView(m), breach: view.breach, deviation: view.deviation, contestDueDate: view.contestDueDate, disputeDraftId: draft?.id ?? null }, { status: 201 });
  }),

  /* Problemi */
  http.post(`${API}/vendor-events`, async ({ request }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const b = await body(request);
    if (!b) return fail(400, 'VALIDATION_ERROR', mt('Corpo non valido'));
    const ex = extra(b, ['vendorId', 'systemId', 'occurredAt', 'durationMinutes', 'what', 'affected', 'becameAwareAt', 'personalDataInvolved', 'changeWithoutNotice', 'slaId', 'documentIds']);
    if (ex) return ex;
    const v = typeof b.vendorId === 'string' ? vendorFor(u, b.vendorId) : undefined;
    if (!v) return badField('vendorId', mt('Fornitore non valido'));
    if (!canMeasureFor(u, v)) return forbidden();
    if (b.systemId && !v.links.some((l: Json) => l.systemId === b.systemId)) return badField('systemId', mt('L’impiego non è servito da questo fornitore'));
    if (typeof b.what !== 'string' || b.what.trim().length < 3) return badField('what', mt('Descrivi che cosa è successo'));
    if (typeof b.occurredAt !== 'string' || Number.isNaN(Date.parse(b.occurredAt))) return badField('occurredAt', mt('Data non valida'));
    if (typeof b.changeWithoutNotice !== 'boolean') return badField('changeWithoutNotice', mt('Rispondi alla domanda sulla modifica senza preavviso'));
    if (b.documentIds !== undefined && (!Array.isArray(b.documentIds) || b.documentIds.length > 10)) return badField('documentIds', mt('Al massimo 10 allegati'));
    if (Array.isArray(b.documentIds) && b.documentIds.some((id: unknown) => typeof id !== 'string' || venDb.documents.get(id)?.vendorId !== v.id)) return badField('documentIds', mt('Allegato non valido: deve essere un documento di questo fornitore'));
    const personal = b.systemId ? db.systems.get(b.systemId)?.card?.data?.personalData !== false : false;
    if (b.systemId && personal && !['yes', 'no', 'unknown'].includes(b.personalDataInvolved)) return badField('personalDataInvolved', mt('Rispondi alla domanda sui dati personali'));
    if ((!b.systemId || !personal) && b.personalDataInvolved !== undefined) return badField('personalDataInvolved', mt('Domanda non prevista per questo impiego'));
    const aware = b.becameAwareAt ?? nowIso();
    const e = {
      id: newId(), vendorId: v.id, systemId: b.systemId ?? null, occurredAt: b.occurredAt, durationMinutes: b.durationMinutes ?? null, what: b.what.trim(), affected: b.affected ?? null, becameAwareAt: aware,
      personalDataInvolved: b.personalDataInvolved ?? null, changeWithoutNotice: b.changeWithoutNotice, slaId: b.slaId ?? null, promotedIncidentId: null,
      relevantChangeWorkflowId: b.changeWithoutNotice && b.systemId && db.systems.get(b.systemId)?.workflow?.type === 'relevant_change' ? db.systems.get(b.systemId)?.workflow?.id : null,
      contestDueDate: addDays(aware, 15), followUp: null, reportedBy: u.id, documentIds: Array.isArray(b.documentIds) ? [...new Set(b.documentIds as string[])] : [],
    };
    venDb.events.push(e);
    hist(v.id, u, 'vendor.event_reported', mt('Segnalato: {what}', { what: e.what }));
    const proposals: string[] = [];
    if (b.systemId && activeModules(u.tenantId).includes('incidents')) proposals.push('promote_to_incident');
    if (b.changeWithoutNotice && b.systemId && !e.relevantChangeWorkflowId) proposals.push('open_relevant_change');
    if (activeContract(v.id)) proposals.push('open_dispute');
    const obligations = ['yes', 'unknown'].includes(b.personalDataInvolved) ? [{ id: newId(), regime: 'gdpr_art33', status: 'to_assess', deadlineAt: new Date(Date.parse(aware) + 72 * 3_600_000).toISOString() }] : [];
    return HttpResponse.json({ event: vendorEventView(e), obligations, proposals }, { status: 201 });
  }),

  http.post(`${API}/vendor-events/:id/promote`, ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const e = venDb.events.find((x) => x.id === params.id);
    if (!e || !vendorFor(u, e.vendorId)) return notFound();
    if (!activeModules(u.tenantId).includes('incidents')) return fail(409, 'MODULE_INACTIVE', mt('Il presidio Incidenti non è attivo'), { module: 'incidents' });
    if (!e.systemId) return badField('systemId', mt('Serve un impiego'));
    if (e.promotedIncidentId) return fail(409, 'ALREADY_PROMOTED', mt('Già trasformato in incidente'));
    e.promotedIncidentId = createIncidentFromVendor(u, e.systemId, e.what, e.becameAwareAt);
    return HttpResponse.json({ incidentId: e.promotedIncidentId }, { status: 201 });
  }),

  /* Contestazioni */
  http.post(`${API}/vendor-disputes`, async ({ request }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    if (u.role !== 'procurement') return forbidden(mt('Contesta solo Procurement'));
    const b = await body(request);
    if (!b) return fail(400, 'VALIDATION_ERROR', mt('Corpo non valido'));
    const ex = extra(b, ['vendorId', 'contractId', 'slaMeasurementId', 'vendorEventId']);
    if (ex) return ex;
    const v = typeof b.vendorId === 'string' ? vendorFor(u, b.vendorId) : undefined;
    if (!v) return badField('vendorId', mt('Fornitore non valido'));
    const c = venDb.contracts.get(b.contractId);
    if (!c || c.vendorId !== v.id) return badField('contractId', mt('Contratto non valido'));
    if (!b.slaMeasurementId && !b.vendorEventId) return badField('slaMeasurementId', mt('Indica la misura o il problema'));
    const mm = b.slaMeasurementId ? venDb.measurements.find((x) => x.id === b.slaMeasurementId) : null;
    if (b.slaMeasurementId && !mm) return badField('slaMeasurementId', mt('Misura non valida'));
    if (mm && !measurementView(mm).breach) return fail(409, 'NOT_A_BREACH', mt('La misura non è una violazione'));
    if (mm?.disputeId) return fail(409, 'DISPUTE_EXISTS', mt('Contestazione già aperta'), { disputeId: mm.disputeId });
    const ev = b.vendorEventId ? venDb.events.find((x) => x.id === b.vendorEventId && x.vendorId === v.id) : null;
    if (b.vendorEventId && !ev) return badField('vendorEventId', mt('Problema non valido'));
    const d = openDraft(u, v, c, mm?.id ?? null, ev ?? null);
    return HttpResponse.json({ dispute: disputeView(d, u), workflowId: `wf-${d.id}` }, { status: 201 });
  }),

  http.get(`${API}/vendor-disputes/:id`, ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const d = venDb.disputes.get(String(params.id));
    return d && vendorFor(u, d.vendorId) ? HttpResponse.json(disputeView(d, u)) : notFound();
  }),

  http.put(`${API}/vendor-disputes/:id`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const d = venDb.disputes.get(String(params.id));
    if (!d || !vendorFor(u, d.vendorId)) return notFound();
    if (u.role !== 'procurement') return forbidden(mt('Contesta solo Procurement'));
    if (d.sentAt) return fail(409, 'DISPUTE_ALREADY_SENT', mt('Contestazione già inviata'));
    const b = await body(request);
    if (!b) return fail(400, 'VALIDATION_ERROR', mt('Corpo non valido'));
    const ex = extra(b, DISPUTE_FIELDS);
    if (ex) return ex;
    if (typeof b.fact !== 'string' || b.fact.trim().length < 10) return badField('fact', mt('Descrivi il fatto (almeno 10 caratteri)'));
    if (!Array.isArray(b.evidenceDocumentIds) || b.evidenceDocumentIds.length < 1 || b.evidenceDocumentIds.length > 20) return badField('evidenceDocumentIds', mt('Serve almeno una prova'));
    if (b.evidenceDocumentIds.some((id: string) => venDb.documents.get(id)?.vendorId !== d.vendorId)) return badField('evidenceDocumentIds', mt('Documento non valido'));
    if (typeof b.clauseRef !== 'string' || !b.clauseRef.trim()) return badField('clauseRef', mt('Indica la clausola'));
    if (typeof b.effect !== 'string' || b.effect.trim().length < 5) return badField('effect', mt('Descrivi l’effetto (almeno 5 caratteri)'));
    if (!Array.isArray(b.requests) || b.requests.length < 1 || b.requests.some((r: string) => !REQUESTS.includes(r))) return badField('requests', mt('Scegli almeno una richiesta'));
    if (typeof b.requestDueDate !== 'string' || b.requestDueDate < today()) return badField('requestDueDate', mt('Il termine per la risposta non può essere passato'));
    Object.assign(d, { fact: b.fact.trim(), evidenceDocumentIds: b.evidenceDocumentIds, clauseRef: b.clauseRef.trim(), effect: b.effect.trim(), requests: b.requests, requestDueDate: b.requestDueDate, penaltyAmount: b.penaltyAmount ?? null });
    return HttpResponse.json(disputeView(d, u));
  }),

  http.get(`${API}/vendor-disputes/:id/letter`, ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const d = venDb.disputes.get(String(params.id));
    if (!d || !vendorFor(u, d.vendorId)) return notFound();
    if (u.role === 'board') return forbidden();
    const v = venDb.vendors.get(d.vendorId);
    const REQ: Record<string, string> = { restore: mt('il ripristino del livello concordato'), remediation_plan: mt('un piano di rientro con scadenze'), penalty: mt('l’applicazione della penale prevista'), cause_report: mt('una relazione sulle cause'), written_reply: mt('una risposta scritta') };
    const docs = d.evidenceDocumentIds.map((id: string) => venDb.documents.get(id)?.title).filter(Boolean).join('; ');
    const text = [
      mt('Oggetto: contestazione {code} · {title}', { code: d.code, title: venDb.contracts.get(d.contractId)?.title ?? '' }),
      '',
      mt('Spett.le {name},', { name: v.legalName ?? v.name }),
      '',
      mt('Fatto. {text}', { text: d.fact }),
      mt('Prove. {text}', { text: docs }),
      mt('Clausola. {text}', { text: d.clauseRef }),
      mt('Effetto. {text}', { text: d.effect }),
      d.requestDueDate ? mt('Richiesta. Chiediamo {list} entro il {date}.', { list: d.requests.map((r: string) => REQ[r]).join(', '), date: fmtFull(d.requestDueDate) }) : mt('Richiesta. Chiediamo {list}.', { list: d.requests.map((r: string) => REQ[r]).join(', ') }),
      '',
      mt('Distinti saluti'),
    ].join('\n');
    return HttpResponse.json({ text, disclaimer: mt('Modello della piattaforma, non un testo legale: rileggilo prima di inviarlo.') });
  }),

  http.post(`${API}/vendor-disputes/:id/send`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const d = venDb.disputes.get(String(params.id));
    if (!d || !vendorFor(u, d.vendorId)) return notFound();
    if (u.role !== 'procurement') return forbidden(mt('Contesta solo Procurement'));
    if (d.sentAt) return fail(409, 'DISPUTE_ALREADY_SENT', mt('Contestazione già inviata'));
    const b = await body(request);
    if (!b || typeof b.sentAt !== 'string' || Number.isNaN(Date.parse(b.sentAt))) return badField('sentAt', mt('Indica quando l’hai inviata'));
    if (Date.parse(b.sentAt) > Date.now() + 60_000) return badField('sentAt', mt('L’invio non può essere nel futuro'));
    if (d.createdAt && Date.parse(b.sentAt) < Date.parse(d.createdAt) - 5 * 60_000) return badField('sentAt', mt('L’invio non può essere anteriore alla registrazione della contestazione'), { createdAt: d.createdAt });
    if (typeof b.sentChannel !== 'string' || !b.sentChannel.trim()) return badField('sentChannel', mt('Indica come l’hai inviata'));
    const unmet: Json[] = [];
    if (!(d.fact && d.evidenceDocumentIds.length && d.clauseRef && d.effect && d.requests.length)) unmet.push({ key: 'five_elements', label: mt('Fatto, prove, clausola, effetto e richiesta compilati'), detail: null });
    if (!d.evidenceDocumentIds.some((id: string) => ['own', 'mixed'].includes(venDb.documents.get(id)?.provenance))) unmet.push({ key: 'own_evidence', label: mt('Almeno una prova non proveniente dal solo rendiconto del fornitore'), detail: null });
    if (unmet.length) return fail(409, 'GATE_NOT_SATISFIED', mt('Condizioni non soddisfatte'), { unmet });
    const sentLate = b.sentAt.slice(0, 10) > d.contestDeadline;
    Object.assign(d, { sentAt: b.sentAt, sentChannel: b.sentChannel.trim(), sentLate, status: 'sent' });
    hist(d.vendorId, u, 'vendor.dispute_sent', `${mt('Inviata la contestazione {code} via {channel}', { code: d.code, channel: d.sentChannel })}${sentLate ? mt(' (oltre il termine)') : ''}`);
    const t = disputeTask(d);
    closeTask(t?.detail.id);
    makeTask({ category: 'vendor_dispute', title: mt('Registrare la risposta del fornitore'), assigneeId: venDb.vendors.get(d.vendorId).relationshipOwnerId, dueDate: d.requestDueDate, vendorId: d.vendorId, vendorDisputeId: d.id, contractId: d.contractId, allowedActions: ['complete'] });
    return HttpResponse.json({ sentLate });
  }),

  http.post(`${API}/vendor-disputes/:id/reply`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const d = venDb.disputes.get(String(params.id));
    if (!d || !vendorFor(u, d.vendorId)) return notFound();
    if (u.role !== 'procurement') return forbidden(mt('Registra le risposte solo Procurement'));
    if (!d.sentAt) return fail(409, 'DISPUTE_NOT_SENT', mt('Contestazione non inviata'));
    if (d.vendorReplyAt) return fail(409, 'REPLY_EXISTS', mt('Risposta già registrata'));
    const b = await body(request);
    if (!b || typeof b.receivedAt !== 'string') return badField('receivedAt', mt('Indica quando è arrivata'));
    if (typeof b.summary !== 'string' || b.summary.trim().length < 5) return badField('summary', mt('Riassumi la risposta'));
    Object.assign(d, { vendorReplyAt: b.receivedAt, vendorReplySummary: b.summary.trim(), status: 'replied' });
    closeTask(disputeTask(d)?.detail.id);
    makeTask({ category: 'vendor_dispute', title: mt('Decidere penale e piano di rientro'), assigneeId: venDb.vendors.get(d.vendorId).relationshipOwnerId, dueDate: addDays(today(), 14), vendorId: d.vendorId, vendorDisputeId: d.id, contractId: d.contractId, allowedActions: ['complete'] });
    return HttpResponse.json({ ok: true });
  }),

  http.post(`${API}/vendor-disputes/:id/penalty`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const d = venDb.disputes.get(String(params.id));
    if (!d || !vendorFor(u, d.vendorId)) return notFound();
    if (u.role !== 'procurement') return forbidden(mt('Propone la decisione sulla penale solo Procurement'));
    if (!d.sentAt) return fail(409, 'DISPUTE_NOT_SENT', mt('Contestazione non inviata'));
    const b = await body(request);
    if (!b || !['applied', 'waived', 'not_provided'].includes(b.decision)) return badField('decision', mt('Scelta non valida'));
    if (d.penaltyWaiverStatus === 'pending' && b.decision !== 'applied') return fail(409, 'PENALTY_WAIVER_PENDING', mt('Rinuncia in attesa'));
    if (d.penaltyDecision && !(d.penaltyDecision === 'waived' && ['rejected', 'lapsed'].includes(d.penaltyWaiverStatus))) return fail(409, 'PENALTY_DECIDED', mt('Penale già decisa'));
    if (!validRationale(b.rationale)) return badField('rationale', mt('La motivazione deve avere almeno 10 caratteri'));
    if (b.decision === 'not_provided' && (d.requests.includes('penalty') || (d.penaltyAmount ?? 0) > 0)) return fail(409, 'PENALTY_PROVIDED', mt('La contestazione chiede la penale: si applica, oppure si propone la rinuncia, che decide il CAIO'), { penaltyAmount: d.penaltyAmount });
    if (b.decision === 'waived') {
      const v = venDb.vendors.get(d.vendorId);
      const caio = USERS.find((x) => x.tenantId === u.tenantId && x.role === 'caio' && x.id !== v.relationshipOwnerId);
      const taskId = makeTask({
        kind: 'decision', category: 'penalty_waiver', title: mt('Decidere la rinuncia alla penale'), summaryTitle: mt('Rinuncia alla penale per {name}', { name: v.name }), assigneeId: caio?.id ?? null, dueDate: addDays(today(), 10),
        vendorId: v.id, vendorDisputeId: d.id, contractId: d.contractId, allowedActions: ['approve', 'reject'], assessedBy: u.id, waitingFor: [u.id],
        actionLabels: { approve: mt('Approva la rinuncia alla penale'), reject: mt('Respingi: la penale va decisa') }, facts: [{ label: mt('Motivo della proposta'), value: String(b.rationale).trim() }],
      });
      Object.assign(d, { penaltyWaiverStatus: 'pending', penaltyWaiverTaskId: taskId });
      return HttpResponse.json({ taskId }, { status: 202 });
    }
    if (d.penaltyWaiverStatus === 'pending' && b.decision === 'applied') {
      // 0.9.6: applicare la penale supera la rinuncia in attesa
      const t = d.penaltyWaiverTaskId ? db.tasks.get(d.penaltyWaiverTaskId) : null;
      if (t && t.detail.status === 'open') Object.assign(t.detail, { status: 'cancelled', outcome: 'superseded', completedAt: nowIso() });
      d.penaltyWaiverStatus = 'superseded';
    }
    d.penaltyDecision = b.decision;
    return HttpResponse.json({ penaltyDecision: b.decision });
  }),

  http.post(`${API}/vendor-disputes/:id/remediation-plan`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const d = venDb.disputes.get(String(params.id));
    if (!d || !vendorFor(u, d.vendorId)) return notFound();
    if (u.role !== 'procurement') return forbidden(mt('Apre i piani solo Procurement'));
    if (!d.sentAt) return fail(409, 'DISPUTE_NOT_SENT', mt('Contestazione non inviata'));
    if (d.plan) return fail(409, 'PLAN_EXISTS', mt('Piano già aperto'));
    if (!d.requests.includes('remediation_plan')) return badField('requests', mt('Nella contestazione non è stato chiesto un piano di rientro'));
    const b = await body(request);
    if (!b) return fail(400, 'VALIDATION_ERROR', mt('Corpo non valido'));
    if (typeof b.finalDueDate !== 'string' || b.finalDueDate <= today()) return badField('finalDueDate', mt('Il termine finale deve essere futuro'));
    if (!Number.isInteger(b.maxExtensions) || b.maxExtensions < 0 || b.maxExtensions > 5) return badField('maxExtensions', mt('Da 0 a 5 proroghe'));
    if (!['caio', 'board'].includes(b.escalationOnExhaust)) return badField('escalationOnExhaust', mt('Scegli a chi si sale'));
    if (typeof b.vendorContact !== 'string' || !b.vendorContact.trim()) return badField('vendorContact', mt('Indica il referente del fornitore'));
    const ref = USERS.find((x) => x.id === b.internalReferentId && x.tenantId === u.tenantId);
    if (!ref) return badField('internalReferentId', mt('Scegli il referente interno'));
    if (!Array.isArray(b.actions) || b.actions.length < 1) return badField('actions', mt('Serve almeno un’azione'));
    for (const a of b.actions) if (!a.title || !a.closureCriterion || !a.dueDate || a.dueDate > b.finalDueDate) return badField('actions', mt('Ogni azione ha titolo, criterio di chiusura e scadenza entro il termine finale'));
    d.plan = { id: newId(), openedAt: nowIso(), finalDueDate: b.finalDueDate, currentDueDate: b.finalDueDate, maxExtensions: b.maxExtensions, extensionsUsed: 0, escalationOnExhaust: b.escalationOnExhaust, vendorContact: b.vendorContact.trim(), internalReferentId: ref.id, status: 'on_time', escalationTaskId: null, termsLocked: true, extensions: [] };
    d.actions = b.actions.map((a: Json, i: number) => ({ id: newId(), code: `AZ-2026-${String(900 + i)}`, title: a.title, status: 'open', dueDate: a.dueDate, executorParty: 'vendor', ownerName: ref.name, verifierName: null }));
    return HttpResponse.json({ plan: d.plan, actionIds: d.actions.map((a: Json) => a.id) }, { status: 201 });
  }),

  http.post(`${API}/remediation-plans/:id/extensions`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const d = [...venDb.disputes.values()].find((x) => x.plan?.id === params.id);
    if (!d || !vendorFor(u, d.vendorId)) return notFound();
    if (u.role !== 'procurement') return forbidden(mt('Concede le proroghe solo Procurement'));
    const b = await body(request);
    if (!b || typeof b.newDueDate !== 'string') return badField('newDueDate', mt('Indica la nuova scadenza'));
    if (!validRationale(b.rationale)) return badField('rationale', mt('La motivazione deve avere almeno 10 caratteri'));
    const p = d.plan;
    const maxDue = planMaxDue(p);
    if (b.newDueDate > maxDue) return badField('newDueDate', mt('La proroga non può andare oltre il {date}', { date: maxDue }), { finalDueDate: p.finalDueDate, maxDueDate: maxDue });
    if (p.extensionsUsed >= p.maxExtensions) {
      const to = USERS.find((x) => x.tenantId === u.tenantId && x.role === p.escalationOnExhaust);
      p.status = 'extensions_exhausted';
      p.escalationTaskId ??= makeTask({ kind: 'decision', category: 'plan_escalation', title: mt('Decidere se proseguire il rientro o avviare l’uscita'), assigneeId: to?.id ?? null, dueDate: addDays(today(), 10), vendorId: d.vendorId, vendorDisputeId: d.id, allowedActions: ['approve', 'reject'], actionLabels: { approve: mt('Prosegui il rientro'), reject: mt('Avvia l’uscita') } });
      return fail(409, 'EXTENSIONS_EXHAUSTED', mt('Proroghe esaurite'), { escalationTaskId: p.escalationTaskId, escalationTo: p.escalationOnExhaust });
    }
    p.extensionsUsed += 1;
    p.currentDueDate = b.newDueDate > p.currentDueDate ? b.newDueDate : p.currentDueDate;
    p.status = 'extended';
    p.extensions.push({ id: newId(), actionId: b.actionId ?? null, fromDate: p.finalDueDate, newDueDate: b.newDueDate, rationale: b.rationale.trim(), grantedByName: u.name, createdAt: nowIso() });
    return HttpResponse.json({ plan: { ...p, internalReferentName: name(p.internalReferentId) } });
  }),

  http.get(`${API}/vendor-documents/:id/file`, ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const d = venDb.documents.get(String(params.id));
    if (!d || !vendorFor(u, d.vendorId)) return notFound();
    if (u.role === 'board') return forbidden();
    if (!canSeeDoc(u, d)) return fail(404, 'NOT_FOUND', mt('Documento non trovato'));
    return new HttpResponse(mt('Contenuto di esempio di «{title}» (modalità senza backend).', { title: d.title }), { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': 'attachment; filename="documento.txt"', 'X-Document-SHA256': d.sha256 } });
  }),

  /* ---------- 0.9.2 Parte 2: contratti, clausole, accordo sui dati, livelli, prova su nostri casi ---------- */

  http.post(`${API}/contracts`, async ({ request }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    if (!canManage(u)) return forbidden(mt('Registrano i contratti Procurement o il CAIO'));
    const b = await body(request);
    if (!b || typeof b !== 'object') return fail(400, 'VALIDATION_ERROR', mt('Corpo non valido'));
    const ex = extra(b, ['vendorId', 'title', 'reference', 'startDate', 'endDate', 'noticeDeadline', 'autoRenew', 'documentId']);
    if (ex) return ex;
    const v = typeof b.vendorId === 'string' ? vendorFor(u, b.vendorId) : undefined;
    if (!v) return badField('vendorId', mt('Fornitore non valido'));
    const bad = contractCheck(b, v, true);
    if (bad) return bad;
    const id = newId();
    venDb.contracts.set(id, {
      id, vendorId: v.id, title: b.title.trim(), reference: b.reference ?? null, startDate: b.startDate, endDate: b.endDate, noticeDeadline: b.noticeDeadline ?? null, autoRenew: b.autoRenew,
      status: 'active', documentId: b.documentId ?? null, renewalWorkflowId: null, renewalStep: null, clauses: [], dpa: null, renewal: { nonWaivable: {}, proposalDocumentId: null, noAlternativesRationale: null },
    });
    const c = venDb.contracts.get(id);
    // come maybeStartRenewal: se la finestra di preparazione è già aperta il rinnovo parte subito
    if (prepStart(c) <= today()) {
      c.renewalWorkflowId = `wf-renewal-${id}`;
      c.renewalStep = 'dossier';
      makeTask({ category: 'vendor_renewal', title: mt('Preparare il fascicolo del rinnovo: storico, misure, alternative'), assigneeId: v.relationshipOwnerId, dueDate: prepDue(c), vendorId: v.id, contractId: id, allowedActions: ['complete'] });
      refreshConditions();
    }
    hist(v.id, u, 'vendor.contract_created', mt('Registrato il contratto «{title}»', { title: c.title }));
    return HttpResponse.json(contractView(c, u), { status: 201 });
  }),

  http.patch(`${API}/contracts/:id`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const c = venDb.contracts.get(String(params.id));
    const v = c ? vendorFor(u, c.vendorId) : undefined;
    if (!c || !v) return notFound();
    if (!canManage(u)) return forbidden(mt('Modificano i contratti Procurement o il CAIO'));
    const b = await body(request);
    if (!b || typeof b !== 'object') return fail(400, 'VALIDATION_ERROR', mt('Corpo non valido'));
    const ex = extra(b, ['title', 'reference', 'startDate', 'endDate', 'noticeDeadline', 'autoRenew', 'documentId', 'status']);
    if (ex) return ex;
    if (b.status !== undefined && !['active', 'terminated'].includes(b.status)) return badField('status', mt('Stato non valido'));
    const merged = { ...c, ...b };
    const bad = contractCheck(merged, v, false);
    if (bad) return bad;
    const changed = Object.keys(b).filter((k) => c[k] !== b[k]);
    Object.assign(c, b);
    if (changed.length) hist(v.id, u, 'vendor.contract_updated', mt('{title}: modificati {fields}', { title: c.title, fields: changed.join(', ') }));
    return HttpResponse.json(contractView(c, u));
  }),

  http.put(`${API}/contracts/:id/clauses`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const c = venDb.contracts.get(String(params.id));
    const v = c ? vendorFor(u, c.vendorId) : undefined;
    if (!c || !v) return notFound();
    if (!canManage(u)) return forbidden(mt('Registrano le clausole Procurement o il CAIO'));
    const rows = await body(request);
    if (!Array.isArray(rows) || rows.length < 1 || rows.length > 7) return fail(400, 'VALIDATION_ERROR', mt('Da 1 a 7 clausole'), { field: 'clauses' });
    const usable = usableSlasOf(c.id);
    for (const it of rows) {
      const ex = extra(it ?? {}, ['family', 'present', 'numericTerms', 'articleRef', 'enforceable', 'enforceableRationale', 'lastExercisedAt', 'note']);
      if (ex) return ex;
      if (it.family === 'liability_insurance') return badField('family', mt('La famiglia «Responsabilità e assicurazione» si usa solo in modalità enterprise'));
      if (!CLAUSE_LABEL[it.family]) return badField('family', mt('Famiglia non valida'));
      if (!['yes', 'partial', 'no', 'unknown'].includes(it.present)) return badField('present', mt('Valore non valido'));
      if (it.numericTerms != null && (typeof it.numericTerms !== 'object' || Object.entries(it.numericTerms).some(([k, x]) => k.length > 60 || !(typeof x === 'number' || (typeof x === 'string' && x.length <= 200))))) return badField('numericTerms', mt('Termini non validi'));
      if (it.lastExercisedAt && it.lastExercisedAt > today()) return badField('lastExercisedAt', mt('L’ultimo esercizio del diritto non può essere nel futuro'));
      const proposed = proposeEnforceable(it.family, it.present, it.numericTerms ?? null, usable);
      const enforceable = it.enforceable ?? proposed;
      if (enforceable !== proposed && (typeof it.enforceableRationale !== 'string' || it.enforceableRationale.trim().length < 10)) {
        return badField('enforceableRationale', mt('Esigibilità diversa da quella proposta ({proposed}) per «{family}»: indica la motivazione', { proposed: proposed ? mt('esigibile') : mt('non esigibile'), family: it.family }), { family: it.family, proposed });
      }
    }
    for (const it of rows) {
      const proposed = proposeEnforceable(it.family, it.present, it.numericTerms ?? null, usable);
      const enforceable = it.enforceable ?? proposed;
      const row = { family: it.family, present: it.present, numericTerms: it.numericTerms ?? null, articleRef: it.articleRef ?? null, enforceable, enforceableRationale: enforceable !== proposed ? it.enforceableRationale.trim() : null, lastExercisedAt: it.lastExercisedAt ?? null, note: it.note ?? null };
      c.clauses = [...c.clauses.filter((x: Json) => x.family !== it.family), row];
    }
    hist(v.id, u, 'vendor.clauses_updated', mtp('{title}: aggiornata {count} clausola|{title}: aggiornate {count} clausole', rows.length, { title: c.title }), rows.map((r: Json) => r.enforceableRationale).filter(Boolean).join(' · ') || null);
    return HttpResponse.json({ clauses: clausesOf(c, v) });
  }),

  http.put(`${API}/contracts/:id/dpa`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const c = venDb.contracts.get(String(params.id));
    const v = c ? vendorFor(u, c.vendorId) : undefined;
    if (!c || !v) return notFound();
    if (!canManage(u)) return forbidden(mt('Registrano l’accordo Procurement o il CAIO'));
    const b = await body(request);
    if (!b || typeof b !== 'object') return fail(400, 'VALIDATION_ERROR', mt('Corpo non valido'));
    const ex = extra(b, ['signedAt', 'documentId', 'art28Items', 'noTrainingOnOurData', 'breachNoticeHours', 'subprocessorNoticeDays', 'objectionRight', 'transfers', 'subprocessors']);
    if (ex) return ex;
    if (typeof b.signedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(b.signedAt)) return badField('signedAt', mt('Data non valida'));
    if (b.signedAt > today()) return badField('signedAt', mt('La data di firma non può essere nel futuro'));
    if (typeof b.documentId !== 'string' || venDb.documents.get(b.documentId)?.vendorId !== v.id) return badField('documentId', mt('Documento non valido: deve essere un documento di questo fornitore'));
    const letters = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
    if (!b.art28Items || typeof b.art28Items !== 'object' || Object.entries(b.art28Items).some(([k, x]) => !letters.includes(k) || !['yes', 'no', 'partial'].includes(x as string))) return badField('art28Items', mt('Lettere dell’art. 28 non valide'));
    if (!['yes', 'no', 'unknown'].includes(b.noTrainingOnOurData)) return badField('noTrainingOnOurData', mt('Valore non valido'));
    if (b.breachNoticeHours != null && (!Number.isInteger(b.breachNoticeHours) || b.breachNoticeHours < 0 || b.breachNoticeHours > 8760)) return badField('breachNoticeHours', mt('Ore non valide'));
    if (b.subprocessorNoticeDays != null && (!Number.isInteger(b.subprocessorNoticeDays) || b.subprocessorNoticeDays < 0 || b.subprocessorNoticeDays > 365)) return badField('subprocessorNoticeDays', mt('Giorni non validi'));
    const iso2 = (x: unknown) => typeof x === 'string' && /^[A-Z]{2}$/.test(x);
    if (b.transfers !== undefined && (!Array.isArray(b.transfers) || b.transfers.length > 30 || b.transfers.some((t: Json) => !iso2(t.country) || !['adequacy', 'scc', 'bcr', 'derogation'].includes(t.mechanism) || typeof t.impactAssessmentDone !== 'boolean'))) return badField('transfers', mt('Trasferimenti non validi'));
    if (b.subprocessors !== undefined && (!Array.isArray(b.subprocessors) || b.subprocessors.length > 50 || b.subprocessors.some((x: Json) => !x.name || !x.service || !iso2(x.country) || Object.keys(x).some((k) => !['name', 'service', 'country', 'notifiedAt'].includes(k))))) return badField('subprocessors', mt('Sub-fornitori non validi'));
    c.dpa = {
      id: c.dpa?.id ?? newId(), signedAt: b.signedAt, documentId: b.documentId, art28Items: b.art28Items, noTrainingOnOurData: b.noTrainingOnOurData, breachNoticeHours: b.breachNoticeHours ?? null,
      subprocessorNoticeDays: b.subprocessorNoticeDays ?? null, objectionRight: b.objectionRight ?? null, transfers: b.transfers ?? [],
      subprocessors: (b.subprocessors ?? []).map((x: Json) => ({ id: newId(), name: x.name, service: x.service, country: x.country, notifiedAt: x.notifiedAt ?? null })),
    };
    hist(v.id, u, 'vendor.dpa_updated', mt('Registrato l’accordo sul trattamento dei dati (firmato il {date})', { date: fmtFull(b.signedAt) }));
    const view = dpaView(c)!;
    return HttpResponse.json({ dpa: view, warnings: view.warnings });
  }),

  http.post(`${API}/contracts/:id/dpa/use-as-evidence`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const c = venDb.contracts.get(String(params.id));
    const v = c ? vendorFor(u, c.vendorId) : undefined;
    if (!c || !v) return notFound();
    if (!['caio', 'procurement', 'compliance'].includes(u.role)) return forbidden(mt('Usano l’accordo come prova Procurement, Compliance o il CAIO'));
    const b = await body(request);
    const ex = b && extra(b, ['systemIds']);
    if (!b || ex) return ex ?? fail(400, 'VALIDATION_ERROR', mt('Corpo non valido'));
    if (!Array.isArray(b.systemIds) || b.systemIds.length < 1 || b.systemIds.length > 50) return badField('systemIds', mt('Scegli da 1 a 50 impieghi'));
    if (!c.dpa) return fail(409, 'DPA_MISSING', mt('Il contratto non ha un accordo sul trattamento dei dati'));
    for (const sid of b.systemIds) {
      if (!v.links.some((l: Json) => l.systemId === sid)) return badField('systemIds', mt('L’impiego {name} non è servito da questo fornitore', { name: sysName(sid) ?? sid }));
      if (db.systems.get(sid)?.card?.data?.personalData === false) return badField('systemIds', mt('{name} non tratta dati personali: il controllo dell’art. 28 non c’è', { name: sysName(sid) }));
    }
    const evidenceIds = b.systemIds.map(() => newId());
    hist(v.id, u, 'vendor.dpa_used_as_evidence', mt('Accordo sul trattamento dei dati usato come prova per {list}', { list: b.systemIds.map((x: string) => sysName(x)).join(', ') }));
    return HttpResponse.json({ evidenceIds }, { status: 201 });
  }),

  http.post(`${API}/contracts/:id/slas`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const c = venDb.contracts.get(String(params.id));
    const v = c ? vendorFor(u, c.vendorId) : undefined;
    if (!c || !v) return notFound();
    if (!canManage(u)) return forbidden(mt('Registrano i livelli di servizio Procurement o il CAIO'));
    const b = await body(request);
    if (!b || typeof b !== 'object') return fail(400, 'VALIDATION_ERROR', mt('Corpo non valido'));
    const bad = slaCheck(b, v, false);
    if (bad) return bad;
    const id = newId();
    venDb.slas.set(id, { id, contractId: c.id, systemId: b.systemId ?? null, family: b.family, metric: b.metric.trim(), definition: b.definition ?? null, threshold: b.threshold ?? null, method: b.method ?? null, sourceType: b.sourceType, window: b.window ?? null, exclusions: b.exclusions === undefined ? null : b.exclusions, consequence: b.consequence ?? null, contestDeadlineDays: b.contestDeadlineDays ?? null, decadenceDays: b.decadenceDays ?? null, active: true });
    const sv = slaView(venDb.slas.get(id));
    hist(v.id, u, 'vendor.sla_created', mt('Nuovo livello di servizio «{metric}»', { metric: sv.metric }));
    refreshConditions();
    return HttpResponse.json({ sla: rawSla(venDb.slas.get(id)), usable: sv.usable, badge: { ...sv.badge, missing: slaMissing(venDb.slas.get(id)) } }, { status: 201 });
  }),

  http.patch(`${API}/slas/:id`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const s = venDb.slas.get(String(params.id));
    const c = s ? venDb.contracts.get(s.contractId) : null;
    const v = c ? vendorFor(u, c.vendorId) : undefined;
    if (!s || !v) return notFound();
    if (!canManage(u)) return forbidden(mt('Modificano i livelli di servizio Procurement o il CAIO'));
    const b = await body(request);
    if (!b || typeof b !== 'object') return fail(400, 'VALIDATION_ERROR', mt('Corpo non valido'));
    const bad = slaCheck(b, v, true);
    if (bad) return bad;
    Object.assign(s, b);
    if (typeof b.metric === 'string') s.metric = b.metric.trim();
    const sv = slaView(s);
    hist(v.id, u, 'vendor.sla_updated', `${mt('Modificato il livello di servizio «{metric}»', { metric: s.metric })}${b.active === false ? mt(' (non più in uso)') : ''}`);
    refreshConditions();
    return HttpResponse.json({ sla: rawSla(s), usable: sv.usable, badge: { ...sv.badge, missing: slaMissing(s) } });
  }),

  http.post(`${API}/vendor-assessments/:id/documents`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const a = venDb.assessments.get(String(params.id));
    const v = a ? vendorFor(u, a.vendorId) : undefined;
    if (!a || !v) return notFound();
    if (!canUpload(u, v)) return forbidden();
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return fail(415, 'UNSUPPORTED_MEDIA_TYPE', mt('Serve multipart/form-data'));
    }
    return storeUpload(form, u, v, 'assessment', a.id);
  }),

  http.put(`${API}/vendor-assessments/:id/own-test/criteria`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const a = venDb.assessments.get(String(params.id));
    if (!a || !vendorFor(u, a.vendorId)) return notFound();
    if (!canOwnTest(u, a)) return forbidden(mt('La prova la preparano chi istruisce la verifica o il responsabile dell’impiego'));
    if (['decided', 'superseded'].includes(a.status)) return fail(409, 'ASSESSMENT_NOT_EDITABLE', mt('La verifica è chiusa'));
    if (a.ownTest?.criteriaFrozenAt) return fail(409, 'CRITERIA_FROZEN', mt('I criteri sono già bloccati: si fissano prima di vedere i risultati e non si cambiano'));
    const b = await body(request);
    const ex = b && extra(b, ['criteria']);
    if (!b || ex) return ex ?? fail(400, 'VALIDATION_ERROR', mt('Corpo non valido'));
    if (!Array.isArray(b.criteria) || b.criteria.length < 1 || b.criteria.length > 20) return badField('criteria', mt('Da 1 a 20 criteri'));
    for (const c of b.criteria) {
      const ex2 = extra(c ?? {}, ['metric', 'numerator', 'denominator', 'segment', 'threshold']);
      if (ex2) return ex2;
      if (!c.metric || !c.numerator || !c.denominator || !c.segment) return badField('criteria', mt('Ogni criterio ha grandezza, numeratore, denominatore e casi'));
      if (!c.threshold || typeof c.threshold.value !== 'number' || !['min', 'max'].includes(c.threshold.direction) || Object.keys(c.threshold).some((k) => !['value', 'direction', 'unit'].includes(k))) return badField('criteria', mt('Soglia non valida'));
    }
    a.ownTest = { ...(a.ownTest ?? { criteriaFrozenAt: null, resultsAt: null, reopenedAt: null, versionTested: null, documentId: null, results: [] }), criteria: b.criteria.map((c: Json, i: number) => ({ ...c, key: `c${i + 1}` })) };
    hist(a.vendorId, u, 'vendor.own_test_criteria', mt('Prova su nostri casi per {system}: {n} criteri', { system: sysName(a.systemId), n: b.criteria.length }));
    return HttpResponse.json({ ownTest: a.ownTest });
  }),

  http.post(`${API}/vendor-assessments/:id/own-test/criteria/freeze`, ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const a = venDb.assessments.get(String(params.id));
    if (!a || !vendorFor(u, a.vendorId)) return notFound();
    if (!canOwnTest(u, a)) return forbidden(mt('La prova la preparano chi istruisce la verifica o il responsabile dell’impiego'));
    if (['decided', 'superseded'].includes(a.status)) return fail(409, 'ASSESSMENT_NOT_EDITABLE', mt('La verifica è chiusa'));
    if (a.ownTest?.criteriaFrozenAt) return fail(409, 'CRITERIA_FROZEN', mt('I criteri sono già bloccati'));
    if (!a.ownTest?.criteria?.length) return badField('criteria', mt('Prima fissa almeno un criterio'));
    a.ownTest.criteriaFrozenAt = nowIso();
    hist(a.vendorId, u, 'vendor.own_test_frozen', mt('Prova su nostri casi: criteri bloccati prima dei risultati'));
    return HttpResponse.json({ ownTest: a.ownTest });
  }),

  http.post(`${API}/vendor-assessments/:id/own-test/results`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const a = venDb.assessments.get(String(params.id));
    if (!a || !vendorFor(u, a.vendorId)) return notFound();
    if (!canOwnTest(u, a)) return forbidden(mt('La prova la preparano chi istruisce la verifica o il responsabile dell’impiego'));
    const t = a.ownTest;
    if (!t?.criteriaFrozenAt) return fail(409, 'CRITERIA_NOT_FROZEN', mt('Blocca i criteri prima di caricare i risultati: così la prova non si adatta all’esito'));
    if (a.status !== 'draft') return fail(409, 'ASSESSMENT_NOT_EDITABLE', mt('La verifica non è in raccolta'));
    if (t.resultsAt && !(t.reopenedAt && t.reopenedAt > t.resultsAt)) return fail(409, 'OWN_TEST_RESULTS_RECORDED', mt('I risultati della prova sono già registrati'));
    const b = await body(request);
    const ex = b && extra(b, ['versionTested', 'documentId', 'results']);
    if (!b || ex) return ex ?? fail(400, 'VALIDATION_ERROR', mt('Corpo non valido'));
    if (typeof b.versionTested !== 'string' || !b.versionTested.trim()) return badField('versionTested', mt('Indica la versione provata'));
    if (typeof b.documentId !== 'string' || venDb.documents.get(b.documentId)?.vendorId !== a.vendorId) return badField('documentId', mt('Documento non valido'));
    if (!Array.isArray(b.results) || b.results.length < 1 || b.results.length > 20) return badField('results', mt('Da 1 a 20 risultati'));
    const results = [];
    for (const r of b.results) {
      const c = t.criteria.find((x: Json) => x.key === r.criterion);
      if (!c) return badField('results', mt('Criterio «{key}» sconosciuto', { key: r.criterion }), { allowed: t.criteria.map((x: Json) => x.key) });
      if (typeof r.value !== 'number') return badField('results', mt('Valore non valido'));
      results.push({ criterion: r.criterion, value: r.value, passed: c.threshold.direction === 'min' ? r.value >= c.threshold.value : r.value <= c.threshold.value });
    }
    Object.assign(t, { versionTested: b.versionTested.trim(), documentId: b.documentId, results, resultsAt: nowIso() });
    const warnings = a.solutionVersion && a.solutionVersion !== t.versionTested ? [mt('Versione provata ({tested}) diversa da quella in uso ({inUse}): la prova va ripetuta sulla versione in uso', { tested: t.versionTested, inUse: a.solutionVersion })] : [];
    hist(a.vendorId, u, 'vendor.own_test_results', mt('Prova su nostri casi: {passed} criteri superati su {total}', { passed: results.filter((r) => r.passed).length, total: results.length }));
    refreshConditions();
    return HttpResponse.json({ ownTest: t, warnings }, { status: 201 });
  }),
];
