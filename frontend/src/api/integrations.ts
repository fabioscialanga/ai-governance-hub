/**
 * Client di «Collegamenti con altri sistemi» (avvisi in uscita verso la chat aziendale): contratto col-0.1.0,
 * docs/contratto-api-collegamenti.md (§15: server come realizzato). I nomi delle rotte e dei campi stanno solo qui.
 * L'indirizzo del canale si scrive e basta: nessuna risposta lo contiene, la schermata non lo rilegge mai.
 * Le letture restano ammesse a presidio spento (`moduleActive: false`): la pagina lo dice, le azioni non partono.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from './client';
import { enc, useInvalidateAll, useKey } from './hooks';
import { asArray, at, bool, isObj, num, str } from './normalize';
import { t } from '../i18n';

export const INTEGRATIONS_MODULE = 'integrations';
export const INTEGRATIONS_FEATURE = 'outbound_chat';

export interface ConnectionPerms { canTest: boolean; canChangeDestination: boolean; canChangeEvents: boolean; canSubmit: boolean; canDecide: boolean; canResume: boolean; canRevoke: boolean }
export interface Connection {
  id: string; code: string; label: string; provider: string; providerLabel: string; destinationHint: string | null;
  events: { key: string; label: string }[]; status: string; statusLabel: string; sentence: string; lastSentAt: string | null; lastTestOkAt: string | null;
  failures: number; pausedReason: string | null; whatHappensNext: string | null; myTurn: boolean; version: number; approvalTaskId: string | null; permissions: ConnectionPerms;
}
export interface Delivery { id: string; eventLabel: string; text: string; status: string; statusLabel: string; at: string | null; errorLabel: string | null }
const DELIVERY_LABEL: Record<string, string> = { queued: t('in coda'), sending: t('in invio'), sent: t('inviato'), failed: t('non riuscito'), cancelled: t('annullato') };
export interface IntegrationsView {
  headline: string;
  /** «Tocca a te» / «Tocca a {nome}» del server, o null. */
  actor: string | null;
  nextAction: { label: string; kind: string | null; connectionId: string | null } | null;
  items: Connection[];
  configured: boolean;
  moduleActive: boolean;
  providers: { provider: string; label: string; hostsHint: string }[];
  eventOptions: { key: string; label: string; preview: string }[];
  texts: { secretNotice: string; revokeConfirmation: string; whyItMatters: string };
  canCreate: boolean;
}

const s = (o: unknown, k: string) => str(o, k) ?? '';

function connection(c: unknown): Connection {
  const p = at(c, 'permissions');
  const b = (k: string) => bool(p, k) === true;
  return {
    id: s(c, 'id'), code: s(c, 'code'), label: s(c, 'label'), provider: s(c, 'provider'), providerLabel: str(c, 'providerLabel') ?? s(c, 'provider'),
    destinationHint: str(c, 'destinationHint'),
    events: asArray(c, 'events').map((e) => (typeof e === 'string' ? { key: e, label: e } : { key: s(e, 'key'), label: s(e, 'label') })),
    status: s(c, 'status'), statusLabel: s(c, 'statusLabel'), sentence: s(c, 'sentence'), lastSentAt: str(c, 'lastSentAt'), lastTestOkAt: str(c, 'lastTestOkAt'),
    failures: num(c, 'failures') ?? num(c, 'consecutiveFailures') ?? 0, pausedReason: str(c, 'pausedReason'), whatHappensNext: str(c, 'whatHappensNext'),
    myTurn: bool(c, 'myTurn') === true, version: num(c, 'version') ?? 1, approvalTaskId: str(c, 'approvalTaskId'),
    permissions: { canTest: b('canTest'), canChangeDestination: b('canChangeDestination'), canChangeEvents: b('canChangeEvents'), canSubmit: b('canSubmit'), canDecide: b('canDecide'), canResume: b('canResume'), canRevoke: b('canRevoke') },
  };
}

