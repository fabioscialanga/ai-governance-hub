/**
 * 0.9.2: documenti di un fornitore (per scegliere prove già caricate) e storia del fornitore dal registro append-only.
 * Stessa regola di visibilità della pagina del fornitore (chi la chiama ha già superato `loadVisibleVendor`); il
 * responsabile di un impiego vede solo ciò che riguarda i propri impieghi (come T-148), il board solo la sintesi.
 */
import { and, desc, eq, inArray, lt, or } from 'drizzle-orm';
import type { Executor } from '../db/client.js';
import type { Principal } from '../auth/types.js';
import { auditEvents } from '../db/schema.js';
import { vendorAssessments, vendorContracts, vendorDisputes, vendorDocuments, vendorEvents } from '../db/schema-vendors.js';
import { auditItemsView } from '../audit/view.js';
import { userNames } from '../domain/compliance.js';
import { ownSystemIds, type VendorRow } from './access.js';

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

/** Impieghi propri del responsabile; null per i ruoli che vedono tutto il presidio. */
async function ownScope(db: Executor, p: Principal): Promise<Set<string> | null> {
  return p.role === 'system_owner' ? ownSystemIds(db, p.tenantId, p.userId) : null;
}

type DocRow = typeof vendorDocuments.$inferSelect;

/**
 * Regola UNICA di visibilità dei documenti di un fornitore già visibile (T-159): usata dall'elenco
 * (`GET /vendors/:id/documents`) e dal download (`GET /vendor-documents/:id/file`). Per il responsabile di un impiego
 * sono esclusi i documenti di verifiche e segnalazioni di impieghi non suoi (salvo quelli caricati da lui); gli altri
 * ruoli che vedono il fornitore vedono tutto. Restituisce il filtro da applicare alle righe.
 */
export async function vendorDocumentFilter(db: Executor, p: Principal, vendorId: string): Promise<(d: DocRow) => boolean> {
  const own = await ownScope(db, p);
  if (!own) return () => true;
  const as = await db.select({ id: vendorAssessments.id, systemId: vendorAssessments.systemId }).from(vendorAssessments).where(and(eq(vendorAssessments.tenantId, p.tenantId), eq(vendorAssessments.vendorId, vendorId)));
  const evs = await db.select({ systemId: vendorEvents.systemId, documentIds: vendorEvents.documentIds }).from(vendorEvents).where(and(eq(vendorEvents.tenantId, p.tenantId), eq(vendorEvents.vendorId, vendorId)));
  const foreignAssessments = new Set(as.filter((a) => !own.has(a.systemId)).map((a) => a.id));
  const ownEventDocs = new Set(evs.filter((e) => e.systemId && own.has(e.systemId)).flatMap((e) => e.documentIds ?? []));
  return (d) => {
    if (d.uploadedBy === p.userId) return true;
    if (d.purpose === 'assessment') return !d.ownerId || !foreignAssessments.has(d.ownerId);
    if (d.purpose === 'event') return ownEventDocs.has(d.id);
    return true;
  };
}

/** Il documento è visibile a chi guarda (stessa regola dell'elenco): altrimenti il download risponde 404. */
export async function canSeeVendorDocument(db: Executor, p: Principal, d: DocRow): Promise<boolean> {
  return (await vendorDocumentFilter(db, p, d.vendorId))(d);
}

export async function vendorDocumentsList(db: Executor, p: Principal, v: Pick<VendorRow, 'id'>, q: { purpose?: string; kind?: string }) {
  const rows = await db.select().from(vendorDocuments).where(and(eq(vendorDocuments.tenantId, p.tenantId), eq(vendorDocuments.vendorId, v.id)));
  // documenti di verifiche e segnalazioni di impieghi non propri: esclusi per il responsabile (salvo quelli caricati da lui)
  const visible = rows.filter(await vendorDocumentFilter(db, p, v.id));
  const names = await userNames(db, p.tenantId);
  return visible
    .filter((d) => (!q.purpose || d.purpose === q.purpose) && (!q.kind || d.kind === q.kind))
    .sort((a, b) => b.uploadedAt.getTime() - a.uploadedAt.getTime())
    .map((d) => ({
      id: d.id,
      title: d.title,
      kind: d.kind,
      provenance: d.provenance,
      purpose: d.purpose,
      ownerId: d.ownerId,
      filename: d.filename,
      mimeType: d.mimeType,
      sizeBytes: d.sizeBytes,
      sha256: d.sha256,
      uploadedById: d.uploadedBy,
      uploadedByName: names.get(d.uploadedBy) ?? null,
      uploadedAt: iso(d.uploadedAt),
    }));
}

