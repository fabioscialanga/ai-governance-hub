/**
 * Confronto interno (presidio `benchmark`, contratto `docs/contratto-api-confronto.md`, conf-0.1.0, migrazione 0049).
 *
 * - Gli indicatori si confrontano con l'organizzazione stessa: nel tempo (fotografie trimestrali, solo a parità di
 *   regole: SoD-CON-4) e tra gruppi di impieghi (un criterio per volta, mai per persona: SoD-CON-2).
 * - I numeri vengono dalle funzioni che li calcolano già per il cruscotto: `computeComponents` (indicatore di governance,
 *   stessi totali di `GET /dashboard` e `GET /compliance/overview`), `riskApproved`, `oversightDefined`,
 *   `oversightScoreComponent` (sorveglianza, quando il presidio è attivo). Nessuna chiamata di rete: nessun dato esce.
 * - SoD-CON-3: un gruppo si mostra solo con almeno 3 impieghi e 2 responsabili distinti; i più piccoli confluiscono in
 *   «Altri», e se «Altri» non basta vi entra il gruppo visibile più piccolo. Ogni valore di un gruppo vale solo se gli
 *   impieghi che lo compongono sono almeno 3 con 2 responsabili; se in un criterio un solo gruppo nasconde un valore, lo
 *   nasconde anche il gruppo più piccolo che lo mostra (così il totale meno gli altri non lo rivela). I gruppi mostrano
 *   percentuali e numero di impieghi, mai numeratori, responsabili o persone.
 */
import { createHash } from 'node:crypto';
import { and, asc, desc, eq, inArray, lt, sql } from 'drizzle-orm';
import type { Executor, Tx } from '../db/client.js';
import { aiSystems, evidence, governanceSnapshots, profileDeclarations, tasks, users } from '../db/schema.js';
import { comparisonReferences, comparisonSnapshots, type ComparisonByGroup, type ComparisonGroupCount } from '../db/schema-comparison.js';
import type { Principal } from '../auth/types.js';
import { AppError } from '../errors.js';
import { recordEvent } from '../audit/audit.js';
import { activeModules } from './modules.js';
import { computeComponents, oversightDefined, riskApproved, rulesFor } from './governance.js';
import { oversightScoreComponent } from '../oversight/view.js';
import { today } from '../util/dates.js';
import { romeDay } from '../util/clock.js';
import {
  AREA_NONE_LABEL,
  BOUNDARY_TEXT,
  COMPARISON_MODULE,
  COMPARISON_SETTERS,
  DEFAULT_PERIODS,
  DOCUMENTED_RULES,
  GROUP_KEYS,
  GROUP_LABELS,
  GROUP_VALUES,
  GROUPS_NOTE,
  GROUPS_TOO_FEW,
  INDICATOR_KEYS,
  INDICATOR_LABELS,
  KIND_LABELS,
  MIN_OWNERS,
  MIN_SYSTEMS,
  NOTICE_TEXT,
  ONE_SNAPSHOT,
  OTHERS_KEY,
  OTHERS_LABEL,
  VALUE_HIDDEN,
  WHY_TEXT,
  dayText,
  indicatorSentence,
  pct,
  type GroupBy,
  type IndicatorKey,
} from './comparison-texts.js';

/* ------------------------------------------------------------------ periodi */

/** «2026-Q4» del giorno indicato (fuso di Roma). */
export const quarterOf = (day: string) => `${day.slice(0, 4)}-Q${Math.floor((Number(day.slice(5, 7)) - 1) / 3) + 1}`;
/** Ultimo giorno del trimestre del giorno indicato. */
export function quarterEnd(day: string): string {
  const y = Number(day.slice(0, 4));
  const q = Math.floor((Number(day.slice(5, 7)) - 1) / 3) + 1;
  const d = new Date(Date.UTC(y, q * 3, 0));
  return d.toISOString().slice(0, 10);
}
/** Trimestre precedente: «2026-Q1» → «2025-Q4». */
export function previousQuarter(period: string): string {
  const y = Number(period.slice(0, 4));
  const q = Number(period.slice(6));
  return q === 1 ? `${y - 1}-Q4` : `${y}-Q${q - 1}`;
}

/* ------------------------------------------------------------------ fatti per impiego */

