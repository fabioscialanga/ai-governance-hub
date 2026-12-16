/**
 * Motore di applicabilità (doc 02 §3): valuta le regole del catalogo sui fatti del profilo dell'impiego,
 * con logica a TRE valori. Un fatto ignoto (null) non vale `false`: produce un requisito "da determinare"
 * (`undetermined`), che conta come non coperto e non come non applicabile.
 */
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { Executor } from '../db/client.js';
import { aiSystems, controls, controlTemplates, requirements, systemRequirements, tenants, users } from '../db/schema.js';
import type { Principal } from '../auth/types.js';
import { recordEvent } from '../audit/audit.js';
import type { Condition, Preset } from '../catalog/taxonomy.js';
import { today } from '../util/dates.js';

export type Tri = boolean | null;
export type Facts = Record<string, unknown>;
type SystemRow = typeof aiSystems.$inferSelect;
type TenantRow = typeof tenants.$inferSelect;
type RequirementRow = typeof requirements.$inferSelect;

/** Requisiti attivi nel prodotto in questo rilascio (campo `mvp` del catalogo). */
export const PRODUCT_RELEASE = 1;

/** Fatti dell'impiego con le chiavi del catalogo (`tenant.*`, `system.*`, `classification.*`). */
export function factsFor(tenant: Pick<TenantRow, 'isPublicBody' | 'providesPublicServices' | 'employeeCountBand'>, s: SystemRow): Facts {
  const f: Facts = {
    'tenant.isPublicBody': tenant.isPublicBody,
    'tenant.providesPublicServices': tenant.providesPublicServices,
    'tenant.employeeCountBand': tenant.employeeCountBand,
    'system.aiActRoles': s.aiActRoles && s.aiActRoles.length ? s.aiActRoles : null,
    'system.personalData': s.personalData,
    'system.specialCategories': s.specialCategories,
    'classification.aiActCategory': s.aiActCategory,
    'classification.highRiskRoute': s.highRiskRoute,
    'classification.annexIIIPoint': s.annexIIIPoint,
    'classification.art25RoleShift': s.art25RoleShift,
  };
  for (const [k, v] of Object.entries(s.profile ?? {})) {
    const key = `system.${k}`;
    if (!(key in f)) f[key] = v;
  }
  return f;
}

/** Valutazione a tre valori. I fatti ignoti incontrati vengono raccolti in `unknown`. */
export function evaluate(c: Condition, facts: Facts, unknown: Set<string> = new Set()): Tri {
  if ('always' in c) return true;
  if ('all' in c) {
    let res: Tri = true;
    for (const x of c.all) {
      const v = evaluate(x, facts, unknown);
      if (v === false) return false;
      if (v === null) res = null;
    }
    return res;
  }
  if ('any' in c) {
    let res: Tri = false;
    for (const x of c.any) {
      const v = evaluate(x, facts, unknown);
      if (v === true) return true;
      if (v === null) res = null;
    }
    return res;
  }
  if ('not' in c) {
    const v = evaluate(c.not, facts, unknown);
    return v === null ? null : !v;
  }
  if ('ref' in c) throw new Error(`Riferimento non espanso: ${c.ref}`);
  const v = facts[c.fact];
  // operatori a due valori: dicono se il fatto è stabilito, non sono mai ignoti
  if (c.op === 'known') return v !== null && v !== undefined;
  if (c.op === 'unknown') return v === null || v === undefined;
  if (v === null || v === undefined) {
    unknown.add(c.fact);
    return null;
  }
  switch (c.op) {
    case 'isTrue':
      return v === true;
    case 'isFalse':
      return v === false;
    case 'eq':
      return v === c.value;
    case 'neq':
      return v !== c.value;
    case 'in':
      return (c.value as unknown[]).includes(v);
    case 'notIn':
      return !(c.value as unknown[]).includes(v);
    case 'contains':
      if (Array.isArray(v)) return v.includes(c.value);
      // ruoli a tre valori del motore d'inquadramento del Wizard: { provider: true|false|null, … }
      if (typeof v === 'object') {
        const r = (v as Record<string, unknown>)[String(c.value)];
        if (r === null) {
          unknown.add(c.fact);
          return null;
        }
        return r === true;
      }
      return false;
    case 'includesAny':
      return Array.isArray(v) && v.some((x) => (c.value as unknown[]).includes(x));
    case 'countIn':
      return Array.isArray(v) && v.filter((x) => (c.value as unknown[]).includes(x)).length >= c.min;
  }
}

