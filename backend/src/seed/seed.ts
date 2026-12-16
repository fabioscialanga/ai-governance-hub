/**
 * Seed di sviluppo: due tenant sintetici.
 * - "Alfa S.p.A." riproduce le schermate dei mockup (docs/design/*.html), con il registro per IMPIEGHI
 *   (decisione U1), gli obblighi calcolati dal catalogo `docs/analisi/tassonomia.json` per ruolo e categoria
 *   AI Act (U2) e i presidi attivati per tenant (U12).
 * - "Beta S.r.l." serve a verificare l'isolamento e ha presidi attivi diversi.
 * Tutti i numeri (score, componenti, obblighi, stati) sono CALCOLATI da questi dati.
 * Va eseguito con l'utente proprietario dello schema (bypassa RLS) su un database appena migrato.
 */
import pg from 'pg';
import { and, eq, ne, sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import * as schema from '../db/schema.js';
import {
  aiSystems,
  applications,
  auditEvents,
  controls,
  evidence,
  evidenceTypes,
  governanceSnapshots,
  proposals,
  requirements,
  roleQualifications,
  systemRequirements,
  tasks,
  tenantModules,
  tenants,
  users,
  workflowDefinitions,
  workflowInstances,
} from '../db/schema.js';
import type { EvidenceStorage } from '../storage/storage.js';
import { BUILTIN_DEFINITIONS } from '../workflow/definitions.js';
import { parseDefinition } from '../workflow/engine.js';
import { scoreFrom } from '../domain/governance.js';
import { evaluateSystem } from '../domain/applicability.js';
import { installCatalog, type InternalPolicy } from '../catalog/install.js';
import { loadTaxonomy } from '../catalog/taxonomy.js';
import { SEED_LOADED_ACTION } from './seed-mark.js';
import { addMonths, today } from '../util/dates.js';
import { APPLICATION, fid, PROPOSAL, SYSTEM, TASK, TENANT, USER, WORKFLOW } from './ids.js';
import { seedWizardDemo } from './wizard-demo.js';
import { seedIncidentsDemo } from './incidents.js'; // MVP2 tappa 1
import { seedMvp3 } from '../mvp3/seed.js'; // MVP3
import { shortNameOf } from '../domain/short-name.js';

type Db = NodePgDatabase<typeof schema>;
const at = (d: string, hh = 10) => new Date(d.length > 10 ? d : `${d}T${String(hh).padStart(2, '0')}:00:00Z`);

// ------------------------------------------------------------------ policy interne dei tenant

/** Le righe "Policy interna §4/§6" dei mockup sono requisiti INTERNAL_POLICY del tenant (doc 02 §4.8). */
const IN_SCOPE = { fact: 'classification.aiActCategory', op: 'neq', value: 'out_of_scope' } as const;
const INTERNAL_POLICIES: InternalPolicy[] = [
  {
    code: 'POL-4',
    reference: 'Policy interna §4',
    title: 'Sorveglianza umana',
    summary: 'Ogni impiego nel perimetro ha una revisione umana a campione degli esiti, registrata.',
    category: 'human_oversight',
    applicability: IN_SCOPE,
    control: { code: 'CTL-POL4-01', title: 'Revisione a campione degli esiti', defaultOwnerRole: 'system_owner', evidenceType: 'EVT-OVERSIGHT-LOG' },
  },
  {
    code: 'POL-6',
    reference: 'Policy interna §6',
    title: 'Monitoraggio della qualità',
    summary: 'Test periodico della qualità degli esiti su casi campione.',
    category: 'monitoring',
    applicability: IN_SCOPE,
    control: { code: 'CTL-POL6-01', title: 'Test mensile su casi campione', defaultOwnerRole: 'system_owner', evidenceType: 'EVT-TEST-REPORT' },
  },
];

// ------------------------------------------------------------------ tipi

type EvSpec = {
  title: string;
  uploadedBy?: string;
  uploadedAt: string;
  status: 'submitted' | 'approved' | 'rejected';
  reviewedBy?: string;
  reviewerLabel?: string;
  reviewedAt?: string;
  validUntil?: string | null;
  evidenceDate?: string;
  note?: string;
  submittedSummary?: string;
  approvedSummary?: string;
};
/** override per codice di requisito: elenco di versioni, oppure 'none' (nessuna evidenza) */
type EvidencePlan = Record<string, EvSpec[] | 'none'>;

type Facts = Record<string, boolean | string | null>;

type ImpSpec = {
  id: string;
  code: string;
  name: string;
  description: string;
  applicationId?: string;
  lifecycleStatus: 'pilot' | 'onboarding' | 'active';
  pilotEndsOn?: string;
  riskLevel: 'high' | 'medium' | 'low';
  aiActCategory: string;
  highRiskRoute?: string;
  annexIIIPoint?: string;
  classStatus: 'proposed' | 'confirmed';
  aiActRoles: string[] | null;
  roleVerifiedAt: string | null;
  personalData: boolean | null;
  specialCategories?: boolean | null;
  facts: Facts;
  ownerId: string;
  createdAt: string;
  createdBy: string;
  fields?: Partial<typeof aiSystems.$inferInsert>;
  evidence?: EvidencePlan;
  controlOwners?: Record<string, string | null>;
  controlExtras?: Record<string, { expectedEvidence?: string; gapNote?: string; dueDate?: string }>;
  confirmedBy?: string;
  confirmedAt?: string;
};

/** Profilo con tutti i fatti noti a `false` salvo diversa indicazione (un fatto `null` resta ignoto). */
const facts = (over: Facts = {}): Facts => ({
  gdprRole: 'controller',
  interactsWithNaturalPersons: false,
  generatesSyntheticContent: false,
  generatesDeepfake: false,
  publishesTextPublicInterest: false,
  emotionRecognitionOrBiometricCategorisation: false,
  affectsNaturalPersons: false,
  solelyAutomatedDecisionLegalEffects: false,
  profiling: false,
  usedInWorkplace: false,
  deployerControlsInputData: false,
  logsUnderTenantControl: true,
  criminalData: false,
  largeScale: false,
  systematicMonitoringPublicArea: false,
  thirdCountryTransfer: false,
  usesExternalProcessor: false,
  dpiaScreeningHighRisk: false,
  isGpaiModelProvider: false,
  ...over,
});

type PendingEvent = typeof auditEvents.$inferInsert;

class SeedContext {
  events: PendingEvent[] = [];
  controlIds = new Map<string, string>(); // `${systemId}:${templateCode}`
  evidenceIds = new Map<string, string>(); // `${systemId}:${title}`
  userInfo = new Map<string, { name: string; role: string; tenantId: string }>();
  constructor(
    public db: Db,
    public storage: EvidenceStorage,
  ) {}

  event(tenantId: string, actorId: string | null, e: Omit<PendingEvent, 'tenantId' | 'actorId' | 'actorName' | 'actorRole' | 'authMethod'>) {
    const u = actorId ? this.userInfo.get(actorId) : null;
    this.events.push({ ...e, tenantId, actorId, actorName: u?.name ?? 'Sistema', actorRole: u?.role ?? null, authMethod: 'seed' });
  }
  firstOfRole(tenantId: string, role: string): string | null {
    const all = [...this.userInfo.entries()].filter(([, u]) => u.tenantId === tenantId && u.role === role).sort((a, b) => a[1].name.localeCompare(b[1].name));
    return all[0]?.[0] ?? null;
  }
}

// ------------------------------------------------------------------ tenant, persone, applicativi

/**
 * Giro 29: le organizzazioni dimostrative partono con il «Governo rigoroso degli accessi» ACCESO (i dati e le prove dei
 * giri 19–28 lo usano). `SEED_STRICT_ACCESS=off` le carica nella modalità predefinita del prodotto (spenta).
 */
const SEED_STRICT = process.env.SEED_STRICT_ACCESS !== 'off';

const TENANTS = [
  {
    id: TENANT.alfa,
    name: 'Alfa S.p.A.',
    expectedAiSystems: 17,
    perimeterNote: 'popolazione attesa dal censimento del 1 ottobre 2026',
    isPublicBody: false,
    providesPublicServices: false,
    employeeCountBand: 'gte_250',
    // MVP 2: Alfa lavora in modalità enterprise (chiusure verificate dall'Auditor), Beta in light
    governanceMode: 'enterprise',
    strictAccessGovernance: SEED_STRICT,
  },
  {
    id: TENANT.beta,
    name: 'Beta S.r.l.',
    expectedAiSystems: 4,
    perimeterNote: 'popolazione attesa dal censimento del 15 settembre 2026',
    isPublicBody: false,
    providesPublicServices: false,
    employeeCountBand: '50_249',
    strictAccessGovernance: SEED_STRICT,
  },
];

/** Presidi attivi oltre a quelli sempre attivi (registro, classificazione, evidenze). */
const ACTIVE_MODULES: Record<string, string[]> = {
  [TENANT.alfa]: ['change_management', 'incidents', 'shadow_ai', 'vendors', 'board_reporting', 'people', 'navigator', 'wizard'],
  [TENANT.beta]: ['change_management', 'navigator', 'wizard'],
};

const USERS: { id: string; tenantId: string; name: string; email: string; role: any; jobTitle: string }[] = [
  { id: USER.fserra, tenantId: TENANT.alfa, name: 'Franco Serra', email: 'franco.serra@alfa.example', role: 'caio', jobTitle: 'Chief AI Officer' },
  { id: USER.laura, tenantId: TENANT.alfa, name: 'Laura Conti', email: 'laura.conti@alfa.example', role: 'compliance', jobTitle: 'Compliance' },
  { id: USER.marco, tenantId: TENANT.alfa, name: 'Marco Rinaldi', email: 'marco.rinaldi@alfa.example', role: 'system_owner', jobTitle: 'System owner' },
  { id: USER.giulia, tenantId: TENANT.alfa, name: 'Giulia Moretti', email: 'giulia.moretti@alfa.example', role: 'system_owner', jobTitle: 'System owner' },
  { id: USER.sara, tenantId: TENANT.alfa, name: 'Sara Vitale', email: 'sara.vitale@alfa.example', role: 'system_owner', jobTitle: 'System owner' },
  { id: USER.paolo, tenantId: TENANT.alfa, name: 'Paolo Greco', email: 'paolo.greco@alfa.example', role: 'security', jobTitle: 'Security' },
  { id: USER.chiara, tenantId: TENANT.alfa, name: 'Chiara Bassi', email: 'chiara.bassi@alfa.example', role: 'procurement', jobTitle: 'Procurement' },
  { id: USER.elena, tenantId: TENANT.alfa, name: 'Elena Marchi', email: 'elena.marchi@alfa.example', role: 'auditor', jobTitle: 'Internal audit' },
  { id: USER.davide, tenantId: TENANT.alfa, name: 'Davide Ruggiero', email: 'davide.ruggiero@alfa.example', role: 'hr', jobTitle: 'HR / Learning' },
  { id: USER.roberto, tenantId: TENANT.alfa, name: 'Roberto Lombardi', email: 'roberto.lombardi@alfa.example', role: 'board', jobTitle: 'Consigliere delegato' },
  { id: USER.teresa, tenantId: TENANT.alfa, name: 'Teresa Neri', email: 'teresa.neri@alfa.example', role: 'hr', jobTitle: 'HR / Persone' },
  { id: USER.anna, tenantId: TENANT.beta, name: 'Anna Ricci', email: 'anna.ricci@beta.example', role: 'caio', jobTitle: 'Responsabile AI' },
  { id: USER.luca, tenantId: TENANT.beta, name: 'Luca Bianchi', email: 'luca.bianchi@beta.example', role: 'system_owner', jobTitle: 'System owner' },
  { id: USER.marta, tenantId: TENANT.beta, name: 'Marta Gallo', email: 'marta.gallo@beta.example', role: 'compliance', jobTitle: 'Compliance' },
  { id: USER.stefano, tenantId: TENANT.beta, name: 'Stefano Fontana', email: 'stefano.fontana@beta.example', role: 'security', jobTitle: 'Security' },
  { id: USER.irene, tenantId: TENANT.beta, name: 'Irene Costa', email: 'irene.costa@beta.example', role: 'procurement', jobTitle: 'Procurement' },
  { id: USER.nicola, tenantId: TENANT.beta, name: 'Nicola Serra', email: 'nicola.serra@beta.example', role: 'auditor', jobTitle: 'Internal audit' },
  { id: USER.valeria, tenantId: TENANT.beta, name: 'Valeria Longo', email: 'valeria.longo@beta.example', role: 'hr', jobTitle: 'HR' },
  { id: USER.franco, tenantId: TENANT.beta, name: 'Franco De Luca', email: 'franco.deluca@beta.example', role: 'board', jobTitle: 'Amministratore' },
];

const APPLICATIONS = [
  { id: APPLICATION.smartHub, tenantId: TENANT.alfa, name: 'SmartHub', vendorName: 'Sviluppo interno su Altavela AI', description: 'Piattaforma interna di assistenti su documenti aziendali.' },
  { id: APPLICATION.hrTechSuite, tenantId: TENANT.alfa, name: 'HR Tech Suite', vendorName: 'HR Tech S.r.l.', description: 'Suite SaaS per la gestione del personale con funzioni di AI.' },
  { id: APPLICATION.cirroluxModelli, tenantId: TENANT.alfa, name: 'Cirrolux Modelli (tenant aziendale)', vendorName: 'Cirrolux', description: 'Servizi di modelli generativi usati da più impieghi.' },
  { id: APPLICATION.betaAltavela, tenantId: TENANT.beta, name: 'Assistente clienti', vendorName: 'Altavela AI', description: null },
];

// ------------------------------------------------------------------ evidenze

const ok = (title: string, uploadedAt: string, reviewedAt: string, extra: Partial<EvSpec> = {}): EvSpec => ({
  title,
  uploadedAt,
  status: 'approved',
  reviewedAt,
  ...extra,
});
const submitted = (title: string, uploadedAt: string, extra: Partial<EvSpec> = {}): EvSpec => ({ title, uploadedAt, status: 'submitted', ...extra });

// ------------------------------------------------------------------ impieghi di Alfa

function alfaImpieghi(): ImpSpec[] {
  const L = USER.laura;
  const list: ImpSpec[] = [
    {
      id: SYSTEM.smartHub,
      code: '014',
      name: 'SmartHub Assist',
      description: 'Assistente per la ricerca e la sintesi di informazioni aziendali da documenti interni, policy e procedure.',
      applicationId: APPLICATION.smartHub,
      lifecycleStatus: 'onboarding',
      riskLevel: 'medium',
      aiActCategory: 'transparency_only',
      classStatus: 'proposed',
      // sviluppato in casa sul modello di Altavela e messo in servizio con il nome del tenant: fornitore e utilizzatore
      aiActRoles: ['provider', 'deployer'],
      roleVerifiedAt: '2026-11-05',
      personalData: true,
      // lo screening DPIA non è ancora stato fatto: GDPR art. 35 resta "da determinare" (doc 02 §5)
      facts: facts({ interactsWithNaturalPersons: true, generatesSyntheticContent: true, usesExternalProcessor: true, dpiaScreeningHighRisk: null }),
      ownerId: USER.fserra,
      createdAt: '2026-10-20',
      createdBy: USER.fserra,
      confirmedBy: L,
      confirmedAt: '2026-11-05',
      fields: {
        businessOwner: 'Direzione Operations',
        purpose: 'Ricerca e sintesi di informazioni da documenti interni, policy e procedure',
        process: 'Supporto alla consultazione documentale interna',
        intendedUsers: 'Dipendenti delle funzioni di staff',
        estimatedUsers: 120,
        impactedPersons: 'Dipendenti che consultano le risposte',
        supportedDecisions: 'Nessuna decisione su persone: supporto informativo',
        autonomyLevel: 'Suggerimento con revisione umana',
        systemType: 'AI generativa (LLM)',
        providerName: 'Altavela AI',
        modelName: 'Altavela Grande',
        modelVersion: '2.1',
        usesRag: true,
        usesAgents: false,
        hosting: 'Cloud UE del fornitore',
        dependencies: ['Repository documentale interno', 'Single sign-on aziendale'],
        dataCategories: ['Documenti interni', 'Dati identificativi dei dipendenti'],
        dataSources: ['Intranet', 'Archivio policy e procedure'],
        legalBasis: 'Legittimo interesse (art. 6.1.f GDPR)',
        retention: 'Log conversazioni 90 giorni',
        dataLocation: 'Unione europea',
        transfers: 'Nessun trasferimento extra UE dichiarato',
        criticality: 'Media',
      },
      controlOwners: { 'CTL-POL4-01': USER.giulia },
      controlExtras: {
        'CTL-POL4-01': { expectedEvidence: 'Registro degli interventi', gapNote: 'Procedura definita, nessuna registrazione' },
        'CTL-GDPR-DPIA-01': { dueDate: '2026-12-15' },
      },
      evidence: {
        'AIA-50-1': [ok('Schermata interfaccia v2.1', '2026-11-12', '2026-11-14', { evidenceDate: '2026-11-12' })],
        'GDPR-28': [
          ok('DPA Altavela AI v1.0 firmato', '2026-03-03', '2026-03-10', {
            uploadedBy: USER.chiara,
            reviewedBy: L,
            reviewerLabel: 'DPO',
            evidenceDate: '2026-03-03',
            validUntil: '2027-06-30',
          }),
        ],
        'POL-6': [ok('Report test novembre 2026', '2026-11-25', '2026-11-27', { evidenceDate: '2026-11-25', approvedSummary: 'Report test novembre approvato' })],
        'AIA-4': [
          submitted('Registro qualificazioni', '2026-11-26', {
            uploadedBy: USER.davide,
            note: '96 di 120 utenti verificati',
            submittedSummary: 'Qualificazioni inviate in revisione',
          }),
        ],
        'BASE-2': [submitted('Nota di classificazione (proposta)', '2026-11-05', { uploadedBy: L })],
        'BASE-3': [submitted('Valutazione del rischio v1.2', '2026-11-14', { submittedSummary: 'Valutazione del rischio v1.2 firmata' })],
        'POL-4': 'none',
      },
    },
    {
      id: SYSTEM.analisiDocumenti,
      code: '013',
      name: 'Analisi Documenti',
      description: 'Estrazione e classificazione di clausole da documenti contrattuali e amministrativi.',
      applicationId: APPLICATION.cirroluxModelli,
      lifecycleStatus: 'active',
      // rischio ORGANIZZATIVO alto; per l'AI Act non è ad alto rischio (nessun punto dell'Allegato III)
      riskLevel: 'high',
      aiActCategory: 'minimal',
      classStatus: 'confirmed',
      aiActRoles: ['deployer'],
      roleVerifiedAt: '2026-11-12',
      personalData: true,
      facts: facts({ usesExternalProcessor: true, dpiaScreeningHighRisk: true, thirdCountryTransfer: false }),
      ownerId: USER.marco,
      createdAt: '2024-09-15',
      createdBy: USER.marco,
      confirmedBy: L,
      confirmedAt: '2024-10-01',
      fields: {
        businessOwner: 'Ufficio legale',
        purpose: 'Analisi e classificazione di clausole contrattuali',
        process: 'Revisione dei contratti con i fornitori',
        estimatedUsers: 35,
        systemType: 'AI generativa (LLM)',
        providerName: 'Lumenra',
        modelName: 'Lumen',
        modelVersion: 'versione di novembre 2026',
        autonomyLevel: 'Suggerimento con doppia validazione',
        dataCategories: ['Documenti contrattuali', 'Dati di contatto delle controparti'],
        hosting: 'Cloud UE (Cirrolux)',
        activationDate: '2024-11-25',
        lastReviewDate: '2025-12-03',
      },
      controlOwners: { 'CTL-POL4-01': USER.marco },
      evidence: {
        'GDPR-35': [ok('DPIA v1.0', '2024-10-28', '2024-11-05', { evidenceDate: '2024-10-28' })],
        'POL-6': [
          ok('Report qualità ottobre 2026', '2026-10-20', '2026-10-24'),
          ok('Report dei test su 200 documenti rappresentativi', '2026-11-24', '2026-11-25', { evidenceDate: '2026-11-24' }),
        ],
        'POL-4': [ok('Registro doppia validazione Q3 2026', '2026-10-05', '2026-10-09')],
        'BASE-3': [
          ok('Valutazione del rischio v1.2', '2025-12-01', '2025-12-03', { validUntil: '2026-12-03' }),
          submitted('Valutazione del rischio v1.3', '2026-11-26', { evidenceDate: '2026-11-26', submittedSummary: 'Valutazione del rischio v1.3 firmata dall’owner' }),
        ],
      },
    },
    {
      id: SYSTEM.selezioneCv,
      code: '011',
      name: 'Selezione CV',
      description: 'Pre-selezione e ordinamento delle candidature per le posizioni aperte.',
      applicationId: APPLICATION.hrTechSuite,
      lifecycleStatus: 'active',
      riskLevel: 'medium',
      // proposta di Compliance: alto rischio, Allegato III punto 4(a) (selezione del personale), da confermare
      aiActCategory: 'high_risk',
      highRiskRoute: 'annex_iii',
      annexIIIPoint: '4a',
      classStatus: 'proposed',
      aiActRoles: ['deployer'],
      roleVerifiedAt: '2026-11-20',
      personalData: true,
      facts: facts({
        affectsNaturalPersons: true,
        profiling: true,
        usesExternalProcessor: true,
        deployerControlsInputData: true,
        dpiaScreeningHighRisk: true,
      }),
      ownerId: USER.giulia,
      createdAt: '2025-11-10',
      createdBy: USER.giulia,
      fields: {
        systemType: 'Classificazione e ranking',
        providerName: 'HR Tech S.r.l.',
        purpose: 'Supporto allo screening delle candidature',
        autonomyLevel: 'Decisione assistita su persone',
        dataCategories: ['Curriculum vitae', 'Dati dei candidati'],
        estimatedUsers: 12,
        impactedPersons: 'Candidati',
      },
      evidence: {
        'POL-4': [ok('Registro interventi recruiter Q3', '2026-10-02', '2026-10-06')],
        'BASE-2': [submitted('Nota di classificazione: alto rischio (All. III, 4a)', '2026-11-20', { uploadedBy: L })],
      },
    },
    {
      id: SYSTEM.risposteHr,
      code: '009',
      name: 'Risposte HR ai dipendenti',
      description: 'Assistente della HR Tech Suite che risponde alle domande dei dipendenti su ferie, permessi e procedure.',
      applicationId: APPLICATION.hrTechSuite,
      lifecycleStatus: 'active',
      riskLevel: 'medium',
      // stesso applicativo di Selezione CV, inquadramento diverso: rischio minimo
      aiActCategory: 'minimal',
      classStatus: 'confirmed',
      aiActRoles: ['deployer'],
      roleVerifiedAt: '2026-06-10',
      personalData: true,
      facts: facts({ interactsWithNaturalPersons: true, usesExternalProcessor: true, usedInWorkplace: true }),
      ownerId: USER.giulia,
      createdAt: '2026-05-10',
      createdBy: USER.giulia,
      fields: { systemType: 'Chatbot', providerName: 'HR Tech S.r.l.', purpose: 'Risposte alle domande dei dipendenti su istituti contrattuali', dataCategories: ['Dati anagrafici dei dipendenti'] },
    },
    {
      id: SYSTEM.supportoClienti,
      code: '012',
      name: 'Supporto Clienti',
      description: 'Assistente conversazionale per le richieste di primo livello dei clienti.',
      applicationId: APPLICATION.cirroluxModelli,
      lifecycleStatus: 'active',
      riskLevel: 'low',
      aiActCategory: 'transparency_only',
      classStatus: 'confirmed',
      aiActRoles: ['provider', 'deployer'],
      roleVerifiedAt: '2026-01-10',
      personalData: true,
      facts: facts({ interactsWithNaturalPersons: true, generatesSyntheticContent: true, usesExternalProcessor: true }),
      ownerId: USER.laura,
      createdAt: '2025-06-01',
      createdBy: USER.laura,
      fields: {
        systemType: 'Chatbot',
        providerName: 'Cirrolux Cloud',
        purpose: 'Risposte di primo livello ai clienti',
        dataCategories: ['Dati di contatto dei clienti', 'Storico richieste'],
        estimatedUsers: 5000,
      },
      evidence: {
        'AIA-50-1': [ok('Messaggio di benvenuto con avviso AI', '2026-02-01', '2026-02-03', { reviewedBy: USER.paolo })],
        'POL-4': [submitted('Registro interventi ottobre 2026', '2026-11-20', { reviewerLabel: 'Security' })],
      },
    },
    {
      id: SYSTEM.forecastVendite,
      code: '010',
      name: 'Forecast Vendite',
      description: 'Previsione delle vendite mensili per area commerciale.',
      lifecycleStatus: 'active',
      riskLevel: 'low',
      aiActCategory: 'minimal',
      classStatus: 'confirmed',
      aiActRoles: ['provider', 'deployer'],
      roleVerifiedAt: '2026-03-01',
      personalData: false,
      facts: facts({ gdprRole: 'none' }),
      ownerId: USER.sara,
      createdAt: '2025-03-01',
      createdBy: USER.sara,
      fields: { systemType: 'Modello predittivo', providerName: 'Sviluppo interno', purpose: 'Pianificazione commerciale', dataCategories: ['Dati di vendita aggregati'] },
    },
    {
      id: SYSTEM.sistema007,
      code: '007',
      name: 'Scoring affidabilità clienti',
      description: 'Valutazione dell’affidabilità creditizia dei clienti per le dilazioni di pagamento (dati sintetici).',
      lifecycleStatus: 'active',
      riskLevel: 'high',
      // alto rischio Allegato III punto 5(b) (merito creditizio): obblighi del deployer in vigore dal 2 dicembre 2027
      aiActCategory: 'high_risk',
      highRiskRoute: 'annex_iii',
      annexIIIPoint: '5b',
      classStatus: 'confirmed',
      aiActRoles: ['deployer'],
      roleVerifiedAt: '2026-09-15',
      personalData: true,
      facts: facts({
        affectsNaturalPersons: true,
        profiling: true,
        deployerControlsInputData: true,
        usesExternalProcessor: true,
        dpiaScreeningHighRisk: true,
      }),
      ownerId: USER.marco,
      createdAt: '2025-08-15',
      createdBy: USER.marco,
      fields: { systemType: 'Modello predittivo', providerName: 'CreditTech S.p.A.', purpose: 'Valutazione del merito creditizio dei clienti', dataCategories: ['Dati finanziari dei clienti'] },
      evidence: {
        'AIA-26-4': [ok('Verifica dei dati di input v1', '2026-06-01', '2026-06-08'), ok('Verifica dei dati di input v2', '2026-11-16', '2026-11-18')],
        'BASE-3': [ok('Valutazione del rischio v1', '2025-11-01', '2025-11-05', { validUntil: '2026-11-05' }), ok('Valutazione del rischio v2', '2026-11-17', '2026-11-20', { validUntil: '2027-11-20' })],
      },
    },
    {
      id: SYSTEM.sistema008Pilot,
      code: '008',
      name: 'Sintesi riunioni (sperimentazione)',
      description: 'Sperimentazione di un assistente che riassume le riunioni interne registrate.',
      applicationId: APPLICATION.cirroluxModelli,
      lifecycleStatus: 'pilot',
      pilotEndsOn: '2027-01-31',
      riskLevel: 'low',
      aiActCategory: 'minimal',
      classStatus: 'proposed',
      // ruolo non ancora accertato e fornitore dei servizi non chiarito: fatti da chiarire
      aiActRoles: null,
      roleVerifiedAt: null,
      personalData: true,
      facts: facts({ interactsWithNaturalPersons: true, usesExternalProcessor: null }),
      ownerId: USER.sara,
      createdAt: '2026-11-03',
      createdBy: USER.sara,
      fields: { systemType: 'AI generativa (LLM)', providerName: 'Da definire', purpose: 'Riassunto delle riunioni interne', dataCategories: ['Registrazioni delle riunioni'] },
      evidence: { 'BASE-2': [submitted('Nota di classificazione (bozza)', '2026-11-04', { uploadedBy: L })], 'BASE-3': 'none' },
    },
  ];

  // Impieghi di esempio 001–006 (nei mockup "dati di esempio"): obblighi coperti, salvo le scadenze indicate.
  const placeholders: { n: number; risk: 'medium' | 'low'; owner: string; personal: boolean }[] = [
    { n: 1, risk: 'low', owner: USER.sara, personal: false },
    { n: 2, risk: 'low', owner: USER.giulia, personal: false },
    { n: 3, risk: 'medium', owner: USER.marco, personal: true },
    { n: 4, risk: 'low', owner: USER.sara, personal: false },
    { n: 5, risk: 'low', owner: USER.giulia, personal: false },
    { n: 6, risk: 'medium', owner: USER.marco, personal: true },
  ];
  for (const p of placeholders) {
    const code = `00${p.n}`;
    const plan: EvidencePlan = {};
    if (p.n === 1) plan['POL-4'] = [ok('Registro interventi CANARY-ALFA-7f3c', '2026-10-05', '2026-10-12')];
    if (p.n === 6) plan['POL-6'] = [ok('Test dei controlli', '2026-06-15', '2026-06-23', { validUntil: '2026-12-23' })];
    list.push({
      id: fid('3', p.n),
      code,
      // audit-0.10.3 (voce 14): nomi brevi veri, non segnaposto
      name: ['Smistamento richieste', 'Riassunto riunioni', 'Previsione scorte', 'Traduzione documenti', 'Ricerca interna', 'Analisi reclami'][p.n - 1],
      description: p.n === 1 ? 'Impiego di esempio CANARY-ALFA-7f3c (dati sintetici).' : 'Impiego di esempio (dati sintetici).',
      lifecycleStatus: 'active',
      riskLevel: p.risk,
      aiActCategory: 'minimal',
      classStatus: 'confirmed',
      aiActRoles: ['deployer'],
      roleVerifiedAt: '2026-04-01',
      personalData: p.personal,
      facts: facts(p.personal ? { usesExternalProcessor: true } : { gdprRole: 'none' }),
      ownerId: p.owner,
      createdAt: `2025-0${1 + (p.n % 9)}-15`,
      createdBy: p.owner,
      fields: { systemType: 'Modello predittivo', providerName: 'Sviluppo interno' },
      evidence: plan,
    });
  }
  return list;
}

function betaImpieghi(): ImpSpec[] {
  return [
    {
      id: SYSTEM.betaRotte,
      code: '001',
      name: 'Ottimizzazione Rotte CANARY-BETA-91d2',
      description: 'Pianificazione delle rotte di consegna (dati sintetici, canarino del tenant Beta).',
      lifecycleStatus: 'active',
      riskLevel: 'low',
      aiActCategory: 'minimal',
      classStatus: 'confirmed',
      aiActRoles: ['provider', 'deployer'],
      roleVerifiedAt: '2026-02-01',
      personalData: false,
      facts: facts({ gdprRole: 'none' }),
      ownerId: USER.luca,
      createdAt: '2025-05-01',
      createdBy: USER.luca,
      fields: { systemType: 'Ottimizzazione', providerName: 'Sviluppo interno' },
      evidence: { 'POL-4': [ok('Registro revisioni rotte CANARY-BETA-91d2', '2026-10-01', '2026-10-04')] },
    },
    {
      id: SYSTEM.betaChatbot,
      code: '002',
      name: 'Chatbot Spedizioni',
      description: 'Assistente per lo stato delle spedizioni.',
      applicationId: APPLICATION.betaAltavela,
      lifecycleStatus: 'active',
      riskLevel: 'medium',
      aiActCategory: 'transparency_only',
      classStatus: 'confirmed',
      aiActRoles: ['provider', 'deployer'],
      roleVerifiedAt: '2026-09-01',
      personalData: true,
      facts: facts({ interactsWithNaturalPersons: true, generatesSyntheticContent: true, usesExternalProcessor: true, dpiaScreeningHighRisk: true }),
      ownerId: USER.luca,
      createdAt: '2025-09-01',
      createdBy: USER.luca,
      fields: { systemType: 'Chatbot', providerName: 'Altavela AI', modelName: 'Altavela Piccolo', dataCategories: ['Dati di contatto dei clienti'] },
      evidence: {
        'GDPR-35': [ok('DPIA Chatbot v1', '2025-08-20', '2025-08-28'), submitted('DPIA Chatbot v2', '2026-11-21', { evidenceDate: '2026-11-21' })],
        'POL-6': [ok('Test risposte settembre', '2026-10-01', '2026-10-02'), submitted('Report test dopo il cambio modello', '2026-11-20', { evidenceDate: '2026-11-20' })],
        'BASE-3': [ok('Valutazione del rischio v1', '2025-09-01', '2025-09-05', { validUntil: '2027-09-05' }), submitted('Valutazione del rischio v2', '2026-11-19', { uploadedBy: USER.anna, evidenceDate: '2026-11-19' })],
      },
    },
  ];
}

// ------------------------------------------------------------------ inserimento

function hash(s: string): number {
  let h = 0;
  for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h;
}

/**
 * Evidenza predefinita per un obbligo in vigore: caricata dall'owner del controllo, approvata da Compliance
 * (o Security se l'autore è Compliance), con date anteriori al 25 ottobre 2026 così che le approvazioni
 * successive alla fotografia di ottobre siano solo quelle dichiarate esplicitamente.
 */
function defaultEvidence(code: string, name: string, req: string, controlTitle: string, months: number | null): EvSpec {
  const h = hash(`${code}:${req}`);
  // tipi a validità breve (3–6 mesi): ottobre; gli altri tra aprile e settembre
  const month = months !== null && months <= 6 ? 10 : 4 + (h % 6);
  const day = 1 + (h % 15);
  const d = `2026-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const r = `2026-${String(month).padStart(2, '0')}-${String(day + 5).padStart(2, '0')}`;
  return ok(`${controlTitle} (${name})`, d, r);
}

async function insertImpiego(sc: SeedContext, tenantId: string, s: ImpSpec) {
  const { db } = sc;
  const { aiActRoles, personalData, specialCategories, ...rest } = s;
  await db.insert(aiSystems).values({
    id: s.id,
    tenantId,
    code: s.code,
    name: s.name,
    shortName: shortNameOf(s.name), // giro 18 (voce 14)
    description: s.description,
    applicationId: s.applicationId ?? null,
    lifecycleStatus: s.lifecycleStatus,
    pilotEndsOn: s.pilotEndsOn ?? null,
    pilotStartedOn: s.lifecycleStatus === 'pilot' ? s.createdAt : null,
    riskLevel: s.riskLevel,
    aiActCategory: s.aiActCategory as any,
    highRiskRoute: s.highRiskRoute ?? null,
    annexIIIPoint: s.annexIIIPoint ?? null,
    art25RoleShift: false,
    aiActClassStatus: s.classStatus,
    aiActRoles,
    roleVerifiedAt: s.roleVerifiedAt,
    personalData,
    specialCategories: specialCategories ?? false,
    profile: Object.fromEntries(Object.entries(s.facts).filter(([, v]) => v !== null)),
    ownerId: s.ownerId,
    createdAt: at(s.createdAt),
    updatedAt: at(s.createdAt),
    ...rest.fields,
  });
  sc.event(tenantId, s.createdBy, {
    action: 'system.created',
    entityType: 'ai_system',
    entityId: s.id,
    systemId: s.id,
    summary: `Censito l'impiego ${s.code} · ${s.name}`,
    occurredAt: at(s.createdAt, 9),
    after: { code: s.code, name: s.name },
  });

  // obblighi calcolati dal catalogo (stesso motore usato dall'API)
  const ev = await evaluateSystem(db, tenantId, s.id, null, {
    confirmedBy: s.confirmedBy ?? null,
    confirmedAt: s.confirmedAt ? at(s.confirmedAt) : null,
    silent: true,
  });
  sc.event(tenantId, s.confirmedBy ?? s.createdBy, {
    action: 'applicability.evaluated',
    entityType: 'ai_system',
    entityId: s.id,
    systemId: s.id,
    summary: `Obblighi calcolati per ${s.name}: ${ev.applicable} applicabili, ${ev.undetermined} da determinare`,
    occurredAt: at(s.confirmedAt ?? s.createdAt, 11),
    after: { added: ev.added, openFacts: ev.openFacts },
  });

  // proprietari ed extra dei controlli
  for (const [tpl, owner] of Object.entries(s.controlOwners ?? {})) {
    await db
      .update(controls)
      .set({ ownerId: owner, ownerLabel: null })
      .where(and(eq(controls.tenantId, tenantId), eq(controls.systemId, s.id), eq(controls.templateCode, tpl)));
  }
  for (const [tpl, extra] of Object.entries(s.controlExtras ?? {})) {
    await db
      .update(controls)
      .set(extra)
      .where(and(eq(controls.tenantId, tenantId), eq(controls.systemId, s.id), eq(controls.templateCode, tpl)));
  }

  // evidenze: piano esplicito, altrimenti una evidenza approvata per ogni obbligo applicabile e in vigore
  const rows = await db
    .select({ sr: systemRequirements, req: requirements })
    .from(systemRequirements)
    .innerJoin(requirements, eq(requirements.id, systemRequirements.requirementId))
    .where(and(eq(systemRequirements.systemId, s.id), ne(systemRequirements.applicability, 'not_applicable')));
  const ctrls = await db.select().from(controls).where(and(eq(controls.tenantId, tenantId), eq(controls.systemId, s.id)));
  const types = await db.select().from(evidenceTypes).where(eq(evidenceTypes.tenantId, tenantId));
  const done = new Set<string>();
  const ref = today();
  for (const { sr, req } of rows.sort((a, b) => a.sr.position - b.sr.position)) {
    const tpl = req.controlCodes[0];
    const ctrl = ctrls.find((c) => c.templateCode === tpl);
    if (!ctrl) continue;
    sc.controlIds.set(`${s.id}:${tpl}`, ctrl.id);
    sc.controlIds.set(`${s.id}:${req.code}`, ctrl.id);
    if (done.has(ctrl.id)) continue; // controllo condiviso tra più requisiti
    const plan = s.evidence?.[req.code];
    const months = types.find((t) => t.code === ctrl.evidenceKind)?.defaultValidityMonths ?? null;
    let list: EvSpec[];
    if (plan === 'none') list = [];
    else if (plan) list = plan;
    else if (sr.applicability === 'undetermined' || sr.appliesFrom > ref) list = [];
    else list = [defaultEvidence(s.code, s.name, req.code, ctrl.title, months)];
    if (list.length === 0) continue;
    done.add(ctrl.id);
    await insertEvidence(sc, tenantId, s, ctrl, months, list);
  }
}