type Ratio = { num: number; den: number };
export type SystemFacts = {
  id: string;
  code: string;
  name: string;
  lifecycleStatus: string;
  ownerId: string | null;
  groups: Record<GroupBy, string>;
  areaLabel: string;
  ind: Record<IndicatorKey, Ratio | null>;
};
export type ComparisonWorld = {
  period: string;
  scoreRules: string;
  rules: Record<IndicatorKey, string>;
  totals: Record<IndicatorKey, Ratio>;
  systems: SystemFacts[];
  areaLabels: Map<string, string>;
};

/** Chiave stabile e non leggibile di un'area (il nome resta nell'etichetta). */
const areaKey = (name: string) => `a-${createHash('sha256').update(name.normalize('NFKC').trim().toLowerCase(), 'utf8').digest('hex').slice(0, 12)}`;
function sourcingOf(s: { aiActRoles: string[] | null; providerName: string | null }): string {
  if ((s.aiActRoles ?? []).includes('provider')) return 'internal';
  if (s.providerName && s.providerName.trim()) return 'external';
  return 'unknown';
}

/**
 * Il «mondo» del confronto: totali dell'indicatore di governance (la stessa funzione del cruscotto) e, per ogni impiego
 * non ritirato, il suo contributo a ciascun indicatore (per i gruppi). Il contributo per impiego usa le stesse funzioni
 * di lettura (`riskApproved`, `oversightDefined`, `oversightScoreComponent`); i test controllano che la somma dei
 * contributi coincida con i totali.
 */
export async function comparisonWorld(db: Executor, tenantId: string): Promise<ComparisonWorld> {
  const mods = await activeModules(db, tenantId);
  const { components, chains, systems, perimeter } = await computeComponents(db, tenantId, mods);
  const scoreRules = rulesFor(mods).version;
  const ref = today();
  const inPerimeter = new Set(perimeter.map((s) => s.id));
  const riskEv = await db.select().from(evidence).where(and(eq(evidence.tenantId, tenantId), eq(evidence.kind, 'EVT-RISK-ASSESSMENT')));
  const pending = new Set(
    (await db.select({ systemId: profileDeclarations.systemId }).from(profileDeclarations).where(and(eq(profileDeclarations.tenantId, tenantId), eq(profileDeclarations.status, 'pending')))).map((r) => r.systemId),
  );
  const oversightOn = mods.has('oversight');
  const areaLabels = new Map<string, string>();
  const out: SystemFacts[] = [];
  for (const s of [...systems].sort((a, b) => a.code.localeCompare(b.code))) {
    const ch = chains.get(s.id);
    const perim = inPerimeter.has(s.id);
    const rows = ch?.rows ?? [];
    const profileOk = perim && s.aiActClassStatus === 'confirmed' && !pending.has(s.id) && !rows.some((r) => r.applicability === 'undetermined');
    const riskOk = perim && riskApproved(s, riskEv.filter((e) => e.systemId === s.id), ref);
    let reqNum = 0;
    let reqDen = 0;
    for (const r of rows) {
      if (!r.inForce) continue;
      reqDen++;
      if (r.status === 'complete') reqNum++;
    }
    let ov: Ratio | null = null;
    if (perim) {
      if (oversightOn) {
        const c = await oversightScoreComponent(db, tenantId, (x) => x.id === s.id);
        ov = c.denominator ? { num: c.numerator, den: c.denominator } : null;
      } else {
        const d = oversightDefined(ch);
        ov = d === null ? null : { num: d ? 1 : 0, den: 1 };
      }
    }
    const area = (s.businessOwner ?? '').trim();
    const aKey = area ? areaKey(area) : 'none';
    areaLabels.set(aKey, area || AREA_NONE_LABEL);
    const documented = perim && profileOk && riskOk && reqNum === reqDen && (!ov || ov.num === ov.den);
    out.push({
      id: s.id,
      code: s.code,
      name: s.name,
      lifecycleStatus: s.lifecycleStatus,
      ownerId: s.ownerId,
      areaLabel: area || AREA_NONE_LABEL,
      groups: {
        category: s.aiActCategory ?? 'unclassified',
        risk_level: s.riskLevel ?? 'none',
        lifecycle: s.lifecycleStatus,
        sourcing: sourcingOf(s),
        area: aKey,
      },
      ind: {
        inventory: { num: profileOk ? 1 : 0, den: 1 },
        risk_approved: perim ? { num: riskOk ? 1 : 0, den: 1 } : null,
        requirements_covered: perim && reqDen ? { num: reqNum, den: reqDen } : null,
        human_oversight: ov,
        fully_documented: perim ? { num: documented ? 1 : 0, den: 1 } : null,
      },
    });
  }
  const comp = (k: string): Ratio => {
    const c = components.find((x) => x.key === k);
    return { num: c?.numerator ?? 0, den: c?.denominator ?? 0 };
  };
  const docs = out.reduce((a, s) => (s.ind.fully_documented ? { num: a.num + s.ind.fully_documented.num, den: a.den + 1 } : a), { num: 0, den: 0 });
  return {
    period: quarterOf(today()),
    scoreRules,
    rules: {
      inventory: scoreRules,
      risk_approved: scoreRules,
      requirements_covered: scoreRules,
      human_oversight: scoreRules,
      fully_documented: `${DOCUMENTED_RULES}/${scoreRules}`,
    },
    totals: {
      inventory: comp('inventory'),
      risk_approved: comp('risk_approved'),
      requirements_covered: comp('requirements_covered'),
      human_oversight: comp('human_oversight'),
      fully_documented: docs,
    },
    systems: out,
    areaLabels,
  };
}

