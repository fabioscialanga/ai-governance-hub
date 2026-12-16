/**
 * «Sicurezza degli accessi e delle regole» — `GET /security-events` e `GET /security-events/attention` (contratto 0.21.0,
 * `docs/contratto-api.md`). Collegato al server vero in M19: i nomi qui sono quelli del server.
 *
 * Fonti nel backend: `security_events` (accessi, collegamenti, secondo fattore, nomine: tipo, conteggio aggregato per
 * quarto d'ora, primo e ultimo istante, indirizzo, user agent), `audit_events` con `security.segregation_denied`
 * (tentativi respinti per separazione dei compiti), `event_chain_checks` (verifica notturna della catena) e
 * `job_item_failures` (giro automatico).
 */
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { apiRequest } from './client';
import { useKey } from './hooks';
import { asArray, at, bool, isObj, num, str } from './normalize';
import { t } from '../i18n';

/** Tipi mostrati a schermo (gruppi): il codice tecnico dell'evento resta in `technical.kind`. */
export const SECURITY_GROUPS = ['access', 'segregation', 'roles', 'credentials', 'chain', 'jobs'] as const;
export type SecurityGroup = (typeof SECURITY_GROUPS)[number];
export const SECURITY_GROUP_LABEL: Record<SecurityGroup, string> = {
  access: t('Accessi non riusciti'),
  segregation: t('Tentativi respinti per separazione dei compiti'),
  roles: t('Ruoli e nomine'),
  credentials: t('Password e secondo fattore'),
  chain: t('Registro non alterabile'),
  jobs: t('Giro automatico'),
};
export const SECURITY_PERIODS = [
  { key: '24h', label: t('Ultime 24 ore') },
  { key: '7d', label: t('Ultimi 7 giorni') },
  { key: '30d', label: t('Ultimi 30 giorni') },
  { key: '90d', label: t('Ultimi 90 giorni (tutto ciò che si conserva)') },
] as const;
export type SecurityPeriod = (typeof SECURITY_PERIODS)[number]['key'];

export interface SecurityEvent {
  id: string;
  group: SecurityGroup;
  firstAt: string;
  lastAt: string;
  /** quante volte nello stesso quarto d'ora (le righe del server sono aggregate) */
  count: number;
  /** da guardare adesso (regola del server) */
  attention: boolean;
  /** frase leggibile, senza codici */
  sentence: string;
  /** che cosa significa */
  meaning: string;
  /** che cosa fare (o «niente») */
  todo: string;
  link: { label: string; href: string } | null;
  personName: string | null;
  /** 0.21.0: unico posto con indirizzi, programmi e codici; `summary` è il testo del registro, identico byte per byte */
  technical: { kind: string; source: string | null; sourceIp: string | null; userAgent: string | null; summary: string | null; detail: string | null };
}

export interface SecurityEvents {
  from: string | null;
  attention: { count: number; heading: string; sentence: string };
  counts: Partial<Record<SecurityGroup, number>>;
  items: SecurityEvent[];
  retentionDays: number | null;
  /** 0.21.0: una fonte ha superato le 5000 righe lette nel periodo: si leggono le più recenti */
  truncated: boolean;
  /** 0.21.0: pagina successiva (`cursor=`), `null` se non ce ne sono altre */
  nextCursor: string | null;
}

const isGroup = (v: unknown): v is SecurityGroup => typeof v === 'string' && (SECURITY_GROUPS as readonly string[]).includes(v);

