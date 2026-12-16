/** Notifiche in app (contratto 0.7.0, AC.8). Le e-mail arriveranno con il binario T. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from './client';
import { enc, useKey } from './hooks';
import { asArray, bool, isObj, num, str } from './normalize';
import { t } from '../i18n';

export interface AppNotification {
  id: string;
  event: string;
  title: string;
  body: string | null;
  urgent: boolean;
  link: { kind: string; id: string } | null;
  createdAt: string | null;
  readAt: string | null;
  /** 0.9.7: avviso unico aggiornato invece di ripetuto; il server lo scrive in coda al titolo «(N volte)» */
  times: number | null;
  /** auth-0.1.12: mandato anche per e-mail. */
  emailed: boolean;
}

/** Separa il contatore «(N volte)» che il server mette in coda al titolo degli avvisi accorpati. */
export function splitTimes(title: string): { title: string; times: number | null } {
  const m = /\s*\((\d+) (?:volte|times)\)\s*$/.exec(title);
  return m ? { title: title.slice(0, m.index), times: Number(m[1]) } : { title, times: null };
}

/**
 * auth-0.1.7 (T-197): `task.returned` — attività tolte a una persona disattivata e tornate a lei alla riattivazione.
 * Il server non dà un collegamento: diciamo che non serve fare niente e portiamo alle proprie attività.
 */
export const RETURNED_BODY = t('Non devi fare niente: chi le aveva prima è di nuovo attivo e le riprende. Le tue attività sono già aggiornate.');

/** 0.9.6: avvisi nuovi; se il server non dà il testo si usa questo (mai il nome tecnico dell'evento). */
export const EVENT_FALLBACK: Record<string, { title: string; body: string }> = {
  'decision.lapsed_no_decider': { title: t('Una proposta è decaduta: nessuno poteva deciderla'), body: t('Resta tutto com’era. Se la riduzione serve ancora, va fatta decidere a una persona ammessa (per esempio il vertice).') },
  'task.reassigned_after_deactivation': { title: t('Un’attività è passata a un’altra persona'), body: t('Chi la aveva è stato disattivato: ora la segue la persona indicata nell’attività.') },
  // 0.9.7
  'decision.reduction_insistence': { title: t('La stessa riduzione della tutela è stata proposta più volte senza essere approvata'), body: t('Per ora non si può riproporre. Nessuna decisione è richiesta: l’avviso serve a sapere che qualcuno insiste.') },
  'wizard.session_closed_by_other': { title: t('Un’altra persona ha chiuso una tua sessione del Wizard senza invio'), body: t('Le risposte restano consultabili. Se il progetto va ancora raccontato, apri una sessione nuova.') },
  // 0.9.8
  'job.items_failed': { title: t('Alcune scadenze non sono state elaborate dal giro automatico'), body: t('Gli altri oggetti vanno avanti. Se l’avviso resta per più giri, avvisa chi amministra la piattaforma.') },
  'audit.chain_broken': { title: t('Il registro risulta alterato'), body: t('Non cancellare né correggere nulla: avvisa subito chi amministra la piattaforma e la sicurezza.') },
  // 0.10.0 — riserve: il server manda titolo e testo pronti
  'wizard.returned': { title: t('Compliance ti ha rimandato la proposta del Wizard'), body: t('Apri la sessione: trovi il motivo e che cosa correggere prima di inviarla di nuovo.') },
  'wizard.review_confirmed': { title: t('Compliance ha confermato la proposta del Wizard'), body: t('L’impiego è nel registro con la categoria confermata. Apri la sessione per i dettagli.') },
  'wizard.review_corrected': { title: t('Compliance ha confermato la proposta del Wizard con una correzione'), body: t('Apri la sessione: trovi la categoria decisa e il perché della correzione.') },
  'wizard.prohibited_decided': { title: t('Compliance ha deciso su un possibile uso vietato'), body: t('Apri la sessione: trovi la decisione e il motivo.') },
  'task.nudged': { title: t('Ti hanno sollecitato un’attività'), body: t('Qualcuno aspetta questa attività: aprila per vedere che cosa serve.') },
  'user.role_changed': { title: t('Il tuo ruolo è cambiato'), body: t('Le attività e le schermate che vedi seguono il ruolo nuovo. Se pensi che sia un errore, chiedi a chi amministra la piattaforma.') },
  // 0.10.1 / auth-0.1.10 — ruoli di governo in due persone (riserve: il server manda titolo e testo pronti)
  'role.proposed': { title: t('Una nomina aspetta la conferma di una seconda persona'), body: t('Apri le proposte da confermare: trovi chi propone, che cosa e perché.') },
  'role.appointed': { title: t('Un ruolo di governo è stato assegnato'), body: t('Apri le proposte per vedere chi l’ha proposto e chi l’ha confermato.') },
  'role.revoked': { title: t('Un ruolo di governo è stato tolto'), body: t('Apri le proposte per vedere chi l’ha proposto e chi l’ha confermato.') },
  'role.ping_pong': { title: t('Un ruolo è stato cambiato e poi rimesso com’era in poco tempo'), body: t('Nel frattempo la persona può aver deciso con il ruolo temporaneo: controlla le sue decisioni.') },
  'role.proposal_rejected': { title: t('Una tua proposta di nomina è stata respinta'), body: t('Non è cambiato niente. Nelle proposte trovi chi l’ha respinta e perché.') },
  // auth-0.1.11
  'role.proposal_expired': { title: t('Una tua proposta è scaduta senza decisione'), body: t('Nessuno l’ha confermata o respinta in 14 giorni: non è cambiato niente. Se serve ancora, falla di nuovo.') },
  'role.credential_reset_requested': { title: t('Qualcuno ha chiesto di reimpostare il tuo accesso'), body: t('Se non sei stato tu a chiederlo, annulla la richiesta: un clic, in cima alla pagina.') },
  'role.proposal_cancelled_by_target': { title: t('La persona interessata ha annullato una richiesta sul suo accesso'), body: t('Dice di non averla chiesta lei: verificate chi l’ha fatta e perché.') },
  'user.governance_reactivated': { title: t('È stata riattivata una persona che governa o amministra gli accessi'), body: t('Tornano la sua password e il suo secondo fattore. Se non te l’aspettavi, controlla chi l’ha riattivata.') },
  // auth-0.1.21 (R28-4): disattivazione di chi governa o amministra; arriva anche a Compliance e auditor
  'user.governance_disabled': { title: t('È stata disattivata una persona che governa o amministra gli accessi'), body: t('Se non te lo aspettavi, avvisa subito il vertice: la disattivazione è nel registro.') },
  'user.last_of_role_disabled': { title: t('Resta scoperto un ruolo: è stato disattivato l’ultimo che lo aveva'), body: t('Nomina al più presto un’altra persona con quel ruolo, da «Utenti e accessi».') },
};

