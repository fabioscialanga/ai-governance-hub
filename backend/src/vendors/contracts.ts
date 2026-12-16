/**
 * Presidio Fornitori — contratti, clausole, accordo sul trattamento dei dati (DPA), livelli di servizio e misure
 * (`03-fornitori.md` §2.4–2.7, §4.3–4.4). Date di rinnovo, esigibilità proposta, usabilità dei livelli, violazioni,
 * scostamenti e termini di contestazione sono calcolati solo qui.
 */
import { and, eq, inArray, max } from 'drizzle-orm';
import type { Executor } from '../db/client.js';
import { aiSystems, controls, evidence, evidenceTypes, requirements, tasks, users } from '../db/schema.js';
import {
  vendorContractClauses,
  vendorContracts,
  vendorDpas,
  vendorDpaSubprocessors,
  vendorSlaMeasurements,
  vendorSlas,
  vendors,
  type Exclusion,
  type Threshold,
  type Transfer,
} from '../db/schema-vendors.js';
import { recordEvent } from '../audit/audit.js';
import { AppError, conflict, forbidden, notFound, validationError } from '../errors.js';
import { addMonths } from '../util/dates.js';
import { now, romeDay } from '../util/clock.js';
import { tenantModeOf } from '../workflow/engine.js';
import { parseCsv } from '../mvp3/common/csv.js';
import { canViewVendor, hasRole, requireRole, VENDOR_PERMS, assertCanMeasure, type VendorRow } from './access.js';
import { servedSystemIds } from './subject.js';
import { documentFromBody, vToday, type Ctx } from './core.js';
import { contestDueDate, exclusionsOutsideContract, isBreach, proposeEnforceable, renewalDates, slaBadge } from './rules.js';
import type { Principal } from '../auth/types.js';
import { boardFallbackFacts, pickEvidenceReviewer } from '../domain/policy.js';
import { markAssigneeMissing } from '../domain/assignments.js';

export type ContractRow = typeof vendorContracts.$inferSelect;
export type SlaRow = typeof vendorSlas.$inferSelect;

export async function loadContract(db: Executor, p: Principal, id: string, lock = false) {
  const q = db.select().from(vendorContracts).where(and(eq(vendorContracts.tenantId, p.tenantId), eq(vendorContracts.id, id)));
  const [c] = lock ? await q.for('update') : await q;
  if (!c) throw notFound('Contratto');
  const [v] = await db.select().from(vendors).where(and(eq(vendors.tenantId, p.tenantId), eq(vendors.id, c.vendorId)));
  if (!v || !(await canViewVendor(db, p, v))) throw notFound('Contratto');
  return { c, v };
}

export async function contractFromBody(db: Executor, tenantId: string, vendorId: string, id: string) {
  const [c] = await db.select().from(vendorContracts).where(and(eq(vendorContracts.tenantId, tenantId), eq(vendorContracts.id, id.toLowerCase())));
  if (!c || c.vendorId !== vendorId) throw validationError('Il contratto indicato non appartiene a questo fornitore nella tua organizzazione', { field: 'contractId' });
  return c;
}

export type ContractInput = { title: string; reference?: string | null; startDate: string; endDate: string; noticeDeadline?: string | null; autoRenew: boolean; documentId?: string | null };

function checkDates(i: { startDate: string; endDate: string; noticeDeadline?: string | null }) {
  if (i.endDate < i.startDate) throw validationError('La scadenza non può precedere l’inizio', { field: 'endDate' });
  if (i.noticeDeadline && (i.noticeDeadline > i.endDate || i.noticeDeadline < i.startDate)) throw validationError('Il termine di disdetta deve cadere nella durata del contratto', { field: 'noticeDeadline' });
}