const valueOf = (r: Ratio | null | undefined): number | null => (r && r.den > 0 ? Math.round((100 * Math.min(r.num, r.den)) / r.den) : null);

/* ------------------------------------------------------------------ gruppi e soglie (SoD-CON-3) */

type Bucket = { key: string; label: string; order: number; members: SystemFacts[] };
const ownersOf = (ms: SystemFacts[]) => new Set(ms.map((m) => m.ownerId).filter((x): x is string => !!x)).size;
const enough = (ms: SystemFacts[]) => ms.length >= MIN_SYSTEMS && ownersOf(ms) >= MIN_OWNERS;

function bucketsOf(w: ComparisonWorld, g: GroupBy): Bucket[] {
  const order: [string, string][] =
    g === 'area'
      ? [...w.areaLabels.entries()].filter(([k]) => k !== 'none').sort((a, b) => a[1].localeCompare(b[1], 'it')).concat(w.areaLabels.has('none') ? [['none', AREA_NONE_LABEL]] : [])
      : GROUP_VALUES[g];
  const out: Bucket[] = [];
  order.forEach(([key, label], i) => {
    const members = w.systems.filter((s) => s.groups[g] === key);
    if (members.length) out.push({ key, label, order: i, members });
  });
  return out;
}

export type GroupItem = { key: string; label: string; systems: number; values: Record<IndicatorKey, number | null>; hidden: IndicatorKey[]; merged?: string[]; members: SystemFacts[] };
export type GroupsResult = { groupBy: GroupBy; label: string; items: GroupItem[]; note: string };

/** Gruppi visibili di un criterio, con «Altri» e le soppressioni (mai un gruppo sotto soglia, nemmeno per differenza). */
export function groupsOf(w: ComparisonWorld, g: GroupBy): GroupsResult {
  const buckets = bucketsOf(w, g);
  let visible = buckets.filter((b) => enough(b.members));
  const others: Bucket[] = buckets.filter((b) => !enough(b.members));
  const othersMembers = () => others.flatMap((b) => b.members);
  // «Altri» sotto soglia: vi entra il gruppo visibile più piccolo, finché basta (o finché non resta nulla)
  while (others.length && !enough(othersMembers()) && visible.length) {
    const smallest = [...visible].sort((a, b) => a.members.length - b.members.length || ownersOf(a.members) - ownersOf(b.members) || b.order - a.order)[0];
    visible = visible.filter((b) => b !== smallest);
    others.push(smallest);
  }
  if (others.length && !enough(othersMembers())) {
    // nemmeno l'insieme basta: nessun gruppo (il totale c'è già negli indicatori)
    return { groupBy: g, label: GROUP_LABELS[g], items: [], note: GROUPS_TOO_FEW };
  }
  const item = (key: string, label: string, members: SystemFacts[], merged?: string[]): GroupItem => {
    const values = {} as Record<IndicatorKey, number | null>;
    const hidden: IndicatorKey[] = [];
    for (const k of INDICATOR_KEYS) {
      const contrib = members.filter((m) => m.ind[k]);
      if (!contrib.length) {
        values[k] = null;
        continue;
      }
      if (!enough(contrib)) {
        values[k] = null;
        hidden.push(k);
        continue;
      }
      values[k] = valueOf(contrib.reduce((a, m) => ({ num: a.num + m.ind[k]!.num, den: a.den + m.ind[k]!.den }), { num: 0, den: 0 }));
    }
    return { key, label, systems: members.length, values, hidden, ...(merged ? { merged } : {}), members };
  };
  const items = visible.sort((a, b) => a.order - b.order).map((b) => item(b.key, b.label, b.members));
  if (others.length) items.push(item(OTHERS_KEY, OTHERS_LABEL, othersMembers(), others.sort((a, b) => a.order - b.order).map((b) => b.label)));
  // soppressione complementare: se un solo gruppo nasconde un valore, lo nasconde anche il più piccolo che lo mostra
  for (const k of INDICATOR_KEYS) {
    const hiders = items.filter((i) => i.hidden.includes(k));
    if (hiders.length !== 1) continue;
    const shown = items.filter((i) => i.values[k] !== null).sort((a, b) => a.members.filter((m) => m.ind[k]).length - b.members.filter((m) => m.ind[k]).length);
    if (shown[0]) {
      shown[0].values[k] = null;
      shown[0].hidden.push(k);
    }
  }
  return { groupBy: g, label: GROUP_LABELS[g], items, note: GROUPS_NOTE };
}

