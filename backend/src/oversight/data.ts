/**
 * Sorveglianza umana: lettura dei dati (sempre filtrata per tenant, oltre alla RLS), perimetro e permessi calcolati
 * sul server (S.2). Default-deny: ogni azione elenca i ruoli ammessi.
 */
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { NOT_READY } from '../domain/account-ready.js';
import type { Executor } from '../db/client.js';
import type { Principal } from '../auth/types.js';
import { aiSystems, users } from '../db/schema.js';
import {
  decisionPointVersions,
  decisionPoints,
  oversightAssessments,
  oversightContributions,
  oversightAssignments,
  oversightMetrics,
  oversightSettings,
  oversightTimeBases,
  type BasisRow,
  type MetricRow,
  type PointRow,
} from '../db/schema-oversight.js';
import { activeModules } from '../domain/modules.js';
import { conflict, forbidden, notFound } from '../errors.js';
import { now } from '../util/clock.js';
import { DEFAULT_THRESHOLDS, isActiveAssignment, ovToday, versionInProgress, type Contributors, type PointState, type Thresholds } from './rules.js';

export type SystemRow = typeof aiSystems.$inferSelect;
/** `handover`: giro 26, credenziali azzerate in attesa del collegamento nuovo. */
export type UserLite = { id: string; name: string; role: string; active: boolean; handover?: boolean };

export const FULL_READERS = ['caio', 'compliance', 'security', 'auditor'] as const;
export const PERMS = {
  overview: ['caio', 'compliance', 'security', 'auditor', 'board', 'system_owner'],
  /** creare punti, descrivere e progettare (oltre al responsabile dell'impiego) */
  design: ['caio', 'compliance'],
  /** assegnare revisori (oltre al responsabile dell'impiego) */
  assign: ['caio'],
  /** verificare le quattro condizioni */
  assess: ['compliance', 'security'],
  /** caricare i dati mensili (oltre al responsabile dell'impiego) */
  metrics: ['caio', 'compliance', 'security'],
  /** importare il CSV (il responsabile solo per i propri impieghi) */
  importCsv: ['caio', 'compliance', 'security', 'system_owner'],
  documents: ['caio', 'compliance', 'hr', 'security', 'system_owner'],
  timeBasis: ['caio', 'compliance', 'hr'],
  /** impieghi nel perimetro per policy interna (impostazione dell'organizzazione) */
  settings: ['caio', 'compliance'],
} as const;

export const has = (p: Pick<Principal, 'role'>, roles: readonly string[]) => roles.includes(p.role);

export async function assertOversightActive(db: Executor, tenantId: string): Promise<void> {
  if (!(await activeModules(db, tenantId)).has('oversight')) {
    throw conflict('MODULE_INACTIVE', 'Il presidio «Sorveglianza umana» non è attivo per questa organizzazione', { module: 'oversight' });
  }
}

export async function loadSettings(db: Executor, tenantId: string): Promise<{ thresholds: Thresholds; source: 'default' | 'tenant'; policySystemIds: Set<string> }> {
  const [s] = await db.select().from(oversightSettings).where(eq(oversightSettings.tenantId, tenantId));
  const custom = !!s && (s.timeAttentionFactor !== null || s.deviationAttentionShare !== null || s.deviationAlarmShare !== null);
  return {
    thresholds: {
      timeAttentionFactor: s?.timeAttentionFactor ?? DEFAULT_THRESHOLDS.timeAttentionFactor,
      deviationAttentionShare: s?.deviationAttentionShare ?? DEFAULT_THRESHOLDS.deviationAttentionShare,
      deviationAlarmShare: s?.deviationAlarmShare ?? DEFAULT_THRESHOLDS.deviationAlarmShare,
    },
    source: custom ? 'tenant' : 'default',
    policySystemIds: new Set((s?.internalPolicySystemIds ?? []).map((x) => String(x).toLowerCase())),
  };
}

/** Perimetro (D2): incide su persone, alto rischio, oppure segnato dalla policy interna dell'organizzazione. */
export function requiredBecause(s: Pick<SystemRow, 'id' | 'lifecycleStatus' | 'profile' | 'aiActCategory'>, policy: Set<string>): string | null {
  if (s.lifecycleStatus === 'retired') return null;
  const profile = (s.profile ?? {}) as Record<string, unknown>;
  if (profile.affectsNaturalPersons === true) return 'affects_persons';
  if (s.aiActCategory === 'high_risk') return 'high_risk';
  if (policy.has(s.id)) return 'internal_policy';
  return null;
}

export async function tenantUsers(db: Executor, tenantId: string): Promise<UserLite[]> {
  return db.select({ id: users.id, name: users.name, role: users.role, active: users.active, handover: sql<boolean>`exists (select 1 from auth_accounts a where a.user_id = ${users.id} and ${NOT_READY})` }).from(users).where(eq(users.tenantId, tenantId)).orderBy(asc(users.name));
}