export async function createContract(ctx: Ctx, v: VendorRow, input: ContractInput) {
  requireRole(ctx.actor, VENDOR_PERMS.manage, 'Registrano i contratti Procurement o il CAIO');
  checkDates(input);
  const doc = await documentFromBody(ctx.db, ctx.tenantId, v.id, input.documentId, 'documentId');
  const dates = renewalDates(input.endDate, input.noticeDeadline ?? null);
  const [c] = await ctx.db
    .insert(vendorContracts)
    .values({
      tenantId: ctx.tenantId,
      vendorId: v.id,
      title: input.title,
      reference: input.reference ?? null,
      startDate: input.startDate,
      endDate: input.endDate,
      noticeDeadline: input.noticeDeadline ?? null,
      autoRenew: input.autoRenew,
      ...dates,
      documentId: doc?.id ?? null,
      status: 'active',
      createdBy: ctx.actor.userId,
      createdAt: now(),
      updatedAt: now(),
    })
    .returning();
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'vendor.contract_created',
    entityType: 'contract',
    entityId: c.id,
    summary: `${v.name}: registrato il contratto «${c.title}» (riferimento per il rinnovo ${dates.renewalReferenceDate})`,
    after: { startDate: c.startDate, endDate: c.endDate, noticeDeadline: c.noticeDeadline, autoRenew: c.autoRenew, ...dates },
  });
  return c;
}

export async function patchContract(ctx: Ctx, c: ContractRow, v: VendorRow, body: Partial<ContractInput> & { status?: string }) {
  requireRole(ctx.actor, VENDOR_PERMS.manage, 'Modificano i contratti Procurement o il CAIO');
  const merged = { startDate: body.startDate ?? c.startDate, endDate: body.endDate ?? c.endDate, noticeDeadline: body.noticeDeadline !== undefined ? body.noticeDeadline : c.noticeDeadline };
  checkDates(merged);
  const patch: Partial<typeof vendorContracts.$inferInsert> = {};
  for (const k of ['title', 'reference', 'startDate', 'endDate', 'noticeDeadline', 'autoRenew', 'status'] as const) if (body[k] !== undefined) (patch as Record<string, unknown>)[k] = body[k];
  if (body.documentId !== undefined) patch.documentId = (await documentFromBody(ctx.db, ctx.tenantId, v.id, body.documentId, 'documentId'))?.id ?? null;
  Object.assign(patch, renewalDates(merged.endDate, merged.noticeDeadline ?? null));
  const changed = Object.keys(patch).filter((k) => (c as Record<string, unknown>)[k] !== (patch as Record<string, unknown>)[k]);
  if (!changed.length) return c;
  const [u] = await ctx.db.update(vendorContracts).set({ ...patch, updatedAt: now(), rowVersion: c.rowVersion + 1 }).where(and(eq(vendorContracts.tenantId, ctx.tenantId), eq(vendorContracts.id, c.id))).returning();
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'vendor.contract_updated',
    entityType: 'contract',
    entityId: c.id,
    summary: `${c.title}: modificati ${changed.join(', ')}`,
    before: Object.fromEntries(changed.map((k) => [k, (c as Record<string, unknown>)[k] ?? null])),
    after: Object.fromEntries(changed.map((k) => [k, (patch as Record<string, unknown>)[k] ?? null])),
  });
  return u;
}

// ---------------------------------------------------------------- clausole

export type ClauseInput = { family: string; present: string; numericTerms?: Record<string, unknown> | null; articleRef?: string | null; enforceable?: boolean; enforceableRationale?: string | null; lastExercisedAt?: string | null; note?: string | null };

