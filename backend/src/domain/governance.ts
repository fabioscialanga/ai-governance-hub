/**
 * Governance score. Calcolato SEMPRE dai dati, con numeratore, denominatore e versione delle regole.
 * Le regole (componenti e pesi) sono versionate: cambiare pesi o definizioni richiede una nuova versione,
 * e il confronto con il periodo precedente dichiara se perimetro o regole sono cambiati
 * (principio di progetto: un indicatore non deve poter migliorare senza che migliori davvero il presidio).
 */
import { and, desc, eq, lt, sql } from 'drizzle-orm';
import type { Executor } from '../db/client.js';
import { aiSystems, auditEvents, evidence, governanceSnapshots, profileDeclarations, roleQualifications, tenants } from '../db/schema.js';
import { today, toDay } from '../util/dates.js';
import { computeChains, isVerified, type SystemChains } from './compliance.js';
import { oversightScoreComponent } from '../oversight/view.js';

export type Component = { key: string; label: string; numerator: number; denominator: number };

/**
 * Regole `score-1.2.0` (docs/analisi/03-governance-score.md §2, pesi 0,20 / 0,25 / 0,35 / 0,20).
 * Differenza rispetto a `score-1.1.0` (SEC-63, T-71): in `inventory` contano solo gli impieghi con profilo
 * completo E categoria AI Act CONFERMATA e senza dichiarazioni sul profilo in attesa di conferma: creare
 * impieghi o dichiarare fatti senza un'approvazione non può alzare lo score.
 * Regole precedenti (`score-1.1.0`):
 * Differenze rispetto a `score-1.0.0` (calcolo cambiato, quindi nuova versione):
 * - l'unità è l'IMPIEGO; il perimetro P esclude bozze e impieghi ritirati;
 * - `inventory`: al numeratore solo gli impieghi con profilo di applicabilità completo (nessun fatto ignoto);
 * - `requirements_covered`: per istanza (impiego × obbligo) applicabile o da determinare e IN VIGORE; un obbligo
 *   da determinare conta come non coperto; gli obblighi non ancora in vigore sono esclusi (doc 03 §2.3);
 * - `human_oversight`: denominatore = impieghi che hanno almeno un obbligo di sorveglianza in vigore;
 * - `qualified_roles`: informativo (peso 0) e presente solo se il presidio "people" è attivo.
 */
export const SCORE_RULES = {
  version: 'score-1.2.0',
  components: [
    { key: 'inventory', label: 'impieghi con profilo completo e categoria confermata sugli attesi', weight: 0.2 },
    { key: 'risk_approved', label: 'con classificazione e rischio approvati', weight: 0.25 },
    { key: 'requirements_covered', label: 'obblighi in vigore coperti da una prova', weight: 0.35 },
    { key: 'human_oversight', label: 'con sorveglianza umana definita', weight: 0.2 },
    { key: 'qualified_roles', label: 'ruoli critici qualificati', weight: 0 },
  ],
} as const;

/**
 * Regole `score-1.3.0` (sorv-0.2.0, D10): uguali a `score-1.2.0` tranne `human_oversight`, che con il presidio
 * «Sorveglianza umana» attivo conta gli impieghi del perimetro con controllo umano DEFINITO E OPERANTE su quelli che lo
 * richiedono (incide su persone, alto rischio o policy interna; un impiego senza punti decisionali conta come scoperto).
 * La componente porta `provenance: 'self_declared'` (nessuna verifica indipendente in questo backend). Con il presidio
 * spento restano le regole `score-1.2.0`, invariate.
 */
export const SCORE_RULES_OVERSIGHT = {
  version: 'score-1.3.0',
  components: SCORE_RULES.components.map((c) => (c.key === 'human_oversight' ? { ...c, label: 'impieghi con controllo umano definito e operante' } : c)),
} as const;
export const rulesFor = (modules: Set<string>) => (modules.has('oversight') ? SCORE_RULES_OVERSIGHT : SCORE_RULES);

export const OVERSIGHT_CATEGORY = 'human_oversight';
const IN_PERIMETER = new Set(['pilot', 'onboarding', 'active', 'suspended']);

/** Media pesata dei rapporti (ognuno limitato a 1), su 100, arrotondata. Componenti con denominatore 0 escluse. */
export function scoreFrom(components: Component[], rules: { components: readonly { key: string; weight: number }[] } = SCORE_RULES): number {
  let num = 0;
  let den = 0;
  for (const r of rules.components) {
    const c = components.find((x) => x.key === r.key);
    if (!c || c.denominator <= 0 || r.weight <= 0) continue;
    num += r.weight * Math.min(1, c.numerator / c.denominator);
    den += r.weight;
  }
  return den === 0 ? 0 : Math.round((100 * num) / den);
}

