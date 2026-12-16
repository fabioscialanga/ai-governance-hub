/**
 * CC-2 — Scheda di rilevazione sui lavoratori. Prima di ogni raccolta di dati riferibili a lavoratori serve una scheda
 * ATTIVA per la finalità: finalità, descrizione, campi raccolti (elenco chiuso), nota sulla base giuridica del DPO,
 * informativa resa, esito della verifica sullo Statuto dei lavoratori art. 4 (mai calcolato dalla piattaforma),
 * vincoli di destinazione, conservazione, visibilità individuale, due firme di persone diverse (HR e DPO).
 * La scheda non sostituisce il parere legale: lo registra. I punti da verificare con un legale restano AVVISI.
 */
import { createHash } from 'node:crypto';
import { actorOrigins, assertAllowed, decideMvp3Act } from '../../domain/policy.js';
import { and, eq, sql } from 'drizzle-orm';
import type { Executor } from '../../db/client.js';
import type { Principal } from '../../auth/types.js';
import { recordEvent } from '../../audit/audit.js';
import { AppError, conflict, forbidden, notFound } from '../../errors.js';
import { userNames } from '../../domain/compliance.js';
import { addMonths, today } from '../../util/dates.js';
import { workerDataCollections } from '../schema.js';
import { hasQualifier, segregationError } from './access.js';

export const PURPOSE_KEYS = [
  'qualification_register',
  'skill_assessment',
  'observation_on_job',
  'culture_survey',
  'shadow_ai_technical_detection',
  'hr_sync',
  'benefit_measurement_on_staff',
] as const;
export type Purpose = (typeof PURPOSE_KEYS)[number];

export const ART4_VALUES = ['not_applicable', 'agreement_in_place', 'authorisation_in_place', 'pending', 'legal_review_required'] as const;
export const VISIBILITY_VALUES = ['hr', 'subject', 'dpo'] as const;

type PurposeDef = { label: string; module: string; items: Record<string, string>; art4Sensitive: boolean; warnings: string[] };

const W_BASE = 'Base giuridica, contenuto dell’informativa e durata di conservazione li decide il DPO: la piattaforma li registra, non li suggerisce.';
const W_ART4 =
  'Da verificare con un legale: se questa raccolta configuri un controllo a distanza dei lavoratori (art. 4 dello Statuto dei lavoratori) e richieda un accordo sindacale o un’autorizzazione dell’Ispettorato.';

export const PURPOSES: Record<Purpose, PurposeDef> = {
  qualification_register: {
    label: 'Registro delle qualificazioni',
    module: 'people',
    art4Sensitive: false,
    items: {
      display_name: 'Nome della persona',
      employment_type: 'Tipo di rapporto (dipendente, somministrato, collaboratore, personale di fornitore)',
      vendor_name: 'Fornitore (solo per il personale di fornitori)',
      role_profile: 'Ruolo rispetto ai sistemi AI',
      system: 'Impiego di AI su cui svolge il ruolo',
      basis: 'Perché la persona è nel registro (attività svolta)',
      assessment_method: 'Metodo della verifica',
      assessment_date: 'Data della verifica',
      assessment_outcome: 'Esito della verifica (superata o no, punteggio e soglia)',
      assessor: 'Chi ha condotto la verifica',
      evidence_kind: 'Tipo di prova e riferimento del documento',
      qualification_validity: 'Validità della qualificazione',
      training_participation: 'Partecipazione ai percorsi (non qualifica)',
    },
    warnings: [
      W_BASE,
      'Da verificare con un legale: base giuridica, informativa e conservazione del registro delle qualificazioni e delle verifiche (GDPR artt. 6, 13, 88).',
      'Da verificare con un legale: se l’osservazione sul lavoro come metodo di verifica configuri un controllo a distanza (art. 4 dello Statuto dei lavoratori).',
    ],
  },
  skill_assessment: {
    label: 'Rilevazione del livello delle competenze',
    module: 'people',
    art4Sensitive: false,
    items: {
      display_name: 'Nome della persona',
      competency: 'Competenza rilevata',
      self_level: 'Livello autovalutato',
      test_level: 'Livello da prova',
      manager_level: 'Livello indicato dal responsabile',
      attributed_level: 'Livello attribuito',
    },
    warnings: [W_BASE, 'Da verificare con un legale: durata di conservazione dei rilievi di livello.'],
  },
  observation_on_job: {
    label: 'Osservazione durante il lavoro',
    module: 'people',
    art4Sensitive: true,
    items: {
      display_name: 'Nome della persona',
      system: 'Impiego di AI osservato',
      observed_cases: 'Casi osservati',
      observation_outcome: 'Esito dell’osservazione',
      observer: 'Chi ha osservato',
    },
    warnings: [W_BASE, W_ART4],
  },
  culture_survey: {
    label: 'Questionario su cultura e adesione',
    module: 'culture',
    art4Sensitive: false,
    items: { org_unit: 'Area organizzativa', survey_answers_aggregated: 'Risposte aggregate per area (sopra soglia)' },
    warnings: [W_BASE, 'Da verificare con un legale: art. 8 dello Statuto dei lavoratori (indagini sulle opinioni).'],
  },
  shadow_ai_technical_detection: {
    label: 'Rilevazioni tecniche di uso non autorizzato',
    module: 'shadow_ai',
    art4Sensitive: true,
    items: { org_unit: 'Area organizzativa', tool_domain: 'Strumento o dominio rilevato', aggregated_count: 'Conteggio aggregato' },
    warnings: [W_BASE, W_ART4],
  },
  hr_sync: {
    label: 'Sincronizzazione con il sistema HR',
    module: 'integrations',
    art4Sensitive: true,
    items: {
      hr_external_ref_hmac: 'Identificativo HR (non leggibile)',
      display_name: 'Nome della persona',
      employment_type: 'Tipo di rapporto',
      org_unit: 'Area organizzativa',
      job_code: 'Codice mansione',
      job_dates: 'Date di inizio e fine mansione',
      employment_status: 'Stato del rapporto',
    },
    warnings: [W_BASE, W_ART4],
  },
  benefit_measurement_on_staff: {
    label: 'Misura dei benefici sul lavoro delle persone',
    module: 'value',
    art4Sensitive: false,
    items: { org_unit: 'Area organizzativa', process: 'Processo', time_per_case_aggregated: 'Tempo per pratica (aggregato)' },
    warnings: [W_BASE, 'Da verificare con un legale: se le misure di produttività configurino un controllo a distanza (art. 4 dello Statuto dei lavoratori).'],
  },
};