export async function putClauses(ctx: Ctx, c: ContractRow, items: ClauseInput[]) {
  requireRole(ctx.actor, VENDOR_PERMS.manage, 'Registrano le clausole Procurement o il CAIO');
  const mode = await tenantModeOf(ctx.db, ctx.tenantId);
  const usableSlas = (await ctx.db.select({ id: vendorSlas.id, usable: vendorSlas.usable }).from(vendorSlas).where(and(eq(vendorSlas.tenantId, ctx.tenantId), eq(vendorSlas.contractId, c.id), eq(vendorSlas.active, true)))).filter((s) => s.usable).length;
  const out = [];
  for (const it of items) {
    if (it.family === 'liability_insurance' && mode !== 'enterprise') throw validationError('La famiglia «Responsabilità e assicurazione» si usa solo in modalità enterprise', { field: 'family' });
    if (it.lastExercisedAt && it.lastExercisedAt > vToday()) throw validationError('L’ultimo esercizio del diritto non può essere nel futuro', { field: 'lastExercisedAt' });
    const proposed = proposeEnforceable(it.family, it.present, it.numericTerms ?? null, usableSlas);
    const enforceable = it.enforceable ?? proposed;
    if (enforceable !== proposed && (!it.enforceableRationale || it.enforceableRationale.trim().length < 10)) {
      throw validationError(`Esigibilità diversa da quella proposta (${proposed ? 'esigibile' : 'non esigibile'}) per «${it.family}»: indica la motivazione`, { field: 'enforceableRationale', family: it.family, proposed });
    }
    const values = {
      present: it.present,
      numericTerms: it.numericTerms ?? null,
      articleRef: it.articleRef ?? null,
      enforceable,
      enforceableProposed: proposed,
      enforceableRationale: enforceable !== proposed ? it.enforceableRationale!.trim() : null,
      lastExercisedAt: it.lastExercisedAt ?? null,
      note: it.note ?? null,
      updatedBy: ctx.actor.userId,
      updatedAt: now(),
    };
    const [row] = await ctx.db
      .insert(vendorContractClauses)
      .values({ tenantId: ctx.tenantId, contractId: c.id, family: it.family, ...values })
      .onConflictDoUpdate({ target: [vendorContractClauses.contractId, vendorContractClauses.family], set: values })
      .returning();
    out.push(row);
  }
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'vendor.clauses_updated',
    entityType: 'contract',
    entityId: c.id,
    summary: `${c.title}: aggiornate ${items.length} clausole`,
    rationale: items.map((i) => i.enforceableRationale).filter(Boolean).join(' · ') || null,
    after: out.map((r) => ({ family: r.family, present: r.present, enforceable: r.enforceable, enforceableProposed: r.enforceableProposed, lastExercisedAt: r.lastExercisedAt })),
  });
  return out;
}

// ---------------------------------------------------------------- DPA

export type DpaInput = {
  signedAt: string;
  documentId: string;
  art28Items: Record<string, 'yes' | 'no' | 'partial'>;
  noTrainingOnOurData: 'yes' | 'no' | 'unknown';
  breachNoticeHours?: number | null;
  subprocessorNoticeDays?: number | null;
  objectionRight?: boolean | null;
  transfers?: Transfer[];
  subprocessors?: { name: string; service: string; country: string; notifiedAt?: string | null }[];
};

export function dpaWarnings(d: Pick<typeof vendorDpas.$inferSelect, 'art28Items' | 'noTrainingOnOurData' | 'breachNoticeHours' | 'transfers'>): string[] {
  const w: string[] = [];
  if (d.breachNoticeHours === null || d.breachNoticeHours === undefined || d.breachNoticeHours >= 72) w.push('Il termine del fornitore non lascia tempo per le 72 ore del Garante');
  if (d.noTrainingOnOurData !== 'yes') w.push('Il fornitore non si impegna per iscritto a non addestrare modelli sui nostri dati');
  const weak = Object.entries(d.art28Items ?? {}).filter(([, v]) => v !== 'yes').map(([k]) => k);
  if (weak.length) w.push(`Art. 28 GDPR: lettere non pienamente coperte (${weak.join(', ')})`);
  const noTia = (d.transfers ?? []).filter((t) => !t.impactAssessmentDone).map((t) => t.country);
  if (noTia.length) w.push(`Trasferimenti senza valutazione d’impatto: ${noTia.join(', ')}`);
  return w;
}

/** Il DPA è richiesto se un impiego servito usa un responsabile esterno e tratta dati personali (stesso fatto di GDPR-28). */
export async function dpaRequired(db: Executor, tenantId: string, vendorId: string): Promise<boolean> {
  const ids = await servedSystemIds(db, tenantId, vendorId);
  if (!ids.length) return false;
  const rows = await db.select({ profile: aiSystems.profile, personalData: aiSystems.personalData }).from(aiSystems).where(and(eq(aiSystems.tenantId, tenantId), inArray(aiSystems.id, ids)));
  return rows.some((s) => s.profile?.usesExternalProcessor !== false && s.personalData !== false);
}

