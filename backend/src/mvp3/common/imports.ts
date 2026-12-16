/**
 * Importazione da file (primo «connettore», doc 07 §1 e §5): ingresso → staging → validazione → mappatura → proposta.
 *  - colonne con dati vietati (retribuzione, codice fiscale, salute, …) → 422 FORBIDDEN_FIELDS, nessuna scrittura;
 *  - colonne non previste → scartate PRIMA della scrittura (non conservate) ed elencate per nome;
 *  - righe non valide → quarantena con motivo (il motivo non riporta i valori), il resto prosegue;
 *  - nessuna riga modifica i dati di governo al caricamento: l'applicazione è un passo separato, con motivazione, di
 *    un utente del ruolo che possiede l'entità; se il tipo può migliorare un indicatore, non da chi ha caricato.
 * Ogni tipo richiede una scheda di rilevazione attiva per la sua finalità (CC-2) e il suo presidio attivo.
 */
import { createHash } from 'node:crypto';
import { actorOrigins, assertAllowed, decideMvp3Act } from '../../domain/policy.js';
import { and, desc, eq, lt, isNotNull } from 'drizzle-orm';
import type { Executor } from '../../db/client.js';
import type { Principal, Role } from '../../auth/types.js';
import { recordEvent } from '../../audit/audit.js';
import { AppError, conflict, forbidden, notFound } from '../../errors.js';
import { detectAllowedType, sanitizeFilename } from '../../storage/file-validation.js';
import { importBatches, importRows } from '../schema.js';
import { requireModule, segregationError } from './access.js';
import { assertCollectionCleared, type Purpose } from './collections.js';
import { CsvError, looksLikeFormula, normalizeColumn, parseCsv } from './csv.js';

export const IMPORT_MAX_BYTES = 2 * 1024 * 1024;
export const IMPORT_MAX_ROWS = 5000;
const STAGING_DAYS = 30;

/** Colonne che non devono mai entrare (minimizzazione): il file è respinto per intero. */
const FORBIDDEN_COLUMN = [
  /retribu/, /stipend/, /salar/, /compens/, /^ral$/, /busta_paga/, /codice_fiscale/, /^cf$/, /fiscal/, /iban/, /nascita/, /birth/, /^eta$/, /^age$/,
  /salute/, /malatt/, /health/, /infortun/, /assenz/, /absence/, /ferie/, /sanzion/, /disciplin/, /valutazion/, /performance/, /rating/,
  /religio/, /sindacat/, /union/, /etnia/, /ethnic/, /orientamento/, /politic/, /disabilit/, /handicap/,
];

export function isForbiddenColumn(name: string): boolean {
  const n = normalizeColumn(name);
  return FORBIDDEN_COLUMN.some((re) => re.test(n));
}

export type ColumnSpec = { aliases: string[]; required: boolean; label: string; check?: (v: string) => string | null };
export type ImportRowContext = { db: Executor; tenantId: string; batch: typeof importBatches.$inferSelect };

export type ImportKindDef = {
  key: 'person_role' | 'training_participation';
  label: string;
  module: string;
  purpose: Purpose;
  dataItems: string[];
  roles: Role[];
  /** se true chi ha caricato non applica il lotto (le righe possono migliorare un indicatore) */
  improvesIndicator: boolean;
  mappingVersion: string;
  columns: Record<string, ColumnSpec>;
  /** controllo di riga con i dati del tenant (riferimenti esistenti): restituisce il motivo della quarantena */
  validateRow?: (ctx: ImportRowContext, row: Record<string, string>) => Promise<string | null>;
  /** applicazione di una riga valida: restituisce l'id creato */
  applyRow?: (ctx: ImportRowContext & { actor: Principal; rowNo: number }, row: Record<string, string>) => Promise<string>;
  note?: string;
};

const KINDS = new Map<string, ImportKindDef>();
export function registerImportKind(def: ImportKindDef): void {
  KINDS.set(def.key, def);
}
export function importKind(key: string): ImportKindDef {
  const d = KINDS.get(key);
  if (!d) throw new AppError(400, 'VALIDATION_ERROR', 'Tipo di importazione non previsto', { allowed: [...KINDS.keys()] });
  return d;
}
export function importKinds(): ImportKindDef[] {
  return [...KINDS.values()];
}

const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');

function isPgError(err: any): boolean {
  for (let e = err, i = 0; e && i < 4; e = e.cause, i++) if (typeof e.code === 'string' && /^[0-9A-Z]{5}$/.test(e.code)) return true;
  return false;
}

