/**
 * Contratto 0.9.8–0.9.9 (dati simulati): oggetti non elaborati dal giro automatico (`GET /jobs/failures`) e catena delle
 * impronte del registro (`GET /audit-chain`, `GET /audit-chain/head`). Di partenza tutto in ordine; i test e le prove
 * nel browser cambiano `platformDb` per vedere i casi.
 */
import { http, HttpResponse } from 'msw';
import { onReset } from './data';
import { requestUser } from './auth';
import { pushNotice } from './incidents';
import { mt, mtp } from './i18n';

const API = '*/api/v1';
const fail = (status: number, code: string, message: string) => HttpResponse.json({ error: { code, message, details: {} } }, { status });

export interface MockJobFailure {
  id: string;
  tenantId: string;
  job: string;
  jobText: string;
  entityType: string;
  entityId: string;
  category: string;
  message: string;
  consecutive: number;
  firstFailedAt: string;
  lastFailedAt: string;
  resolvedAt: string | null;
}
export interface MockChain {
  table: 'audit_events' | 'security_events';
  headSeq: number;
  headHash: string;
  lastCheck: { checkedAt: string; ok: boolean; rowsChecked: number; brokenAtSeq: number | null; detail: string | null } | null;
}

const ALFA = '10000000-0000-4000-8000-000000000001';
const night = () => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.toISOString();
};
const hash = (seed: string) => Array.from({ length: 64 }, (_, i) => '0123456789abcdef'[(seed.charCodeAt(i % seed.length) * (i + 7)) % 16]).join('');
const freshChains = (): MockChain[] => [
  { table: 'audit_events', headSeq: 650, headHash: hash('audit'), lastCheck: { checkedAt: night(), ok: true, rowsChecked: 650, brokenAtSeq: null, detail: null } },
  { table: 'security_events', headSeq: 12, headHash: hash('security'), lastCheck: { checkedAt: night(), ok: true, rowsChecked: 12, brokenAtSeq: null, detail: null } },
];

export const platformDb: { failures: MockJobFailure[]; chains: Record<string, MockChain[]> } = { failures: [], chains: {} };
onReset.push(() => {
  platformDb.failures = [];
  platformDb.chains = {};
});
const chainsOf = (tenantId: string) => (platformDb.chains[tenantId] ??= freshChains());

/** Per le prove: un oggetto saltato dal giro (con l'avviso a CAIO e amministratore, come il server). */
export function addJobFailure(f: Partial<MockJobFailure> & { tenantId?: string }, notify: { caioIds: string[] } | null = null): MockJobFailure {
  const now = new Date().toISOString();
  const x: MockJobFailure = {
    id: `jf-${platformDb.failures.length + 1}`,
    tenantId: f.tenantId ?? ALFA,
    job: f.job ?? 'reductions.lapse',
    jobText: f.jobText ?? mt('decadenza delle proposte senza chi decide'),
    entityType: f.entityType ?? 'task',
    entityId: f.entityId ?? '00000000-0000-4000-8000-0000000000aa',
    category: f.category ?? 'severity_downgrade',
    message: f.message ?? mt('La proposta punta a una comunicazione che non esiste più.'),
    consecutive: f.consecutive ?? 1,
    firstFailedAt: f.firstFailedAt ?? now,
    lastFailedAt: f.lastFailedAt ?? now,
    resolvedAt: f.resolvedAt ?? null,
  };
  platformDb.failures.push(x);
  if (notify) {
    const open = platformDb.failures.filter((y) => y.tenantId === x.tenantId && !y.resolvedAt);
    const persistent = open.filter((y) => y.consecutive >= 3).length;
    pushNotice({
      tenantId: x.tenantId, userIds: notify.caioIds, event: 'job.items_failed', urgent: persistent > 0, link: null, key: `jobs:${x.tenantId}`,
      title: mtp('{count} scadenza non elaborata dal giro automatico: {job}|{count} scadenze non elaborate dal giro automatico: {job}', open.length, { job: x.jobText }) + (persistent ? mt(' ({count} da più giri)', { count: persistent }) : ''),
    });
  }
  return x;
}