export async function putDpa(ctx: Ctx, c: ContractRow, v: VendorRow, input: DpaInput) {
  requireRole(ctx.actor, VENDOR_PERMS.manage, 'Registrano l’accordo sui dati Procurement o il CAIO');
  const doc = await documentFromBody(ctx.db, ctx.tenantId, v.id, input.documentId, 'documentId');
  if (input.signedAt > vToday()) throw validationError('La data di firma non può essere nel futuro', { field: 'signedAt' });
  const letters = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
  const missing = letters.filter((l) => !input.art28Items[l]);
  if (missing.length || Object.keys(input.art28Items).some((k) => !letters.includes(k))) throw validationError(`Indica l’esito per ciascuna lettera dell’art. 28(3), dalla a alla h${missing.length ? ` (mancano: ${missing.join(', ')})` : ''}`, { field: 'art28Items' });
  const values = {
    signedAt: input.signedAt,
    documentId: doc!.id,
    art28Items: input.art28Items,
    noTrainingOnOurData: input.noTrainingOnOurData,
    breachNoticeHours: input.breachNoticeHours ?? null,
    subprocessorNoticeDays: input.subprocessorNoticeDays ?? null,
    objectionRight: input.objectionRight ?? null,
    transfers: input.transfers ?? [],
    updatedBy: ctx.actor.userId,
    updatedAt: now(),
  };
  const [d] = await ctx.db
    .insert(vendorDpas)
    .values({ tenantId: ctx.tenantId, contractId: c.id, ...values, createdAt: now() })
    .onConflictDoUpdate({ target: [vendorDpas.contractId], set: values })
    .returning();
  if (input.subprocessors) {
    // nessuna cancellazione: i sub-fornitori precedenti restano nello storico come non attivi
    await ctx.db.update(vendorDpaSubprocessors).set({ active: false }).where(and(eq(vendorDpaSubprocessors.tenantId, ctx.tenantId), eq(vendorDpaSubprocessors.dpaId, d.id)));
    for (const s of input.subprocessors) {
      await ctx.db.insert(vendorDpaSubprocessors).values({ tenantId: ctx.tenantId, dpaId: d.id, name: s.name, service: s.service, country: s.country.toUpperCase(), notifiedAt: s.notifiedAt ?? null, active: true });
    }
  }
  const warnings = dpaWarnings(d);
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'vendor.dpa_saved',
    entityType: 'contract',
    entityId: c.id,
    summary: `${v.name}: accordo sul trattamento dei dati registrato (firmato il ${input.signedAt})`,
    after: { dpaId: d.id, documentId: doc!.id, noTrainingOnOurData: d.noTrainingOnOurData, breachNoticeHours: d.breachNoticeHours, subprocessors: input.subprocessors?.length ?? null, warnings },
  });
  return { dpa: d, warnings };
}

/**
 * «Una prova, più usi» (§2.5): il DPA diventa prova `submitted` del controllo GDPR-28 di ciascun impiego servito, con la
 * revisione ordinaria da parte di una seconda persona. Chi l'ha caricata (o ha caricato il documento) non può approvarla.
 */