export const DESTINATION_CONSTRAINTS =
  'I dati raccolti con questa scheda servono solo alla finalità indicata. Sono esclusi la valutazione delle prestazioni e qualunque uso disciplinare.';

export type CollectionRow = typeof workerDataCollections.$inferSelect;
export type CollectionContent = {
  purpose: Purpose;
  title: string;
  description: string;
  dataItems: string[];
  legalBasisNote: string;
  noticeReference: string;
  noticeGivenOn: string | null;
  statuteArt4Assessment: (typeof ART4_VALUES)[number];
  statuteArt4Note: string | null;
  destinationAdditions: string | null;
  retentionMonths: number;
  individualVisibility: string[];
};

export function contentHash(c: CollectionContent): string {
  const canon = JSON.stringify([
    c.purpose,
    c.title,
    c.description,
    [...c.dataItems].sort(),
    c.legalBasisNote,
    c.noticeReference,
    c.noticeGivenOn,
    c.statuteArt4Assessment,
    c.statuteArt4Note,
    c.destinationAdditions,
    c.retentionMonths,
    [...c.individualVisibility].sort(),
  ]);
  return createHash('sha256').update(canon).digest('hex');
}

function contentOf(r: CollectionRow): CollectionContent {
  return {
    purpose: r.purpose as Purpose,
    title: r.title,
    description: r.description,
    dataItems: r.dataItems,
    legalBasisNote: r.legalBasisNote,
    noticeReference: r.noticeReference,
    noticeGivenOn: r.noticeGivenOn,
    statuteArt4Assessment: r.statuteArt4Assessment as CollectionContent['statuteArt4Assessment'],
    statuteArt4Note: r.statuteArt4Note,
    destinationAdditions: r.destinationAdditions,
    retentionMonths: r.retentionMonths,
    individualVisibility: r.individualVisibility,
  };
}

/** Regole di contenuto (400): campi dall'elenco chiuso della finalità, visibilità individuale ristretta. */
function validateContent(c: CollectionContent): void {
  const def = PURPOSES[c.purpose];
  const unknown = c.dataItems.filter((i) => !(i in def.items));
  if (unknown.length) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Campi non previsti per questa finalità', {
      issues: [{ path: 'dataItems', message: `non ammessi: ${unknown.join(', ')}` }],
      allowed: Object.keys(def.items),
    });
  }
  if (new Set(c.dataItems).size !== c.dataItems.length) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Campi ripetuti', { issues: [{ path: 'dataItems', message: 'valori ripetuti' }] });
  }
  if (!c.individualVisibility.includes('subject')) {
    throw new AppError(400, 'VALIDATION_ERROR', 'L’interessato vede sempre i propri dati', {
      issues: [{ path: 'individualVisibility', message: 'deve comprendere subject' }],
    });
  }
}