async function insertEvidence(sc: SeedContext, tenantId: string, s: ImpSpec, ctrl: typeof controls.$inferSelect, months: number | null, list: EvSpec[]) {
  const compliance = sc.firstOfRole(tenantId, 'compliance')!;
  const security = sc.firstOfRole(tenantId, 'security')!;
  let version = 0;
  for (const e of list) {
    version++;
    const uploadedBy = e.uploadedBy ?? ctrl.ownerId ?? s.ownerId;
    const reviewedBy = e.status === 'submitted' ? null : e.reviewedBy ?? (uploadedBy === compliance ? security : compliance);
    const evidenceDate = e.evidenceDate ?? e.uploadedAt.slice(0, 10);
    const validUntil = e.validUntil !== undefined ? e.validUntil : months ? addMonths(evidenceDate, months) : null;
    const content = Buffer.from(
      `Documento di esempio — dati sintetici, nessun contenuto reale.\nTitolo: ${e.title}\nImpiego: ${s.code} · ${s.name}\nControllo: ${ctrl.title}\nVersione: ${version}\n`,
      'utf8',
    );
    const stored = await sc.storage.put(tenantId, content);
    const [row] = await sc.db
      .insert(evidence)
      .values({
        tenantId,
        systemId: s.id,
        controlId: ctrl.id,
        title: e.title,
        kind: ctrl.evidenceKind,
        version,
        sha256: stored.sha256,
        storageKey: stored.storageKey,
        mimeType: 'text/plain',
        sizeBytes: stored.sizeBytes,
        originalFilename: `${e.title.replace(/[^\w.-]+/g, '_')}.txt`,
        status: e.status,
        evidenceDate,
        validUntil,
        note: e.note ?? null,
        uploadedBy,
        signedAsOwner: uploadedBy === s.ownerId,
        uploadedAt: at(e.uploadedAt, 9),
        reviewedBy,
        reviewerLabel: e.reviewerLabel ?? null,
        reviewedAt: e.reviewedAt ? at(e.reviewedAt, 15) : null,
        reviewRationale: e.reviewedAt ? 'Evidenza completa e coerente con il controllo.' : null,
      })
      .returning();
    sc.evidenceIds.set(`${s.id}:${e.title}`, row.id);
    sc.event(tenantId, uploadedBy, {
      action: 'evidence.submitted',
      entityType: 'evidence',
      entityId: row.id,
      systemId: s.id,
      summary: e.submittedSummary ?? `Evidenza caricata: ${e.title}`,
      occurredAt: at(e.uploadedAt, 9),
      after: { id: row.id, kind: ctrl.evidenceKind, version, sha256: stored.sha256 },
    });
    if (e.reviewedAt && e.status !== 'submitted') {
      sc.event(tenantId, reviewedBy, {
        action: e.status === 'approved' ? 'evidence.approved' : 'evidence.rejected',
        entityType: 'evidence',
        entityId: row.id,
        systemId: s.id,
        summary: e.approvedSummary ?? `${e.status === 'approved' ? 'Evidenza approvata' : 'Evidenza respinta'}: ${e.title}`,
        rationale: 'Evidenza completa e coerente con il controllo.',
        occurredAt: at(e.reviewedAt, 15),
        before: { status: 'submitted' },
        after: { status: e.status, kind: ctrl.evidenceKind, version, reviewer: e.reviewerLabel ?? null },
      });
    }
  }
}