export async function useDpaAsEvidence(ctx: Ctx, c: ContractRow, v: VendorRow, systemIds: string[]) {
  if (!hasRole(ctx.actor, VENDOR_PERMS.useDpaAsEvidence)) throw forbidden('Usano il DPA come prova Procurement, Compliance o il CAIO');
  const [d] = await ctx.db.select().from(vendorDpas).where(and(eq(vendorDpas.tenantId, ctx.tenantId), eq(vendorDpas.contractId, c.id)));
  if (!d) throw conflict('DPA_MISSING', 'Il contratto non ha ancora un accordo sul trattamento dei dati');
  const doc = await documentFromBody(ctx.db, ctx.tenantId, v.id, d.documentId, 'documentId');
  const served = new Set(await servedSystemIds(ctx.db, ctx.tenantId, v.id));
  const ids = [...new Set(systemIds.map((s) => s.toLowerCase()))];
  const bad = ids.filter((s) => !served.has(s));
  if (bad.length) throw validationError('Alcuni impieghi non sono serviti da questo fornitore', { field: 'systemIds', systemIds: bad });
  const [req] = await ctx.db.select().from(requirements).where(and(eq(requirements.tenantId, ctx.tenantId), eq(requirements.code, 'GDPR-28')));
  const tpl = req?.controlCodes?.[0];
  const out: string[] = [];
  for (const sid of ids) {
    const [s] = await ctx.db.select().from(aiSystems).where(and(eq(aiSystems.tenantId, ctx.tenantId), eq(aiSystems.id, sid)));
    const [control] = tpl
      ? await ctx.db.select().from(controls).where(and(eq(controls.tenantId, ctx.tenantId), eq(controls.systemId, sid), eq(controls.templateCode, tpl))).for('update')
      : [];
    if (!control) throw validationError(`${s?.name ?? 'L’impiego'} non ha il controllo GDPR-28 (obbligo non applicabile o non calcolato)`, { field: 'systemIds', systemId: sid });
    const [{ maxV }] = await ctx.db.select({ maxV: max(evidence.version) }).from(evidence).where(and(eq(evidence.tenantId, ctx.tenantId), eq(evidence.controlId, control.id)));
    const [evType] = await ctx.db.select({ months: evidenceTypes.defaultValidityMonths }).from(evidenceTypes).where(and(eq(evidenceTypes.tenantId, ctx.tenantId), eq(evidenceTypes.code, control.evidenceKind)));
    const [ev] = await ctx.db
      .insert(evidence)
      .values({
        tenantId: ctx.tenantId,
        systemId: sid,
        controlId: control.id,
        title: `${doc!.title} (dal fornitore ${v.name})`.slice(0, 200),
        kind: control.evidenceKind,
        version: (maxV ?? 0) + 1,
        sha256: doc!.sha256,
        storageKey: doc!.storageKey,
        mimeType: doc!.mimeType,
        sizeBytes: doc!.sizeBytes,
        originalFilename: doc!.filename,
        signedAsOwner: s?.ownerId === ctx.actor.userId,
        status: 'submitted',
        evidenceDate: d.signedAt,
        validUntil: evType?.months ? addMonths(d.signedAt, evType.months) : c.endDate,
        note: `Accordo sul trattamento dei dati del contratto «${c.title}»`,
        uploadedBy: ctx.actor.userId,
      })
      .returning();
    await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
      action: 'evidence.submitted',
      entityType: 'evidence',
      entityId: ev.id,
      systemId: sid,
      summary: `Prova caricata dal presidio Fornitori: ${ev.title} (v${ev.version}) per il controllo «${control.title}»`,
      after: { id: ev.id, controlId: control.id, kind: ev.kind, version: ev.version, sha256: ev.sha256, fromVendorDocumentId: doc!.id, vendorId: v.id },
    });
    // revisione ordinaria: a chi non ha caricato né questa evidenza né il documento del fornitore (SoD-2)
    // T-203: scelta dal punto unico, con le parti in causa (anche il responsabile dell'impiego); vertice come riserva
    const pick = await pickEvidenceReviewer(ctx.db, ctx.tenantId, ev.id, [doc!.uploadedBy]);
    const reviewer = pick.userId ? { id: pick.userId } : null;
    const [reviewTask] = await ctx.db.insert(tasks).values({
      tenantId: ctx.tenantId,
      systemId: sid,
      kind: 'review',
      category: 'evidence_review',
      module: 'evidence',
      title: `Esaminare la prova «${ev.title}»`.slice(0, 300),
      contextLabel: s?.name ? `Prova · ${s.name}` : 'Prova',
      evidenceId: ev.id,
      assigneeId: reviewer?.id ?? null,
      requestedBy: ctx.actor.userId,
      dueDate: romeDay(new Date(now().getTime() + 7 * 86_400_000)),
      facts: boardFallbackFacts(pick),
      deciderRoles: pick.roles ? [...pick.roles] : null,
    }).returning({ id: tasks.id, title: tasks.title });
    if (!reviewer && pick.need) await markAssigneeMissing(ctx.db, ctx.tenantId, reviewTask.id, '', pick.need, reviewTask.title, `Nessuna persona ammessa: ${pick.why ?? 'nessuno disponibile'}`);
    out.push(ev.id);
  }
  return { evidenceIds: out };
}

