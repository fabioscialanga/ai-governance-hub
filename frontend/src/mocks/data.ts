/**
 * Database in memoria dei mock, costruito dalle risposte REALI del backend sul seed pulito
 * (fixtures/backend-seed.json, contratto 0.2.0, catturato con Franco Serra e Laura Conti di Alfa
 * e con Anna Ricci di Beta). Così i mock hanno esattamente le forme di backend/openapi.yaml.
 * resetMockDb() riparte dal seed.
 */
import seedRaw from './fixtures/backend-seed.json';
import { mt, translateFixture } from './i18n';
import { shortNameOf } from '../lib/shortName';

// in inglese i testi catturati dal server si mostrano tradotti (mocks/en/fx-*.ts)
const seed = translateFixture(seedRaw);

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any;

export const USERS: { id: string; name: string; role: string; jobTitle: string | null; tenantId: string; tenantName: string }[] =
  (seed as Json).demoUsers;

/** Utenti usati nei test e nella verifica dal vivo. */
export const U = {
  franco: '20000000-0000-4000-8000-000000000001', // caio, Alfa
  laura: '20000000-0000-4000-8000-000000000002', // compliance, Alfa
  rinaldi: '20000000-0000-4000-8000-000000000003', // system owner, Alfa
  anna: '20000000-0000-4000-8000-000000000101', // caio, Beta
  sara: '20000000-0000-4000-8000-000000000005', // system owner, Alfa (sessione del Wizard interrotta)
  luca: '20000000-0000-4000-8000-000000000102', // system owner, Beta (sessione inviata)
  marta: '20000000-0000-4000-8000-000000000103', // compliance, Beta
  giulia: '20000000-0000-4000-8000-000000000004', // system owner, Alfa (Selezione CV)
  paolo: '20000000-0000-4000-8000-000000000006', // security, Alfa
  chiara: '20000000-0000-4000-8000-000000000007', // procurement, Alfa
  elena: '20000000-0000-4000-8000-000000000008', // auditor, Alfa
  davide: '20000000-0000-4000-8000-000000000009', // hr, Alfa
  roberto: '20000000-0000-4000-8000-000000000010', // board, Alfa
};

export const SYS = {
  smarthub: '30000000-0000-4000-8000-000000000014',
  analisi: '30000000-0000-4000-8000-000000000013',
  selezioneCv: '30000000-0000-4000-8000-000000000011',
  sistema001: '30000000-0000-4000-8000-000000000001',
  supportoClienti: '30000000-0000-4000-8000-000000000012',
};

export const TASK = {
  riskAcceptance: '40000000-0000-4000-8000-000000000001',
  classification: '40000000-0000-4000-8000-000000000002',
  vendorRenewal: '40000000-0000-4000-8000-000000000003',
  dpiaScreening: '40000000-0000-4000-8000-000000000004',
  rca: '40000000-0000-4000-8000-000000000005',
  fria: '40000000-0000-4000-8000-000000000007',
};

/**
 * Chi ha eseguito la valutazione (campo interno del backend, non esposto dall'API):
 * serve al mock per riprodurre il 403 SEGREGATION_OF_DUTIES del seed (FRIA redatta da Laura Conti).
 */
const ASSESSED_BY: Record<string, string> = { [TASK.fria]: U.laura };

export interface MockTask {
  tenantId: string;
  detail: Json; // forma TaskDetail del backend (vista dell'assegnatario)
  waitingFor: Set<string>;
  doneFor: Set<string>;
  assessedBy: string | null;
}

export interface MockSystem {
  tenantId: string;
  listItem: Json;
  card: Json;
  chain: Json;
  workflow: Json | null;
  controls: Json[];
  audit: Json[];
}

export interface MockTenant {
  modules: Json[];
  applications: Json[];
  systemOrder: string[];
  proposals: Json[];
  orgAudit: Json[];
}

