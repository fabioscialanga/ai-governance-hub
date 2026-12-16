import { and, eq, inArray, asc, ne } from 'drizzle-orm';
import type { Executor } from '../db/client.js';
import { controls, evidence, requirements, systemRequirements, tasks, users } from '../db/schema.js';
import { addDays, iso, toDay, today } from '../util/dates.js';
import { PRODUCT_RELEASE } from './applicability.js';
import { cachedRead } from '../db/read-cache.js';

export type Validity = 'valid' | 'expiring' | 'expired';
export type ChainStatus = 'complete' | 'in_review' | 'broken' | 'not_due';

export type EvidenceRow = typeof evidence.$inferSelect;
export type ControlRow = typeof controls.$inferSelect;

export type ChainRow = {
  requirement: {
    id: string;
    code: string;
    reference: string;
    title: string;
    category: string;
    framework: string;
    addressee: string;
    phase: string;
    verificationStatus: string;
  };
  applicability: 'applicable' | 'undetermined';
  unknownFacts: string[];
  appliesFrom: string;
  inForce: boolean;
  control: { id: string; title: string; ownerName: string | null; templateCode: string } | null;
  evidence: {
    id: string;
    title: string;
    date: string | null;
    validity: Validity;
    validUntil: string | null;
    version: number;
    status: string;
    note: string | null;
  } | null;
  decision: { status: 'approved' | 'in_review' | 'rejected'; approverName: string | null; date: string | null } | null;
  gap: { missing: string | null; note: string | null; dueDate: string | null } | null;
  status: ChainStatus;
};

export type ChainSummary = {
  total: number;
  applicable: number;
  undetermined: number;
  complete: number;
  inReview: number;
  broken: number;
  notDue: number;
};

export type SystemChains = {
  systemId: string;
  rows: ChainRow[];
  summary: ChainSummary;
  applicability: { rulesVersion: string | null; catalogVersion: string | null; evaluatedAt: string | null; confirmedByName: string | null; confirmedAt: string | null };
};

export const emptySummary = (): ChainSummary => ({ total: 0, applicable: 0, undetermined: 0, complete: 0, inReview: 0, broken: 0, notDue: 0 });

/** Evidenza "scadente" se scade entro questa finestra. */
export const EXPIRING_WINDOW_DAYS = 30;

export function validityOf(validUntil: string | null, ref = today()): Validity {
  if (!validUntil) return 'valid';
  if (validUntil < ref) return 'expired';
  if (validUntil <= addDays(ref, EXPIRING_WINDOW_DAYS)) return 'expiring';
  return 'valid';
}

/**
 * Evidenza verificata: approvata, con un revisore registrato e diverso da chi l'ha caricata
 * (SoD-2), e non scaduta. È la sola che chiude una catena o soddisfa un gate documentale.
 */
export function isVerified(
  e: { status: string; reviewedBy: string | null; uploadedBy: string; validUntil: string | null },
  ref = today(),
): boolean {
  return e.status === 'approved' && !!e.reviewedBy && e.reviewedBy !== e.uploadedBy && validityOf(e.validUntil, ref) !== 'expired';
}

/** L'evidenza corrente di un controllo è quella con versione più alta. */
export function latestByControl(rows: EvidenceRow[]): Map<string, EvidenceRow> {
  const m = new Map<string, EvidenceRow>();
  for (const e of rows) {
    const cur = m.get(e.controlId);
    if (!cur || e.version > cur.version) m.set(e.controlId, e);
  }
  return m;
}

export async function userNames(db: Executor, tenantId: string): Promise<Map<string, string>> {
  const rows = await cachedRead(db, `userNames:${tenantId}`, () => db.select({ id: users.id, name: users.name }).from(users).where(eq(users.tenantId, tenantId)));
  return new Map(rows.map((r) => [r.id, r.name]));
}

const FACT_SHORT = (f: string) => f.replace(/^(system|tenant|classification)\./, '');

/**
 * Catena requisito → controllo → evidenza → decisione per i requisiti applicabili o da determinare
 * (gli obblighi non applicabili non compaiono). Stati: `not_due` = applicabile ma non ancora in vigore;
 * un requisito da determinare è `broken` (non coperto) con il motivo nei fatti mancanti.
 */