// ---------------------------------------------------------------- livelli di servizio

export type SlaInput = {
  systemId?: string | null;
  family: string;
  metric: string;
  definition?: string | null;
  threshold?: Threshold | null;
  method?: string | null;
  sourceType: string;
  window?: string | null;
  exclusions?: Exclusion[] | null;
  consequence?: string | null;
  contestDeadlineDays?: number | null;
  decadenceDays?: number | null;
};

export async function loadSla(db: Executor, p: Principal, id: string) {
  const [s] = await db.select().from(vendorSlas).where(and(eq(vendorSlas.tenantId, p.tenantId), eq(vendorSlas.id, id)));
  if (!s) throw notFound('Livello di servizio');
  const { c, v } = await loadContract(db, p, s.contractId).catch(() => {
    throw notFound('Livello di servizio');
  });
  return { s, c, v };
}

async function slaSystemFromBody(ctx: Ctx, v: VendorRow, systemId: string | null | undefined) {
  if (!systemId) return null;
  const served = await servedSystemIds(ctx.db, ctx.tenantId, v.id);
  if (!served.includes(systemId.toLowerCase())) throw validationError('L’impiego indicato non è servito da questo fornitore nella tua organizzazione', { field: 'systemId' });
  return systemId.toLowerCase();
}

export async function createSla(ctx: Ctx, c: ContractRow, v: VendorRow, input: SlaInput) {
  requireRole(ctx.actor, VENDOR_PERMS.manage, 'Registrano i livelli di servizio Procurement o il CAIO');
  const systemId = await slaSystemFromBody(ctx, v, input.systemId);
  const shape = { ...input, definition: input.definition ?? null, threshold: input.threshold ?? null, method: input.method ?? null, window: input.window ?? null, exclusions: input.exclusions === undefined ? null : input.exclusions, consequence: input.consequence ?? null, contestDeadlineDays: input.contestDeadlineDays ?? null };
  const badge = slaBadge(shape);
  const [s] = await ctx.db
    .insert(vendorSlas)
    .values({ tenantId: ctx.tenantId, contractId: c.id, ...shape, systemId, decadenceDays: input.decadenceDays ?? null, usable: badge.code !== 'incomplete', createdBy: ctx.actor.userId, createdAt: now(), updatedAt: now() })
    .returning();
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'vendor.sla_created',
    entityType: 'contract',
    entityId: c.id,
    systemId,
    summary: `${v.name}: livello «${s.metric}» registrato (${badge.label})`,
    after: { slaId: s.id, family: s.family, sourceType: s.sourceType, usable: s.usable, missing: badge.missing },
  });
  return { sla: s, usable: s.usable, badge };
}

export async function patchSla(ctx: Ctx, s: SlaRow, v: VendorRow, body: Partial<SlaInput> & { active?: boolean }) {
  requireRole(ctx.actor, VENDOR_PERMS.manage, 'Modificano i livelli di servizio Procurement o il CAIO');
  const patch: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(body)) if (val !== undefined && k !== 'systemId') patch[k] = val;
  if (body.systemId !== undefined) patch.systemId = await slaSystemFromBody(ctx, v, body.systemId);
  const merged = { ...s, ...patch } as SlaRow;
  const badge = slaBadge(merged);
  patch.usable = badge.code !== 'incomplete';
  const [u] = await ctx.db.update(vendorSlas).set({ ...(patch as Partial<SlaRow>), updatedAt: now() }).where(and(eq(vendorSlas.tenantId, ctx.tenantId), eq(vendorSlas.id, s.id))).returning();
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'vendor.sla_updated',
    entityType: 'contract',
    entityId: s.contractId,
    summary: `${v.name}: livello «${u.metric}» modificato (${badge.label})`,
    before: Object.fromEntries(Object.keys(patch).map((k) => [k, (s as Record<string, unknown>)[k] ?? null])),
    after: patch,
  });
  return { sla: u, usable: u.usable, badge };
}