/** Che cosa manca perché la scheda possa essere firmata e attivata (frasi per l'interfaccia). */
export function missingForActivation(r: CollectionRow): string[] {
  const m: string[] = [];
  const def = PURPOSES[r.purpose as Purpose];
  if (!r.noticeGivenOn) m.push('Indica la data in cui è stata resa l’informativa.');
  if (def.art4Sensitive && (r.statuteArt4Assessment === 'pending' || r.statuteArt4Assessment === 'legal_review_required')) {
    m.push('Registra l’esito della verifica sullo Statuto dei lavoratori (art. 4): accordo, autorizzazione o non applicabile.');
  }
  if (!r.hrSignedBy || r.hrSignedHash !== r.contentHash) m.push('Manca la firma di HR.');
  if (!r.dpoSignedBy || r.dpoSignedHash !== r.contentHash) m.push('Manca la firma del DPO.');
  return m;
}

export function effectiveStatus(r: CollectionRow, day = today()): string {
  if (r.status === 'active' && r.reviewDueOn && r.reviewDueOn < day) return 'expired';
  return r.status;
}

export async function collectionView(db: Executor, tenantId: string, r: CollectionRow) {
  const names = await userNames(db, tenantId);
  const def = PURPOSES[r.purpose as Purpose];
  const status = effectiveStatus(r);
  return {
    id: r.id,
    code: r.code,
    purpose: r.purpose,
    purposeLabel: def.label,
    module: def.module,
    title: r.title,
    description: r.description,
    dataItems: r.dataItems.map((k) => ({ key: k, label: def.items[k] ?? k })),
    legalBasisNote: r.legalBasisNote,
    noticeReference: r.noticeReference,
    noticeGivenOn: r.noticeGivenOn,
    statuteArt4Assessment: r.statuteArt4Assessment,
    statuteArt4Note: r.statuteArt4Note,
    destinationConstraints: DESTINATION_CONSTRAINTS,
    destinationAdditions: r.destinationAdditions,
    retentionMonths: r.retentionMonths,
    individualVisibility: r.individualVisibility,
    status,
    signatures: {
      hr: r.hrSignedBy ? { userId: r.hrSignedBy, name: names.get(r.hrSignedBy) ?? null, at: r.hrSignedAt?.toISOString() ?? null, current: r.hrSignedHash === r.contentHash } : null,
      dpo: r.dpoSignedBy ? { userId: r.dpoSignedBy, name: names.get(r.dpoSignedBy) ?? null, at: r.dpoSignedAt?.toISOString() ?? null, current: r.dpoSignedHash === r.contentHash } : null,
    },
    activatedAt: r.activatedAt?.toISOString() ?? null,
    reviewDueOn: r.reviewDueOn,
    closedReason: r.closedReason,
    missing: status === 'draft' ? missingForActivation(r) : [],
    /** avvisi da verificare con un legale: NON sono obblighi del catalogo */
    legalWarnings: def.warnings.map((text) => ({ text, isObligation: false })),
    createdAt: r.createdAt.toISOString(),
  };
}

async function loadForUpdate(db: Executor, tenantId: string, id: string): Promise<CollectionRow> {
  const [r] = await db
    .select()
    .from(workerDataCollections)
    .where(and(eq(workerDataCollections.tenantId, tenantId), eq(workerDataCollections.id, id)))
    .for('update');
  if (!r) throw notFound('Scheda di rilevazione');
  return r;
}

export async function getCollection(db: Executor, tenantId: string, id: string): Promise<CollectionRow> {
  const [r] = await db.select().from(workerDataCollections).where(and(eq(workerDataCollections.tenantId, tenantId), eq(workerDataCollections.id, id)));
  if (!r) throw notFound('Scheda di rilevazione');
  return r;
}

export async function listCollections(db: Executor, tenantId: string): Promise<CollectionRow[]> {
  return db.select().from(workerDataCollections).where(eq(workerDataCollections.tenantId, tenantId)).orderBy(workerDataCollections.code);
}