export async function computeChains(db: Executor, tenantId: string, systemIds?: string[]): Promise<Map<string, SystemChains>> {
  const result = new Map<string, SystemChains>();
  if (systemIds && systemIds.length === 0) return result;
  const sysFilter = <T extends { tenantId: any; systemId: any }>(t: T) =>
    systemIds ? and(eq(t.tenantId, tenantId), inArray(t.systemId, systemIds)) : eq(t.tenantId, tenantId);

  // query in sequenza: nella transazione del tenant c'è un solo client
  const reqRows = await db
    .select({ sr: systemRequirements, req: requirements })
    .from(systemRequirements)
    .innerJoin(requirements, eq(requirements.id, systemRequirements.requirementId))
    .where(and(sysFilter(systemRequirements), ne(systemRequirements.applicability, 'not_applicable')))
    .orderBy(asc(systemRequirements.position));
  const ctrlRows = await db.select().from(controls).where(sysFilter(controls)).orderBy(asc(controls.createdAt), asc(controls.id));
  const evRows = await db.select().from(evidence).where(sysFilter(evidence));
  const reviewTasks = await db
    .select({ evidenceId: tasks.evidenceId, assigneeId: tasks.assigneeId })
    .from(tasks)
    .where(and(eq(tasks.tenantId, tenantId), eq(tasks.kind, 'review'), eq(tasks.status, 'open')));
  const names = await userNames(db, tenantId);

  const latest = latestByControl(evRows);
  const reviewerFor = new Map(reviewTasks.filter((t) => t.evidenceId).map((t) => [t.evidenceId!, t.assigneeId]));
  const ref = today();

  for (const { sr, req } of reqRows) {
    if (req.mvp > PRODUCT_RELEASE) continue;
    let sc = result.get(sr.systemId);
    if (!sc) {
      sc = {
        systemId: sr.systemId,
        rows: [],
        summary: emptySummary(),
        applicability: {
          rulesVersion: sr.rulesVersion,
          catalogVersion: sr.catalogVersion,
          evaluatedAt: iso(sr.evaluatedAt),
          confirmedByName: sr.confirmedBy ? names.get(sr.confirmedBy) ?? null : null,
          confirmedAt: iso(sr.confirmedAt),
        },
      };
      result.set(sr.systemId, sc);
    }
    const applicability = sr.applicability as 'applicable' | 'undetermined';
    const inForce = sr.appliesFrom <= ref;
    const ctrl = ctrlRows.find((c) => c.systemId === sr.systemId && c.templateCode === req.controlCodes[0]) ?? null;
    const ev = ctrl ? latest.get(ctrl.id) ?? null : null;
    const validity = ev ? validityOf(ev.validUntil, ref) : null;

    let status: ChainStatus;
    if (applicability === 'undetermined') status = 'broken';
    else if (!inForce) status = 'not_due';
    else if (!ctrl || !ev || ev.status === 'rejected' || validity === 'expired') status = 'broken';
    else if (isVerified(ev, ref)) status = 'complete';
    // inviata, oppure "approvata" senza un revisore registrato diverso dall'autore: da verificare
    else status = 'in_review';

    let decision: ChainRow['decision'] = null;
    if (ev && ((ev.status === 'approved' && isVerified(ev, ref)) || ev.status === 'rejected')) {
      decision = {
        status: ev.status as 'approved' | 'rejected',
        // l'etichetta di funzione (es. "DPO") prevale sul nome, se registrata
        approverName: ev.reviewerLabel || (ev.reviewedBy && names.get(ev.reviewedBy)) || null,
        date: iso(ev.reviewedAt),
      };
    } else if (ev && ev.status !== 'rejected' && validity !== 'expired') {
      const assignee = reviewerFor.get(ev.id);
      decision = {
        status: 'in_review',
        approverName: (assignee && names.get(assignee)) || ev.reviewerLabel || null,
        date: iso(ev.uploadedAt),
      };
    }

    let gap: ChainRow['gap'] = null;
    if (applicability === 'undetermined') {
      gap = {
        missing: 'Applicabilità da determinare',
        note: `Fatti da chiarire: ${sr.unknownFacts.map(FACT_SHORT).join(', ')}`,
        dueDate: ctrl?.dueDate ?? null,
      };
    } else if (status === 'broken') {
      gap = {
        missing: ctrl?.expectedEvidence ?? req.title,
        note: ctrl?.gapNote ?? (ctrl ? null : 'Nessun controllo definito'),
        dueDate: ctrl?.dueDate ?? null,
      };
    }

    sc.rows.push({
      requirement: {
        id: req.id,
        code: req.code,
        reference: req.reference,
        title: req.title,
        category: req.category,
        framework: req.framework,
        addressee: req.addressee,
        phase: req.phase,
        verificationStatus: req.verificationStatus,
      },
      applicability,
      unknownFacts: sr.unknownFacts,
      appliesFrom: sr.appliesFrom,
      inForce,
      control: ctrl
        ? {
            id: ctrl.id,
            title: ctrl.title,
            ownerName: (ctrl.ownerId && names.get(ctrl.ownerId)) || ctrl.ownerLabel || null,
            templateCode: ctrl.templateCode,
          }
        : null,
      evidence: ev
        ? {
            id: ev.id,
            title: ev.title,
            date: ev.evidenceDate ?? toDay(ev.uploadedAt),
            validity: validity!,
            validUntil: ev.validUntil,
            version: ev.version,
            status: ev.status,
            note: ev.note,
          }
        : null,
      decision,
      gap,
      status,
    });
    const s = sc.summary;
    s.total++;
    if (applicability === 'applicable') s.applicable++;
    else s.undetermined++;
    if (status === 'complete') s.complete++;
    else if (status === 'in_review') s.inReview++;
    else if (status === 'broken') s.broken++;
    else s.notDue++;
  }
  return result;
}
