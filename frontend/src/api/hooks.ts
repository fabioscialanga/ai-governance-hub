import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useMemo } from 'react';
import { shortNameOf } from '../lib/shortName';
import { useSession } from '../session/SessionContext';
import { apiRequest, apiRequestPage } from './client';
import {
  normalizeAudit,
  normalizeChain,
  normalizeControls,
  normalizeEvidence,
  normalizeProposals,
  normalizeSystemDetail,
  normalizeSystems,
  normalizeTaskDetail,
  normalizeTasks,
  normalizeWorkflow,
  normalizeApplications,
  normalizeModules,
  normalizeCatalogFacts,
  normalizeCatalogRequirements,
  normalizeChange,
} from './normalize';
import type { Dashboard, DecisionInput, Me, NewSystemInput, TaskFilter } from './types';

/** Gli identificativi (anche quelli presi dall'URL) vanno sempre codificati nei percorsi API. */
export const enc = (v: string | null | undefined) => encodeURIComponent(v ?? '');

/** Chiave di query legata all'utente demo: cambiare utente non mostra mai dati di un altro. */
export function useKey(...parts: unknown[]) {
  const { userId } = useSession();
  return { key: [...parts, { user: userId }] as unknown[], enabled: !!userId };
}

export function useMe() {
  const { key, enabled } = useKey('me');
  return useQuery({ queryKey: key, enabled, queryFn: ({ signal }) => apiRequest<Me>('/me', { signal }) });
}

/**
 * auth-0.1.20: doppia conferma sugli accessi («governo rigoroso degli accessi»), opzione per organizzazione spenta in
 * partenza. Finché è spenta proposte, attese, consegne e codici non si mostrano.
 */
export function useStrictAccess(): boolean {
  return useMe().data?.strictAccessGovernance === true;
}

export function useDashboard() {
  const { key, enabled } = useKey('dashboard');
  return useQuery({
    queryKey: key,
    enabled,
    queryFn: async ({ signal }): Promise<Dashboard> => {
      const d = await apiRequest<Partial<Dashboard>>('/dashboard', { signal });
      return {
        decisions: d.decisions ?? [],
        governance: d.governance ?? {
          score: 0, previousScore: null, changeReasons: [], perimeter: '', rulesVersion: '', components: [],
        },
        workflows: d.workflows ?? [],
        portfolio: d.portfolio ?? [],
        proposals: normalizeProposals(d.proposals ?? []),
        incidents: d.incidents ?? null,
        vendors: d.vendors ?? null,
        oversight: d.oversight ?? null,
        assurance: d.assurance ?? null,
        board: d.board ?? null,
        shadowAi: d.shadowAi ?? null,
      };
    },
  });
}

export interface SystemFilters {
  risk?: string;
  status?: string;
  category?: string;
  applicationId?: string;
  ownerId?: string;
  q?: string;
}

export function useSystems(filters: SystemFilters = {}) {
  const { key, enabled } = useKey('systems', filters);
  return useQuery({
    queryKey: key,
    enabled,
    queryFn: async ({ signal }) =>
      normalizeSystems(await apiRequest<unknown>('/systems', { signal, query: { ...filters } })),
    placeholderData: (prev) => prev,
  });
}

export function useSystem(id: string | undefined) {
  const { key, enabled } = useKey('system', id);
  return useQuery({
    queryKey: key,
    enabled: enabled && !!id,
    queryFn: async ({ signal }) => normalizeSystemDetail(await apiRequest<unknown>(`/systems/${enc(id)}`, { signal })),
  });
}

export function useComplianceChain(id: string | undefined) {
  const { key, enabled } = useKey('system', id, 'chain');
  return useQuery({
    queryKey: key,
    enabled: enabled && !!id,
    queryFn: async ({ signal }) => normalizeChain(await apiRequest<unknown>(`/systems/${enc(id)}/compliance-chain`, { signal })),
  });
}

