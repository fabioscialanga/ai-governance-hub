/**
 * Viste trasversali di «Rischio e conformità», «Controlli ed evidenze» e «Documentazione».
 *
 * Il backend non ha (ancora) un'aggregazione per tutto il portafoglio: le viste si compongono lato client dalle API
 * che esistono già e che il backend vero serve oggi:
 * - GET /systems                       → elenco degli impieghi con il riepilogo degli obblighi;
 * - GET /systems/:id/compliance-chain  → catena requisito → controllo → evidenza → decisione di ogni impiego;
 * - GET /systems/:id/controls          → controlli dell'impiego con il tipo di documento atteso (solo Documentazione).
 * Le chiavi di cache sono le stesse della scheda dell'impiego: aprire una scheda dopo la vista non richiama nulla.
 * Se una catena non si legge, la vista resta usabile con le altre e dice quali mancano (nessun errore bloccante).
 * Bozza dell'endpoint aggregato che servirà al backend: docs/contratto-api-rischio.md (rischio-0.1.0).
 */
import { useMemo, useState } from 'react';
import { useQueries } from '@tanstack/react-query';
import { useSession } from '../session/SessionContext';
import { apiRequest } from './client';
import { enc, useMe, useSystems } from './hooks';
import { normalizeChain, normalizeControls } from './normalize';
import type { ComplianceChain, SystemControl, SystemListItem } from './types';

export interface PortfolioScope {
  /** «i miei impieghi» (responsabile): ownerId da usare come filtro, null = tutti quelli dell'organizzazione */
  ownerId: string | null;
  /** il ruolo vede solo il quadro sintetico (board): nessun dettaglio per impiego */
  summaryOnly: boolean;
}

/** Perimetro della vista per ruolo: il responsabile vede i propri impieghi, il board il quadro sintetico. */
export function scopeFor(role: string | null | undefined, userId: string | null | undefined): PortfolioScope {
  return {
    ownerId: role === 'system_owner' ? userId ?? null : null,
    summaryOnly: role === 'board',
  };
}

export interface PortfolioData {
  /** impieghi nel perimetro (esclusi i dismessi) */
  systems: SystemListItem[];
  /**
   * tutti gli impieghi leggibili (esclusi i dismessi): per il responsabile servono a trovare le cose che gli sono
   * affidate su impieghi di altri (es. un controllo di cui è incaricato), senza mostrarne il resto
   */
  allSystems: SystemListItem[];
  chains: Map<string, ComplianceChain>;
  controls: Map<string, SystemControl[]>;
  /** impieghi di cui non si è potuta leggere la catena */
  failed: SystemListItem[];
  /** catalogo e regole con cui il server ha calcolato gli obblighi (dal primo impiego che li dichiara) */
  catalogVersion: string | null;
  rulesVersion: string | null;
}

export function usePortfolioCompliance(opts: { withControls?: boolean } = {}) {
  const me = useMe();
  const { userId } = useSession();
  const scope = scopeFor(me.data?.role, me.data?.id);
  const list = useSystems({});
  // istante della lettura: ogni numero della vista dichiara fonte e data
  const [readAt] = useState(() => new Date());
  const allSystems = useMemo(() => (list.data ?? []).filter((s) => s.status !== 'retired'), [list.data]);
  const systems = useMemo(() => allSystems.filter((s) => !scope.ownerId || s.ownerId === scope.ownerId), [allSystems, scope.ownerId]);
  // Il board legge solo il riepilogo che GET /systems già porta: nessuna catena di dettaglio.
  const detail = !!me.data && !scope.summaryOnly;
  const chainQs = useQueries({
    queries: allSystems.map((s) => ({
      queryKey: ['system', s.id, 'chain', { user: userId }],
      enabled: detail && !!userId,
      queryFn: async ({ signal }: { signal: AbortSignal }) => normalizeChain(await apiRequest<unknown>(`/systems/${enc(s.id)}/compliance-chain`, { signal })),
    })),
  });
  const ctrlQs = useQueries({
    queries: allSystems.map((s) => ({
      queryKey: ['system', s.id, 'controls', { user: userId }],
      enabled: detail && !!opts.withControls && !!userId,
      queryFn: async ({ signal }: { signal: AbortSignal }) => normalizeControls(await apiRequest<unknown>(`/systems/${enc(s.id)}/controls`, { signal })),
    })),
  });

  const chainsPending = detail && chainQs.some((q) => q.isPending && q.fetchStatus !== 'idle');
  const ctrlPending = detail && !!opts.withControls && ctrlQs.some((q) => q.isPending && q.fetchStatus !== 'idle');
  const isPending = me.isPending || list.isPending || chainsPending || ctrlPending;

  // calcolo leggero (pochi impieghi): si rifà a ogni render, senza dipendenze di lunghezza variabile
  const chains = new Map<string, ComplianceChain>();
  const controls = new Map<string, SystemControl[]>();
  const failed: SystemListItem[] = [];
  const inScope = new Set(systems.map((s) => s.id));
  allSystems.forEach((s, i) => {
    const c = chainQs[i];
    if (c?.data) chains.set(s.id, c.data);
    else if (c?.isError && inScope.has(s.id)) failed.push(s);
    const k = ctrlQs[i];
    if (k?.data) controls.set(s.id, k.data);
  });
  const withVersion = [...chains.values()].find((c) => c.applicability?.catalogVersion || c.applicability?.rulesVersion);
  const data: PortfolioData = {
    systems,
    allSystems,
    chains,
    controls,
    failed,
    catalogVersion: withVersion?.applicability?.catalogVersion ?? null,
    rulesVersion: withVersion?.applicability?.rulesVersion ?? null,
  };

  return {
    me: me.data ?? null,
    scope,
    isPending,
    isError: list.isError || me.isError,
    error: list.error ?? me.error,
    refetch: () => {
      void list.refetch();
      for (const q of chainQs) if (q.isError) void q.refetch();
    },
    readAt,
    data,
  };
}