/** Conteggi grezzi per la fotografia (solo numeri: `owners` è un conteggio, mai un identificativo). */
export function rawGroupCounts(w: ComparisonWorld, k: IndicatorKey): ComparisonByGroup {
  const out: ComparisonByGroup = {};
  for (const g of GROUP_KEYS) {
    out[g] = bucketsOf(w, g).map((b): ComparisonGroupCount => {
      const contrib = b.members.filter((m) => m.ind[k]);
      return {
        key: b.key.slice(0, 40),
        numerator: contrib.reduce((a, m) => a + m.ind[k]!.num, 0),
        denominator: contrib.reduce((a, m) => a + m.ind[k]!.den, 0),
        systems: b.members.length,
        owners: ownersOf(b.members),
      };
    });
  }
  return out;
}

/* ------------------------------------------------------------------ riferimenti */

type RefRow = typeof comparisonReferences.$inferSelect;
export const REFERENCE_STATUS_LABELS: Record<string, string> = {
  active: 'In vigore',
  awaiting_decision: 'In attesa di decisione',
  superseded: 'Sostituito',
  rejected: 'Non approvato',
  lapsed: 'Decaduto: mancava chi potesse decidere',
};

async function namesOf(db: Executor, tenantId: string): Promise<Map<string, { name: string; role: string }>> {
  const rows = await db.select({ id: users.id, name: users.name, role: users.role }).from(users).where(eq(users.tenantId, tenantId));
  return new Map(rows.map((u) => [u.id, { name: u.name, role: u.role }]));
}

/** Riferimento in vigore e abbassamento in attesa, per indicatore. */
export async function referencesOf(db: Executor, tenantId: string) {
  const rows = await db
    .select()
    .from(comparisonReferences)
    .where(and(eq(comparisonReferences.tenantId, tenantId), inArray(comparisonReferences.status, ['active', 'awaiting_decision'])));
  const active = new Map<string, RefRow>();
  const pending = new Map<string, RefRow>();
  for (const r of rows) (r.status === 'active' ? active : pending).set(r.indicatorKey, r);
  return { active, pending };
}

/* ------------------------------------------------------------------ vista */

export type ComparisonQuery = { groupBy: GroupBy | null; periods: number };

