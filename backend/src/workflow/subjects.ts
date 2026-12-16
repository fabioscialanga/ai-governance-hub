/**
 * E1: registro degli oggetti dei percorsi (`SUBJECT_LOADERS`). Ogni tipo dichiara come caricarsi (sempre filtrato
 * per tenant), quali campi gli effetti `set_subject` possono scrivere (elenco chiuso) e chi sono i responsabili delle
 * sue azioni (per `action_owners` nella segregazione).
 */
import type { Executor } from '../db/client.js';
import type { Principal } from '../auth/types.js';
import { INCIDENT_SETTABLE, incidentActionOwners, loadIncidentSubject, setIncidentFields } from '../incidents/subject.js';
import { cachedRead } from '../db/read-cache.js';
import { VENDOR_SUBJECT_ADAPTERS } from '../vendors/subject.js'; // MVP 2, tappa 2
import { loadPoint } from '../oversight/data.js'; // MVP 2, Sorveglianza umana

export type SubjectAdapter = {
  load(db: Executor, tenantId: string, id: string): Promise<Record<string, unknown> | null>;
  settable: Set<string>;
  set(db: Executor, tenantId: string, actor: Principal | null, id: string, patch: Record<string, unknown>, cause: string): Promise<void>;
  actionOwners(db: Executor, tenantId: string, id: string): Promise<string[]>;
  /**
   * MVP 2, tappa 2 (C-ENG-04): responsabili degli impieghi serviti dall'oggetto. Se presente, un effetto `create_task`
   * con assegnatario `system_owner` crea UN'ATTIVITÀ PER CIASCUN responsabile (es. pareri sul rinnovo di un contratto).
   */
  systemOwners?(db: Executor, tenantId: string, id: string): Promise<string[]>;
  /** etichetta breve dell'oggetto nelle notifiche (senza dati sensibili) */
  label?(subject: Record<string, unknown>): string;
};

export const SUBJECT_ADAPTERS: Record<string, SubjectAdapter> = {
  incident: { load: loadIncidentSubject, settable: INCIDENT_SETTABLE, set: setIncidentFields, actionOwners: incidentActionOwners },
  ...VENDOR_SUBJECT_ADAPTERS,
  // MVP 2, Sorveglianza umana: oggetto delle attività dei passi (nessun campo scrivibile dagli effetti)
  decision_point: {
    load: async (db, tenantId, id) => {
      const p = await loadPoint(db, tenantId, id);
      return p ? { ...p } : null;
    },
    settable: new Set<string>(),
    set: async () => undefined,
    actionOwners: async () => [],
    label: (s) => String(s.name ?? s.code ?? ''),
  },
  // MVP 2, Verifiche indipendenti: oggetti delle attività del presidio (solo l'id: il gate legge il «mondo» del presidio)
  ...Object.fromEntries(
    (['audit_plan', 'audit_engagement', 'audit_finding'] as const).map((k) => [
      k,
      {
        load: async (_db: Executor, _tenantId: string, id: string) => ({ id }),
        settable: new Set<string>(),
        set: async () => undefined,
        actionOwners: async () => [],
        label: () => '',
      } satisfies SubjectAdapter,
    ]),
  ),
};

export async function loadSubject(db: Executor, tenantId: string, type: string | null | undefined, id: string | null | undefined) {
  if (!type || !id) return null;
  const a = SUBJECT_ADAPTERS[type];
  if (!a) return null;
  // giro 28 (prestazioni): dentro una lettura memorizzata (GET /dashboard) ogni oggetto si carica una volta
  const v = await cachedRead(db, `subject:${tenantId}:${type}:${id}`, () => a.load(db, tenantId, id));
  return v && typeof v === 'object' ? { ...(v as object) } as typeof v : v;
}