/** Per le prove: la verifica notturna trova la catena rotta. */
export function breakChain(tenantId: string, seq: number, notify: { userIds: string[] } | null = null) {
  const c = chainsOf(tenantId)[0];
  c.lastCheck = { checkedAt: new Date().toISOString(), ok: false, rowsChecked: c.headSeq, brokenAtSeq: seq, detail: mt('L’impronta della riga {seq} non corrisponde a quella registrata nella riga successiva.', { seq }) };
  if (notify) pushNotice({ tenantId, userIds: notify.userIds, event: 'audit.chain_broken', urgent: true, link: null, title: mt('Il registro risulta alterato dalla riga {seq}: non toccare nulla e avvisa chi amministra la piattaforma', { seq }) });
}

export const platformHandlers = [
  http.get(`${API}/jobs/failures`, ({ request }) => {
    const u = requestUser(request);
    if (!u) return fail(401, 'UNAUTHENTICATED', mt('Accesso richiesto'));
    // nel mock l'amministratore della piattaforma è l'account del CAIO (ruoli caio + admin)
    if (u.role !== 'caio') return fail(403, 'FORBIDDEN', mt('Lo stato del giro automatico lo vedono chi amministra la piattaforma e il CAIO'));
    const since = Date.now() - 30 * 86_400_000;
    const items = platformDb.failures
      .filter((f) => f.tenantId === u.tenantId && (!f.resolvedAt || new Date(f.resolvedAt).getTime() >= since))
      .map(({ tenantId: _t, ...f }) => ({ ...f, open: !f.resolvedAt, persistent: !f.resolvedAt && f.consecutive >= 3 }));
    return HttpResponse.json({ open: items.filter((i) => i.open).length, persistent: items.filter((i) => i.persistent).length, items });
  }),

  http.get(`${API}/audit-chain`, ({ request }) => {
    const u = requestUser(request);
    if (!u) return fail(401, 'UNAUTHENTICATED', mt('Accesso richiesto'));
    if (!['caio', 'auditor'].includes(u.role)) return fail(403, 'FORBIDDEN', mt('La catena del registro la vedono il CAIO, l’auditor e chi amministra la piattaforma'));
    return HttpResponse.json({
      // 0.21.0: algoritmo per catena e per le voci nuove, con la frase pronta del server
      chains: chainsOf(u.tenantId).map((c) => ({ ...c, headAlg: 'sha256', lastCheck: c.lastCheck ? { table: c.table, ...c.lastCheck } : null })),
      newEntriesAlg: 'sha256',
      algorithmNote: mt('Le voci nuove del registro hanno l’impronta calcolata con sha256; ogni voce già scritta resta con il suo algoritmo e si verifica con quello.'),
      limit: mt('Chi controlla il database con i privilegi del proprietario può riscrivere l’intera catena: conserva fuori dal sistema l’impronta di testa (GET /audit-chain/head) e confrontala.'),
    });
  }),

  http.get(`${API}/audit-chain/head`, ({ request }) => {
    const u = requestUser(request);
    if (!u) return fail(401, 'UNAUTHENTICATED', mt('Accesso richiesto'));
    if (!['caio', 'auditor'].includes(u.role)) return fail(403, 'FORBIDDEN', mt('La catena del registro la vedono il CAIO, l’auditor e chi amministra la piattaforma'));
    const generatedAt = new Date().toISOString();
    const doc = { format: 'agh-chain-head/1', tenantId: u.tenantId, generatedAt, chains: chainsOf(u.tenantId).map((c) => ({ table: c.table, chainKey: u.tenantId, chainSeq: c.headSeq, hash: c.headHash })) };
    return new HttpResponse(JSON.stringify(doc, null, 2), {
      headers: { 'Content-Type': 'application/json', 'Content-Disposition': `attachment; filename="agh-chain-head-${generatedAt.slice(0, 10)}.json"` },
    });
  }),
];