export async function comparisonView(db: Executor, p: Principal, q: ComparisonQuery) {
  const w = await comparisonWorld(db, p.tenantId);
  const snaps = await db
    .select()
    .from(comparisonSnapshots)
    .where(and(eq(comparisonSnapshots.tenantId, p.tenantId), lt(comparisonSnapshots.period, w.period)))
    .orderBy(desc(comparisonSnapshots.period), asc(comparisonSnapshots.computedAt));
  const { active, pending } = await referencesOf(db, p.tenantId);
  const names = await namesOf(db, p.tenantId);
  const taskIds = [...pending.values()].map((r) => r.taskId).filter((x): x is string => !!x);
  const openTasks = taskIds.length
    ? await db.select({ id: tasks.id, assigneeId: tasks.assigneeId, dueDate: tasks.dueDate, status: tasks.status }).from(tasks).where(and(eq(tasks.tenantId, p.tenantId), inArray(tasks.id, taskIds)))
    : [];
  const taskById = new Map(openTasks.map((t) => [t.id, t]));

  let improved = 0;
  let compared = 0;
  const below: string[] = [];
  let myDecision: { referenceId: string; taskId: string } | null = null;
  const indicators = INDICATOR_KEYS.map((k) => {
    const cur = w.totals[k];
    const value = valueOf(cur);
    // trimestri passati: uno per periodo (la fotografia con le regole correnti, se c'è; altrimenti non confrontabile)
    const periods = [...new Set(snaps.filter((s) => s.indicatorKey === k).map((s) => s.period))].slice(0, q.periods);
    const previous = periods.map((period) => {
      const same = snaps.find((s) => s.indicatorKey === k && s.period === period && s.rulesVersion === w.rules[k]);
      if (same) return { period, value: valueOf({ num: same.numerator, den: same.denominator }), comparable: true as const, rulesVersion: same.rulesVersion };
      const other = snaps.find((s) => s.indicatorKey === k && s.period === period)!;
      return { period, value: null, comparable: false as const, rulesVersion: other.rulesVersion, reason: `regole diverse (${other.rulesVersion})` };
    });
    const last = previous[0] && previous[0].period === previousQuarter(w.period) ? previous[0] : null;
    if (last?.comparable && last.value !== null && value !== null) {
      compared++;
      if (value > last.value) improved++;
    }
    const a = active.get(k);
    const ref = a && a.value !== null ? a : null;
    const pend = pending.get(k) ?? null;
    let pendingOut = null;
    if (ref && pend) {
      const t = pend.taskId ? taskById.get(pend.taskId) : undefined;
      const decider = t?.assigneeId ? names.get(t.assigneeId) ?? null : null;
      if (t?.assigneeId === p.userId && t.status === 'open') myDecision = { referenceId: pend.id, taskId: t.id };
      pendingOut = {
        id: pend.id,
        action: pend.action,
        value: pend.value,
        deciderName: decider?.name ?? null,
        dueDate: t?.dueDate ?? null,
        taskId: t?.id ?? null,
        sentence:
          pend.action === 'withdraw'
            ? `È stato proposto di ritirarlo: ${decider ? `decide ${decider.name}` : 'manca chi può decidere'}. Fino ad allora vale quello attuale.`
            : `È stato proposto di abbassarlo a ${pct(pend.value)}: ${decider ? `decide ${decider.name}` : 'manca chi può decidere'}. Fino ad allora vale quello attuale.`,
      };
    }
    if (ref?.kind === 'internal_target' && value !== null && value < ref.value!) below.push(`«${INDICATOR_LABELS[k]}»`);
    return {
      key: k,
      label: INDICATOR_LABELS[k],
      unit: '%',
      rulesVersion: w.rules[k],
      current: { period: w.period, numerator: cur.num, denominator: cur.den, value },
      previous,
      reference: ref
        ? { id: ref.id, kind: ref.kind, kindLabel: KIND_LABELS[ref.kind], value: ref.value!, sourceText: ref.sourceText, declared: true, verifiedByPlatform: false, pending: pendingOut }
        : null,
      sentence: indicatorSentence({ value, previous: last ? { value: last.value, comparable: last.comparable } : previous[0] && !previous[0].comparable ? { value: null, comparable: false } : null, reference: ref ? { kind: ref.kind, value: ref.value!, sourceText: ref.sourceText } : null }),
    };
  });

  const timeText = !snaps.length ? ONE_SNAPSHOT : compared ? `Rispetto a tre mesi fa ${improved === 1 ? 'migliora 1 indicatore' : `migliorano ${improved} indicatori`} su ${compared}` : 'Lo scorso trimestre non è confrontabile: le regole di calcolo sono cambiate';
  const belowText = below.length ? `${below.length === 1 ? `${below[0]} è` : `${below.join(', ')} sono`} sotto il vostro obiettivo interno` : '';
  const headline = `${timeText.replace(/\.$/, '')}${belowText ? `; ${belowText}` : ''}.`;
  const canSet = (COMPARISON_SETTERS as readonly string[]).includes(p.role);
  const anyRef = [...active.values()].some((r) => r.value !== null);
  const decision = myDecision as { referenceId: string; taskId: string } | null;
  const status = decision
    ? { headline, actor: 'you', actorText: 'Tocca a te: decidi sul nuovo riferimento', nextAction: { kind: 'decide_reference', label: 'Decidi', referenceId: decision.referenceId, taskId: decision.taskId } }
    : canSet && !anyRef
      ? { headline, actor: 'you', actorText: 'Puoi impostare un obiettivo interno per ciascun indicatore', nextAction: { kind: 'set_reference', label: 'Imposta un obiettivo interno' } }
      : { headline, actor: null, actorText: 'Niente da fare: è una pagina da leggere', nextAction: null };

  const groups = q.groupBy ? groupsOf(w, q.groupBy) : null;
  return {
    status,
    boundary: BOUNDARY_TEXT,
    notice: NOTICE_TEXT,
    whyItMatters: WHY_TEXT,
    rulesVersion: w.scoreRules,
    period: w.period,
    indicators,
    groups: groups
      ? {
          groupBy: groups.groupBy,
          label: groups.label,
          items: groups.items.map((i) => ({
            key: i.key,
            label: i.label,
            systems: i.systems,
            values: i.values,
            ...(i.hidden.length ? { hiddenValues: i.hidden, hiddenText: VALUE_HIDDEN } : {}),
            ...(i.merged ? { merged: i.merged } : {}),
          })),
          note: groups.note,
          options: GROUP_KEYS.map((g) => ({ key: g, label: GROUP_LABELS[g] })),
        }
      : null,
    groupOptions: GROUP_KEYS.map((g) => ({ key: g, label: GROUP_LABELS[g] })),
    ...(p.role === 'auditor' ? { referenceHistory: await referenceHistory(db, p.tenantId, names) } : {}),
    permissions: { canSetReference: canSet, canDecide: !!decision },
  };
}

