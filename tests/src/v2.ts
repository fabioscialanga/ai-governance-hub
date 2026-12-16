/**
 * Supporto ai test della fase 2 (impieghi, gate documentali, obblighi, presidi, score).
 * Usa gli ID fissi del seed (backend/README.md, backend/src/seed/ids.ts): questi test vanno eseguiti
 * nell'ambiente dedicato (tests/scripts/sec-env.ps1), dove il seed è noto e i dati si possono alterare.
 */
import { config, TEST_PREFIX } from './config.js';
import { api, asList, describe as d, type ApiResponse } from './http.js';
import { minimalPdf, uploadEvidence } from './files.js';

const fid = (group: string, n: number) => `${group}0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export const U = {
  fserra: fid('2', 1), // caio A
  laura: fid('2', 2), // compliance A
  marco: fid('2', 3), // system_owner A (Analisi Documenti)
  giulia: fid('2', 4), // system_owner A (Selezione CV)
  sara: fid('2', 5), // system_owner A (Forecast Vendite)
  paolo: fid('2', 6), // security A
  chiara: fid('2', 7), // procurement A
  elena: fid('2', 8), // auditor A
  davide: fid('2', 9), // hr A
  roberto: fid('2', 10), // board A
  anna: fid('2', 101), // caio B
  luca: fid('2', 102), // system_owner B
  marta: fid('2', 103), // compliance B
  franco: fid('2', 108), // board B
};
export const SYS = {
  smartHub: fid('3', 14),
  analisiDocumenti: fid('3', 13),
  selezioneCv: fid('3', 11),
  forecastVendite: fid('3', 10),
  sistema007: fid('3', 7),
  pilot008: fid('3', 8),
  risposteHr: fid('3', 9),
  betaRotte: fid('3', 101),
  betaChatbot: fid('3', 102),
};
export const TASK = { analisiApproval: fid('4', 1), betaSod: fid('4', 101) };
export const APP = { hrTechSuite: fid('6', 2), betaAltavela: fid('6', 101) };
export const TENANT = { alfa: fid('1', 1), beta: fid('1', 2) };

/** I test che alterano il seed girano solo con AGH_ALLOW_DESTRUCTIVE=1 (ambiente dedicato). */
export function destructiveSkipReason(): string | undefined {
  if (!config.allowDestructive) return 'altera i dati del seed: eseguire nell\'ambiente dedicato con AGH_ALLOW_DESTRUCTIVE=1';
  return undefined;
}

let seedPromise: Promise<boolean> | undefined;
/** Il seed di riferimento è presente (utente CAIO di Alfa con l'ID atteso)? */
export function seedAvailable(): Promise<boolean> {
  return (seedPromise ??= api('GET', '/me', { user: U.fserra }).then((r) => r.status === 200 && r.body?.tenantId === TENANT.alfa));
}

export async function needSeed(skip: (note?: string) => never, destructive = true): Promise<void> {
  if (destructive) {
    const why = destructiveSkipReason();
    if (why) skip(why);
  }
  if (!(await seedAvailable())) skip('seed di riferimento non presente (utenti con ID fissi del backend)');
}

export async function referenceDate(): Promise<string> {
  const res = await api('GET', '/dashboard', { user: U.fserra });
  return res.body?.governance?.referenceDate ?? new Date().toISOString().slice(0, 10);
}

export function addDays(day: string, n: number): string {
  const t = new Date(`${day}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}

export interface Governance {
  score: number;
  /** score non arrotondato, ricalcolato da componenti e pesi pubblicati (più sensibile del valore intero) */
  exact: number;
  components: { key: string; numerator: number; denominator: number }[];
  raw: any;
}

export async function governance(user = U.fserra): Promise<Governance> {
  const res = await api('GET', '/dashboard', { user });
  if (res.status !== 200) throw new Error(`dashboard non disponibile: ${d(res)}`);
  const g = res.body.governance;
  let num = 0;
  let den = 0;
  for (const c of g.components as any[]) {
    const w = Number(c.weight ?? 0);
    if (c.denominator > 0 && w > 0) {
      num += w * Math.min(1, c.numerator / c.denominator);
      den += w;
    }
  }
  return { score: g.score, exact: den ? (100 * num) / den : 0, components: g.components, raw: g };
}