export type StageResult = {
  batchId: string;
  kind: string;
  counts: { rows: number; valid: number; quarantined: number; applied: number; proposed: number };
  discardedFields: string[];
  quarantine: { rowNo: number; reason: string }[];
  countsAsQualification?: false;
};

export async function stageImport(db: Executor, p: Principal, kindKey: string, clientFilename: string, buf: Buffer): Promise<StageResult> {
  const kind = importKind(kindKey);
  if (!kind.roles.includes(p.role)) throw forbidden('Il tuo ruolo non importa questo tipo di dati');
  await requireModule(db, p.tenantId, kind.module);
  const collection = await assertCollectionCleared(db, p.tenantId, kind.purpose, kind.dataItems);

  if (buf.length > IMPORT_MAX_BYTES) throw new AppError(413, 'FILE_TOO_LARGE', `File troppo grande: massimo ${IMPORT_MAX_BYTES} byte`);
  const detected = detectAllowedType(buf, clientFilename);
  if (!detected || (detected.label !== 'CSV' && detected.label !== 'TXT')) {
    throw new AppError(415, 'UNSUPPORTED_FILE_TYPE', 'Si importano solo file CSV (separatore virgola o punto e virgola, UTF-8). Da Excel: «Salva con nome» → CSV.');
  }
  let parsed;
  try {
    parsed = parseCsv(buf.toString('utf8'), IMPORT_MAX_ROWS);
  } catch (e) {
    if (e instanceof CsvError) throw new AppError(422, 'MALFORMED_FILE', `File non leggibile: ${e.message}`);
    throw e;
  }
  // 1) colonne vietate: nessuna scrittura, nemmeno parziale
  const forbiddenCols = parsed.header.filter(isForbiddenColumn);
  if (forbiddenCols.length) {
    throw new AppError(422, 'FORBIDDEN_FIELDS', 'Il file contiene colonne con dati che la piattaforma non raccoglie: toglile e riprova', {
      columns: forbiddenCols.map((c) => c.slice(0, 80)),
    });
  }
  // 2) mappatura a elenco chiuso
  const colIndex = new Map<string, number>();
  const discarded: string[] = [];
  parsed.header.forEach((h, idx) => {
    const n = normalizeColumn(h);
    const target = Object.entries(kind.columns).find(([key, spec]) => key === n || spec.aliases.includes(n))?.[0];
    if (target && !colIndex.has(target)) colIndex.set(target, idx);
    else discarded.push(h.slice(0, 80) || `(colonna ${idx + 1} senza nome)`);
  });
  const missing = Object.entries(kind.columns).filter(([key, spec]) => spec.required && !colIndex.has(key));
  if (missing.length) {
    throw new AppError(422, 'MISSING_COLUMNS', 'Mancano colonne obbligatorie', { columns: missing.map(([key, s]) => ({ key, label: s.label, aliases: s.aliases })) });
  }

  const name = sanitizeFilename(clientFilename).slice(0, 200);
  const [batch] = await db
    .insert(importBatches)
    .values({
      tenantId: p.tenantId,
      kind: kind.key,
      module: kind.module,
      mappingVersion: kind.mappingVersion,
      filename: name,
      sha256: sha256(buf),
      sizeBytes: buf.length,
      collectionId: collection.id,
      counts: {},
      discardedColumns: discarded,
      state: 'staged',
      uploadedBy: p.userId,
    })
    .returning();

  const expiresAt = new Date(Date.now() + STAGING_DAYS * 86_400_000);
  const quarantine: { rowNo: number; reason: string }[] = [];
  const seen = new Set<string>();
  const values: (typeof importRows.$inferInsert)[] = [];
  let valid = 0;
  for (let r = 0; r < parsed.rows.length; r++) {
    const raw = parsed.rows[r];
    const rowNo = r + 2; // riga del file (1 = intestazione)
    const payload: Record<string, string> = {};
    for (const [key, idx] of colIndex) payload[key] = (raw[idx] ?? '').trim();
    let reason: string | null = null;
    if (raw.length > parsed.header.length) reason = 'più celle dell’intestazione';
    for (const [key, v] of Object.entries(payload)) {
      if (reason) break;
      const spec = kind.columns[key];
      if (v && looksLikeFormula(v)) reason = `«${spec.label}»: contenuto simile a una formula`;
      else if (!v && spec.required) reason = `«${spec.label}» vuoto`;
      else if (v && spec.check) {
        const err = spec.check(v);
        if (err) reason = `«${spec.label}»: ${err}`;
      }
      if (!reason && v.length > 300) reason = `«${spec.label}» troppo lungo`;
    }
    if (!reason) {
      const fp = JSON.stringify(Object.entries(payload).sort());
      if (seen.has(fp)) reason = 'riga ripetuta nel file';
      seen.add(fp);
    }
    if (!reason && kind.validateRow) reason = await kind.validateRow({ db, tenantId: p.tenantId, batch }, payload);
    if (reason) quarantine.push({ rowNo, reason });
    else valid++;
    values.push({ tenantId: p.tenantId, batchId: batch.id, rowNo, payload, state: reason ? 'quarantined' : 'valid', reason, expiresAt });
  }
  for (let k = 0; k < values.length; k += 500) await db.insert(importRows).values(values.slice(k, k + 500));
  const counts = { rows: parsed.rows.length, valid, quarantined: quarantine.length, applied: 0, proposed: valid };
  await db.update(importBatches).set({ counts }).where(and(eq(importBatches.tenantId, p.tenantId), eq(importBatches.id, batch.id)));
  await recordEvent(db, p, p.tenantId, {
    action: 'import.staged',
    entityType: 'import_batch',
    entityId: batch.id,
    summary: `File importato in attesa di conferma (${kind.label}): ${valid} righe valide, ${quarantine.length} in quarantena, ${discarded.length} colonne scartate`,
    after: { kind: kind.key, counts, discardedColumns: discarded, sha256: batch.sha256, collectionId: collection.id },
  });
  return {
    batchId: batch.id,
    kind: kind.key,
    counts,
    discardedFields: discarded,
    quarantine,
    ...(kind.key === 'training_participation' ? { countsAsQualification: false as const } : {}),
  };
}