/** Storia dei riferimenti (per l'auditor): chi ha proposto e chi ha deciso, mai i responsabili di impiego. */
async function referenceHistory(db: Executor, tenantId: string, names: Map<string, { name: string; role: string }>) {
  const rows = await db.select().from(comparisonReferences).where(eq(comparisonReferences.tenantId, tenantId)).orderBy(desc(comparisonReferences.createdAt), desc(comparisonReferences.id));
  return rows.map((r) => ({
    id: r.id,
    indicatorKey: r.indicatorKey,
    label: INDICATOR_LABELS[r.indicatorKey as IndicatorKey] ?? r.indicatorKey,
    action: r.action,
    kind: r.kind,
    kindLabel: KIND_LABELS[r.kind],
    value: r.value,
    previousValue: r.baseValue,
    lowers: r.lowers,
    status: r.status,
    statusLabel: REFERENCE_STATUS_LABELS[r.status] ?? r.status,
    sourceText: r.sourceText,
    rationale: r.rationale,
    proposedByName: names.get(r.proposedBy)?.name ?? null,
    decidedByName: r.decidedBy ? names.get(r.decidedBy)?.name ?? null : null,
    decisionRationale: r.decisionRationale,
    createdAt: r.createdAt.toISOString(),
    decidedAt: r.decidedAt ? r.decidedAt.toISOString() : null,
  }));
}

/**
 * Elenco degli impieghi di un gruppo visibile (nome e codice, mai il responsabile). Gruppo soppresso o inesistente →
 * 404, identico. I valori sono quelli del gruppo (gli stessi della vista): nessuno stato per impiego, così nessun
 * gruppo sotto soglia si ricostruisce incrociando gli elenchi di criteri diversi.
 */
export async function comparisonGroupView(db: Executor, p: Principal, g: GroupBy, key: string) {
  const w = await comparisonWorld(db, p.tenantId);
  const r = groupsOf(w, g);
  const it = r.items.find((i) => i.key === key);
  if (!it) throw new AppError(404, 'NOT_FOUND', 'Gruppo non trovato');
  const LIFE = new Map(GROUP_VALUES.lifecycle);
  return {
    groupBy: g,
    groupLabel: GROUP_LABELS[g],
    key: it.key,
    label: it.label,
    systems: it.systems,
    values: it.values,
    ...(it.hidden.length ? { hiddenValues: it.hidden, hiddenText: VALUE_HIDDEN } : {}),
    ...(it.merged ? { merged: it.merged } : {}),
    items: it.members.map((m) => ({ systemId: m.id, systemName: m.name, code: m.code, lifecycle: m.lifecycleStatus, lifecycleLabel: LIFE.get(m.lifecycleStatus) ?? m.lifecycleStatus })),
    note: 'Qui ci sono gli impieghi del gruppo, senza responsabili. Lo stato di ciascun impiego si legge nella sua scheda.',
  };
}