export function useSystemControls(id: string | undefined, enabledFlag = true) {
  const { key, enabled } = useKey('system', id, 'controls');
  return useQuery({
    queryKey: key,
    enabled: enabled && !!id && enabledFlag,
    queryFn: async ({ signal }) => normalizeControls(await apiRequest<unknown>(`/systems/${enc(id)}/controls`, { signal })),
  });
}

/** Workflow attivo; null se il sistema non ne ha (il backend risponde 200 con corpo null). */
export function useSystemWorkflow(id: string | undefined) {
  const { key, enabled } = useKey('system', id, 'workflow');
  return useQuery({
    queryKey: key,
    enabled: enabled && !!id,
    queryFn: async ({ signal }) => normalizeWorkflow(await apiRequest<unknown>(`/systems/${enc(id)}/workflow`, { signal })),
  });
}

/** Registro modifiche paginato all'indietro con nextBefore. */
export function useAuditTrail(id: string | undefined, limit: number) {
  const { key, enabled } = useKey('system', id, 'audit', limit);
  return useInfiniteQuery({
    queryKey: key,
    enabled: enabled && !!id,
    initialPageParam: null as number | null,
    queryFn: async ({ signal, pageParam }) =>
      normalizeAudit(
        await apiRequest<unknown>(`/systems/${enc(id)}/audit-trail`, { signal, query: { limit, before: pageParam } }),
      ),
    getNextPageParam: (last) => last.nextBefore ?? undefined,
  });
}

export function useProposals(systemId: string | undefined | null, enabledFlag = true) {
  const { key, enabled } = useKey('proposals', systemId);
  return useQuery({
    queryKey: key,
    enabled: enabled && !!systemId && enabledFlag,
    queryFn: async ({ signal }) =>
      normalizeProposals(await apiRequest<unknown>('/proposals', { signal, query: { systemId } })),
  });
}

/** Attività a pagine (0.6.1): il totale arriva in X-Total-Count, la pagina successiva con X-Next-Cursor. */
export const TASK_PAGE = 50;

export function useTasks(filter: TaskFilter) {
  const { key, enabled } = useKey('tasks', filter);
  const q = useInfiniteQuery({
    queryKey: key,
    enabled,
    initialPageParam: null as string | null,
    queryFn: async ({ signal, pageParam }) => {
      const p = await apiRequestPage<unknown>('/tasks', { signal, query: { filter, limit: TASK_PAGE, cursor: pageParam ?? undefined } });
      return { items: normalizeTasks(p.data), total: p.total, next: p.nextCursor };
    },
    getNextPageParam: (last) => last.next ?? undefined,
  });
  const pages = q.data?.pages ?? [];
  const data = q.data ? pages.flatMap((p) => p.items) : undefined;
  const total = pages[0]?.total ?? data?.length;
  return { ...q, data, total };
}

export function useTask(id: string | undefined) {
  const { key, enabled } = useKey('task', id);
  return useQuery({
    queryKey: key,
    enabled: enabled && !!id,
    queryFn: async ({ signal }) => normalizeTaskDetail(await apiRequest<unknown>(`/tasks/${enc(id)}`, { signal })),
  });
}

export function useEvidence(id: string | null | undefined) {
  const { key, enabled } = useKey('evidence', id);
  return useQuery({
    queryKey: key,
    enabled: enabled && !!id,
    queryFn: async ({ signal }) => normalizeEvidence(await apiRequest<unknown>(`/evidence/${enc(id)}`, { signal })),
  });
}

/* ---------- Mutazioni ---------- */

export function useInvalidateAll() {
  const qc = useQueryClient();
  return () => {
    for (const k of ['tasks', 'task', 'dashboard', 'system', 'systems', 'proposals', 'evidence', 'applications', 'org-audit', 'modules', 'wizard-sessions', 'wizard-session']) {
      void qc.invalidateQueries({ queryKey: [k] });
    }
  };
}