async function loadBatch(db: Executor, tenantId: string, id: string, lock = false) {
  const q = db.select().from(importBatches).where(and(eq(importBatches.tenantId, tenantId), eq(importBatches.id, id)));
  const [b] = lock ? await q.for('update') : await q;
  if (!b) throw notFound('Importazione');
  return b;
}

/** Applica le righe valide del lotto. Ogni riga in un punto di salvataggio: un errore di riga la mette in quarantena. */
export async function applyImport(db: Executor, p: Principal, id: string, rationale: string) {
  const batch = await loadBatch(db, p.tenantId, id, true);
  const kind = importKind(batch.kind);
  // punto unico (T-202): ruolo per il tipo di dati, poi chi ha caricato non conferma ciò che migliora un indicatore
  const ad = decideMvp3Act({ ...p, origins: await actorOrigins(db, p.tenantId, p.userId) }, { act: 'import.apply', kindRoles: kind.roles, uploadedBy: batch.uploadedBy, improvesIndicator: !!kind.improvesIndicator, importId: id });
  if (!ad.allowed && ad.code === 'FORBIDDEN') assertAllowed(ad);
  await requireModule(db, p.tenantId, kind.module);
  if (batch.state !== 'staged') throw conflict('IMPORT_ALREADY_RESOLVED', 'Questa importazione è già stata confermata o scartata');
  assertAllowed(ad);
  await assertCollectionCleared(db, p.tenantId, kind.purpose, kind.dataItems);
  const rows = await db
    .select()
    .from(importRows)
    .where(and(eq(importRows.tenantId, p.tenantId), eq(importRows.batchId, id), eq(importRows.state, 'valid')))
    .orderBy(importRows.rowNo);
  let applied = 0;
  const failed: { rowNo: number; reason: string }[] = [];
  for (const r of rows) {
    if (!r.payload) {
      failed.push({ rowNo: r.rowNo, reason: 'dati della riga scaduti (staging oltre 30 giorni)' });
      continue;
    }
    // ricontrollo dei riferimenti: possono essere cambiati dal caricamento
    let reason = kind.validateRow ? await kind.validateRow({ db, tenantId: p.tenantId, batch }, r.payload) : null;
    let targetId: string | null = null;
    if (!reason) {
      try {
        targetId = await db.transaction(async (sp) => kind.applyRow!({ db: sp, tenantId: p.tenantId, batch, actor: p, rowNo: r.rowNo }, r.payload!));
      } catch (e) {
        if (e instanceof AppError) reason = e.message.slice(0, 200);
        else if (isPgError(e)) reason = 'la riga è in conflitto con i dati esistenti';
        else throw e;
      }
    }
    if (reason) {
      failed.push({ rowNo: r.rowNo, reason });
      await db.update(importRows).set({ state: 'quarantined', reason }).where(and(eq(importRows.tenantId, p.tenantId), eq(importRows.id, r.id)));
    } else {
      applied++;
      await db.update(importRows).set({ state: 'applied', targetId }).where(and(eq(importRows.tenantId, p.tenantId), eq(importRows.id, r.id)));
    }
  }
  const counts = { ...(batch.counts as Record<string, number>), applied, proposed: 0, quarantined: (batch.counts.quarantined ?? 0) + failed.length, valid: applied };
  await db
    .update(importBatches)
    .set({ state: 'applied', counts, resolvedBy: p.userId, resolvedAt: new Date(), resolutionRationale: rationale })
    .where(and(eq(importBatches.tenantId, p.tenantId), eq(importBatches.id, id)));
  await recordEvent(db, p, p.tenantId, {
    action: 'import.applied',
    entityType: 'import_batch',
    entityId: id,
    summary: `Importazione confermata (${kind.label}): ${applied} righe applicate, ${failed.length} messe in quarantena all’applicazione`,
    rationale,
    before: { state: 'staged' },
    after: { state: 'applied', counts },
  });
  return { batchId: id, state: 'applied', counts, quarantine: failed };
}