/** Sostituisce i `ref` con le definizioni (al caricamento), così il motore lavora solo sui dati del DB. */
export function expandRefs(c: Condition, defs: Record<string, Condition>, depth = 0): Condition {
  if (depth > 20) throw new Error('definizioni ricorsive');
  if ('ref' in c) return expandRefs(defs[c.ref], defs, depth + 1);
  if ('all' in c) return { all: c.all.map((x) => expandRefs(x, defs, depth + 1)) };
  if ('any' in c) return { any: c.any.map((x) => expandRefs(x, defs, depth + 1)) };
  if ('not' in c) return { not: expandRefs(c.not, defs, depth + 1) };
  return c;
}

/** Data di decorrenza: data fissa o preset dipendente da un fatto (es. percorso Allegato I/III). */
export function appliesFromDate(af: Record<string, unknown>, facts: Facts): string {
  if (typeof af.date === 'string') return af.date;
  const p = af.preset as Preset | undefined;
  if (p) {
    const v = facts[p.byFact];
    return (typeof v === 'string' && p.values[v]) || p.default;
  }
  return '2000-01-01';
}

export type RequirementOutcome = {
  applicability: 'applicable' | 'not_applicable' | 'undetermined';
  unknownFacts: string[];
  appliesFrom: string;
};

export function evaluateRequirement(r: Pick<RequirementRow, 'applicability' | 'appliesFrom'>, facts: Facts): RequirementOutcome {
  const unknown = new Set<string>();
  const v = evaluate(r.applicability as Condition, facts, unknown);
  return {
    applicability: v === true ? 'applicable' : v === false ? 'not_applicable' : 'undetermined',
    unknownFacts: v === null ? [...unknown].sort() : [],
    appliesFrom: appliesFromDate(r.appliesFrom, facts),
  };
}

const ROLE_FALLBACK_LABEL: Record<string, string> = {
  compliance: 'Compliance',
  security: 'Security',
  procurement: 'Acquisti',
  hr: 'HR / Learning',
  caio: 'CAIO',
};

export type EvaluationSummary = {
  applicable: number;
  undetermined: number;
  notApplicable: number;
  notDue: number;
  openFacts: string[];
  added: string[];
  removed: string[];
  changed: string[];
};

/**
 * Valuta tutti i requisiti del catalogo del tenant per un impiego, salva l'esito con la versione dei
 * criteri e crea i controlli mancanti per i requisiti applicabili o da determinare.
 */