async function insertDefinitions(sc: SeedContext, tenantId: string) {
  const ids = new Map<string, string>();
  for (const raw of BUILTIN_DEFINITIONS) {
    const def = parseDefinition(raw);
    const [row] = await sc.db
      .insert(workflowDefinitions)
      .values({ tenantId, key: def.key, version: def.version, name: def.name, definition: def as unknown as Record<string, unknown> })
      .returning();
    ids.set(def.key, row.id);
  }
  return ids;
}

type InstSpec = {
  id: string;
  key: string;
  systemId: string | null;
  subject?: string;
  stepIndex: number;
  context?: Record<string, unknown>;
  stepActors: Record<string, string>;
  startedBy: string;
  startedAt: string;
  stepLabels: string[];
  name: string;
};

async function insertInstance(sc: SeedContext, tenantId: string, defIds: Map<string, string>, i: InstSpec) {
  await sc.db.insert(workflowInstances).values({
    id: i.id,
    tenantId,
    module: (BUILTIN_DEFINITIONS.find((d) => d.key === i.key) as { module: string }).module,
    definitionId: defIds.get(i.key)!,
    definitionKey: i.key,
    systemId: i.systemId,
    subject: i.subject ?? null,
    currentStepIndex: i.stepIndex,
    status: 'active',
    context: i.context ?? {},
    stepActors: i.stepActors,
    startedBy: i.startedBy,
    startedAt: at(i.startedAt, 9),
    updatedAt: at(i.startedAt, 9),
  });
  sc.event(tenantId, i.startedBy, {
    action: 'workflow.started',
    entityType: 'workflow',
    entityId: i.id,
    systemId: i.systemId,
    summary: `Avviato il workflow "${i.name}"`,
    occurredAt: at(i.startedAt, 9),
    after: { definition: i.key, context: i.context ?? {} },
  });
  const keys = Object.keys(i.stepActors);
  for (let n = 1; n <= i.stepIndex; n++) {
    const actor = i.stepActors[keys[n - 1]] ?? i.startedBy;
    sc.event(tenantId, actor, {
      action: 'workflow.transition',
      entityType: 'workflow',
      entityId: i.id,
      systemId: i.systemId,
      summary: `${i.name}: passo ${n + 1} — ${i.stepLabels[n]}`,
      occurredAt: new Date(at(i.startedAt, 9).getTime() + n * 3600_000),
      before: { n },
      after: { n: n + 1 },
    });
  }
}