export async function discardImport(db: Executor, p: Principal, id: string, rationale: string) {
  const batch = await loadBatch(db, p.tenantId, id, true);
  const kind = importKind(batch.kind);
  if (!kind.roles.includes(p.role)) throw forbidden('Il tuo ruolo non gestisce questo tipo di dati');
  if (batch.state !== 'staged') throw conflict('IMPORT_ALREADY_RESOLVED', 'Questa importazione è già stata confermata o scartata');
  await db
    .update(importBatches)
    .set({ state: 'discarded', resolvedBy: p.userId, resolvedAt: new Date(), resolutionRationale: rationale })
    .where(and(eq(importBatches.tenantId, p.tenantId), eq(importBatches.id, id)));
  // minimizzazione: i dati delle righe non applicate non si conservano
  await db.update(importRows).set({ payload: null }).where(and(eq(importRows.tenantId, p.tenantId), eq(importRows.batchId, id)));
  await recordEvent(db, p, p.tenantId, {
    action: 'import.discarded',
    entityType: 'import_batch',
    entityId: id,
    summary: `Importazione scartata (${kind.label}): i dati delle righe sono stati cancellati`,
    rationale,
    before: { state: 'staged' },
    after: { state: 'discarded' },
  });
  return { batchId: id, state: 'discarded' };
}

/** Staging conservato 30 giorni: dopo, i dati delle righe si cancellano (restano numero di riga, stato e motivo). */
export async function purgeExpiredStaging(db: Executor, tenantId: string, now = new Date()): Promise<void> {
  await db
    .update(importRows)
    .set({ payload: null })
    .where(and(eq(importRows.tenantId, tenantId), lt(importRows.expiresAt, now), isNotNull(importRows.payload)));
}

export async function listImports(db: Executor, p: Principal) {
  const kinds = importKinds().filter((k) => k.roles.includes(p.role)).map((k) => k.key);
  if (kinds.length === 0) throw forbidden();
  await purgeExpiredStaging(db, p.tenantId);
  const rows = await db.select().from(importBatches).where(eq(importBatches.tenantId, p.tenantId)).orderBy(desc(importBatches.createdAt)).limit(100);
  return rows.filter((b) => kinds.includes(b.kind as ImportKindDef['key'])).map(batchView);
}

function batchView(b: typeof importBatches.$inferSelect) {
  return {
    id: b.id,
    kind: b.kind,
    filename: b.filename,
    sha256: b.sha256,
    state: b.state,
    counts: b.counts,
    discardedFields: b.discardedColumns,
    mappingVersion: b.mappingVersion,
    uploadedBy: b.uploadedBy,
    createdAt: b.createdAt.toISOString(),
    resolvedAt: b.resolvedAt?.toISOString() ?? null,
  };
}

/** Dettaglio con le righe: i valori (nomi) solo al ruolo che possiede il tipo di dati (visibilità individuale). */
export async function getImport(db: Executor, p: Principal, id: string) {
  const b = await loadBatch(db, p.tenantId, id);
  const kind = importKind(b.kind);
  if (!kind.roles.includes(p.role)) throw notFound('Importazione');
  await purgeExpiredStaging(db, p.tenantId);
  const rows = await db.select().from(importRows).where(and(eq(importRows.tenantId, p.tenantId), eq(importRows.batchId, id))).orderBy(importRows.rowNo);
  return {
    ...batchView(b),
    rows: rows.map((r) => ({ rowNo: r.rowNo, state: r.state, reason: r.reason, values: r.payload, targetId: r.targetId })),
    visibility: 'individual' as const,
  };
}