export async function vendorHistory(db: Executor, p: Principal, v: Pick<VendorRow, 'id'>, q: { limit: number; before?: number }) {
  const own = await ownScope(db, p);
  const as = await db.select({ id: vendorAssessments.id, systemId: vendorAssessments.systemId }).from(vendorAssessments).where(and(eq(vendorAssessments.tenantId, p.tenantId), eq(vendorAssessments.vendorId, v.id)));
  const ds = await db.select({ id: vendorDisputes.id }).from(vendorDisputes).where(and(eq(vendorDisputes.tenantId, p.tenantId), eq(vendorDisputes.vendorId, v.id)));
  const cs = await db.select({ id: vendorContracts.id }).from(vendorContracts).where(and(eq(vendorContracts.tenantId, p.tenantId), eq(vendorContracts.vendorId, v.id)));
  const es = await db.select({ id: vendorEvents.id, systemId: vendorEvents.systemId }).from(vendorEvents).where(and(eq(vendorEvents.tenantId, p.tenantId), eq(vendorEvents.vendorId, v.id)));
  const scopes = [
    and(eq(auditEvents.entityType, 'vendor'), eq(auditEvents.entityId, v.id)),
    as.length ? and(eq(auditEvents.entityType, 'vendor_assessment'), inArray(auditEvents.entityId, as.map((x) => x.id))) : undefined,
    ds.length ? and(eq(auditEvents.entityType, 'vendor_dispute'), inArray(auditEvents.entityId, ds.map((x) => x.id))) : undefined,
    cs.length ? and(eq(auditEvents.entityType, 'contract'), inArray(auditEvents.entityId, cs.map((x) => x.id))) : undefined,
    es.length ? and(eq(auditEvents.entityType, 'vendor_event'), inArray(auditEvents.entityId, es.map((x) => x.id))) : undefined,
  ].filter((x): x is NonNullable<typeof x> => !!x);
  const conds = [eq(auditEvents.tenantId, p.tenantId), or(...scopes)!];
  if (q.before) conds.push(lt(auditEvents.seq, q.before));
  const assessmentSystem = new Map(as.map((a) => [a.id, a.systemId]));
  const eventSystem = new Map(es.map((e) => [e.id, e.systemId]));
  const relevant = (e: typeof auditEvents.$inferSelect) => {
    if (!own) return true;
    // il responsabile vede solo gli eventi dei propri impieghi (anche quelli registrati senza impiego ma su una verifica o una segnalazione sua)
    const sys = e.systemId ?? (e.entityType === 'vendor_assessment' ? assessmentSystem.get(e.entityId ?? '') : e.entityType === 'vendor_event' ? eventSystem.get(e.entityId ?? '') : null) ?? null;
    return !!sys && own.has(sys);
  };
  // si legge a blocchi finché la pagina è piena (il filtro per il responsabile scarta righe)
  const page: (typeof auditEvents.$inferSelect)[] = [];
  let cursor = q.before;
  let exhausted = false;
  while (page.length < q.limit + 1 && !exhausted) {
    const cs2 = [...conds.slice(0, 2), ...(cursor ? [lt(auditEvents.seq, cursor)] : [])];
    const rows = await db.select().from(auditEvents).where(and(...cs2)).orderBy(desc(auditEvents.seq)).limit(200);
    if (rows.length < 200) exhausted = true;
    for (const r of rows) if (relevant(r)) page.push(r);
    if (rows.length) cursor = rows[rows.length - 1].seq;
    else exhausted = true;
  }
  const items = (await auditItemsView(db, p.tenantId, page.slice(0, q.limit), p.role)).map((it) =>
    // il board vede la sintesi: niente motivazioni né valori prima/dopo
    p.role === 'board' ? { ...it, rationale: null, before: null, after: null } : it,
  ).map((it, i) => {
    // 0.9.4: istante di registrazione accanto alla data del fatto (occurredAt); per le righe registrate prima della
    // migrazione 0017 non è noto e vale la data del fatto
    const row = page[i];
    return { ...it, recordedAt: (row.recordedAt ?? row.occurredAt).toISOString() };
  });
  return { items, nextBefore: page.length > q.limit ? items[items.length - 1].seq : null };
}