export function normalizeIntegrations(r: unknown): IntegrationsView {
  const st = at(r, 'status');
  const na = at(st, 'nextAction');
  const txt = at(r, 'texts');
  return {
    headline: s(st, 'headline'),
    actor: str(st, 'actor'),
    nextAction: isObj(na) ? { label: s(na, 'label'), kind: str(na, 'key') ?? str(na, 'kind'), connectionId: str(na, 'connectionId') ?? str(na, 'id') } : null,
    items: asArray(r, 'items').filter(isObj).map(connection),
    configured: bool(r, 'configured') !== false,
    moduleActive: bool(r, 'moduleActive') !== false,
    providers: asArray(r, 'allowedProviders').filter(isObj).map((p) => ({ provider: s(p, 'provider'), label: s(p, 'label'), hostsHint: s(p, 'hostsHint') })),
    eventOptions: asArray(r, 'eventOptions').filter(isObj).map((e) => ({ key: s(e, 'key'), label: s(e, 'label'), preview: s(e, 'preview') })),
    texts: {
      secretNotice: str(txt, 'secretNotice') ?? t('L’indirizzo è segreto: dopo il salvataggio non si potrà più leggere, solo sostituire.'),
      revokeConfirmation: str(txt, 'revokeConfirmation') ?? t('Scollegando, la piattaforma smette subito di inviare e cancella l’indirizzo del canale. Gli avvisi già inviati restano nel canale.'),
      whyItMatters: str(txt, 'whyItMatters') ?? t('Gli avvisi nella chat accorciano i tempi delle decisioni. Escono solo frasi fisse, senza nomi né contenuti, perché il canale è di un fornitore esterno e lo leggono molte persone.'),
    },
    canCreate: bool(r, 'permissions.canCreate') === true,
  };
}

export function useIntegrations() {
  const { key, enabled } = useKey('integrations');
  return useQuery({ queryKey: key, enabled, queryFn: async ({ signal }) => normalizeIntegrations(await apiRequest<unknown>('/integrations', { signal })) });
}

/** Registro degli invii (ultime 50 righe) con il testo esatto: solo per chi ha la forma completa. */
export function useConnectionDeliveries(id: string | null) {
  const q = useKey('integration', id);
  return useQuery({
    queryKey: q.key,
    enabled: q.enabled && !!id,
    queryFn: async ({ signal }): Promise<Delivery[]> => {
      const r = await apiRequest<unknown>(`/integrations/${enc(id)}`, { signal });
      return asArray(r, 'deliveries').filter(isObj).map((d) => ({
        id: s(d, 'id'), eventLabel: str(d, 'eventLabel') ?? s(d, 'eventKind'), text: s(d, 'text'), status: s(d, 'status'), statusLabel: str(d, 'statusLabel') ?? DELIVERY_LABEL[s(d, 'status')] ?? s(d, 'status'),
        at: str(d, 'sentAt') ?? str(d, 'createdAt'), errorLabel: str(d, 'errorLabel') ?? str(d, 'errorClass'),
      }));
    },
  });
}

function useWrite<TVars, TOut = unknown>(fn: (v: TVars) => Promise<TOut>) {
  const qc = useQueryClient();
  const all = useInvalidateAll();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      for (const k of ['integrations', 'integration', 'notifications']) void qc.invalidateQueries({ queryKey: [k] });
      all();
    },
    onError: () => void qc.invalidateQueries({ queryKey: ['integrations'] }),
  });
}

export function useCreateConnection() {
  return useWrite(async (v: { provider: string; label: string; destinationUrl: string; events: string[] }) => connection(await apiRequest<unknown>('/integrations', { method: 'POST', body: v })));
}
export function useReplaceDestination(id: string) {
  return useWrite((v: { destinationUrl: string; version: number }) => apiRequest<unknown>(`/integrations/${enc(id)}/destination`, { method: 'PUT', body: v }));
}
export function useChangeEvents(id: string) {
  return useWrite((v: { events: string[]; version: number }) => apiRequest<unknown>(`/integrations/${enc(id)}/events`, { method: 'PUT', body: v }));
}
export function useTestConnection(id: string) {
  return useWrite(async () => {
    const r = await apiRequest<unknown>(`/integrations/${enc(id)}/test`, { method: 'POST', body: {} });
    return { delivered: bool(r, 'delivered') === true, errorLabel: str(r, 'errorLabel') ?? str(r, 'errorClass'), text: str(r, 'text') };
  });
}
export function useSubmitConnection(id: string) {
  return useWrite(async (v: { version: number }) => {
    const r = await apiRequest<unknown>(`/integrations/${enc(id)}/submit`, { method: 'POST', body: v });
    return { deciderName: str(r, 'deciderName'), whatHappensNext: str(r, 'whatHappensNext') };
  });
}
export function useDecideConnection(id: string) {
  return useWrite((v: { decision: 'approve' | 'reject'; rationale: string }) => apiRequest<unknown>(`/integrations/${enc(id)}/decision`, { method: 'POST', body: v }));
}
export function useResumeConnection(id: string) {
  return useWrite((v: { rationale: string }) => apiRequest<unknown>(`/integrations/${enc(id)}/resume`, { method: 'POST', body: v }));
}
export function useRevokeConnection(id: string) {
  return useWrite((v: { rationale: string }) => apiRequest<unknown>(`/integrations/${enc(id)}/revoke`, { method: 'POST', body: v }));
}