// ---------------------------------------------------------------- misure

export type MeasurementInput = { period: string; vendorValue?: number | null; ownValue?: number | null; measuredAt: string; sourceNote: string; exclusionsApplied?: Exclusion[] | null };

export async function recordMeasurement(ctx: Ctx, s: SlaRow, c: ContractRow, v: VendorRow, input: MeasurementInput) {
  await assertCanMeasure(ctx.db, ctx.actor, v.id, s.systemId);
  if ((input.vendorValue === null || input.vendorValue === undefined) && (input.ownValue === null || input.ownValue === undefined)) {
    throw validationError('Indica almeno un valore: quello del fornitore o il nostro', { field: 'ownValue' });
  }
  for (const [field, v] of [['vendorValue', input.vendorValue], ['ownValue', input.ownValue]] as const) {
    if (v !== null && v !== undefined && (!Number.isFinite(v) || Math.abs(v) > 1e9)) throw validationError('Valore fuori scala', { field });
  }
  const measuredAt = new Date(input.measuredAt);
  if (Number.isNaN(measuredAt.getTime())) throw validationError('Data della misura non valida', { field: 'measuredAt' });
  if (measuredAt.getTime() > now().getTime() + 60_000) throw validationError('La misura non può essere nel futuro', { field: 'measuredAt' });
  const outside = exclusionsOutsideContract(input.exclusionsApplied, s.exclusions);
  if (outside.length) {
    throw new AppError(400, 'EXCLUSION_NOT_IN_CONTRACT', `Esclusioni non previste dal contratto o più ampie: ${outside.join(', ')}`, { exclusions: outside });
  }
  const own = input.ownValue ?? null;
  const vendorV = input.vendorValue ?? null;
  const basis = own !== null ? 'own' : 'vendor_declared';
  const breach = isBreach(s.threshold, own ?? vendorV);
  const deviation = own !== null && vendorV !== null ? Math.round((own - vendorV) * 10_000) / 10_000 : null;
  const reconciled = own !== null && vendorV !== null && isBreach(s.threshold, own) === isBreach(s.threshold, vendorV);
  const due = breach ? contestDueDate(romeDay(measuredAt), s.contestDeadlineDays) : null;
  const existing = await ctx.db.select({ id: vendorSlaMeasurements.id }).from(vendorSlaMeasurements).where(and(eq(vendorSlaMeasurements.tenantId, ctx.tenantId), eq(vendorSlaMeasurements.slaId, s.id), eq(vendorSlaMeasurements.period, input.period)));
  if (existing.length) throw conflict('MEASUREMENT_EXISTS', `C’è già una misura per il periodo ${input.period}: le misure registrate non si riscrivono`);
  const [m] = await ctx.db
    .insert(vendorSlaMeasurements)
    .values({
      tenantId: ctx.tenantId,
      slaId: s.id,
      period: input.period,
      vendorValue: vendorV === null ? null : String(vendorV),
      ownValue: own === null ? null : String(own),
      measuredAt,
      sourceNote: input.sourceNote,
      exclusionsApplied: input.exclusionsApplied ?? null,
      breach,
      breachBasis: basis,
      deviation: deviation === null ? null : String(deviation),
      reconciled,
      contestDueDate: due,
      recordedBy: ctx.actor.userId,
      createdAt: now(),
    })
    .returning();
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: breach ? 'vendor.sla_breach' : 'vendor.sla_measured',
    entityType: 'contract',
    entityId: c.id,
    systemId: s.systemId,
    summary: `${v.name}: «${s.metric}» ${input.period} — ${breach ? `sotto soglia secondo ${basis === 'own' ? 'la nostra misura' : 'il rendiconto del fornitore (dichiarato da terzi)'}` : 'nei limiti'}`,
    after: { measurementId: m.id, slaId: s.id, vendorValue: vendorV, ownValue: own, breach, breachBasis: basis, deviation, reconciled, contestDueDate: due },
  });
  let disputeDraftId: string | null = null;
  if (breach && due && c.status === 'active') {
    // con violazione: bozza di contestazione e attività a chi gestisce il rapporto (§4.4)
    const { createDispute } = await import('./disputes.js');
    const r = await createDispute(ctx, v, { contractId: c.id, slaMeasurementId: m.id }, { system: true });
    disputeDraftId = r.dispute.id;
  }
  return { measurement: m, breach, deviation, contestDueDate: due, disputeDraftId };
}


