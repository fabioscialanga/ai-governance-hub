/**
 * Contratto 0.9.8–0.9.9: stato del giro automatico (oggetti non elaborati), catena delle impronte del registro,
 * riapertura motivata del tetto delle proposte di riduzione.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest, downloadFile } from './client';
import { useKey } from './hooks';
import { asArray, bool, isObj, num, str } from './normalize';

export interface JobFailure {
  id: string;
  job: string;
  /** 0.9.9: il lavoro in parole («decadenza delle proposte senza chi decide») */
  jobText: string | null;
  entityType: string;
  entityId: string;
  category: string | null;
  message: string | null;
  consecutive: number;
  firstFailedAt: string | null;
  lastFailedAt: string | null;
  resolvedAt: string | null;
  open: boolean;
  persistent: boolean;
}

export interface JobFailures {
  open: number;
  persistent: number;
  items: JobFailure[];
}

export function normalizeJobFailures(r: unknown): JobFailures {
  const items = asArray(r, 'items')
    .filter(isObj)
    .map(
      (x): JobFailure => ({
        id: str(x, 'id') ?? '',
        job: str(x, 'job') ?? '',
        jobText: str(x, 'jobText'),
        entityType: str(x, 'entityType') ?? '',
        entityId: str(x, 'entityId') ?? '',
        category: str(x, 'category'),
        message: str(x, 'message'),
        consecutive: num(x, 'consecutive') ?? 1,
        firstFailedAt: str(x, 'firstFailedAt'),
        lastFailedAt: str(x, 'lastFailedAt'),
        resolvedAt: str(x, 'resolvedAt'),
        open: bool(x, 'open') ?? !str(x, 'resolvedAt'),
        persistent: bool(x, 'persistent') ?? (num(x, 'consecutive') ?? 0) >= 3,
      }),
    );
  return {
    open: num(r, 'open') ?? items.filter((i) => i.open).length,
    persistent: num(r, 'persistent') ?? items.filter((i) => i.open && i.persistent).length,
    items,
  };
}

/** Solo CAIO e amministratore: agli altri il server risponde 403, quindi non si chiede nemmeno. */
export function useJobFailures(allowed: boolean) {
  const { key, enabled } = useKey('jobs', 'failures');
  return useQuery({
    queryKey: key,
    enabled: enabled && allowed,
    // letture brevi e importanti: a ogni apertura si rilegge (un guasto o un registro alterato non aspettano 30 secondi)
    staleTime: 0,
    queryFn: async ({ signal }) => normalizeJobFailures(await apiRequest<unknown>('/jobs/failures', { signal, background: true })),
  });
}

export interface ChainCheck {
  checkedAt: string | null;
  ok: boolean;
  rowsChecked: number | null;
  brokenAtSeq: number | null;
  detail: string | null;
}
export interface Chain {
  table: string;
  headSeq: number | null;
  headHash: string | null;
  /** 0.21.0: algoritmo dell'impronta della riga di testa (sha256, sha384, sha512, sha3-256, sha3-512). */
  headAlg: string | null;
  lastCheck: ChainCheck | null;
}
export interface AuditChain {
  chains: Chain[];
  /** Il limite dichiarato dal server, da mostrare così com'è. */
  limit: string | null;
  /** 0.21.0: algoritmo delle voci nuove e la frase pronta del server (solo nei dettagli tecnici). */
  newEntriesAlg: string | null;
  algorithmNote: string | null;
}

export function normalizeAuditChain(r: unknown): AuditChain {
  return {
    chains: asArray(r, 'chains')
      .filter(isObj)
      .map((c) => {
        const lc = c.lastCheck;
        return {
          table: str(c, 'table') ?? '',
          headSeq: num(c, 'headSeq'),
          headHash: str(c, 'headHash'),
          headAlg: str(c, 'headAlg'),
          lastCheck: isObj(lc)
            ? { checkedAt: str(lc, 'checkedAt'), ok: bool(lc, 'ok') === true, rowsChecked: num(lc, 'rowsChecked'), brokenAtSeq: num(lc, 'brokenAtSeq'), detail: str(lc, 'detail') }
            : null,
        };
      }),
    limit: str(r, 'limit'),
    newEntriesAlg: str(r, 'newEntriesAlg'),
    algorithmNote: str(r, 'algorithmNote'),
  };
}

/** CAIO, auditor e amministratore. */
export function useAuditChain(allowed: boolean) {
  const { key, enabled } = useKey('audit-chain');
  return useQuery({
    queryKey: key,
    enabled: enabled && allowed,
    // letture brevi e importanti: a ogni apertura si rilegge (un guasto o un registro alterato non aspettano 30 secondi)
    staleTime: 0,
    queryFn: async ({ signal }) => normalizeAuditChain(await apiRequest<unknown>('/audit-chain', { signal, background: true })),
  });
}

export function downloadChainHead(): Promise<void> {
  const day = new Date().toISOString().slice(0, 10);
  return downloadFile('/audit-chain/head', `impronta-registro-${day}.json`);
}

/** POST /reductions/reopen (0.9.8): riapre il conteggio delle proposte non approvate su un oggetto. */
export function useReopenReductions() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { taskId: string; rationale: string }) => apiRequest<{ reopeningId: string; category: string; reopenedAt: string }>('/reductions/reopen', { method: 'POST', body: v }),
    onSuccess: () => {
      for (const k of ['tasks', 'task', 'incident', 'incidents', 'timeline', 'notifications', 'dashboard']) void qc.invalidateQueries({ queryKey: [k] });
    },
  });
}