export function normalizeSecurityEvents(r: unknown): SecurityEvents {
  const att = at(r, 'attention');
  const counts: Partial<Record<SecurityGroup, number>> = {};
  const c = at(r, 'counts');
  if (isObj(c)) for (const g of SECURITY_GROUPS) if (typeof c[g] === 'number') counts[g] = c[g] as number;
  return {
    from: str(r, 'from'),
    attention: { count: num(att, 'count') ?? 0, heading: str(att, 'heading') ?? '', sentence: str(att, 'sentence') ?? '' },
    counts,
    retentionDays: num(r, 'retentionDays'),
    truncated: bool(r, 'truncated') === true,
    nextCursor: str(r, 'nextCursor'),
    items: asArray(r, 'items')
      .filter(isObj)
      .filter((x) => isGroup(x.group))
      .map((x) => {
        const link = at(x, 'link');
        const tech = at(x, 'technical');
        return {
          id: str(x, 'id') ?? '',
          group: x.group as SecurityGroup,
          firstAt: str(x, 'firstAt') ?? '',
          lastAt: str(x, 'lastAt') ?? str(x, 'firstAt') ?? '',
          count: num(x, 'count') ?? 1,
          attention: bool(x, 'attention') === true,
          sentence: str(x, 'sentence') ?? '',
          meaning: str(x, 'meaning') ?? '',
          todo: str(x, 'todo') ?? '',
          link: isObj(link) && str(link, 'href')?.startsWith('/') ? { label: str(link, 'label') ?? t('Apri'), href: str(link, 'href')! } : null,
          personName: str(x, 'personName'),
          technical: { kind: str(tech, 'kind') ?? '', source: str(tech, 'source'), sourceIp: str(tech, 'sourceIp'), userAgent: str(tech, 'userAgent'), summary: str(tech, 'summary'), detail: str(tech, 'detail') },
        };
      }),
  };
}

/** Chi la vede (proposta): CAIO, Security e chi amministra gli accessi. Agli altri il server risponderà 403. */
export const canSeeSecurityEvents = (role: string | null | undefined, isAdmin: boolean) => role === 'caio' || role === 'security' || isAdmin;

/** Elenco a pagine (`nextCursor`): `data` è la prima pagina con in coda le voci delle pagine chieste dopo. */
export function useSecurityEvents(period: SecurityPeriod, group: SecurityGroup | 'all', allowed: boolean) {
  const { key, enabled } = useKey('security-events', period, group);
  const q = useInfiniteQuery({
    queryKey: key,
    enabled: enabled && allowed,
    staleTime: 0,
    initialPageParam: null as string | null,
    getNextPageParam: (last: SecurityEvents) => last.nextCursor,
    queryFn: async ({ signal, pageParam }) => {
      const qs = new URLSearchParams({ period, ...(group === 'all' ? {} : { group }), ...(pageParam ? { cursor: pageParam } : {}) });
      return normalizeSecurityEvents(await apiRequest<unknown>(`/security-events?${qs}`, { signal }));
    },
  });
  const pages = q.data?.pages ?? [];
  const data: SecurityEvents | undefined = pages.length
    ? { ...pages[0], items: pages.flatMap((p) => p.items), nextCursor: pages[pages.length - 1].nextCursor, truncated: pages.some((p) => p.truncated) }
    : undefined;
  return { ...q, data };
}

/** 0.21.0: solo il conteggio «da guardare adesso», senza nomi né frasi delle voci. Lo legge anche il vertice. */
export interface SecurityAttention { attention: { count: number; heading: string; sentence: string }; counts: Partial<Record<SecurityGroup, number>> }
export const canSeeSecurityAttention = (role: string | null | undefined, isAdmin: boolean) => canSeeSecurityEvents(role, isAdmin) || role === 'board';
export function useSecurityAttention(allowed: boolean) {
  const { key, enabled } = useKey('security-attention');
  return useQuery({
    queryKey: key,
    enabled: enabled && allowed,
    queryFn: async ({ signal }): Promise<SecurityAttention> => {
      const r = await apiRequest<unknown>('/security-events/attention', { signal, background: true });
      const att = at(r, 'attention');
      const counts: Partial<Record<SecurityGroup, number>> = {};
      const c = at(r, 'counts');
      if (isObj(c)) for (const g of SECURITY_GROUPS) if (typeof c[g] === 'number') counts[g] = c[g] as number;
      return { attention: { count: num(att, 'count') ?? 0, heading: str(att, 'heading') ?? '', sentence: str(att, 'sentence') ?? '' }, counts };
    },
  });
}