export function useDecide(taskId: string) {
  const invalidate = useInvalidateAll();
  return useMutation({
    mutationFn: (input: DecisionInput) =>
      apiRequest<unknown>(`/tasks/${enc(taskId)}/decision`, { method: 'POST', body: input }),
    onSuccess: invalidate,
  });
}

export function useCompleteTask(taskId: string) {
  const invalidate = useInvalidateAll();
  return useMutation({
    mutationFn: (rationale: string) =>
      apiRequest<unknown>(`/tasks/${enc(taskId)}/complete`, { method: 'POST', body: { rationale } }),
    onSuccess: invalidate,
  });
}

export function useReviewEvidence(evidenceId: string) {
  const invalidate = useInvalidateAll();
  return useMutation({
    mutationFn: (v: { outcome: 'approved' | 'rejected'; rationale: string }) =>
      apiRequest<unknown>(`/evidence/${enc(evidenceId)}/review`, { method: 'POST', body: v }),
    onSuccess: invalidate,
  });
}

export function useResolveProposal() {
  const invalidate = useInvalidateAll();
  return useMutation({
    mutationFn: (v: { id: string; outcome: 'accepted' | 'dismissed'; rationale: string }) =>
      apiRequest<unknown>(`/proposals/${enc(v.id)}/resolve`, {
        method: 'POST',
        body: { outcome: v.outcome, rationale: v.rationale },
      }),
    onSuccess: invalidate,
  });
}

export function useCreateSystem() {
  const invalidate = useInvalidateAll();
  return useMutation({
    mutationFn: async (input: NewSystemInput) => {
      // SystemCreate non ammette campi in più: si inviano solo quelli valorizzati.
      const body = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined && !(typeof v === 'string' && v.trim() === '')));
      return normalizeSystemDetail(await apiRequest<unknown>('/systems', { method: 'POST', body }));
    },
    onSuccess: invalidate,
  });
}

export function useUploadEvidence(systemId: string) {
  const invalidate = useInvalidateAll();
  return useMutation({
    mutationFn: async (v: { controlId: string; title: string; file: File; validUntil?: string }) => {
      const form = new FormData();
      form.append('controlId', v.controlId);
      form.append('title', v.title);
      if (v.validUntil) form.append('validUntil', v.validUntil);
      form.append('file', v.file);
      return normalizeEvidence(
        await apiRequest<unknown>(`/systems/${enc(systemId)}/evidence`, { method: 'POST', body: form }),
      );
    },
    onSuccess: invalidate,
  });
}

/* ---------- Contratto 0.2.0: presidi, applicativi, catalogo, profilo ---------- */

export function useModules() {
  const { key, enabled } = useKey('modules');
  return useQuery({ queryKey: key, enabled, queryFn: async ({ signal }) => normalizeModules(await apiRequest<unknown>('/modules', { signal })) });
}

/** Presidi attivi per l'organizzazione dell'utente (da /me). Finché non è noto restituisce null. */
export function useActiveModules(): Set<string> | null {
  const me = useMe();
  if (!me.data) return null;
  return new Set(me.data.activeModules ?? []);
}

/**
 * Funzioni dichiarate dal server nei presidi (report-0.1.0, campo additivo `features` di GET /modules).
 * Finché l'elenco non è noto restituisce null: le voci che ne dipendono restano nascoste e non si chiama nulla.
 */
export function useModuleFeatures(): Set<string> | null {
  const modules = useModules();
  if (!modules.data) return null;
  return new Set(modules.data.flatMap((m) => m.features));
}

export function useSetModule() {
  const invalidate = useInvalidateAll();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { key: string; active: boolean; rationale: string }) =>
      normalizeModules([await apiRequest<unknown>(`/modules/${enc(v.key)}`, { method: 'PATCH', body: { active: v.active, rationale: v.rationale } })])[0],
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['me'] });
      void qc.invalidateQueries({ queryKey: ['modules'] });
      invalidate();
    },
  });
}

