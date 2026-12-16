/**
 * Punti di aggancio dichiarati: parti di MVP 3 che aspettano le estensioni del motore di workflow di MVP 2 (E1–E10) o le
 * estensioni nuove (EXT-n, `docs/analisi/10-mvp3/09-dipendenze.md` §3.6). Nessuna di queste parti modifica oggi
 * `src/workflow/`: dove serve una decisione si usa la decisione autonoma esistente (`registerStandaloneHandler`).
 * Elenco come dato, per il contratto e per i test (nessun aggancio dimenticato).
 */
export const ENGINE_HOOKS = [
  {
    key: 'qualification_workflow',
    needs: ['E1 soggetto person_role', 'E8 module', 'E9 segregationFromUsers', 'EXT-3 create_linked', 'EXT-11 passi saltabili in light', 'EXT-10 startAt'],
    today: 'Riga della popolazione senza istanza di workflow; verifica registrata con la rotta; concessione come decisione autonoma `qualification_grant` (gestore in people/grant.ts).',
    attach: 'people/grant.ts: grantConditions() = gate del passo `grant`; grantQualification() = effetto create_linked(qualification). Avvio dell’istanza da createPersonRole().',
  },
  {
    key: 'worker_collection_cleared',
    needs: ['EXT-6 tipo di condizione nel registro CONDITION_TYPES'],
    today: 'Controllo nel servizio (assertCollectionCleared) su ogni raccolta; 409 WORKER_DATA_COLLECTION_MISSING.',
    attach: 'common/collections.ts: collectionClearance(purpose, items) → { cleared, missing } è già nel formato di una condizione.',
  },
  {
    key: 'population_approval',
    needs: ['E1 soggetto population_version', 'EXT-3 supersede_previous', 'condizione same_approver_function_if_shrinking'],
    today: 'Non costruito: tutte le righe contano nel denominatore (regola di asimmetria); l’esclusione per decisione è rifiutata (400, e vincolo nel DB).',
    attach: 'person_roles.end_reason = excluded_by_decision (oggi vietato dal vincolo CHECK) e membership = excluded si sbloccano con la versione approvata.',
  },
  {
    key: 'training_policy_approval',
    needs: ['E1 soggetto training_policy', 'E2 assegnatario board se allentamento (enterprise)'],
    today: 'Decisione autonoma `training_policy_approval` al CAIO diverso dal proponente; l’allentamento è calcolato e mostrato ma non instrada al board.',
    attach: 'people/policy.ts: submitDraft() e il gestore registrato.',
  },
  {
    key: 'decay_events',
    needs: ['E-eventi del motore (relevant_change approvata, cambio di modello)', 'connettore HR (cambio mansione)'],
    today: 'Cambio di mansione dichiarato da HR (POST /people/persons/:id/role-change). Modifica dell’impiego: funzione pronta, non chiamata dal motore.',
    attach: 'people/service.ts: onSystemChanged(systemId, trigger) da chiamare nell’effetto di approvazione di relevant_change.',
  },
  {
    key: 'daily_jobs',
    needs: ['E10 orologio delle scadenze'],
    today: 'Scadenze calcolate alla lettura (effectiveQualificationStatus, effectiveStatus della scheda); staging dei file ripulito alla lettura. Indipendenza persa: calcolata alla lettura, scritta (una volta, idempotente) da runMvp3Jobs chiamato dall’orologio delle scadenze di MVP 2 (due righe // MVP3 in src/jobs/deadlines.ts).',
    attach: 'job: persistere expiring/expired, scheda expired, ruolo critico scoperto > 30 giorni → critical_role_gap, purgeExpiredStaging().',
  },
  {
    key: 'critical_role_gap',
    needs: ['E1 soggetto person_role', 'EXT-3 create_linked(critical_role_measure)', 'E10'],
    today: 'Non costruito: l’indicatore uncoveredOver30Days è nella vista d’insieme.',
    attach: 'tabella critical_role_measure da aggiungere con la definizione del workflow.',
  },
  {
    key: 'module_keys_and_deactivation',
    needs: ['domain/modules.ts (file di MVP 1/2): nuove chiavi culture, environment, value, benchmark, integrations; blocco della disattivazione di `people` quando qualified_roles entra nello score'],
    today: 'MVP 3 usa le chiavi esistenti `people` e `shadow_ai`. Spegnere `people` ferma le rotte (409) ma non cancella né migliora i dati; lo score non legge ancora il registro.',
    attach: 'domain/modules.ts MODULES e CATEGORY_MODULE (qualification_grant, training_policy_approval → people).',
  },
  {
    key: 'score_2_0_0',
    needs: ['decisione D-M3-3', 'domain/governance.ts'],
    today: 'Calcolo pronto (people/population.ts computeQualifiedRoles, SCORE_2_0_0_PROPOSAL.active = false); lo score resta invariato.',
    attach: 'domain/governance.ts: sostituire la lettura di role_qualifications con computeQualifiedRoles quando la decisione è presa.',
  },
  {
    key: 'task_visibility_t107',
    needs: ['correzione di GET /tasks/:id e degli elenchi nel motore (altro agente)'],
    today: 'Regola pronta in task-visibility.ts: canSeeMvp3Task(db, principal, task) → true | false | null (null = categoria non di MVP 3).',
    attach: 'routes/tasks.ts: se canSeeMvp3Task(...) === false rispondere 404 come per un’attività inesistente.',
  },
  {
    key: 'separation_declare_witness_grant',
    needs: ['decisione del proprietario: separare chi dichiara l’identità, chi testimonia e chi concede'],
    today: 'Lo stesso utente HR può dichiarare l’identità, fare da testimone e concedere (purché non sia tra chi verifica, registra o è la persona).',
    attach: 'people/grant.ts: extraGrantExclusions(c, a) — restituire gli utenti da escludere come concedenti (es. chi ha dichiarato l’identità o testimoniato).',
  },
  {
    key: 'contest_window',
    needs: ['decisione del proprietario: entro quanto tempo dal collegamento l’utente può dire «No, non sono io»'],
    today: 'Nessun termine: l’utente collegato può contestare in ogni momento; la contestazione lo stacca subito e la persona resta «contestata» (righe nel denominatore, scoperte) finché la seconda persona non decide (attività person_contest_resolution, scadenza ordinaria di 10 giorni, non si chiude da sola).',
    attach: 'people/linking.ts: CONTEST_WINDOW_DAYS (oggi null). Con un numero N: oltre N giorni dal collegamento la contestazione diventa una segnalazione a HR (attività) invece di staccare l’utente; la regola si mette in contestLink().',
  },
  {
    key: 'literacy_evidence',
    needs: ['catena evidenze (EVT-LITERACY-RECORD su CTL-LIT-01) e generazione del documento'],
    today: 'Misure registrate come dato aggregato; la prova non è ancora generata.',
    attach: 'POST /people/literacy-measures/evidence (non esposto).',
  },
] as const;