/** Import da CSV (`slaId,period,vendorValue,ownValue,measuredAt,sourceNote`): una riga sbagliata non ferma le altre. */
export async function importMeasurements(ctx: Ctx, text: string) {
  let parsed;
  try {
    parsed = parseCsv(text, 500);
  } catch (e) {
    throw validationError(`File CSV non leggibile: ${(e as Error).message}`, { field: 'file' });
  }
  const want = ['slaid', 'period', 'vendorvalue', 'ownvalue', 'measuredat', 'sourcenote'];
  const header = parsed.header.map((h) => h.trim().toLowerCase().replace(/[^a-z]/g, ''));
  if (want.some((w, i) => header[i] !== w)) throw validationError('Intestazione attesa: slaId,period,vendorValue,ownValue,measuredAt,sourceNote', { field: 'file', header: parsed.header });
  const imported: string[] = [];
  const rejected: { line: number; reason: string }[] = [];
  const num = (x: string) => (x.trim() === '' ? null : Number(x.trim().replace(',', '.')));
  for (let i = 0; i < parsed.rows.length; i++) {
    const r = parsed.rows[i];
    const line = i + 2;
    try {
      const id = await ctx.db.transaction(async (sp) => {
        const sctx = { ...ctx, db: sp };
        const slaId = (r[0] ?? '').trim().toLowerCase();
        if (!/^[0-9a-f-]{36}$/.test(slaId)) throw validationError('slaId non valido');
        const { s, c, v } = await loadSla(sp, ctx.actor, slaId).catch(() => {
          throw validationError('livello di servizio inesistente nella tua organizzazione');
        });
        const vv = num(r[2] ?? '');
        const ov = num(r[3] ?? '');
        if ((vv !== null && !Number.isFinite(vv)) || (ov !== null && !Number.isFinite(ov))) throw validationError('valore non numerico');
        if (!/^\d{4}-(0[1-9]|1[0-2])$/.test((r[1] ?? '').trim())) throw validationError('periodo non valido (atteso AAAA-MM)');
        // il testo resta testo: niente esecuzione di formule; nell'esportazione la cella è neutralizzata (SEC-59)
        const out = await recordMeasurement(sctx, s, c, v, { period: r[1].trim(), vendorValue: vv, ownValue: ov, measuredAt: (r[4] ?? '').trim(), sourceNote: (r[5] ?? '').slice(0, 1000) || 'importato da CSV' });
        return out.measurement.id;
      });
      imported.push(id);
    } catch (e) {
      // T-149: solo i messaggi delle regole del server, mai il testo della query o i parametri
      const msg = e instanceof AppError ? e.message : 'riga non valida';
      rejected.push({ line, reason: msg.slice(0, 200) });
    }
  }
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, { action: 'vendor.measurements_imported', entityType: 'vendor', entityId: null, summary: `Importate ${imported.length} misure da CSV (${rejected.length} righe scartate)`, after: { imported: imported.length, rejected } });
  return { imported: imported.length, rejected };
}

export function measurementView(m: typeof vendorSlaMeasurements.$inferSelect) {
  return {
    id: m.id,
    slaId: m.slaId,
    period: m.period,
    vendorValue: m.vendorValue === null ? null : Number(m.vendorValue),
    ownValue: m.ownValue === null ? null : Number(m.ownValue),
    measuredAt: m.measuredAt.toISOString(),
    sourceNote: m.sourceNote,
    exclusionsApplied: m.exclusionsApplied,
    breach: m.breach,
    breachBasis: m.breachBasis,
    deviation: m.deviation === null ? null : Number(m.deviation),
    reconciled: m.reconciled,
    contestDueDate: m.contestDueDate,
    disputeId: m.disputeId,
  };
}