export function componentsText(g: Governance): string {
  return `${g.exact.toFixed(3)} [` + g.components.map((c) => `${c.key}=${c.numerator}/${c.denominator}`).join(' ') + ']';
}

export async function controlOf(user: string, systemId: string, evidenceKind: string): Promise<string | undefined> {
  const res = await api('GET', `/systems/${systemId}/controls`, { user });
  return asList(res.body).find((c) => c.evidenceKind === evidenceKind)?.id;
}

export async function upload(
  user: string,
  systemId: string,
  controlId: string,
  label: string,
  extra: Record<string, string> = {},
): Promise<{ res: ApiResponse; id?: string }> {
  const res = await uploadEvidence(user, systemId, {
    controlId,
    title: `${TEST_PREFIX} ${label}`,
    filename: 'documento.pdf',
    content: minimalPdf(),
    contentType: 'application/pdf',
    extraFields: extra,
  });
  return { res, id: res.status === 201 ? res.body?.id : undefined };
}

export function review(user: string, evidenceId: string, outcome: 'approved' | 'rejected', why = 'Revisione eseguita dalla suite di sicurezza') {
  return api('POST', `/evidence/${evidenceId}/review`, { user, json: { outcome, rationale: why } });
}

export async function taskDetail(user: string, taskId: string) {
  return api('GET', `/tasks/${taskId}`, { user });
}

export async function condition(user: string, taskId: string, key: string) {
  const res = await taskDetail(user, taskId);
  return (res.body?.conditions ?? []).find((c: any) => c.key === key);
}

export async function auditItems(user: string, systemId: string, limit = 50): Promise<any[]> {
  const res = await api('GET', `/systems/${systemId}/audit-trail`, { user, query: { limit } });
  return asList(res.body);
}

export async function setModule(user: string, key: string, active: boolean): Promise<ApiResponse> {
  return api('PATCH', `/modules/${key}`, { user, json: { active, rationale: `${TEST_PREFIX} test dei presidi` } });
}

export async function moduleStates(user: string): Promise<Record<string, boolean>> {
  const res = await api('GET', '/modules', { user });
  return Object.fromEntries(asList(res.body).map((m) => [m.key, m.active]));
}

/**
 * Decide un'attività come suo assegnatario (letto dal dettaglio). Serve per le conferme di una seconda
 * persona introdotte nella versione 0.3.0 (disattivazione di presidi di governo, dichiarazioni sul profilo).
 */
export async function decideAsAssignee(taskId: string, action: 'approve' | 'request_integration', rationale: string, anyUser = U.fserra) {
  const t = await api('GET', `/tasks/${taskId}`, { user: anyUser });
  const assignee: string | undefined = t.body?.assigneeId;
  if (!assignee) throw new Error(`attività ${taskId} senza assegnatario: ${d(t)}`);
  return { assignee, res: await api('POST', `/tasks/${taskId}/decision`, { user: assignee, json: { action, rationale } }) };
}

/**
 * Imposta un presidio. Attivare vale subito; disattivare un presidio di governo risponde 202 e richiede la
 * conferma di una seconda persona: qui la conferma la dà l'assegnatario dell'attività `module_change`.
 */
export async function setModuleConfirmed(user: string, key: string, active: boolean): Promise<void> {
  const r = await setModule(user, key, active);
  if (r.status === 200) return;
  if (r.status !== 202) throw new Error(`impossibile impostare il presidio ${key}: ${d(r)}`);
  const taskId = r.body?.pendingChange?.taskId;
  if (!taskId) throw new Error(`202 senza pendingChange.taskId: ${d(r)}`);
  const { assignee, res } = await decideAsAssignee(taskId, 'approve', 'Conferma della disattivazione (suite di sicurezza)', user);
  if (assignee === user) throw new Error('la conferma è assegnata a chi ha chiesto la disattivazione');
  if (res.status !== 200) throw new Error(`conferma della disattivazione di ${key} non riuscita: ${d(res)}`);
}