export async function evaluateSystem(
  db: Executor,
  tenantId: string,
  systemId: string,
  actor: Principal | null,
  opts: { confirmedBy?: string | null; confirmedAt?: Date | null; reason?: string; silent?: boolean } = {},
): Promise<EvaluationSummary> {
  const [tenant] = await db.select().from(tenants).where(eq(tenants.id, tenantId));
  const [system] = await db.select().from(aiSystems).where(and(eq(aiSystems.tenantId, tenantId), eq(aiSystems.id, systemId)));
  if (!tenant || !system) throw new Error('impiego o tenant assente');
  const reqs = (
    await db.select().from(requirements).where(eq(requirements.tenantId, tenantId)).orderBy(asc(requirements.sortOrder))
  ).filter((r) => r.mvp <= PRODUCT_RELEASE);
  const existing = await db
    .select()
    .from(systemRequirements)
    .where(and(eq(systemRequirements.tenantId, tenantId), eq(systemRequirements.systemId, systemId)));
  const byReq = new Map(existing.map((x) => [x.requirementId, x]));
  const facts = factsFor(tenant, system);
  const rulesVersion = tenant.rulesVersion ?? 'n/d';
  const catalogVersion = tenant.catalogVersion ?? 'n/d';
  const now = new Date();
  const ref = today();
  const summary: EvaluationSummary = { applicable: 0, undetermined: 0, notApplicable: 0, notDue: 0, openFacts: [], added: [], removed: [], changed: [] };
  const open = new Set<string>();
  const neededTemplates = new Set<string>();

  for (const r of reqs) {
    const out = evaluateRequirement(r, facts);
    const prev = byReq.get(r.id);
    const values = {
      applicability: out.applicability,
      unknownFacts: out.unknownFacts,
      appliesFrom: out.appliesFrom,
      position: r.sortOrder,
      rulesVersion,
      catalogVersion,
      evaluatedAt: now,
    };
    if (prev) {
      await db.update(systemRequirements).set(values).where(and(eq(systemRequirements.tenantId, tenantId), eq(systemRequirements.id, prev.id)));
      if (prev.applicability !== out.applicability) {
        if (prev.applicability === 'not_applicable') summary.added.push(r.code);
        else if (out.applicability === 'not_applicable') summary.removed.push(r.code);
        else summary.changed.push(r.code);
      }
    } else {
      await db.insert(systemRequirements).values({
        tenantId,
        systemId,
        requirementId: r.id,
        ...values,
        confirmedBy: opts.confirmedBy ?? null,
        confirmedAt: opts.confirmedAt ?? null,
      });
      if (out.applicability !== 'not_applicable') summary.added.push(r.code);
    }
    if (out.applicability === 'not_applicable') summary.notApplicable++;
    else {
      if (out.applicability === 'applicable') summary.applicable++;
      else summary.undetermined++;
      if (out.appliesFrom > ref) summary.notDue++;
      out.unknownFacts.forEach((f) => open.add(f));
      neededTemplates.add(r.controlCodes[0]);
    }
  }
  summary.openFacts = [...open].sort();

  // controlli: uno per (impiego, modello di controllo), con owner nominato (mai un ufficio, se una persona esiste)
  if (neededTemplates.size) {
    const have = new Set(
      (
        await db
          .select({ code: controls.templateCode })
          .from(controls)
          .where(and(eq(controls.tenantId, tenantId), eq(controls.systemId, systemId)))
      ).map((c) => c.code),
    );
    const missing = [...neededTemplates].filter((c) => !have.has(c));
    if (missing.length) {
      const tpls = await db
        .select()
        .from(controlTemplates)
        .where(and(eq(controlTemplates.tenantId, tenantId), inArray(controlTemplates.code, missing)));
      const people = await db
        .select({ id: users.id, role: users.role })
        .from(users)
        .where(and(eq(users.tenantId, tenantId), eq(users.active, true)))
        .orderBy(asc(users.name));
      for (const t of tpls) {
        const ownerId =
          t.defaultOwnerRole === 'system_owner' ? system.ownerId : people.find((p) => p.role === t.defaultOwnerRole)?.id ?? system.ownerId;
        await db.insert(controls).values({
          tenantId,
          systemId,
          templateCode: t.code,
          title: t.title,
          ownerId: ownerId ?? null,
          ownerLabel: ownerId ? null : ROLE_FALLBACK_LABEL[t.defaultOwnerRole] ?? t.defaultOwnerRole,
          evidenceKind: t.evidenceTypes.find((e) => e.mandatory)?.code ?? t.evidenceTypes[0]?.code ?? 'EVT-GENERIC',
          expectedEvidence: t.title,
        });
      }
    }
  }

  await db
    .update(aiSystems)
    .set({ applicabilityRulesVersion: rulesVersion, applicabilityCatalogVersion: catalogVersion, applicabilityEvaluatedAt: now })
    .where(and(eq(aiSystems.tenantId, tenantId), eq(aiSystems.id, systemId)));

  if (!opts.silent && (summary.added.length || summary.removed.length || summary.changed.length)) {
    await recordEvent(db, actor, tenantId, {
      action: 'applicability.evaluated',
      entityType: 'ai_system',
      entityId: systemId,
      systemId,
      summary: `Obblighi ricalcolati per ${system.name} (criteri ${rulesVersion}): ${summary.applicable} applicabili, ${summary.undetermined} da determinare`,
      rationale: opts.reason ?? null,
      after: {
        rulesVersion,
        catalogVersion,
        added: summary.added,
        removed: summary.removed,
        changed: summary.changed,
        openFacts: summary.openFacts,
      },
    });
  }
  return summary;
}
