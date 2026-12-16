/**
 * Permessi del presidio Fornitori (`03-fornitori.md` §5), decisi solo sul server. Default-deny: ogni azione elenca i
 * ruoli ammessi. La visibilità dei dati di un fornitore per il responsabile di un impiego è limitata ai fornitori dei
 * suoi impieghi; HR non vede il presidio.
 */
import { and, eq, inArray } from 'drizzle-orm';
import type { Executor } from '../db/client.js';
import type { Principal } from '../auth/types.js';
import { aiSystems, users } from '../db/schema.js';
import { vendors } from '../db/schema-vendors.js';
import { activeModules } from '../domain/modules.js';
import { conflict, forbidden, notFound, validationError } from '../errors.js';
import { servedSystemIds } from './subject.js';

export type VendorRow = typeof vendors.$inferSelect;

export const VENDOR_PERMS = {
  /** creare e modificare fornitori, collegamenti, contratti, clausole, DPA, livelli, piano d'uscita */
  manage: ['caio', 'procurement'],
  /** istruire la verifica (risposte, documenti); il responsabile dell'impiego contribuisce sulla prova propria */
  instruct: ['caio', 'procurement', 'security'],
  /** registrare misure ed eventi (il responsabile dell'impiego solo per i fornitori dei suoi impieghi) */
  measure: ['caio', 'system_owner', 'security', 'procurement'],
  /** contestare, registrare risposte, aprire piani di rientro e concedere proroghe */
  dispute: ['procurement'],
  /** usare il DPA del contratto come prova per gli impieghi serviti (0.9.3: anche `permissions.canUseDpaAsEvidence`) */
  useDpaAsEvidence: ['caio', 'procurement', 'compliance'],
  /** vedere tutto il presidio */
  viewAll: ['caio', 'compliance', 'security', 'procurement', 'auditor', 'board'],
} as const;

export function hasRole(p: Principal, roles: readonly string[]): boolean {
  return roles.includes(p.role);
}
export function requireRole(p: Principal, roles: readonly string[], message: string): void {
  if (!hasRole(p, roles)) throw forbidden(message);
}

export async function assertVendorsActive(db: Executor, tenantId: string): Promise<void> {
  if (!(await activeModules(db, tenantId)).has('vendors')) {
    throw conflict('MODULE_INACTIVE', 'Il presidio «Fornitori» non è attivo per questa organizzazione', { module: 'vendors' });
  }
}

/** Impieghi di cui `userId` è responsabile. */
export async function ownSystemIds(db: Executor, tenantId: string, userId: string): Promise<Set<string>> {
  const rows = await db.select({ id: aiSystems.id }).from(aiSystems).where(and(eq(aiSystems.tenantId, tenantId), eq(aiSystems.ownerId, userId)));
  return new Set(rows.map((r) => r.id));
}

export async function canViewVendor(db: Executor, p: Principal, v: Pick<VendorRow, 'id'>): Promise<boolean> {
  if (hasRole(p, VENDOR_PERMS.viewAll)) return true;
  if (p.role !== 'system_owner') return false;
  const own = await ownSystemIds(db, p.tenantId, p.userId);
  return (await servedSystemIds(db, p.tenantId, v.id)).some((s) => own.has(s));
}

/** Fornitore del tenant visibile a chi chiede; altrimenti 404 identico a un fornitore inesistente (SEC-02). */
export async function loadVisibleVendor(db: Executor, p: Principal, id: string, lock = false): Promise<VendorRow> {
  const q = db.select().from(vendors).where(and(eq(vendors.tenantId, p.tenantId), eq(vendors.id, id)));
  const [v] = lock ? await q.for('update') : await q;
  if (!v || !(await canViewVendor(db, p, v))) throw notFound('Fornitore');
  return v;
}

/** Fornitore indicato nel CORPO della richiesta: di un altro tenant o inesistente → 400 (SEC-05). */
export async function vendorFromBody(db: Executor, p: Principal, id: string, field = 'vendorId'): Promise<VendorRow> {
  const [v] = await db.select().from(vendors).where(and(eq(vendors.tenantId, p.tenantId), eq(vendors.id, id.toLowerCase())));
  if (!v) throw validationError('Il fornitore indicato non esiste nella tua organizzazione', { field });
  if (!(await canViewVendor(db, p, v))) throw validationError('Il fornitore indicato non esiste nella tua organizzazione', { field });
  return v;
}

export async function systemFromBody(db: Executor, tenantId: string, id: string, field = 'systemId') {
  const [s] = await db.select().from(aiSystems).where(and(eq(aiSystems.tenantId, tenantId), eq(aiSystems.id, id.toLowerCase())));
  if (!s) throw validationError('L’impiego indicato non esiste nella tua organizzazione', { field });
  return s;
}

export async function activeUserFromBody(db: Executor, tenantId: string, id: string, field: string, roles?: readonly string[]) {
  const [u] = await db.select({ id: users.id, role: users.role, name: users.name }).from(users).where(and(eq(users.tenantId, tenantId), eq(users.id, id.toLowerCase()), eq(users.active, true)));
  if (!u) throw validationError('La persona indicata non è un utente attivo della tua organizzazione', { field });
  if (roles && !roles.includes(u.role)) throw validationError(`Ruolo non ammesso per questo compito (ammessi: ${roles.join(', ')})`, { field });
  return u;
}

/** Il responsabile di un impiego registra misure ed eventi solo per i fornitori dei suoi impieghi. */
export async function assertCanMeasure(db: Executor, p: Principal, vendorId: string, systemId?: string | null): Promise<void> {
  requireRole(p, VENDOR_PERMS.measure, 'Registrano misure ed eventi CAIO, Security, Procurement o il responsabile dell’impiego');
  if (p.role !== 'system_owner') return;
  const own = await ownSystemIds(db, p.tenantId, p.userId);
  if (systemId) {
    if (!own.has(systemId)) throw forbidden('Registri misure ed eventi solo per i tuoi impieghi');
    return;
  }
  const served = await servedSystemIds(db, p.tenantId, vendorId);
  if (!served.some((s) => own.has(s))) throw forbidden('Registri misure ed eventi solo per i fornitori dei tuoi impieghi');
}

export async function systemsByIds(db: Executor, tenantId: string, ids: string[]) {
  return ids.length ? db.select().from(aiSystems).where(and(eq(aiSystems.tenantId, tenantId), inArray(aiSystems.id, ids))) : [];
}
