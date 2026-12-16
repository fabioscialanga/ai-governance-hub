import { useState } from 'react';
import { Link } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, errorMessage, REAUTH_CANCELLED } from '../../api/client';
import { fetchRoleProposals, fetchUsers, inviteUser, resetUserMfa, setUserEnabled, type AccessLink, type ManagedUser } from '../../api/auth';
import { useMe } from '../../api/hooks';
import { AccessGovernanceSection } from './AccessGovernance';
import { Modal } from '../../components/Modal';
import { EmptyState, ErrorState, Loading } from '../../components/States';
import { mediumDate } from '../../lib/format';
import { whenText } from '../../lib/countdown';
import { ROLE_LABELS, useSession } from '../../session/SessionContext';
import { CopyButton } from './parts';
import { StatusHeader } from '../../components/StatusHeader';
import { AdminChangeDialog, NewUserDialog, orList, proposalText, RoleChangeDialog, userAdminError, waitingText } from './UserDialogs';
import { RoleProposalsSection } from './RoleProposals';
import { t, tp } from '../../i18n';
import { tx } from '../../i18n/rich';

/** Che cosa fa ogni ruolo, in una riga (parole nostre). */
export const ROLE_HELP: Record<string, string> = {
  caio: t('guida il governo dell’AI: decide le priorità, assegna i responsabili e risponde al vertice.'),
  system_owner: t('risponde di uno o più impieghi dell’AI: li descrive, ne porta le prove e segue i problemi.'),
  compliance: t('controlla che ogni impiego rispetti leggi e regole interne e approva le prove portate da altri.'),
  security: t('classifica e gestisce gli incidenti, valuta la sicurezza di sistemi e fornitori.'),
  procurement: t('gestisce i fornitori: contratti, verifiche, contestazioni e rinnovi.'),
  auditor: t('fa le verifiche indipendenti: controlla, senza averci lavorato, che le cose funzionino davvero.'),
  hr: t('segue le persone: chi lavora con l’AI, le sue competenze e le schede di rilevazione.'),
  board: t('riceve le relazioni sull’AI e prende le decisioni che spettano alla direzione.'),
  admin: t('gestisce gli accessi: invita le persone, manda i collegamenti per la password, disattiva gli account.'),
  access_admin: t('gestisce solo gli accessi, senza un ruolo di governo: persone, nomine e credenziali, nient’altro.'),
};

/** auth-0.1.15: chi è `access_admin` ha anche il flag di amministrazione: una sola etichetta, non due quasi uguali. */
const shownRoles = (roles: string[]) => (roles.includes('access_admin') ? roles.filter((r) => r !== 'admin') : roles);

const STATUS: Record<ManagedUser['status'], string> = {
  active: t('Attivo'),
  invited: t('Invitato: non ha ancora scelto la password'),
  disabled: t('Disattivato'),
  pending_confirmation: t('In attesa di conferma: entra solo quando una seconda persona conferma'),
};

/** Che cosa resta scoperto se si toglie l'ultimo del vertice o l'ultimo auditor (stesse parole del server, auth-0.1.10). */
export const UNCOVERED: Record<'board' | 'auditor', string> = {
  board: t('nessuno potrà decidere come riserva quando nessun CAIO è ammesso, confermare le nomine come seconda persona (resta un altro amministratore, se c’è) né ricevere le relazioni e gli avvisi del vertice'),
  auditor: t('nessuna verifica indipendente potrà essere condotta né proseguire (quelle aperte si sospendono), nessun rilievo potrà essere verificato da un auditor'),
};

/** In attesa: che cosa è stato proposto per questa persona, in parole. */
function pendingLabel(p: NonNullable<ManagedUser['pendingProposal']>): string {
  const what = p.kind === 'admin' ? (p.adminTo ? t('amministrazione degli accessi') : t('togliere l’amministrazione degli accessi')) : p.kind === 'invite' ? t('nuovo collegamento di accesso') : p.kind === 'mfa_reset' ? t('azzeramento del secondo fattore') : p.toRole ? t('ruolo {role}', { role: ROLE_LABELS[p.toRole] ?? p.toRole }) : t('cambio');
  return t('Proposta in attesa ({what}), di {name} dal {date}', { what, name: p.proposedByName, date: mediumDate(p.proposedAt) });
}

/** Chi ha chiesto «password dimenticata» va in cima (la richiesta più recente prima); gli altri restano nell'ordine del server. */
function sortByRequest(list: ManagedUser[]) {
  const asked = list.filter((u) => u.resetRequestedAt && u.status === 'active').sort((a, b) => b.resetRequestedAt!.localeCompare(a.resetRequestedAt!));
  return [...asked, ...list.filter((u) => !asked.includes(u))];
}