export function riskApproved(
  system: { aiActClassStatus: string | null },
  riskEvidence: { status: string; version: number; uploadedAt: Date; validUntil: string | null; reviewedBy: string | null; uploadedBy: string }[],
  ref = today(),
): boolean {
  if (system.aiActClassStatus !== 'confirmed') return false;
  const latest = [...riskEvidence].sort((a, b) => b.uploadedAt.getTime() - a.uploadedAt.getTime())[0];
  return !!latest && isVerified(latest, ref);
}

/** Sorveglianza "definita": tutte le catene di sorveglianza IN VIGORE dell'impiego sono complete. */
export function oversightDefined(chains: SystemChains | undefined): boolean | null {
  const rows = chains?.rows.filter((r) => r.requirement.category === OVERSIGHT_CATEGORY && r.inForce) ?? [];
  if (rows.length === 0) return null; // la sorveglianza non è richiesta da obblighi in vigore
  return rows.every((r) => r.status === 'complete');
}

export async function computeComponents(db: Executor, tenantId: string, modules: Set<string>) {
  const ref = today();
  const [tenant] = await db.select().from(tenants).where(eq(tenants.id, tenantId));
  const all = await db.select().from(aiSystems).where(eq(aiSystems.tenantId, tenantId));
  const systems = all.filter((s) => s.lifecycleStatus !== 'retired');
  const perimeter = systems.filter((s) => IN_PERIMETER.has(s.lifecycleStatus));
  const riskEv = await db
    .select()
    .from(evidence)
    .where(and(eq(evidence.tenantId, tenantId), eq(evidence.kind, 'EVT-RISK-ASSESSMENT')));
  const chains = await computeChains(db, tenantId);

  const pending = new Set(
    (
      await db
        .select({ systemId: profileDeclarations.systemId })
        .from(profileDeclarations)
        .where(and(eq(profileDeclarations.tenantId, tenantId), eq(profileDeclarations.status, 'pending')))
    ).map((r) => r.systemId),
  );
  const profileComplete = perimeter.filter(
    (s) =>
      s.aiActClassStatus === 'confirmed' &&
      !pending.has(s.id) &&
      !(chains.get(s.id)?.rows ?? []).some((r) => r.applicability === 'undetermined'),
  ).length;
  const riskOk = perimeter.filter((s) => riskApproved(s, riskEv.filter((e) => e.systemId === s.id), ref)).length;
  let reqDen = 0;
  let reqNum = 0;
  let ovDen = 0;
  let ovNum = 0;
  for (const s of perimeter) {
    const ch = chains.get(s.id);
    for (const r of ch?.rows ?? []) {
      if (!r.inForce) continue;
      reqDen++;
      if (r.status === 'complete') reqNum++;
    }
    const ov = oversightDefined(ch);
    if (ov !== null) {
      ovDen++;
      if (ov) ovNum++;
    }
  }

  const components: Component[] = [
    {
      key: 'inventory',
      label: SCORE_RULES.components[0].label,
      numerator: profileComplete,
      denominator: Math.max(tenant.expectedAiSystems, systems.length),
    },
    { key: 'risk_approved', label: SCORE_RULES.components[1].label, numerator: riskOk, denominator: perimeter.length },
    { key: 'requirements_covered', label: SCORE_RULES.components[2].label, numerator: reqNum, denominator: reqDen },
    { key: 'human_oversight', label: SCORE_RULES.components[3].label, numerator: ovNum, denominator: ovDen },
  ];
  if (modules.has('oversight')) {
    // score-1.3.0: la componente la calcola il presidio (controllo definito e operante sugli impieghi che lo richiedono)
    const ov = await oversightScoreComponent(db, tenantId, (s) => IN_PERIMETER.has(s.lifecycleStatus));
    components[3] = { key: 'human_oversight', label: SCORE_RULES_OVERSIGHT.components[3].label, numerator: ov.numerator, denominator: ov.denominator };
  }
  if (modules.has('people')) {
    const quals = await db.select().from(roleQualifications).where(eq(roleQualifications.tenantId, tenantId));
    components.push({
      key: 'qualified_roles',
      label: SCORE_RULES.components[4].label,
      numerator: quals.filter((q) => q.validUntil && q.validUntil >= ref).length,
      denominator: quals.length,
    });
  }
  return { tenant, components, chains, systems, perimeter };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export async function computeGovernance(db: Executor, tenantId: string, modules: Set<string>, pre?: Awaited<ReturnType<typeof computeComponents>>) {
  // giro 22 (§0.7 dashboard): chi ha già i componenti (GET /dashboard) li passa: niente secondo calcolo completo
  const { tenant, components, systems, perimeter } = pre ?? (await computeComponents(db, tenantId, modules));
  const rules = rulesFor(modules);
  const score = scoreFrom(components, rules);
  const period = today().slice(0, 7);
  const oversightProvenance = await humanOversightProvenance(db, tenantId, modules);
  const [prev] = await db
    .select()
    .from(governanceSnapshots)
    .where(and(eq(governanceSnapshots.tenantId, tenantId), lt(governanceSnapshots.period, period)))
    .orderBy(desc(governanceSnapshots.period))
    .limit(1);

  const changeReasons: string[] = [];
  let previousScore: number | null = null;
  if (prev) {
    const rulesSame = prev.rulesVersion === rules.version;
    // confronto solo a parità di regole (doc 03 §4.3): lo snapshot non conserva gli input per ricalcolarlo
    if (rulesSame) previousScore = Math.round(prev.score);
    // giro 22: solo i conteggi delle tre azioni che servono, calcolati nel database (prima: ogni voce del registro dopo
    // la fotografia, con il suo `after`, a ogni apertura del cruscotto)
    const counts = (
      await db.execute(sql`
        select action, case when action = 'evidence.approved' and after->>'kind' = 'EVT-RISK-ASSESSMENT' then 'ra' else '' end as k, count(*)::int as n
          from audit_events
         where tenant_id = ${tenantId} and occurred_at > ${prev.takenAt.toISOString()}::timestamptz
           and action in ('evidence.approved', 'evidence.rejected', 'system.created')
         group by 1, 2`)
    ).rows as { action: string; k: string; n: number }[];
    const cnt = (action: string, k?: string) => counts.filter((c) => c.action === action && (k === undefined || c.k === k)).reduce((a, c) => a + Number(c.n), 0);
    const ev = cnt('evidence.approved', '');
    const ra = cnt('evidence.approved', 'ra');
    const rejected = cnt('evidence.rejected');
    const created = cnt('system.created');
    if (ev) changeReasons.push(plural(ev, 'prova approvata', 'prove approvate'));
    if (ra) changeReasons.push(plural(ra, 'valutazione chiusa', 'valutazioni chiuse'));
    if (rejected) changeReasons.push(plural(rejected, 'prova respinta', 'prove respinte'));
    if (created) changeReasons.push(plural(created, 'impiego censito', 'impieghi censiti'));
    const perimeterSame = prev.expectedSystems === tenant.expectedAiSystems;
    if (!rulesSame) {
      changeReasons.push(
        `Regole di calcolo cambiate da ${prev.rulesVersion} a ${rules.version}: il valore di ${prev.period} (${Math.round(prev.score)}) non è confrontabile e la serie riparte`,
      );
    }
    if (!perimeterSame) changeReasons.push(`Perimetro cambiato: impieghi attesi da ${prev.expectedSystems} a ${tenant.expectedAiSystems}`);
    if (perimeterSame && rulesSame) changeReasons.push('Perimetro e soglie invariati');
    else if (perimeterSame) changeReasons.push('Perimetro invariato');
  }

  return {
    score,
    previousScore,
    previousPeriod: prev?.period ?? null,
    previousRulesVersion: prev?.rulesVersion ?? null,
    changeReasons,
    perimeter: `${perimeter.length} impieghi nel perimetro (${systems.length} censiti) su ${tenant.expectedAiSystems} attesi${tenant.perimeterNote ? ` (${tenant.perimeterNote})` : ''}`,
    rulesVersion: rules.version,
    weights: rules.components.filter((c) => c.key !== 'qualified_roles' || modules.has('people')).map((c) => ({ key: c.key, weight: c.weight })),
    components: components.map((c) => {
      const w = rules.components.find((r) => r.key === c.key)?.weight ?? 0;
      return {
        ...c,
        weight: w,
        status: c.denominator === 0 ? 'not_applicable' : w > 0 ? 'active' : 'informational',
        // sorv-0.2.0 (S.7): con il presidio attivo la componente è autodichiarata finché non c'è una verifica indipendente
        // audit-0.2.0 (V.7): «verificata» quando ogni punto ha una verifica indipendente di efficacia positiva nell'ultimo anno
        ...(c.key === 'human_oversight' && modules.has('oversight') ? { provenance: oversightProvenance } : {}),
      };
    }),
    computedAt: new Date().toISOString(),
    referenceDate: today(),
  };
}

export { toDay };

/** Provenienza della componente `human_oversight`: verificata solo con il presidio «Verifiche indipendenti» attivo. */
async function humanOversightProvenance(db: Executor, tenantId: string, modules: Set<string>): Promise<'self_declared' | 'independently_verified'> {
  if (!modules.has('oversight') || !modules.has('assurance')) return 'self_declared';
  const { decisionPoints } = await import('../db/schema-oversight.js');
  const points = (await db.select().from(decisionPoints).where(eq(decisionPoints.tenantId, tenantId))).filter((p) => p.status !== 'retired');
  const yearAgo = new Date(`${today()}T00:00:00Z`).getTime() - 365 * 86_400_000;
  const ok =
    points.length > 0 &&
    points.every((p) => !!p.effectivenessCheckedAt && p.effectivenessCheckedAt.getTime() >= yearAgo && (p.effectivenessOutcome === 'effective' || p.effectivenessOutcome === 'effective_with_findings'));
  return ok ? 'independently_verified' : 'self_declared';
}