export function useApplications() {
  const { key, enabled } = useKey('applications');
  return useQuery({
    queryKey: key,
    enabled,
    queryFn: async ({ signal }) => normalizeApplications(await apiRequest<unknown>('/applications', { signal })),
  });
}

export function useCatalogFacts() {
  const { key, enabled } = useKey('catalog', 'facts');
  return useQuery({
    queryKey: key,
    enabled,
    staleTime: Infinity,
    queryFn: async ({ signal }) => normalizeCatalogFacts(await apiRequest<unknown>('/catalog/profile-facts', { signal })),
  });
}

export function useCatalogRequirements(enabledFlag = true) {
  const { key, enabled } = useKey('catalog', 'requirements');
  return useQuery({
    queryKey: key,
    enabled: enabled && enabledFlag,
    staleTime: Infinity,
    queryFn: async ({ signal }) => normalizeCatalogRequirements(await apiRequest<unknown>('/catalog/requirements', { signal })),
  });
}

/**
 * PATCH /systems/:id (risposte del profilo, ruolo, ritiro di una dichiarazione).
 * Restituisce ciò che è stato applicato subito e l'eventuale dichiarazione in attesa di conferma.
 */
export function useUpdateSystem(systemId: string) {
  const invalidate = useInvalidateAll();
  return useMutation({
    mutationFn: async (body: Record<string, unknown> & { rationale: string }) =>
      normalizeChange(await apiRequest<unknown>(`/systems/${enc(systemId)}`, { method: 'PATCH', body })),
    onSuccess: invalidate,
  });
}

/**
 * Nome breve di un impiego per le frasi che compone il frontend (righe, titoli, dialoghi). Dalla 0.10.2 il server manda
 * `systemShortName` accanto a `systemId` e `systemName`: se c'è (terzo argomento) vale quello. Riserva per le risposte
 * che non lo portano: l'elenco degli impieghi (`GET /systems`, già in cache quasi ovunque) e poi la stessa regola del
 * server. I testi scritti dal server non si toccano.
 */
export function useShortNameOf() {
  const systems = useSystems();
  const map = useMemo(() => new Map((systems.data ?? []).map((s) => [s.id.toLowerCase(), s.shortName])), [systems.data]);
  return useCallback(
    (id: string | null | undefined, name: string | null | undefined, given?: string | null): string =>
      given || ((id ? map.get(id.toLowerCase()) : undefined) ?? shortNameOf(name)),
    [map],
  );
}

/** Registro dell'organizzazione (eventi senza impiego: presidi, applicativi…), solo CAIO e auditor. */
export function useOrgAudit(enabledFlag = true, scope: 'all' | 'organization' = 'all') {
  const { key, enabled } = useKey('org-audit', scope);
  return useInfiniteQuery({
    queryKey: key,
    enabled: enabled && enabledFlag,
    initialPageParam: null as number | null,
    queryFn: async ({ signal, pageParam }) =>
      normalizeAudit(await apiRequest<unknown>('/audit-trail', { signal, query: { limit: 50, before: pageParam, scope } })),
    getNextPageParam: (last) => last.nextBefore ?? undefined,
  });
}
/** 0.10.0 (voce 9): sollecita chi ha l'attività. Limiti: una volta ogni 24 ore per attività, 3 per persona, 10 al giorno. */
export function useNudgeTask(taskId: string) {
  const qc = useQueryClient();
  return useMutation({
    // 0.10.1: solo una frase predefinita (`messageKey`), mai testo libero
    mutationFn: async (messageKey: string | null) =>
      apiRequest<{ nudgedAt?: string; nextAllowedAt?: string }>(`/tasks/${enc(taskId)}/nudge`, { method: 'POST', body: messageKey ? { messageKey } : {} }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['task'] });
    },
  });
}