/** Giro 38: la voce «dati dimostrativi caricati» per ogni organizzazione (vedi seed-mark.ts). */
async function seedLoadedEvent(db: Db, what: string): Promise<void> {
  for (const t of TENANTS) {
    await db.execute(sql`insert into audit_events (tenant_id, actor_name, auth_method, action, entity_type, entity_id, summary, after)
      values (${t.id}::uuid, 'Sistema', 'cli', ${SEED_LOADED_ACTION}, 'tenant', ${t.id}::uuid,
              ${'Dati dimostrativi caricati dal comando di seme (npm run db:seed): ' + what}, ${JSON.stringify({ what })}::jsonb)`);
  }
}

// ------------------------------------------------------------------ entry point

export async function seed(adminUrl: string, storage: EvidenceStorage, opts: { taxonomyPath?: string } = {}): Promise<void> {
  const taxonomy = loadTaxonomy(opts.taxonomyPath);
  const pool = new pg.Pool({ connectionString: adminUrl, max: 2 });
  pg.types.setTypeParser(1082, (v: string) => v);
  const db = drizzle(pool, { schema });
  try {
    await db.transaction(async (tx) => {
      const sc = new SeedContext(tx as unknown as Db, storage);
      for (const u of USERS) sc.userInfo.set(u.id, { name: u.name, role: u.role, tenantId: u.tenantId });

      await tx.insert(tenants).values(TENANTS);
      await tx.insert(users).values(USERS);
      for (const t of TENANTS) {
        await installCatalog(tx, t.id, taxonomy, INTERNAL_POLICIES);
        await tx.insert(tenantModules).values(ACTIVE_MODULES[t.id].map((m) => ({ tenantId: t.id, module: m, active: true, changedAt: at('2026-09-01') })));
      }
      await tx.insert(applications).values(APPLICATIONS.map((a) => ({ ...a, createdAt: at('2025-01-10') })));

      const defA = await insertDefinitions(sc, TENANT.alfa);
      const defB = await insertDefinitions(sc, TENANT.beta);
      for (const s of alfaImpieghi()) await insertImpiego(sc, TENANT.alfa, s);
      for (const s of betaImpieghi()) await insertImpiego(sc, TENANT.beta, s);

      // ---------------- workflow di Alfa
      await insertInstance(sc, TENANT.alfa, defA, {
        id: WORKFLOW.smartHubOnboarding,
        key: 'system_onboarding',
        name: 'Onboarding impiego AI',
        systemId: SYSTEM.smartHub,
        stepIndex: 4,
        stepActors: { draft: USER.fserra, census: USER.fserra, classification: USER.laura, risk_assessment: USER.fserra },
        startedBy: USER.fserra,
        startedAt: '2026-10-20',
        stepLabels: ['Bozza', 'Censimento', 'Classificazione', 'Valutazione rischio', 'Controlli e prove'],
      });
      await insertInstance(sc, TENANT.alfa, defA, {
        id: WORKFLOW.analisiChange,
        key: 'relevant_change',
        name: 'Modifica rilevante',
        systemId: SYSTEM.analisiDocumenti,
        stepIndex: 5,
        context: {
          changeSummary: 'Passaggio a una nuova versione del modello Lumenra il 10 novembre.',
          changedFields: ['modelVersion'],
          proposedRiskLevel: 'medium',
        },
        stepActors: {
          change_event: USER.marco,
          impact_check: USER.marco,
          risk_reassessment: USER.marco,
          test: USER.marco,
          documents_update: USER.marco,
        },
        startedBy: USER.marco,
        startedAt: '2026-11-12',
        stepLabels: ['Evento di change', 'Verifica impatto', 'Rivalutazione rischio', 'Test', 'Aggiornamento documenti', 'Nuova approvazione'],
      });
      // MVP 2: l'incidente di Supporto Clienti (WORKFLOW.supportoIncident, TASK.incidentRca) non è più un'istanza v1
      // con due caselle sì/no: lo crea seed/incidents.ts con il percorso v2, dopo questa transazione.
      await insertInstance(sc, TENANT.alfa, defA, {
        id: WORKFLOW.shadowAi,
        key: 'shadow_ai',
        name: 'Shadow AI',
        systemId: null,
        subject: '3 casi rilevati',
        stepIndex: 3,
        context: { cases: 3 },
        stepActors: { detection: USER.paolo, risk: USER.laura, containment: USER.paolo },
        startedBy: USER.paolo,
        startedAt: '2026-11-26',
        stepLabels: ['Rilevazione', 'Valutazione del rischio', 'Contenimento', 'Analisi del bisogno'],
      });

      // ---------------- attività di Alfa
      const A = TENANT.alfa;
      const ctl = (sys: string, code: string) => sc.controlIds.get(`${sys}:${code}`)!;
      const ev = (sys: string, title: string) => sc.evidenceIds.get(`${sys}:${title}`)!;
      await tx.insert(tasks).values([
        {
          id: TASK.analisiApproval,
          tenantId: A,
          workflowInstanceId: WORKFLOW.analisiChange,
          stepKey: 'new_approval',
          isStepTask: true,
          systemId: SYSTEM.analisiDocumenti,
          kind: 'decision',
          category: 'risk_acceptance',
          module: 'change_management',
          title: 'Approvare il rischio residuo dopo il cambio modello',
          summaryTitle: 'Accettare il rischio residuo di Analisi Documenti',
          consequenceIfIgnored: 'Se non decidi, dal 4 dicembre opera con una valutazione scaduta.',
          facts: [
            { label: 'Che cosa è cambiato', value: 'Passaggio a una nuova versione del modello Lumenra il 10 novembre.' },
            { label: 'Rischio proposto', value: 'Rischio organizzativo da Alto a Medio, con doppia validazione sui documenti contrattuali.' },
            { label: 'Chi ha valutato', value: 'M. Rinaldi (owner) · parere favorevole di L. Conti (Compliance).' },
          ],
          dueDate: '2026-12-04',
          assigneeId: USER.fserra,
          createdAt: at('2026-11-27', 9),
        },
        {
          id: TASK.selezioneCvClassification,
          tenantId: A,
          systemId: SYSTEM.selezioneCv,
          kind: 'decision',
          category: 'classification',
          module: 'classification',
          title: 'Confermare la classificazione AI Act ad alto rischio',
          summaryTitle: 'Confermare Selezione CV come sistema ad alto rischio',
          contextLabel: 'Riesame · Selezione CV',
          consequenceIfIgnored: "Se non decidi, gli obblighi per l'alto rischio restano provvisori e non vengono pianificati.",
          note: 'Parere di Compliance ricevuto · owner in disaccordo',
          facts: [
            { label: 'Classificazione proposta', value: 'Alto rischio: selezione del personale (AI Act, allegato III, punto 4(a)), ruolo utilizzatore.' },
            { label: 'Parere di Compliance', value: 'Favorevole alla classificazione ad alto rischio (L. Conti, 20 nov 2026).' },
            { label: "Posizione dell'owner", value: 'G. Moretti ritiene il sistema un semplice supporto allo screening.' },
            { label: 'Obblighi conseguenti', value: 'Obblighi dell’utilizzatore (art. 26, 86) in vigore dal 2 dicembre 2027.' },
          ],
          dueDate: '2026-12-09',
          assigneeId: USER.fserra,
          allowedActions: ['approve', 'request_integration', 'approve_with_conditions'],
          gate: [],
          effects: [{ type: 'set_system', fields: { aiActClassStatus: 'confirmed' } }],
          assessedBy: USER.laura,
          createdAt: at('2026-11-20', 16),
        },
        {
          id: TASK.altavelaRenewal,
          tenantId: A,
          systemId: null,
          kind: 'decision',
          category: 'vendor_renewal',
          module: 'vendors',
          title: 'Avviare la preparazione del rinnovo',
          summaryTitle: 'Avviare la preparazione del rinnovo con Altavela AI',
          contextLabel: 'Fornitore · Altavela AI',
          consequenceIfIgnored: 'Se non decidi, si arriva al rinnovo senza storico dei livelli di servizio né alternative.',
          note: 'Contratto in scadenza il 30 giugno 2027',
          facts: [
            { label: 'Contratto', value: 'Altavela AI — scadenza 30 giugno 2027.' },
            { label: 'Perché ora', value: 'Il rinnovo va preparato 6–9 mesi prima con storico dei livelli di servizio, misure indipendenti e alternative.' },
          ],
          dueDate: '2026-12-30',
          assigneeId: USER.fserra,
          allowedActions: ['approve', 'request_integration'],
          gate: [],
          effects: [],
          createdAt: at('2026-11-25', 9),
        },
        {
          id: TASK.smartHubDpia,
          tenantId: A,
          workflowInstanceId: WORKFLOW.smartHubOnboarding,
          stepKey: 'controls_evidence',
          systemId: SYSTEM.smartHub,
          kind: 'action',
          category: 'evidence',
          module: 'registry',
          title: 'Completare lo screening DPIA',
          note: 'Obbligo GDPR art. 35 da determinare · bozza del Navigator disponibile',
          resolvesFacts: ['system.dpiaScreeningHighRisk'],
          dueDate: '2026-12-15',
          assigneeId: USER.fserra,
          resolvesCondition: 'all_requirements_evidenced',
          createdAt: at('2026-11-05', 9),
        },
        {
          id: TASK.smartHubRegister,
          tenantId: A,
          workflowInstanceId: WORKFLOW.smartHubOnboarding,
          stepKey: 'controls_evidence',
          systemId: SYSTEM.smartHub,
          kind: 'action',
          category: 'evidence',
          module: 'registry',
          title: 'Collegare il registro degli interventi di sorveglianza',
          dueDate: null,
          assigneeId: null,
          controlId: ctl(SYSTEM.smartHub, 'POL-4'),
          resolvesCondition: 'all_requirements_evidenced',
          createdAt: at('2026-11-05', 9),
        },
        {
          id: TASK.boardReport,
          tenantId: A,
          kind: 'action',
          category: 'board_report',
          module: 'board_reporting',
          title: 'Rivedere la bozza della relazione al vertice',
          contextLabel: 'Vertice · Relazione trimestrale',
          note: '2 decisioni richieste al vertice da confermare',
          dueDate: '2026-12-18',
          assigneeId: USER.fserra,
          createdAt: at('2026-11-28', 9),
        },
        // in attesa di altri (richieste di Franco)
        {
          id: TASK.analisiDpiaUpdate,
          tenantId: A,
          workflowInstanceId: WORKFLOW.analisiChange,
          stepKey: 'documents_update',
          systemId: SYSTEM.analisiDocumenti,
          kind: 'action',
          category: 'documents',
          module: 'change_management',
          title: 'Caricare la valutazione d’impatto sui dati (DPIA) aggiornata',
          note: 'La versione in archivio descrive il modello precedente',
          dueDate: '2026-12-03',
          assigneeId: USER.marco,
          requestedBy: USER.fserra,
          controlId: ctl(SYSTEM.analisiDocumenti, 'GDPR-35'),
          resolvesCondition: 'dpia_updated',
          createdAt: at('2026-11-27', 10),
        },
        {
          id: TASK.smartHubQualificationReview,
          tenantId: A,
          systemId: SYSTEM.smartHub,
          kind: 'review',
          category: 'evidence_review',
          module: 'evidence',
          title: 'Esaminare la prova «Registro qualificazioni»',
          contextLabel: 'Prova · SmartHub Assist',
          dueDate: '2026-12-05',
          assigneeId: USER.laura,
          requestedBy: USER.fserra,
          evidenceId: ev(SYSTEM.smartHub, 'Registro qualificazioni'),
          createdAt: at('2026-11-26', 11),
        },
        {
          id: TASK.sistema005Qualification,
          tenantId: A,
          systemId: fid('3', 5),
          kind: 'action',
          category: 'qualification',
          module: 'people',
          title: 'Rinnovare la qualificazione dei revisori',
          contextLabel: 'Persone · Ricerca interna',
          dueDate: '2026-12-19',
          assigneeId: USER.davide,
          requestedBy: USER.fserra,
          createdAt: at('2026-11-18', 9),
        },
        // altri
        {
          id: TASK.shadowNeed,
          tenantId: A,
          workflowInstanceId: WORKFLOW.shadowAi,
          stepKey: 'need_analysis',
          isStepTask: true,
          kind: 'action',
          category: 'shadow_ai',
          module: 'shadow_ai',
          title: 'Analizzare il bisogno non coperto',
          dueDate: '2026-12-10',
          assigneeId: USER.davide,
          createdAt: at('2026-11-28', 9),
        },
        {
          id: TASK.sodFria007,
          tenantId: A,
          systemId: SYSTEM.sistema007,
          kind: 'decision',
          category: 'fria_approval',
          module: 'classification',
          title: 'Approvare la FRIA di Scoring affidabilità clienti',
          contextLabel: 'Riesame · Scoring affidabilità clienti',
          note: 'Caso di segregazione: la FRIA è stata redatta dalla stessa assegnataria (obbligo AI Act art. 27, in vigore dal 2 dicembre 2027)',
          dueDate: '2026-12-20',
          assigneeId: USER.laura,
          assessedBy: USER.laura,
          allowedActions: ['approve', 'request_integration'],
          gate: [],
          effects: [],
          createdAt: at('2026-11-21', 9),
        },
        // completate
        {
          tenantId: A,
          kind: 'decision',
          category: 'perimeter',
          module: 'registry',
          title: 'Confermare il perimetro degli impieghi attesi',
          contextLabel: 'Governance · Perimetro',
          dueDate: '2026-10-01',
          assigneeId: USER.fserra,
          status: 'done',
          outcome: 'approve',
          outcomeRationale: 'Perimetro confermato sulla base del censimento di settembre.',
          completedBy: USER.fserra,
          completedAt: at('2026-10-01', 12),
          createdAt: at('2026-09-25', 9),
        },
        {
          tenantId: A,
          kind: 'action',
          category: 'policy',
          module: 'registry',
          title: "Pubblicare la policy di uso dell'AI v2.0",
          contextLabel: 'Documentazione · Policy',
          dueDate: '2026-10-15',
          assigneeId: USER.fserra,
          status: 'done',
          outcome: 'completed',
          completedBy: USER.fserra,
          completedAt: at('2026-10-14', 12),
          createdAt: at('2026-10-01', 9),
        },
      ]);

      // ---------------- Beta: workflow con caso di segregazione (assegnataria = chi ha valutato)
      await insertInstance(sc, TENANT.beta, defB, {
        id: WORKFLOW.betaChange,
        key: 'relevant_change',
        name: 'Modifica rilevante',
        systemId: SYSTEM.betaChatbot,
        stepIndex: 5,
        context: { changeSummary: 'Passaggio a Altavela Piccolo di nuova versione.', changedFields: ['modelVersion'], proposedRiskLevel: 'low' },
        stepActors: { change_event: USER.luca, impact_check: USER.luca, risk_reassessment: USER.anna, test: USER.luca, documents_update: USER.luca },
        startedBy: USER.luca,
        startedAt: '2026-11-18',
        stepLabels: ['Evento di change', 'Verifica impatto', 'Rivalutazione rischio', 'Test', 'Aggiornamento documenti', 'Nuova approvazione'],
      });
      await tx.insert(tasks).values([
        {
          id: TASK.betaSodApproval,
          tenantId: TENANT.beta,
          workflowInstanceId: WORKFLOW.betaChange,
          stepKey: 'new_approval',
          isStepTask: true,
          systemId: SYSTEM.betaChatbot,
          kind: 'decision',
          category: 'risk_acceptance',
          module: 'change_management',
          title: 'Approvare il rischio residuo dopo il cambio modello',
          summaryTitle: 'Accettare il rischio residuo di Chatbot Spedizioni',
          consequenceIfIgnored: 'Se non decidi, il chatbot opera con una valutazione del rischio non aggiornata.',
          facts: [{ label: 'Chi ha valutato', value: 'A. Ricci, che è anche l’assegnataria della decisione.' }],
          dueDate: '2026-12-06',
          assigneeId: USER.anna,
          createdAt: at('2026-11-22', 9),
        },
        {
          tenantId: TENANT.beta,
          kind: 'action',
          category: 'board_report',
          module: 'board_reporting',
          title: 'Preparare la relazione trimestrale al vertice',
          contextLabel: 'Vertice · Relazione trimestrale',
          note: 'Presidio non attivo in Beta: l’attività non compare finché non viene attivato',
          dueDate: '2026-12-20',
          assigneeId: USER.anna,
          createdAt: at('2026-11-20', 9),
        },
      ]);

      // ---------------- proposte del Navigator (record di esempio, nessun modello)
      await tx.insert(proposals).values([
        {
          id: PROPOSAL.sharedReviewer,
          tenantId: A,
          title: 'Due controlli di sorveglianza umana condividono lo stesso revisore',
          body: 'Su Selezione CV e Analisi Documenti la doppia validazione è assegnata alla stessa persona.',
          sources: ['matrice ruoli v2.0', 'registro interventi, novembre 2026'],
          generatedBy: 'esempio (nessun modello AI in questo slice)',
          createdAt: at('2026-11-29', 7),
        },
        {
          id: PROPOSAL.smartHubDpiaDraft,
          tenantId: A,
          systemId: SYSTEM.smartHub,
          title: 'DPIA precompilata al 70%',
          body: 'Finalità, categorie di dati e misure di sicurezza sono state estratte dai documenti esistenti. Restano da scrivere la valutazione di necessità e i rischi per gli interessati. Diventa evidenza solo dopo la tua revisione e l’approvazione del DPO.',
          sources: ['DPA Altavela AI v1.0', 'scheda impiego', "policy di uso dell'AI v2.0"],
          generatedBy: 'esempio (nessun modello AI in questo slice)',
          createdAt: at('2026-11-28', 7),
        },
        {
          id: PROPOSAL.analisiRecesso,
          tenantId: A,
          systemId: SYSTEM.analisiDocumenti,
          taskId: TASK.analisiApproval,
          title: 'Doppia validazione anche sulle clausole di recesso',
          body: "Dal confronto tra i due report di test, l'accuratezza sulle clausole di recesso è scesa. Può valere la pena chiedere la doppia validazione anche su quella categoria prima di approvare.",
          sources: ['report test 24 nov 2026, sez. 3', 'report test 14 nov 2024, sez. 3'],
          generatedBy: 'esempio (nessun modello AI in questo slice)',
          createdAt: at('2026-11-27', 8),
        },
        {
          id: PROPOSAL.betaRegister,
          tenantId: TENANT.beta,
          systemId: null,
          title: 'Registro escalation del chatbot non aggiornato da 60 giorni',
          body: 'L’ultima registrazione di escalation del Chatbot Spedizioni risale a settembre.',
          sources: ['registro escalation, settembre 2026'],
          generatedBy: 'esempio (nessun modello AI in questo slice)',
          createdAt: at('2026-11-28', 7),
        },
      ]);

      // ---------------- qualificazioni dei ruoli critici (Alfa: 25, di cui 19 valide al 30/11/2026)
      const roles = ['revisori', 'operatori di sorveglianza', 'system owner', 'valutatori del rischio', 'amministratori di sistema'];
      const quals: (typeof roleQualifications.$inferInsert)[] = [];
      for (let i = 0; i < 25; i++) {
        const valid = i < 19;
        quals.push({
          tenantId: A,
          holderName: `Persona ${String(i + 1).padStart(2, '0')}`,
          criticalRole: roles[i % roles.length],
          systemId: i === 0 ? fid('3', 5) : null,
          validUntil: i === 0 ? '2026-12-19' : valid ? `2027-0${1 + (i % 9)}-28` : `2026-0${1 + (i % 9)}-15`,
        });
      }
      quals.push({ tenantId: TENANT.beta, holderName: 'Persona B1', criticalRole: 'operatori di sorveglianza', validUntil: '2027-05-31' });
      quals.push({ tenantId: TENANT.beta, holderName: 'Persona B2', criticalRole: 'revisori', validUntil: '2026-06-30' });
      await tx.insert(roleQualifications).values(quals);

      // ---------------- fotografia di ottobre: calcolata con le regole allora in vigore (score-1.0.0)
      const october = [
        { key: 'inventory', label: 'sistemi censiti sugli attesi', numerator: 14, denominator: 17 },
        { key: 'risk_approved', label: 'con rischio approvato', numerator: 10, denominator: 14 },
        { key: 'requirements_covered', label: 'requisiti coperti da evidenza', numerator: 11, denominator: 16 },
        { key: 'human_oversight', label: 'con sorveglianza umana definita', numerator: 12, denominator: 14 },
        { key: 'qualified_roles', label: 'ruoli critici qualificati', numerator: 18, denominator: 25 },
      ];
      const RULES_1_0_0 = {
        components: [
          { key: 'inventory', weight: 0.2 },
          { key: 'risk_approved', weight: 0.25 },
          { key: 'requirements_covered', weight: 0.35 },
          { key: 'human_oversight', weight: 0.2 },
          { key: 'qualified_roles', weight: 0 },
        ],
      };
      await tx.insert(governanceSnapshots).values({
        tenantId: A,
        period: '2026-10',
        takenAt: new Date('2026-10-31T23:00:00Z'),
        rulesVersion: 'score-1.0.0',
        expectedSystems: 17,
        score: scoreFrom(october, RULES_1_0_0),
        components: october,
      });

      // attività nate con il loro presidio spento (es. il report al board di Beta): latenti, non passano al registro (T-99)
      await tx.execute(
        sql`update tasks t set latent = true where t.status = 'open' and t.module not in ('registry', 'classification', 'evidence') and not exists (select 1 from tenant_modules m where m.tenant_id = t.tenant_id and m.module = t.module and m.active)`,
      );

      // ---------------- registro: eventi in ordine cronologico (seq crescente = tempo crescente)
      sc.events.sort((a, b) => (a.occurredAt as Date).getTime() - (b.occurredAt as Date).getTime());
      for (let k = 0; k < sc.events.length; k += 200) await tx.insert(auditEvents).values(sc.events.slice(k, k + 200));
      // giro 38: i ruoli di governo inseriti qui li registra anche il database (`db.role_or_admin_changed`); questa voce,
      // scritta dal proprietario dello schema nella STESSA transazione, dice alla vista «Sicurezza degli accessi» che sono
      // i dati dimostrativi e non cambi fatti a mano (stesse garanzie del primo avvio, giro 36)
      await seedLoadedEvent(tx as unknown as Db, 'persone e ruoli di prova');
    });
    // sessioni dimostrative del Wizard, create con il servizio (dopo il catalogo e i workflow del tenant)
    await seedWizardDemo(db as unknown as Db);
    await seedMvp3(db as unknown as Db); // MVP3: DPO designati, soglia 5, ruoli di Alfa, scheda SCH-001 in bozza
    await seedIncidentsDemo(db as unknown as Db, storage); // MVP2 tappa 1: incidenti, azioni, politica incidenti
    // MVP2 tappa 2: i dati dimostrativi dei fornitori NON fanno parte del seed di base (che resta la base fissa delle
    // suite esistenti): li aggiungono `npm run db:seed` (dopo il reset), `npm run db:seed:vendors` e la suite dei fornitori
  } finally {
    await pool.end();
  }
}