export async function tenantSystems(db: Executor, tenantId: string): Promise<SystemRow[]> {
  return db.select().from(aiSystems).where(eq(aiSystems.tenantId, tenantId)).orderBy(asc(aiSystems.code));
}

export async function loadSystem(db: Executor, tenantId: string, id: string): Promise<SystemRow | null> {
  const [s] = await db.select().from(aiSystems).where(and(eq(aiSystems.tenantId, tenantId), eq(aiSystems.id, id)));
  return s ?? null;
}

/** Stato completo dei punti indicati (incarichi, ultima valutazione, ultima versione di ogni mese). */
export async function loadStates(db: Executor, tenantId: string, points: PointRow[]): Promise<Map<string, PointState>> {
  const out = new Map<string, PointState>();
  if (points.length === 0) return out;
  const ids = points.map((p) => p.id);
  const asg = await db.select().from(oversightAssignments).where(and(eq(oversightAssignments.tenantId, tenantId), inArray(oversightAssignments.decisionPointId, ids)));
  const ass = await db
    .select()
    .from(oversightAssessments)
    .where(and(eq(oversightAssessments.tenantId, tenantId), inArray(oversightAssessments.decisionPointId, ids)))
    .orderBy(desc(oversightAssessments.assessedAt), desc(oversightAssessments.id));
  const met = await db
    .select()
    .from(oversightMetrics)
    .where(and(eq(oversightMetrics.tenantId, tenantId), inArray(oversightMetrics.decisionPointId, ids)))
    .orderBy(desc(oversightMetrics.period), desc(oversightMetrics.version));
  const contributors = await loadContributors(db, tenantId, points);
  for (const p of points) {
    const seen = new Set<string>();
    const periods: MetricRow[] = [];
    for (const m of met) {
      if (m.decisionPointId !== p.id || seen.has(m.period)) continue;
      seen.add(m.period);
      periods.push(m);
    }
    out.set(p.id, {
      point: p,
      assignments: asg.filter((a) => a.decisionPointId === p.id),
      assessment: ass.find((a) => a.decisionPointId === p.id) ?? null,
      periods,
      contributors: contributors.get(p.id)!,
    });
  }
  return out;
}

/** Ultima versione approvata registrata di ogni punto (assente = mai approvato). */
export async function lastApprovedVersions(db: Executor, tenantId: string, ids: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (ids.length === 0) return out;
  const rows = await db
    .select({ pointId: decisionPointVersions.decisionPointId, version: decisionPointVersions.version })
    .from(decisionPointVersions)
    .where(and(eq(decisionPointVersions.tenantId, tenantId), inArray(decisionPointVersions.decisionPointId, ids)));
  for (const r of rows) out.set(r.pointId, Math.max(out.get(r.pointId) ?? 0, r.version));
  return out;
}

/**
 * T-174: contributori della versione in preparazione di ogni punto (tabella in sola aggiunta). Per prudenza vi si
 * aggiunge anche `designerId` del punto (ultimo che ha salvato il progetto), così nessun dato precedente va perso.
 * T-190 (sorv-0.3.0): contano i contributi di TUTTI i giri della versione in preparazione. Il giro (`designRound`)
 * serve solo alla storia: un rimando non azzera mai i contributori dentro la stessa versione (chi ha scritto il
 * progetto, o lo ha verificato, resta escluso dall'approvazione finché la versione non è approvata).
 */
export async function loadContributors(db: Executor, tenantId: string, points: PointRow[]): Promise<Map<string, Contributors>> {
  const out = new Map<string, Contributors>();
  if (points.length === 0) return out;
  const ids = points.map((p) => p.id);
  const last = await lastApprovedVersions(db, tenantId, ids);
  const rows = await db
    .select()
    .from(oversightContributions)
    .where(and(eq(oversightContributions.tenantId, tenantId), inArray(oversightContributions.decisionPointId, ids)));
  for (const p of points) {
    const v = versionInProgress(p, last.get(p.id) ?? null);
    const c: Contributors = { designers: new Set(), assessors: new Set() };
    for (const r of rows) {
      if (r.decisionPointId !== p.id || r.pointVersion !== v) continue;
      (r.kind === 'assessment' ? c.assessors : c.designers).add(r.userId);
    }
    if (p.designerId && p.status !== 'approved') c.designers.add(p.designerId);
    out.set(p.id, c);
  }
  return out;
}