type Pending = { kind: 'disable' | 'enable' | 'mfa'; user: ManagedUser };

function adminError(err: unknown) {
  if (err instanceof ApiError) {
    if (err.code === 'CANNOT_DISABLE_SELF') return t('Non puoi disattivare il tuo stesso account.');
    // auth-0.1.19: tetto alle richieste di disattivazione non confermate (con l'attesa detta dal server)
    if (err.code === 'DISABLE_REQUEST_LIMIT') {
      const sec = typeof err.details.retryAfterSeconds === 'number' ? err.details.retryAfterSeconds : null;
      const when = sec ? t('fra circa {h} ore', { h: Math.max(1, Math.ceil(sec / 3600)) }) : t('più tardi');
      return err.details.scope === 'proposer'
        ? t('Hai già fatto troppe richieste di disattivazione non confermate nelle ultime 24 ore. Fai confermare quella in attesa, oppure riprova {when}.', { when })
        : t('Per questa persona ci sono già troppe richieste di disattivazione non confermate nelle ultime 24 ore. Fai confermare quella in attesa, oppure riprova {when}.', { when });
    }
    // auth-0.1.19: il collegamento nuovo lo chiede un amministratore non legato alla persona
    if (err.code === 'HANDOVER_LINK_NOT_YOURS') {
      const free = Array.isArray(err.details.freeAdmins) ? (err.details.freeAdmins as { name?: unknown }[]).map((x) => (typeof x.name === 'string' ? x.name : '')).filter(Boolean) : [];
      return free.length
        ? t('Questo collegamento non puoi chiederlo tu: sei legato a questa persona o a chi l’ha nominata. Può chiederlo {who}.', { who: orList(free) })
        : err.message || t('Questo collegamento non puoi chiederlo tu: sei legato a questa persona o a chi l’ha nominata.');
    }
    if (err.code === 'CANNOT_ENABLE_SELF') return t('Non puoi riattivare il tuo stesso account: chiedi a un altro amministratore.');
    // auth-0.1.3: nessuna azione dell'amministratore vale su sé stesso
    if (err.code === 'CANNOT_INVITE_SELF')
      return t('Non puoi generare un collegamento per il tuo stesso account. Se vuoi cambiare la tua password, fallo da «Il mio accesso» (ti serve quella attuale).');
    // l'amministratore ha annullato «Conferma la tua identità»: l'azione non è partita, si può riprovare
    if (err.code === REAUTH_CANCELLED) return t('Azione annullata: non è cambiato nulla. Per farla, riprova e conferma la tua identità con la password.');
    if (err.code === 'REAUTH_REQUIRED') return errorMessage(err);
    if (err.code === 'CANNOT_RESET_SELF')
      return t('Non puoi azzerare il tuo secondo fattore da qui: toglilo da «Il mio accesso» (con password e codice) oppure chiedi a un altro amministratore.');
    if (err.code === 'USER_DISABLED') return t('L’utente è disattivato: riattivalo prima di mandargli un collegamento.');
    if (err.code === 'EMAIL_IN_USE')
      return t('L’indirizzo e-mail di questa persona è già usato dall’account di accesso di un altro utente (anche di un’altra organizzazione): due persone non possono entrare con la stessa e-mail. Correggi l’indirizzo nell’anagrafica e riprova.');
    if (err.status === 403) return t('Solo l’amministratore degli accessi può farlo.');
  }
  // 429 INVITE_RATE_LIMITED, proposte in attesa o già decise: stesse parole dei dialoghi
  return userAdminError(err);
}