/** Avvisi sulle nomine: il server non dà un collegamento; portano alle proposte in «Utenti e accessi». */
export const ROLE_EVENTS = ['role.proposed', 'role.appointed', 'role.revoked', 'role.ping_pong', 'role.proposal_rejected', 'role.proposal_expired', 'role.proposal_cancelled_by_target'];

/** Testo sotto il titolo quando il server non lo manda ma il titolo dice già chi e perché. */
const BODY_WHEN_MISSING: Record<string, string> = {
  'decision.lapsed_no_decider': t('Resta tutto com’era. Se la riduzione serve ancora, va fatta decidere a una persona ammessa (per esempio il vertice).'),
  'wizard.session_closed_by_other': t('Le risposte restano consultabili. Se il progetto va ancora raccontato, apri una sessione nuova dal Wizard.'),
  'decision.reduction_insistence': t('Per ora non si può riproporre. Nessuna decisione è richiesta: l’avviso serve a sapere che qualcuno insiste. Se la richiesta è fondata, chi governa può riaprire le proposte con un motivo.'),
  'job.items_failed': t('Gli altri oggetti vanno avanti. Se l’avviso resta per più giri, avvisa chi amministra la piattaforma.'),
  'audit.chain_broken': t('Non cancellare né correggere nulla: avvisa subito chi amministra la piattaforma e la sicurezza.'),
};

/** Avvisi sugli accessi che portano a «Utenti e accessi» (la vedono solo amministratori degli accessi e vertice). */
const USERS_PAGE_EVENTS = (e: string) =>
  ROLE_EVENTS.includes(e) || e.startsWith('access.strict_') || e === 'auth.activation_code_ready' || ['user.last_of_role_disabled', 'user.governance_reactivated', 'user.governance_disabled'].includes(e);

/**
 * Dove porta un avviso. `canSeeUsers: false` (Compliance, auditor e gli altri che ricevono gli avvisi sulle nomine dal
 * giro 30): niente collegamento a «Utenti e accessi», che per loro sarebbe una pagina riservata; titolo e testo bastano.
 */