/* ------------------------------------------------------------------ fotografie (giro automatico) */

async function writeSnapshot(db: Tx, period: string, k: IndicatorKey, rules: string, r: Ratio, byGroup: ComparisonByGroup, source: 'quarter_end' | 'governance_snapshot'): Promise<boolean> {
  const res = await db.execute(
    // funzione del database (SECURITY DEFINER): agh_app non scrive le fotografie a mano
    sql`select agh_comparison_snapshot_write(${period}, ${k}, ${rules}, ${Math.min(r.num, r.den)}::int, ${r.den}::int, ${JSON.stringify(byGroup)}::jsonb, ${source}) as ok`,
  );
  return !!(res.rows[0] as { ok: boolean } | undefined)?.ok;
}

/**
 * Giro automatico (calcolo da dati già approvati: automazione sicura). L'ultimo giorno del trimestre fotografa i cinque
 * indicatori; una volta sola, per i trimestri passati, riprende l'indicatore di governance dalle fotografie mensili di
 * fine trimestre (senza gruppi). Idempotente; solo a presidio attivo. Ritorna quante fotografie ha scritto.
 */
export async function runComparisonSnapshots(db: Tx, tenantId: string, at: Date): Promise<number> {
  if (!(await activeModules(db, tenantId)).has(COMPARISON_MODULE)) return 0;
  const day = romeDay(at);
  const period = quarterOf(day);
  const existing = await db.select({ period: comparisonSnapshots.period, indicatorKey: comparisonSnapshots.indicatorKey, rulesVersion: comparisonSnapshots.rulesVersion }).from(comparisonSnapshots).where(eq(comparisonSnapshots.tenantId, tenantId));
  const has = new Set(existing.map((e) => `${e.period}|${e.indicatorKey}|${e.rulesVersion}`));
  let n = 0;
  const written: { period: string; indicators: string[]; rules: string; source: string }[] = [];
  // 1. ripresa dalle fotografie mensili dell'indicatore di governance (marzo, giugno, settembre, dicembre)
  const gov = await db.select().from(governanceSnapshots).where(eq(governanceSnapshots.tenantId, tenantId));
  for (const s of gov) {
    if (!/^\d{4}-(03|06|09|12)$/.test(s.period)) continue;
    const per = quarterOf(`${s.period}-01`);
    if (per >= period) continue;
    const done: string[] = [];
    for (const c of s.components) {
      if (!(INDICATOR_KEYS as readonly string[]).includes(c.key) || has.has(`${per}|${c.key}|${s.rulesVersion}`)) continue;
      if (await writeSnapshot(db, per, c.key as IndicatorKey, s.rulesVersion, { num: c.numerator, den: c.denominator }, {}, 'governance_snapshot')) {
        n++;
        done.push(c.key);
      }
    }
    if (done.length) written.push({ period: per, indicators: done, rules: s.rulesVersion, source: 'governance_snapshot' });
  }
  // 2. fine del trimestre: i cinque indicatori con i conteggi dei gruppi
  if (day === quarterEnd(day)) {
    const w = await comparisonWorld(db, tenantId);
    const done: string[] = [];
    for (const k of INDICATOR_KEYS) {
      if (has.has(`${period}|${k}|${w.rules[k]}`)) continue;
      if (await writeSnapshot(db, period, k, w.rules[k], w.totals[k], rawGroupCounts(w, k), 'quarter_end')) {
        n++;
        done.push(k);
      }
    }
    if (done.length) written.push({ period, indicators: done, rules: w.scoreRules, source: 'quarter_end' });
  }
  for (const x of written) {
    await recordEvent(db, null, tenantId, {
      action: 'comparison.snapshot_written',
      entityType: 'comparison_snapshot',
      summary: `Confronto: fotografia del trimestre ${x.period} (${x.indicators.length} ${x.indicators.length === 1 ? 'indicatore' : 'indicatori'}, regole ${x.rules})`,
      after: x,
    });
  }
  return n;
}

export { dayText };