export interface MockDb {
  tenants: Record<string, MockTenant>;
  systems: Map<string, MockSystem>;
  tasks: Map<string, MockTask>;
  evidence: Map<string, Json>;
  dashboards: Record<string, Json>;
  catalog: { profileFacts: Json; requirements: Json[] };
  seq: number;
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

function build(): MockDb {
  const s = clone(seed) as Json;
  const tenants: Record<string, MockTenant> = {};
  const systems = new Map<string, MockSystem>();
  for (const [tid, t] of Object.entries<Json>(s.tenants)) {
    tenants[tid] = { modules: t.modules, applications: t.applications, systemOrder: t.systemList.map((x: Json) => x.id), proposals: t.proposals, orgAudit: t.orgAudit ?? [] };
    for (const li of t.systemList) {
      const x = s.systems[li.id];
      systems.set(li.id, { tenantId: tid, listItem: li, card: x.card, chain: x.chain, workflow: x.workflow, controls: x.controls, audit: x.audit });
    }
  }
  const tasks = new Map<string, MockTask>();
  for (const [id, t] of Object.entries<Json>(s.tasks)) {
    const views = t.byUser as Record<string, Json>;
    const any = Object.values(views)[0];
    const detail = clone(views[any.assigneeId] ?? any);
    tasks.set(id, { tenantId: t.tenantId, detail, waitingFor: new Set(), doneFor: new Set(), assessedBy: ASSESSED_BY[id] ?? null });
  }
  const dashboards: Record<string, Json> = {};
  for (const [uid, u] of Object.entries<Json>(s.perUser)) {
    dashboards[uid] = u.dashboard;
    for (const t of u.tasks.waiting) tasks.get(t.id)?.waitingFor.add(uid);
    for (const t of u.tasks.done) tasks.get(t.id)?.doneFor.add(uid);
  }
  let seq = 0;
  for (const x of systems.values()) for (const e of x.audit) seq = Math.max(seq, e.seq ?? 0);
  return { tenants, systems, tasks, evidence: new Map(Object.entries<Json>(s.evidence)), dashboards, catalog: s.catalog, seq };
}

export let db: MockDb = build();

/** Altri archivi dei mock (es. Wizard) da riportare al seed insieme a questo. */
export const onReset: (() => void)[] = [];

export function resetMockDb() {
  db = build();
  inactiveUsers.clear();
  for (const f of onReset) f();
}

/**
 * T-191 (auth-0.1.5): persone disattivate con POST /users/:id/disable durante la sessione del mock. Il seed non ne ha
 * (l'account di Giulia è «disattivato» solo per l'accesso, non per i presìdi): così le regole dei presìdi restano quelle
 * del seed finché qualcuno non disattiva davvero una persona.
 */
export const inactiveUsers = new Set<string>();
export const isActiveUser = (id: string | null | undefined) => !!id && !inactiveUsers.has(id);
/** Seguito della disattivazione per presidio (sorveglianza, verifiche); poi le attività rimaste si segnalano. */
export const userDisabledHooks: ((userId: string, actorId: string) => void)[] = [];
/** auth-0.1.6: alla riattivazione le verifiche sospese riprendono (e le attività segnalate tornano alla persona). */
export const userEnabledHooks: ((userId: string, actorId: string) => void)[] = [];
export const INACTIVE_FACT = 'assignee_inactive';
/** Che cosa serve per l'attività, detto in breve (auth-0.1.6: «Serve: …»). */
function needOf(d: Json): string {
  if (d.kind === 'decision') return mt('una persona con il titolo per decidere');
  if (d.systemId) return mt('il responsabile dell’impiego o una persona con lo stesso ruolo');
  return mt('una persona con lo stesso ruolo');
}
export function onUserDisabled(userId: string, actorId: string) {
  inactiveUsers.add(userId);
  for (const f of userDisabledHooks) f(userId, actorId);
  // auth-0.1.6 (T-194): le attività rimaste alla persona, in qualsiasi presidio, si SEGNALANO «Manca chi può farlo»
  const mods = (t: MockTask) => !t.detail.module || activeModules(t.tenantId).includes(t.detail.module);
  const who = userById(userId)?.name ?? mt('La persona');
  for (const t of db.tasks.values()) {
    const d = t.detail;
    if (d.status !== 'open' || !d.assigneeId || !inactiveUsers.has(d.assigneeId) || !mods(t)) continue;
    if ((d.facts ?? []).some((f: Json) => f.raw === INACTIVE_FACT)) continue;
    const need = needOf(d);
    d.facts = [...(d.facts ?? []), { label: mt('Manca chi può farlo'), value: mt('{name} è disattivato. Serve: {need}.', { name: who, need }), raw: INACTIVE_FACT }];
    d.assigneeMissing = { reason: 'assignee_inactive', need };
  }
}
/** POST /users/:id/enable (auth-0.1.6): le attività segnalate tornano alla persona; le verifiche sospese riprendono. */
export function onUserEnabled(userId: string, actorId: string) {
  inactiveUsers.delete(userId);
  for (const t of db.tasks.values()) {
    const d = t.detail;
    if (d.status !== 'open' || d.assigneeId !== userId) continue;
    d.facts = (d.facts ?? []).filter((f: Json) => f.raw !== INACTIVE_FACT);
    d.assigneeMissing = null;
  }
  for (const f of userEnabledHooks) f(userId, actorId);
}

export function userById(id: string | null) {
  return USERS.find((u) => u.id === id) ?? null;
}

export function activeModules(tenantId: string): string[] {
  return (db.tenants[tenantId]?.modules ?? []).filter((m: Json) => m.active).map((m: Json) => m.key).sort();
}

let counter = 0;
/** UUID v4 sintetico (deterministico per sessione). */
export function newId() {
  counter += 1;
  return `d0000000-0000-4000-8000-${counter.toString(16).padStart(12, '0')}`;
}

/** 0.10.2: ogni oggetto con `systemId` e `systemName` porta anche `systemShortName` (il nome breve scelto, o calcolato). */
export function shortOfName(name: string | null | undefined): string | null {
  if (!name) return null;
  const s = [...db.systems.values()].find((x) => x.listItem.name === name);
  return s?.listItem.shortName ?? shortNameOf(name);
}