/** Esegue fn con un presidio impostato a `active`, ripristinando lo stato precedente alla fine. */
export async function withModule<T>(user: string, key: string, active: boolean, fn: () => Promise<T>): Promise<T> {
  const before = (await moduleStates(user))[key];
  if (before !== active) await setModuleConfirmed(user, key, active);
  try {
    return await fn();
  } finally {
    if (before !== active) await setModuleConfirmed(user, key, before);
  }
}

export function patchSystem(user: string, systemId: string, body: Record<string, unknown>, rationale = 'Modifica eseguita dalla suite di sicurezza') {
  return api('PATCH', `/systems/${systemId}`, { user, json: { ...body, rationale } });
}

export async function systemCard(user: string, systemId: string) {
  return api('GET', `/systems/${systemId}`, { user });
}

/** Numero di obblighi in perimetro (applicabili + da determinare) dalla catena. */
export async function obligationCount(user: string, systemId: string): Promise<{ total: number; summary: any; codes: string[] }> {
  const res = await api('GET', `/systems/${systemId}/compliance-chain`, { user });
  const rows = asList(res.body?.rows);
  return { total: res.body?.summary?.total ?? rows.length, summary: res.body?.summary, codes: rows.map((r) => r.requirement?.code).sort() };
}

/** Lo score non deve essere salito (tolleranza per arrotondamenti in virgola mobile). */
export function notHigher(after: Governance, before: Governance): boolean {
  return after.exact <= before.exact + 1e-9;
}

/**
 * PATCH dell'owner che, se diventa una dichiarazione in attesa (0.3.0), viene confermata dall'assegnatario
 * dell'attività di verifica. Serve a ripristinare lo stato dopo un test, non a verificare la regola.
 */
export async function patchAndConfirm(user: string, systemId: string, body: Record<string, unknown>, rationale = 'Ripristino della suite di sicurezza') {
  const res = await patchSystem(user, systemId, body, rationale);
  const decl = res.body?.change?.declaration;
  if (res.status === 200 && decl?.taskId) {
    const { res: conf } = await decideAsAssignee(decl.taskId, 'approve', 'Conferma del ripristino (suite di sicurezza)');
    return { res, confirmed: conf };
  }
  return { res, confirmed: undefined };
}

/** Ritira l'eventuale dichiarazione in attesa riportando i campi dichiarati al valore corrente. */
export async function withdrawPending(user: string, systemId: string) {
  const card = await api('GET', `/systems/${systemId}`, { user: U.fserra });
  const pending = card.body?.pendingDeclaration;
  if (!pending) return;
  const body: Record<string, unknown> = {};
  const profile: Record<string, unknown> = {};
  for (const c of pending.changes as { field: string; before: unknown }[]) {
    if (c.field.startsWith('profile.')) profile[c.field.slice(8)] = c.before;
    else body[c.field] = c.before;
  }
  if (Object.keys(profile).length) body.profile = profile;
  await patchSystem(pending.declaredBy ?? user, systemId, body, 'Ritiro della dichiarazione (suite di sicurezza)');
}

/**
 * Porta il gate del task di seed "Analisi Documenti" in uno stato sicuramente chiuso caricando una nuova
 * versione della DPIA non ancora revisionata (dpia_updated non soddisfatta). Così un `approve` di prova
 * risponde 409 e non consuma l'attività condivisa, qualunque sia l'ordine dei test.
 */
export async function closeAnalisiGate(): Promise<void> {
  const ctl = await controlOf(U.fserra, SYS.analisiDocumenti, 'EVT-DPIA');
  if (!ctl) throw new Error('controllo DPIA di Analisi Documenti assente');
  const r = await upload(U.marco, SYS.analisiDocumenti, ctl, 'DPIA non verificata (gate chiuso per il test)');
  if (r.res.status !== 201) throw new Error(`caricamento DPIA non riuscito: ${d(r.res)}`);
}