export function notificationHref(n: AppNotification, canSeeUsers?: boolean): string | null {
  if (!n.link && canSeeUsers === false && USERS_PAGE_EVENTS(n.event)) return null;
  if (!n.link) {
    if (n.event === 'wizard.session_closed_by_other') return '/wizard';
    if (n.event === 'job.items_failed') return '/giro-automatico';
    if (n.event === 'audit.chain_broken') return '/registro';
    if (ROLE_EVENTS.includes(n.event)) return '/utenti#proposte';
    // auth-0.1.18/0.1.20: codice di attivazione da leggere; doppia conferma accesa o proposta di spegnerla
    if (n.event === 'auth.activation_code_ready') return '/utenti#proposte';
    if (n.event.startsWith('access.strict_')) return '/utenti#doppia-conferma';
    if (n.event === 'tenant.perimeter_changed') return '/primi-passi';
    if (n.event === 'user.last_of_role_disabled' || n.event === 'user.governance_reactivated' || n.event === 'user.governance_disabled') return '/utenti';
    // la richiesta sulle proprie credenziali si annulla dal riquadro in cima a ogni pagina; «Il mio accesso» lo mostra subito
    if (n.event === 'role.credential_reset_requested') return '/il-mio-accesso';
    return ['task.returned', 'task.reassigned_after_deactivation', 'decision.lapsed_no_decider'].includes(n.event) ? '/attivita' : null;
  }
  // 0.10.0: avvisi all'autore del Wizard (rimandata, confermata, corretta, uso vietato deciso, chiusa da un altro)
  if (n.link.kind === 'wizard_session') return `/wizard/${n.link.id}`;
  if (n.link.kind === 'incident') return `/incidenti/${n.link.id}`;
  if (n.link.kind === 'action') return `/azioni/${n.link.id}`;
  if (n.link.kind === 'task') return `/attivita/${n.link.id}`;
  // 0.9.0: il link porta solo l'identificativo; per verifiche, contestazioni e contratti si passa dal fornitore
  if (n.link.kind === 'vendor') return `/fornitori/${n.link.id}`;
  if (n.link.kind === 'vendor_assessment') return `/fornitori/apri/verifica/${n.link.id}`;
  if (n.link.kind === 'vendor_dispute') return `/fornitori/apri/contestazione/${n.link.id}`;
  if (n.link.kind === 'contract') return `/fornitori/apri/contratto/${n.link.id}`;
  return null;
}

export function useNotifications() {
  const { key, enabled } = useKey('notifications');
  return useQuery({
    queryKey: key,
    enabled,
    refetchInterval: 60_000,
    queryFn: async ({ signal }) => {
      const r = await apiRequest<unknown>('/notifications', { signal, query: { limit: 30 }, background: true });
      const items: AppNotification[] = asArray(r, 'items')
        .filter(isObj)
        .map((n) => {
          const event = str(n, 'event') ?? '';
          const own = str(n, 'title');
          const tt = splitTimes(own ?? EVENT_FALLBACK[event]?.title ?? t('Notifica'));
          return {
            id: str(n, 'id') ?? '',
            event,
            title: tt.title,
            times: tt.times,
            body: str(n, 'body') ?? (event === 'task.returned' ? RETURNED_BODY : own ? BODY_WHEN_MISSING[event] ?? null : EVENT_FALLBACK[event]?.body ?? null),
            urgent: bool(n, 'urgent') === true,
            link: str(n, 'link.kind') && str(n, 'link.id') ? { kind: str(n, 'link.kind')!, id: str(n, 'link.id')! } : null,
            createdAt: str(n, 'createdAt'),
            readAt: str(n, 'readAt'),
            emailed: bool(n, 'emailed') === true,
          };
        });
      return { items, unreadCount: num(r, 'unreadCount') ?? items.filter((x) => !x.readAt).length };
    },
  });
}

/** auth-0.1.12: preferenze di avviso per e-mail (sempre le proprie). Gli avvisi di sicurezza partono sempre. */
export type EmailPreference = 'urgent' | 'daily' | 'all' | 'none';
export interface NotificationPreferences { email: EmailPreference; emailEnabled: boolean; securityAlwaysSent: boolean }
const PREFS: EmailPreference[] = ['urgent', 'daily', 'all', 'none'];
function normalizePrefs(r: unknown): NotificationPreferences {
  const e = str(r, 'email');
  return { email: PREFS.includes(e as EmailPreference) ? (e as EmailPreference) : 'urgent', emailEnabled: bool(r, 'emailEnabled') === true, securityAlwaysSent: bool(r, 'securityAlwaysSent') !== false };
}
export function useNotificationPreferences(enabled = true) {
  return useQuery({
    queryKey: ['notification-preferences'],
    enabled,
    queryFn: async ({ signal }) => normalizePrefs(await apiRequest<unknown>('/me/notification-preferences', { signal })),
  });
}
export function useSaveNotificationPreferences() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (email: EmailPreference) => normalizePrefs(await apiRequest<unknown>('/me/notification-preferences', { method: 'PUT', body: { email } })),
    onSuccess: (p) => qc.setQueryData(['notification-preferences'], p),
  });
}

export function useMarkRead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string | 'all') =>
      apiRequest<unknown>(id === 'all' ? '/notifications/read-all' : `/notifications/${enc(id)}/read`, { method: 'POST', body: {} }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['notifications'] }),
  });
}