/** Registra un contributo al controllo della versione in preparazione (T-174). */
export async function addContribution(db: Executor, tenantId: string, p: PointRow, userId: string, kind: 'design' | 'assessment'): Promise<void> {
  const last = (await lastApprovedVersions(db, tenantId, [p.id])).get(p.id) ?? null;
  await db.insert(oversightContributions).values({ tenantId, decisionPointId: p.id, pointVersion: versionInProgress(p, last), designRound: p.designRound, userId, kind, createdAt: now() });
}

export async function pointsOfTenant(db: Executor, tenantId: string): Promise<PointRow[]> {
  return db.select().from(decisionPoints).where(eq(decisionPoints.tenantId, tenantId)).orderBy(asc(decisionPoints.code));
}

export async function loadPoint(db: Executor, tenantId: string, id: string, lock = false): Promise<PointRow | null> {
  const q = db.select().from(decisionPoints).where(and(eq(decisionPoints.tenantId, tenantId), eq(decisionPoints.id, id)));
  const [p] = lock ? await q.for('update') : await q;
  return p ?? null;
}

/** Base per i tempi attiva che copre l'impiego (quella dell'impiego, altrimenti quella dell'organizzazione). */
export async function activeBases(db: Executor, tenantId: string): Promise<BasisRow[]> {
  return db
    .select()
    .from(oversightTimeBases)
    .where(and(eq(oversightTimeBases.tenantId, tenantId), isNull(oversightTimeBases.revokedAt)))
    .orderBy(desc(oversightTimeBases.registeredAt), desc(oversightTimeBases.id));
}
export function basisFor(bases: BasisRow[], systemId: string | null): BasisRow | null {
  return (systemId ? bases.find((b) => b.scope === 'system' && b.systemId === systemId) : undefined) ?? bases.find((b) => b.scope === 'tenant') ?? null;
}

/* ---------------------------------------------------------------- visibilità (S.2) */

export function canSeeSystem(p: Principal, s: Pick<SystemRow, 'ownerId'>): boolean {
  if (has(p, [...FULL_READERS, 'board'])) return true;
  return p.role === 'system_owner' && s.ownerId === p.userId;
}

export function canSeePoint(p: Principal, systemOwnerId: string | null, state: Pick<PointState, 'assignments'>): boolean {
  if (has(p, FULL_READERS)) return true;
  if (p.role === 'system_owner') return systemOwnerId === p.userId;
  if (p.role === 'hr') return state.assignments.some((a) => a.userId === p.userId && isActiveAssignment(a));
  return false;
}

/**
 * Punto del tenant visibile a chi chiede: inesistente o di un altro tenant → 404; board e procurement → 403 (il
 * dettaglio non è per loro); non visibile → 404 identico.
 */
export async function loadVisiblePoint(db: Executor, p: Principal, id: string, lock = false): Promise<{ point: PointRow; system: SystemRow; state: PointState }> {
  const point = await loadPoint(db, p.tenantId, id, lock);
  if (!point) throw notFound('Punto decisionale');
  if (p.role === 'board' || p.role === 'procurement') throw forbidden('Il dettaglio dei punti decisionali non è disponibile per il tuo ruolo');
  const system = await loadSystem(db, p.tenantId, point.systemId);
  if (!system) throw notFound('Punto decisionale');
  const state = (await loadStates(db, p.tenantId, [point])).get(point.id)!;
  if (!canSeePoint(p, system.ownerId, state)) throw notFound('Punto decisionale');
  return { point, system, state };
}

export type PointPermissions = {
  canEditIdentify: boolean;
  canEditDesign: boolean;
  canAssign: boolean;
  canAssess: boolean;
  canRecordMetrics: boolean;
  canRegisterTimeBasis: boolean;
};

/**
 * Permessi sul punto. `contributors` (T-174): chi ha contribuito al progetto della versione corrente non verifica;
 * senza, vale il solo `designerId` (chiamate che non riguardano la verifica).
 */
export function permissionsOf(p: Principal, point: PointRow, systemOwnerId: string | null, contributors?: Contributors): PointPermissions {
  const owner = systemOwnerId === p.userId;
  const designer = has(p, PERMS.design) || owner;
  return {
    canEditIdentify: designer && point.step === 'identify',
    canEditDesign: designer && point.step === 'design',
    canAssign: (has(p, PERMS.assign) || owner) && !['rejected', 'retired'].includes(point.status),
    canAssess: has(p, PERMS.assess) && !owner && p.userId !== point.designerId && !contributors?.designers.has(p.userId) && point.step === 'conditions',
    canRecordMetrics: (has(p, PERMS.metrics) || owner) && point.status === 'approved',
    canRegisterTimeBasis: has(p, PERMS.timeBasis),
  };
}

export const canDesign = (p: Principal, systemOwnerId: string | null) => has(p, PERMS.design) || systemOwnerId === p.userId;
export { ovToday };
