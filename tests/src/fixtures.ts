/**
 * Scoperta dei dati di test tramite l'API stessa (black-box): utenti demo, tenant,
 * sistemi, task, proposte, controlli ed evidenze. Tutto è memoizzato per file di test.
 */
import { config, ROLES, type Role, systemCreateBody, TEST_PREFIX } from './config.js';
import { api, asList, describe, idOf, type ApiResponse } from './http.js';

export interface DemoUser {
  id: string;
  name?: string;
  role?: string;
  tenantId?: string;
  tenantName?: string;
}

function memo<T>(fn: () => Promise<T>): () => Promise<T> {
  let p: Promise<T> | undefined;
  return () => (p ??= fn());
}

async function me(userId: string): Promise<DemoUser | undefined> {
  const res = await api('GET', '/me', { user: userId });
  if (res.status !== 200 || !res.body) return undefined;
  return res.body as DemoUser;
}

/** Elenco utenti demo con ruolo e tenant (da /demo-users, completato con /me). */
export const directory = memo(async (): Promise<DemoUser[]> => {
  const users: DemoUser[] = [];
  let res = await api('GET', '/demo-users');
  if (res.status === 401 && config.tenantAUser) res = await api('GET', '/demo-users', { user: config.tenantAUser });
  if (res.status === 200) {
    for (const raw of asList(res.body)) {
      const u: DemoUser = { ...raw, id: raw.id ?? raw.userId };
      if (u.id) users.push(u);
    }
  }
  for (const extra of [config.tenantAUser, config.tenantBUser, ...ROLES.map((r) => config.roleUserA(r))]) {
    if (extra && !users.some((u) => u.id === extra)) users.push({ id: extra });
  }
  // Completa ruolo e tenant interrogando /me (il contratto non fissa la forma di /demo-users).
  await Promise.all(
    users.map(async (u) => {
      if (!u.tenantId || !u.role) {
        const m = await me(u.id);
        if (m) Object.assign(u, { role: m.role, tenantId: m.tenantId, tenantName: m.tenantName, name: m.name });
      }
    }),
  );
  return users.filter((u) => u.tenantId);
});

export interface Tenants {
  A: { tenantId: string; user: string };
  B: { tenantId: string; user: string };
}

export const tenants = memo(async (): Promise<Tenants> => {
  const dir = await directory();
  const pick = async (explicit: string | undefined, exclude?: string): Promise<DemoUser | undefined> => {
    if (explicit) return dir.find((u) => u.id === explicit) ?? (await me(explicit));
    const candidates = dir.filter((u) => u.tenantId !== exclude);
    return candidates.find((u) => u.role === 'caio') ?? candidates[0];
  };
  const a = await pick(config.tenantAUser);
  if (!a?.tenantId) {
    throw new Error(
      'Impossibile determinare l\'utente del tenant A: impostare AGH_TENANT_A_USER oppure rendere disponibile GET /demo-users',
    );
  }
  const b = await pick(config.tenantBUser, a.tenantId);
  if (!b?.tenantId) {
    throw new Error('Impossibile determinare un utente di un secondo tenant: impostare AGH_TENANT_B_USER');
  }
  if (a.tenantId === b.tenantId) {
    throw new Error('AGH_TENANT_A_USER e AGH_TENANT_B_USER appartengono allo stesso tenant');
  }
  return { A: { tenantId: a.tenantId, user: a.id }, B: { tenantId: b.tenantId, user: b.id } };
});

/** Utente del tenant indicato con il ruolo richiesto (override AGH_A_<RUOLO>_USER per il tenant A). */
export async function userWithRole(tenant: 'A' | 'B', role: Role, excludeIds: string[] = []): Promise<string | undefined> {
  const t = (await tenants())[tenant];
  if (tenant === 'A') {
    const override = config.roleUserA(role);
    if (override && !excludeIds.includes(override)) return override;
  }
  const dir = await directory();
  return dir.find((u) => u.tenantId === t.tenantId && u.role === role && !excludeIds.includes(u.id))?.id;
}

export async function usersOfTenant(tenant: 'A' | 'B'): Promise<DemoUser[]> {
  const t = (await tenants())[tenant];
  const dir = await directory();
  const list = dir.filter((u) => u.tenantId === t.tenantId);
  if (!list.some((u) => u.id === t.user)) list.push({ id: t.user, tenantId: t.tenantId });
  return list;
}

export interface TaskRef {
  id: string;
  owner: string;
  filter: string;
  raw: any;
}

export interface TenantData {
  systemIds: string[];
  tasks: TaskRef[];
  proposals: any[];
  controls: { id: string; systemId: string }[];
  evidence: { id: string; systemId: string }[];
  userIds: string[];
}