/** Pagina per l'amministratore del tenant: persone nuove, inviti, cambio di ruolo, disattivazione, azzeramento del secondo fattore. */
export function UsersAdminPage() {
  const { isAdmin, account, userId } = useSession();
  const me_ = useMe();
  const isBoard = me_.data?.role === 'board';
  // auth-0.1.20: con la doppia conferma spenta niente proposte, attese, consegne né codici
  const strict = me_.data?.strictAccessGovernance === true;
  const qc = useQueryClient();
  // le proposte (auth-0.1.10): admin e vertice; la stessa chiave della sezione, letta una volta sola
  const proposals = useQuery({ queryKey: ['role-proposals', userId], queryFn: ({ signal }) => fetchRoleProposals(signal), enabled: isAdmin || isBoard, staleTime: 0, refetchOnWindowFocus: true, retry: false });
  const forMe = strict ? (proposals.data ?? []).filter((p) => p.status === 'pending' && p.canConfirm) : [];
  // auth-0.1.11: attesa finita, nessuno può confermare: tocca a chi ha proposto liberarla
  const toRelease = strict ? (proposals.data ?? []).filter((p) => p.status === 'pending' && p.canRelease) : [];
  const users = useQuery({ queryKey: ['admin-users', account?.user.id], queryFn: ({ signal }) => fetchUsers(signal),
    enabled: isAdmin,
    // le richieste «password dimenticata» arrivano mentre la pagina è aperta: si rilegge a ogni ritorno sulla pagina o sulla scheda
    staleTime: 0,
    refetchOnWindowFocus: true,
  });
  const myOriginWarning = strict ? users.data?.find((u) => u.id === account?.user.id)?.originWarning ?? null : null;
  const [invite, setInvite] = useState<({ user: ManagedUser } & AccessLink) | null>(null);
  const [ack, setAck] = useState(false);
  const [adminFor, setAdminFor] = useState<ManagedUser | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [done, setDone] = useState('');
  const [rowError, setRowError] = useState('');
  // auth-0.1.9: persona nuova e cambio di ruolo
  const [adding, setAdding] = useState(false);
  const [roleFor, setRoleFor] = useState<ManagedUser | null>(null);

  const inviteM = useMutation({
    mutationFn: (u: ManagedUser) => inviteUser(u.id, u.status === 'invited' ? 'invite' : 'reset').then((r) => ({ user: u, ...r })),
    onSuccess: (r) => {
      // auth-0.1.10: per chi ha un ruolo di governo il nuovo invito è una proposta: il collegamento lo riceve chi conferma
      if (r.proposal) setDone(`${proposalText(r.proposal)}${'codeToYou' in r && r.codeToYou ? ` ${t('Alla conferma il collegamento va a chi conferma e il codice di attivazione lo leggi tu, in «Proposte da confermare».')}` : ''}`);
      // auth-0.1.12: il collegamento è partito per e-mail alla persona e non si mostra a nessuno
      else if (r.emailed) setDone(`${t('Abbiamo mandato {what} a {email}.', { what: r.purpose === 'reset' ? t('il collegamento per una nuova password') : t('l’invito'), email: r.user.email })}${r.expiresAt ? ` ${t('Vale fino al{when}.', { when: whenText(r.expiresAt) })}` : ''}`);
      else setInvite({ user: r.user, link: r.link, expiresAt: r.expiresAt, purpose: r.purpose });
      void qc.invalidateQueries({ queryKey: ['admin-users'] });
      void qc.invalidateQueries({ queryKey: ['role-proposals'] });
    },
    onError: (err) => setRowError(adminError(err)),
  });
  const actM = useMutation({
    mutationFn: async (p: Pending) => {
      if (p.kind === 'mfa') {
        // auth-0.1.11: per chi governa o amministra è una proposta (202): il secondo fattore si azzera alla conferma
        const r = await resetUserMfa(p.user.id);
        return { ...p, proposal: r.status === 'pending_confirmation' ? r.proposal : null };
      }
      const r = await setUserEnabled(p.user.id, p.kind === 'enable', p.kind === 'disable' && !!p.user.lastOfRole && ack);
      // auth-0.1.18/0.1.19 (doppia conferma accesa): per chi governa è una proposta; alla disattivazione le sessioni si chiudono subito
      return r.status === 'pending_confirmation' ? { ...p, proposal: r.proposal, sessions: r } : { ...p, proposal: null };
    },
    onSuccess: (p) => {
      setPending(null);
      void qc.invalidateQueries({ queryKey: ['role-proposals'] });
      setDone(
        p.proposal && 'sessions' in p
          ? `${proposalText(p.proposal)} ${p.kind === 'disable' ? (p.sessions.sessionsAlreadySuspended ? t('Le sue sessioni erano già state chiuse da una richiesta precedente.') : tp('Intanto si è chiusa la sua sessione aperta.|Intanto si sono chiuse le sue {count} sessioni aperte.|Non aveva sessioni aperte.', p.sessions.sessionsClosed)) : t('Fino alla conferma l’account resta disattivato.')}`
          : p.proposal
          ? `${proposalText(p.proposal)}${p.proposal.waitingFor ? ` ${t('Intanto il secondo fattore di {name} resta com’è.', { name: p.user.name })}` : ''}`
          : p.kind === 'mfa'
          ? t('Secondo fattore di {name} azzerato e sessioni aperte chiuse: al prossimo accesso entrerà con la password e, se per il suo ruolo è obbligatorio, lo riattiverà subito.', { name: p.user.name })
          : p.kind === 'disable'
            ? t('L’account di {name} è disattivato: non può più entrare. Gli incarichi di sorveglianza e verifiche sono passati ad altri; le altre sue attività aperte sono segnalate al CAIO, che le affida a un’altra persona.', { name: p.user.name })
            : t('L’account di {name} è di nuovo attivo. Le attività rimaste a suo nome tornano sue; gli incarichi già passati ad altri restano a loro.', { name: p.user.name }),
      );
      void qc.invalidateQueries({ queryKey: ['admin-users'] });
    },
  });

  if (!isAdmin && isBoard) {
    // il vertice (non amministratore) conferma le nomine: vede solo le proposte
    return (
      <>
        <StatusHeader
          title={t('Utenti e accessi')}
          status={
            proposals.isPending
              ? t('Sto leggendo le proposte…')
              : forMe.length
                ? forMe.length === 1
                  ? t('Una proposta di nomina aspetta la tua conferma.')
                  : t('{n} proposte di nomina aspettano la tua conferma.', { n: forMe.length })
                : strict ? t('Nessuna proposta di nomina aspetta la tua conferma.') : t('Le nomine valgono subito: la doppia conferma è spenta.')
          }
          actor={
            forMe.length
              ? { who: 'you', does: t('confermare o rifiutare: {summary}', { summary: forMe[0].summary }) }
              : strict
                ? { who: 'none', label: t('Niente da fare adesso'), meanwhile: t('quando qualcuno propone un ruolo di governo o l’amministrazione degli accessi, la proposta arriva qui e ricevi un avviso.') }
                : { who: 'none', label: t('Niente da fare adesso'), meanwhile: t('gli accessi li gestisce l’amministratore; qui sotto puoi vedere o cambiare la doppia conferma.') }
          }
        />
        {done && <p className="notice" role="status">{done}</p>}
        {strict && <RoleProposalsSection onDone={setDone} />}
        <AccessGovernanceSection onDone={setDone} />
      </>
    );
  }

  if (!isAdmin) {
    return (
      <>
        <StatusHeader
          title={t('Utenti e accessi')}
          status={<><strong>{t('Pagina riservata all’amministratore degli accessi.')}</strong> {t('Qui si invitano i colleghi e si bloccano gli account.')}</>}
          actor={{ who: 'none', label: t('Niente da fare qui per te'), meanwhile: tx('se devi invitare un collega o bloccare un account, chiedi all’amministratore della tua organizzazione. Le tue cose da fare sono in <link>Le mie attività</link>.', { link: (c) => <Link to="/attivita">{c}</Link> }) }}
        />
      </>
    );
  }

  const askers = (users.data ?? []).filter((u) => !!u.resetRequestedAt && u.status === 'active');
  const invited = (users.data ?? []).filter((u) => u.status === 'invited');
  return (
    <>
      <StatusHeader
        title={t('Utenti e accessi')}
        status={
          users.isPending
            ? t('Sto leggendo gli utenti…')
            : forMe.length
              ? forMe.length === 1
                ? t('Una proposta di nomina aspetta la tua conferma: senza, non cambia niente.')
                : t('{n} proposte di nomina aspettano la tua conferma: senza, non cambia niente.', { n: forMe.length })
              : toRelease.length
              ? t('L’attesa di 72 ore è finita e nessuno l’ha annullata: puoi completare la richiesta ({summary}).', { summary: toRelease[0].summary })
              : askers.length
              ? askers.length === 1
                ? t('{name} ha chiesto una nuova password: mandale il collegamento dopo aver verificato che sia davvero lei.', { name: askers[0].name })
                : t('{n} persone hanno chiesto una nuova password: mandale il collegamento dopo aver verificato che sia davvero lei.', { n: askers.length })
              : invited.length
                ? invited.length === 1
                  ? t('Una persona è invitata ma non è ancora entrata: se non ha ricevuto il collegamento, mandaglielo di nuovo.')
                  : t('{n} persone sono invitate ma non sono ancora entrate: a chi non ha ricevuto il collegamento, mandalo di nuovo.', { n: invited.length })
                : t('Tutti gli account sono a posto: nessuna richiesta di nuova password, nessun invito in sospeso.')
        }
        actor={
          forMe.length
            ? { who: 'you', does: t('confermare o rifiutare: {summary} (in «Proposte da confermare», qui sotto)', { summary: forMe[0].summary }) }
            : toRelease.length
            ? { who: 'you', does: t('completare: {summary} (in «Proposte da confermare», qui sotto)', { summary: toRelease[0].summary }) }
            : askers.length
            ? { who: 'you', does: t('mandare il collegamento per la nuova password a {name} (riga evidenziata)', { name: askers[0].name }) }
            : invited.length
            ? { who: 'none', label: t('Niente di urgente'), meanwhile: t('se una persona invitata non ha ricevuto il collegamento, mandaglielo di nuovo dalla sua riga.') }
            : { who: 'none', label: t('Niente da fare adesso'), meanwhile: t('quando qualcuno chiede una nuova password, la sua riga va in cima.') }
        }
      >
        <p>
          <button type="button" className="btn btn--primary" onClick={() => { setDone(''); setRowError(''); setAdding(true); }}>
            {t('Invita una persona nuova')}
          </button>
        </p>
        {/* auth-0.1.15: avviso del server sulla propria riga (amministratore degli accessi con anche un altro ruolo), identico */}
        {myOriginWarning && <p className="notice notice--warn users-origin-warning" role="note">{myOriginWarning}</p>}
        <p className="small muted">
          {t('Finché l’invio automatico delle e-mail non è attivo, i collegamenti li copi tu e li mandi alla persona.')}
        </p>
        <details className="why">
          <summary className="why__summary">{t('Che cosa fa ogni ruolo')}</summary>
          <ul className="plain-list small">
            {Object.entries(ROLE_HELP).map(([k, v]) => (
              <li key={k}><strong>{ROLE_LABELS[k] ?? k}:</strong> {v}</li>
            ))}
          </ul>
        </details>
      </StatusHeader>
      {done && (
        <p className="notice" role="status">
          {done}
        </p>
      )}
      {rowError && (
        <p className="notice notice--warn" role="alert">
          {rowError}
        </p>
      )}
      {strict && forMe.length > 0 && <RoleProposalsSection onDone={setDone} />}
      {users.isPending ? (
        <Loading lines={5} label={t('Caricamento degli utenti…')} />
      ) : users.isError ? (
        <ErrorState error={users.error} onRetry={() => void users.refetch()} />
      ) : (
        <div className="card scroll-x">
          <table className="users-table">
            <caption className="sr-only">{t('Utenti dell’organizzazione e stato del loro accesso')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('Persona')}</th>
                <th scope="col">{t('Stato')}</th>
                <th scope="col">{t('Secondo fattore')}</th>
                <th scope="col">{t('Ultimo accesso')}</th>
                <th scope="col">
                  <span className="sr-only">{t('Azioni')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {sortByRequest(users.data).map((u) => {
                const me = u.id === account?.user.id;
                const asked = !!u.resetRequestedAt && u.status === 'active';
                return (
                  <tr key={u.id} className={asked ? 'users-table__asked' : undefined}>
                    <th scope="row">
                      <span className="users-table__name">{u.name}</span>
                      <span className="small muted">{u.email}</span>
                      <span className="small muted" title={shownRoles(u.roles).map((r) => `${ROLE_LABELS[r] ?? r}: ${ROLE_HELP[r] ?? ''}`).join(' · ')}>{shownRoles(u.roles).map((r) => ROLE_LABELS[r] ?? r).join(', ')}</span>
                      {strict && u.emailConfirmed != null && (
                        <span className={`users-table__email-state${u.emailConfirmed ? '' : ' users-table__email-state--no'}`}>
                          {u.emailConfirmed ? t('indirizzo confermato') : t('indirizzo non confermato')}
                        </span>
                      )}
                      {u.roleSince && <span className="small muted">{t('Ha questo ruolo dal {date}', { date: mediumDate(u.roleSince) })}</span>}
                      {asked && (
                        <span className="badge badge--warn" style={{ marginTop: 4 }}>
                          {t('Ha chiesto una nuova password il {date}', { date: mediumDate(u.resetRequestedAt) })}
                        </span>
                      )}
                      {strict && u.pendingProposal && (
                        <a href="#proposte" className="badge badge--brand" style={{ marginTop: 4, whiteSpace: 'normal', maxWidth: '100%' }}>{pendingLabel(u.pendingProposal)}</a>
                      )}
                      {strict && u.waitingUntil && <span className="badge badge--warn" style={{ marginTop: 4 }} title={waitingText(u.name, u.waitingUntil)}>{t('In periodo di attesa fino al{when}: non approva e non decide riduzioni', { when: whenText(u.waitingUntil) })}</span>}
                      {strict && u.credentialsHandoverPending && <span className="badge badge--warn">{t('Credenziali azzerate: in attesa del collegamento nuovo')}</span>}
                      {strict && u.credentialsHeldBy && u.credentialsHeldBy.length > 0 && <span className="users-table__held">{t('Le credenziali sono passate da: {names}', { names: u.credentialsHeldBy.join(', ') })}</span>}
                      {u.originWarning && !me && <span className="users-table__held">{u.originWarning}</span>}
                      {u.lastOfRole && <span className="badge" style={{ marginTop: 4 }}>{u.lastOfRole.role === 'board' ? t('Unico membro attivo del vertice') : t('Unico auditor attivo')}</span>}
                    </th>
                    <td data-label={t('Stato')}>
                      <span className={`user-status user-status--${u.status}`}>{STATUS[u.status]}</span>
                    </td>
                    <td data-label={t('Secondo fattore')}>{u.mfaEnabled ? t('Attivo') : t('Non attivo')}</td>
                    <td data-label={t('Ultimo accesso')}>{u.lastLoginAt ? mediumDate(u.lastLoginAt) : t('Mai')}</td>
                    <td>
                      <div className="users-table__actions">
                        {/* Invito per chi non ha ancora una password; per chi l'ha dimenticata lo stesso comando genera il
                            collegamento per reimpostarla (auth-0.1.1: «Password dimenticata?» non manda e-mail). */}
                        {u.status !== 'disabled' && u.status !== 'pending_confirmation' && !me && (
                          <button
                            type="button"
                            className={`btn btn--sm${asked ? ' btn--primary' : u.status === 'invited' ? ' btn--outline-blue' : ''}`}
                            disabled={inviteM.isPending}
                            aria-label={u.status === 'invited' ? t('Invia invito a {name}', { name: u.name }) : t('Collegamento per una nuova password a {name}', { name: u.name })}
                            onClick={() => {
                              setDone('');
                              setRowError('');
                              inviteM.mutate(u);
                            }}
                          >
                            {u.status === 'invited' ? t('Invia invito') : t('Nuova password')}
                          </button>
                        )}
                        {/* Il proprio secondo fattore non si azzera da qui (409 CANNOT_RESET_SELF): si toglie da «Il mio accesso». */}
                        {u.mfaEnabled && me && <span className="small muted">{t('Il tuo secondo fattore lo gestisci da «Il mio accesso».')}</span>}
                        {/* auth-0.1.20: spenta la doppia conferma, chi era rimasto «in attesa di conferma» si attiva con un clic */}
                        {(u.status === 'disabled' || (!strict && u.status === 'pending_confirmation')) && !me && (
                          <button type="button" className="btn btn--sm" aria-label={t('Riattiva {name}', { name: u.name })} onClick={() => (actM.reset(), setPending({ kind: 'enable', user: u }))}>
                            {t('Riattiva')}
                          </button>
                        )}
                        {/* M19: un pulsante in vista per riga; le altre azioni stanno in «Altro» (prima erano quattro in fila) */}
                        {!me && u.status !== 'disabled' && !(!strict && u.status === 'pending_confirmation') && (
                        <details className="row-more">
                          <summary aria-label={t('Altre azioni per {name}', { name: u.name })}>{t('Altro')}</summary>
                          <div className="row-more__list">
                        {u.mfaEnabled && !me && (
                          <button type="button" className="btn btn--sm" aria-label={t('Azzera il secondo fattore di {name}', { name: u.name })} onClick={() => (actM.reset(), setPending({ kind: 'mfa', user: u }))}>
                            {t('Azzera secondo fattore')}
                          </button>
                        )}
                        {/* auth-0.1.9: il proprio ruolo non si cambia (409 CANNOT_CHANGE_OWN_ROLE); una persona disattivata va prima riattivata */}
                        {/* auth-0.1.10: con una proposta in attesa non se ne fa un'altra (409 ROLE_PROPOSAL_PENDING) */}
                        {!(strict && u.pendingProposal) && (
                          <button type="button" className="btn btn--sm" aria-label={t('Cambia il ruolo di {name}', { name: u.name })} onClick={() => { setDone(''); setRowError(''); setRoleFor(u); }}>
                            {t('Cambia ruolo')}
                          </button>
                        )}
                        {u.status !== 'pending_confirmation' && !(strict && u.pendingProposal) && (
                          <button type="button" className="btn btn--sm" aria-label={u.roles.includes('admin') ? t('Togli a {name} l’amministrazione degli accessi', { name: u.name }) : t('Dai a {name} l’amministrazione degli accessi', { name: u.name })} onClick={() => { setDone(''); setRowError(''); setAdminFor(u); }}>
                            {u.roles.includes('admin') ? t('Togli amministrazione') : t('Dai amministrazione')}
                          </button>
                        )}
                            <button type="button" className="btn btn--sm btn--danger-text" aria-label={t('Disattiva {name}', { name: u.name })} onClick={() => (actM.reset(), setAck(false), setPending({ kind: 'disable', user: u }))}>
                              {t('Disattiva')}
                            </button>
                          </div>
                        </details>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {users.data.length === 0 && <EmptyState title={t('Nessun utente')} />}
        </div>
      )}

      {strict && forMe.length === 0 && <div className="users-proposals-gap"><RoleProposalsSection onDone={setDone} /></div>}
      <AccessGovernanceSection onDone={setDone} />

      {adding && <NewUserDialog onClose={() => setAdding(false)} onDone={setDone} />}
      {roleFor && <RoleChangeDialog user={roleFor} onClose={() => setRoleFor(null)} onDone={setDone} />}
      {adminFor && <AdminChangeDialog user={adminFor} onClose={() => setAdminFor(null)} onDone={setDone} />}

      {invite && (
        <Modal
          title={invite.purpose === 'reset' ? t('Nuova password per {name}', { name: invite.user.name }) : t('Invito per {name}', { name: invite.user.name })}
          onClose={() => setInvite(null)}
          description={
            invite.purpose === 'reset'
              ? t('Copia il collegamento e mandalo alla persona (per esempio in chat o per e-mail), dopo aver verificato che sia davvero lei a chiederlo. Chi lo apre sceglie una nuova password; quella vecchia smette di funzionare e le sue sessioni aperte si chiudono.')
              : t('Copia il collegamento e mandalo alla persona (per esempio per e-mail o in chat). Chi lo apre sceglie la propria password.')
          }
        >
          <div className="field">
            <label className="field__label" htmlFor="invite-link">
              {invite.purpose === 'reset' ? t('Collegamento per reimpostare la password') : t('Collegamento d’invito')}
            </label>
            <input id="invite-link" className="input" readOnly value={invite.link} onFocus={(e) => e.currentTarget.select()} />
            {invite.expiresAt && (
              <span className="field__hint">
                {t('Vale fino al{when}. Un nuovo collegamento annulla quelli generati prima.', { when: whenText(invite.expiresAt) })}
              </span>
            )}
          </div>
          <div className="dialog__actions">
            <CopyButton text={invite.link} label={t('Copia il collegamento')} className="btn btn--primary" />
            <button type="button" className="btn" onClick={() => setInvite(null)}>
              {t('Chiudi')}
            </button>
          </div>
        </Modal>
      )}

      {pending && (
        <Modal
          title={pending.kind === 'mfa' ? t('Azzerare il secondo fattore di {name}?', { name: pending.user.name }) : pending.kind === 'disable' ? t('Disattivare {name}?', { name: pending.user.name }) : t('Riattivare {name}?', { name: pending.user.name })}
          onClose={() => setPending(null)}
          busy={actM.isPending}
        >
          <p>
            {pending.kind === 'mfa'
              ? pending.user.governance && strict
                ? t('Fallo solo se la persona ha perso il telefono e i codici di recupero, e dopo aver verificato che sia davvero lei. Per chi governa o amministra gli accessi è una richiesta: il secondo fattore si azzera solo quando la conferma una seconda persona. Se nessuno può confermare, la richiesta resta ferma 72 ore, la persona è avvisata e può annullarla.')
                : t('Fallo solo se la persona ha perso il telefono e i codici di recupero, e dopo aver verificato che sia davvero lei. Le sue sessioni aperte vengono chiuse subito: al prossimo accesso entrerà con la password e, se per il suo ruolo è obbligatorio, dovrà riattivarlo prima di continuare.')
              : pending.kind === 'disable'
                ? t('Non potrà più entrare e la sua sessione aperta verrà chiusa. Il suo lavoro e la sua storia restano. Puoi riattivarla quando vuoi.')
                : t('Potrà di nuovo entrare con la sua password e ritrova il suo lavoro e la sua storia.')}
          </p>
          {/* auth-0.1.18/0.1.19: con la doppia conferma accesa, per chi governa o amministra è una richiesta */}
          {strict && pending.user.governance && pending.kind !== 'mfa' && (
            <p className="notice" role="note">
              {pending.kind === 'disable'
                ? t('Con la doppia conferma accesa è una richiesta: le sue sessioni si chiudono subito, ma l’account si disattiva solo quando conferma una seconda persona.')
                : t('Con la doppia conferma accesa è una richiesta: l’account torna attivo solo quando conferma una seconda persona.')}
            </p>
          )}
          {/* auth-0.1.10: l'avviso su che cosa resta scoperto viene prima di tutto (il server non blocca) */}
          {pending.kind === 'disable' && pending.user.lastOfRole && (
            <div className="notice notice--warn" role="alert">
              <p style={{ marginTop: 0 }}>
                <strong>{pending.user.lastOfRole.role === 'board' ? t('{name} è l’unico membro attivo del vertice.', { name: pending.user.name }) : t('{name} è l’unico auditor attivo.', { name: pending.user.name })}</strong>{' '}
                {t('Se disattivi il suo account, {what}. Il vertice e i CAIO ne ricevono un avviso urgente.', { what: UNCOVERED[pending.user.lastOfRole.role] })}
              </p>
              <p>{t('Prima di procedere conviene {what} (con «Invita una persona nuova» o «Cambia ruolo»).', { what: pending.user.lastOfRole.role === 'board' ? t('nominare un altro membro del vertice') : t('nominare un altro auditor') })}</p>
              <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />
                <span>{t('Ho capito che cosa resta scoperto: disattiva lo stesso.')}</span>
              </label>
            </div>
          )}
          {/* auth-0.1.5/0.1.6: la disattivazione ricalcola subito gli incarichi; la riattivazione non restituisce quelli già passati,
              ma le attività rimaste a suo nome tornano normali e le verifiche sospese riprendono */}
          {pending.kind === 'disable' && (
            <div className="notice notice--warn" role="note">
              <p style={{ marginTop: 0 }}><strong>{t('Che cosa succede ai suoi incarichi, subito:')}</strong></p>
              <ul className="plain-list">
                <li>{tx('<b>Sorveglianza umana:</b> i suoi incarichi di revisore si chiudono oggi (se era l’unico revisore, il controllo non conta più come operante finché non ne incarichi un altro); le sue attività passano al CAIO o a un altro verificatore; l’approvazione passa a chi è ammesso.', { b: (c) => <strong>{c}</strong> })}</li>
                <li>{tx('<b>Verifiche indipendenti:</b> se conduce una verifica, questa passa a un altro auditor indipendente; se non c’è nessuno resta sospesa (niente si perde) finché non ne arriva uno; piani, rilievi e conferme dei coinvolgimenti passano a chi è ammesso.', { b: (c) => <strong>{c}</strong> })}</li>
                <li>{tx('<b>Tutto il resto</b> (registro, percorsi, incidenti, fornitori, azioni): le sue attività aperte <b>non</b> passano da sole. Restano a suo nome, segnalate con «Manca chi può farlo», e il CAIO ne riceve l’elenco: andranno affidate a un’altra persona.', { b: (c) => <strong>{c}</strong> })}</li>
              </ul>
              <p style={{ marginBottom: 0 }}>{t('Se poi la riattivi, gli incarichi già passati restano a chi li ha ricevuti.')}</p>
            </div>
          )}
          {pending.kind === 'enable' && (
            <ul className="plain-list small">
              <li>{t('Le attività rimaste a suo nome (quelle segnalate con «Manca chi può farlo») tornano sue, senza segnalazione.')}</li>
              <li>{t('Una verifica indipendente rimasta sospesa per la sua assenza riprende.')}</li>
              <li>{t('Gli incarichi già passati ad altri restano a loro: non tornano da soli. Se servono, riassegnali tu.')}</li>
            </ul>
          )}
          {actM.isError && (
            <p className="field__error" role="alert">
              {adminError(actM.error)}
            </p>
          )}
          <div className="dialog__actions">
            <button type="button" className={pending.kind === 'disable' ? 'btn btn--danger-text' : 'btn btn--primary'} disabled={actM.isPending || (pending.kind === 'disable' && !!pending.user.lastOfRole && !ack)} onClick={() => actM.mutate(pending)}>
              {pending.kind === 'mfa' ? (pending.user.governance && strict ? t('Chiedi l’azzeramento') : t('Azzera')) : pending.kind === 'disable' ? t('Disattiva') : t('Riattiva')}
            </button>
            <button type="button" className="btn" onClick={() => setPending(null)} disabled={actM.isPending}>
              {t('Annulla')}
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