export async function createCollection(db: Executor, p: Principal, c: CollectionContent): Promise<CollectionRow> {
  validateContent(c);
  // numerazione per tenant, serializzata dal lock consultivo della transazione
  await db.execute(sql`select pg_advisory_xact_lock(hashtext(${'wdc:' + p.tenantId}))`);
  const [{ n }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(workerDataCollections)
    .where(eq(workerDataCollections.tenantId, p.tenantId));
  const code = `SCH-${String(n + 1).padStart(3, '0')}`;
  const [row] = await db
    .insert(workerDataCollections)
    .values({ tenantId: p.tenantId, code, ...c, status: 'draft', contentHash: contentHash(c), createdBy: p.userId })
    .returning();
  await recordEvent(db, p, p.tenantId, {
    action: 'worker_collection.created',
    entityType: 'worker_data_collection',
    entityId: row.id,
    summary: `Scheda di rilevazione ${code} creata in bozza (${PURPOSES[c.purpose].label})`,
    after: { code, purpose: c.purpose, dataItems: c.dataItems, retentionMonths: c.retentionMonths },
  });
  return row;
}

export async function updateCollection(db: Executor, p: Principal, id: string, patch: Partial<Omit<CollectionContent, 'purpose'>>): Promise<CollectionRow> {
  const r = await loadForUpdate(db, p.tenantId, id);
  if (r.status !== 'draft') throw conflict('COLLECTION_NOT_DRAFT', 'La scheda non è in bozza: per cambiarla crea una nuova scheda');
  const next: CollectionContent = { ...contentOf(r), ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) };
  validateContent(next);
  const hash = contentHash(next);
  const signaturesVoided = hash !== r.contentHash && (r.hrSignedBy !== null || r.dpoSignedBy !== null);
  const [row] = await db
    .update(workerDataCollections)
    .set({
      ...next,
      contentHash: hash,
      ...(hash !== r.contentHash ? { hrSignedBy: null, hrSignedAt: null, hrSignedHash: null, dpoSignedBy: null, dpoSignedAt: null, dpoSignedHash: null } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(workerDataCollections.tenantId, p.tenantId), eq(workerDataCollections.id, id)))
    .returning();
  await recordEvent(db, p, p.tenantId, {
    action: 'worker_collection.updated',
    entityType: 'worker_data_collection',
    entityId: id,
    summary: `Scheda di rilevazione ${r.code} modificata in bozza${signaturesVoided ? ': le firme già apposte sono annullate' : ''}`,
    before: { contentHash: r.contentHash },
    after: { contentHash: hash, changed: Object.keys(patch), signaturesVoided },
  });
  return row;
}

/**
 * Firma come HR (ruolo hr) o come DPO (qualificatore is_dpo). Le due firme sono di persone diverse (403).
 * Con la seconda firma valida la scheda diventa attiva; un'eventuale scheda attiva per la stessa finalità è sostituita.
 */
export async function signCollection(db: Executor, p: Principal, id: string, as: 'hr' | 'dpo'): Promise<CollectionRow> {
  const r = await loadForUpdate(db, p.tenantId, id);
  if (r.status !== 'draft') throw conflict('COLLECTION_NOT_DRAFT', 'La scheda non è in bozza: non si firma');
  const other = as === 'hr' ? r.dpoSignedBy : r.hrSignedBy;
  const otherCurrent = as === 'hr' ? r.dpoSignedHash === r.contentHash : r.hrSignedHash === r.contentHash;
  // punto unico (T-202): ruolo della firma e due persone diverse
  const isDpo = as === 'dpo' ? await hasQualifier(db, p.tenantId, p.userId, 'is_dpo') : false;
  assertAllowed(decideMvp3Act({ ...p, origins: await actorOrigins(db, p.tenantId, p.userId) }, { act: 'collection.sign', as, isDpo, otherSigner: other, otherCurrent, collectionId: id }));
  const blocking = missingForActivation(r).filter((m) => !m.startsWith('Manca la firma'));
  if (blocking.length) throw conflict('COLLECTION_INCOMPLETE', 'La scheda non si può ancora firmare', { missing: blocking });

  const now = new Date();
  const sig = as === 'hr' ? { hrSignedBy: p.userId, hrSignedAt: now, hrSignedHash: r.contentHash } : { dpoSignedBy: p.userId, dpoSignedAt: now, dpoSignedHash: r.contentHash };
  const complete = otherCurrent && other !== null;
  if (complete) {
    // una sola scheda attiva per finalità: la precedente è sostituita (resta nello storico)
    const previous = await db
      .select()
      .from(workerDataCollections)
      .where(and(eq(workerDataCollections.tenantId, p.tenantId), eq(workerDataCollections.purpose, r.purpose), eq(workerDataCollections.status, 'active')))
      .for('update');
    for (const prev of previous) {
      await db
        .update(workerDataCollections)
        .set({ status: 'superseded', closedAt: now, closedBy: p.userId, closedReason: `sostituita da ${r.code}`, updatedAt: now })
        .where(and(eq(workerDataCollections.tenantId, p.tenantId), eq(workerDataCollections.id, prev.id)));
      await recordEvent(db, p, p.tenantId, {
        action: 'worker_collection.superseded',
        entityType: 'worker_data_collection',
        entityId: prev.id,
        summary: `Scheda di rilevazione ${prev.code} sostituita da ${r.code}`,
        before: { status: 'active' },
        after: { status: 'superseded' },
      });
    }
  }
  const [row] = await db
    .update(workerDataCollections)
    .set({
      ...sig,
      ...(complete ? { status: 'active', activatedAt: now, reviewDueOn: addMonths(today(), 12) } : {}),
      updatedAt: now,
    })
    .where(and(eq(workerDataCollections.tenantId, p.tenantId), eq(workerDataCollections.id, id)))
    .returning();
  await recordEvent(db, p, p.tenantId, {
    action: 'worker_collection.signed',
    entityType: 'worker_data_collection',
    entityId: id,
    summary: `Scheda di rilevazione ${r.code} firmata come ${as === 'hr' ? 'HR' : 'DPO'}${complete ? ': la scheda è attiva' : ''}`,
    after: { as, contentHash: r.contentHash, status: complete ? 'active' : 'draft' },
  });
  return row;
}

export async function suspendCollection(db: Executor, p: Principal, id: string, rationale: string): Promise<CollectionRow> {
  const r = await loadForUpdate(db, p.tenantId, id);
  if (r.status !== 'active') throw conflict('COLLECTION_NOT_ACTIVE', 'Si sospende solo una scheda attiva');
  const now = new Date();
  const [row] = await db
    .update(workerDataCollections)
    .set({ status: 'suspended', closedAt: now, closedBy: p.userId, closedReason: rationale, updatedAt: now })
    .where(and(eq(workerDataCollections.tenantId, p.tenantId), eq(workerDataCollections.id, id)))
    .returning();
  await recordEvent(db, p, p.tenantId, {
    action: 'worker_collection.suspended',
    entityType: 'worker_data_collection',
    entityId: id,
    summary: `Scheda di rilevazione ${r.code} sospesa: nessuna nuova raccolta per «${PURPOSES[r.purpose as Purpose].label}»`,
    rationale,
    before: { status: 'active' },
    after: { status: 'suspended' },
  });
  return row;
}

/** Esito del controllo «raccolta consentita» per una finalità, con le frasi che spiegano che cosa manca. */
export async function collectionClearance(db: Executor, tenantId: string, purpose: Purpose, dataItems: string[] = []) {
  const rows = await db
    .select()
    .from(workerDataCollections)
    .where(and(eq(workerDataCollections.tenantId, tenantId), eq(workerDataCollections.purpose, purpose)));
  const label = PURPOSES[purpose].label;
  const active = rows.find((r) => r.status === 'active');
  if (active && effectiveStatus(active) === 'active') {
    const notCovered = dataItems.filter((i) => !active.dataItems.includes(i));
    if (notCovered.length === 0) return { cleared: true as const, collection: active, missing: [] as string[] };
    return {
      cleared: false as const,
      collection: active,
      missing: notCovered.map((i) => `La scheda ${active.code} non prevede il campo «${PURPOSES[purpose].items[i] ?? i}»: aggiungilo con una nuova scheda.`),
    };
  }
  if (active) {
    return {
      cleared: false as const,
      collection: active,
      missing: [`La scheda ${active.code} è scaduta il ${active.reviewDueOn}: serve la revisione annuale con le due firme.`],
    };
  }
  const draft = rows.filter((r) => r.status === 'draft').sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
  if (draft) return { cleared: false as const, collection: draft, missing: [`La scheda ${draft.code} è in bozza.`, ...missingForActivation(draft)] };
  return {
    cleared: false as const,
    collection: null,
    missing: [`Manca una scheda di rilevazione per «${label}»: finalità, informativa, verifica sullo Statuto dei lavoratori, conservazione e le firme di HR e DPO.`],
  };
}

/** Precondizione di ogni raccolta: 409 WORKER_DATA_COLLECTION_MISSING con la spiegazione di che cosa manca. */
export async function assertCollectionCleared(db: Executor, tenantId: string, purpose: Purpose, dataItems: string[] = []): Promise<CollectionRow> {
  const c = await collectionClearance(db, tenantId, purpose, dataItems);
  if (!c.cleared) {
    throw conflict('WORKER_DATA_COLLECTION_MISSING', 'Raccolta di dati sui lavoratori non consentita: manca una scheda di rilevazione attiva', {
      purpose,
      collectionId: c.collection?.id ?? null,
      missing: c.missing,
    });
  }
  return c.collection;
}