async function collect(tenant: 'A' | 'B'): Promise<TenantData> {
  const t = (await tenants())[tenant];
  const users = await usersOfTenant(tenant);
  const systemsRes = await api('GET', '/systems', { user: t.user });
  const systemIds = asList(systemsRes.body).map(idOf).filter(Boolean) as string[];

  const controls: TenantData['controls'] = [];
  const evidence: TenantData['evidence'] = [];
  for (const systemId of systemIds.slice(0, 6)) {
    const chain = await api('GET', `/systems/${systemId}/compliance-chain`, { user: t.user });
    for (const row of asList(chain.body?.rows ?? chain.body)) {
      if (row?.control?.id) controls.push({ id: row.control.id, systemId });
      if (row?.evidence?.id) evidence.push({ id: row.evidence.id, systemId });
    }
  }

  const tasks: TaskRef[] = [];
  for (const u of users.slice(0, 10)) {
    for (const filter of ['todo', 'waiting', 'done']) {
      const res = await api('GET', '/tasks', { user: u.id, query: { filter } });
      for (const item of asList(res.body)) {
        const id = idOf(item);
        if (id && !tasks.some((x) => x.id === id)) tasks.push({ id, owner: u.id, filter, raw: item });
      }
    }
  }

  const proposalsRes = await api('GET', '/proposals', { user: t.user });
  const proposals = asList(proposalsRes.body);

  return { systemIds, tasks, proposals, controls, evidence, userIds: users.map((u) => u.id) };
}

export const tenantAData = memo(() => collect('A'));
export const tenantBData = memo(() => collect('B'));

/** Crea un sistema con prefisso di test. Restituisce l'ID o la risposta in caso di errore. */
export async function createSystem(user: string, label: string, extra: Record<string, unknown> = {}) {
  const res = await api('POST', '/systems', { user, json: { ...systemCreateBody(label), ...extra } });
  const id: string | undefined = res.body?.id ?? res.body?.system?.id ?? res.body?.systemId;
  return { res, id: res.status >= 200 && res.status < 300 ? id : undefined };
}

/** Utente del tenant A che può creare sistemi (preferenza: system_owner, poi caio). */
export const writerA = memo(async () => (await userWithRole('A', 'system_owner')) ?? (await userWithRole('A', 'caio')) ?? (await tenants()).A.user);

/** Un sistema del tenant A creato per questa esecuzione (fallback: il primo sistema esistente). */
export const ownSystemA = memo(async (): Promise<{ id?: string; created: boolean; res?: ApiResponse }> => {
  const { res, id } = await createSystem(await writerA(), 'sistema fixture');
  if (id) return { id, created: true, res };
  const data = await tenantAData();
  return { id: data.systemIds[0], created: false, res };
});

/**
 * Controllo su cui caricare evidenze di test, scelto per non alterare i gate del seed:
 * 1) un controllo di un sistema creato dalla suite; 2) un controllo di un sistema senza
 * workflow attivo; 3) in mancanza, il primo controllo disponibile (avviso in console).
 */
export const uploadTarget = memo(async (): Promise<{ systemId: string; controlId: string } | undefined> => {
  const t = await tenants();
  const own = await ownSystemA();
  if (own.created && own.id) {
    const chain = await api('GET', `/systems/${own.id}/compliance-chain`, { user: t.A.user });
    const row = asList(chain.body?.rows ?? chain.body).find((r) => r?.control?.id);
    if (row) return { systemId: own.id, controlId: row.control.id };
  }
  const a = await tenantAData();
  for (const c of a.controls) {
    const wf = await api('GET', `/systems/${c.systemId}/workflow`, { user: t.A.user });
    const steps: any[] = Array.isArray(wf.body?.steps) ? wf.body.steps : [];
    const active = wf.status === 200 && wf.body && steps.some((s) => s?.state !== 'done');
    if (!active) return { systemId: c.systemId, controlId: c.id };
  }
  if (a.controls[0]) {
    console.warn('[fixtures] evidenze di test caricate su un sistema con workflow attivo: i gate del seed possono cambiare');
    return { systemId: a.controls[0].systemId, controlId: a.controls[0].id };
  }
  return undefined;
});

/** Fotografia dei dati di governance di un sistema, per verificare che nulla sia cambiato. */
export async function governanceSnapshot(user: string, systemId: string): Promise<string> {
  const parts = await Promise.all([
    api('GET', `/systems/${systemId}`, { user }),
    api('GET', `/systems/${systemId}/compliance-chain`, { user }),
    api('GET', `/systems/${systemId}/workflow`, { user }),
  ]);
  return stableJson(parts.map((p) => ({ status: p.status, body: p.body })));
}

/** Eventi del registro di un sistema (i più recenti per primi, secondo il contratto). */
export async function auditEvents(user: string, systemId: string, limit = 50): Promise<{ res: ApiResponse; events: any[] }> {
  const res = await api('GET', `/systems/${systemId}/audit-trail`, { user, query: { limit } });
  return { res, events: asList(res.body) };
}

/** JSON senza i campi volatili (istante di calcolo), per confrontare fotografie di stato. */
export function stableJson(value: unknown): string {
  return JSON.stringify(value, (k, v) => (['computedAt', 'generatedAt', 'serverTime', 'now'].includes(k) ? undefined : v));
}

export function eventKey(e: any): string {
  return String(e?.id ?? e?.eventId ?? JSON.stringify(e));
}

export function newEvents(before: any[], after: any[]): any[] {
  const seen = new Set(before.map(eventKey));
  return after.filter((e) => !seen.has(eventKey(e)));
}

export { describe as describeResponse, TEST_PREFIX };
