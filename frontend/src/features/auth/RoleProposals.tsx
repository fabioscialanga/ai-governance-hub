import { useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, errorMessage } from '../../api/client';
import { confirmRoleProposal, fetchRoleProposals, readActivationCode, rejectRoleProposal, type AccessLink, type ActivationCode, type ActivationCodeInfo, type ConfirmResult, type CredentialHandover, type ProposalCredentials, type RoleProposal } from '../../api/auth';
import { Modal } from '../../components/Modal';
import { Loading } from '../../components/States';
import { mediumDate } from '../../lib/format';
import { whenText } from '../../lib/countdown';
import { useSession } from '../../session/SessionContext';
import { CopyButton } from './parts';
import { ReauthDialog } from './ReauthDialog';
import { orList, userAdminError, WAIT_RULE_TEXT, waitingText, WhyTwoPeople } from './UserDialogs';
import { t, tp } from '../../i18n';
import { tx } from '../../i18n/rich';

type Decide = { kind: 'confirm' | 'reject' | 'cancel' | 'release'; p: RoleProposal };

const upperFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const carriesLink = (p: RoleProposal) => p.kind === 'create' || p.kind === 'invite';
/** Chi ha già una password riceve un collegamento per sceglierne una nuova; chi non è mai entrato, un invito. */
const linkWord = (l: AccessLink) => (l.purpose === 'reset' ? t('collegamento per una nuova password') : t('collegamento d’invito'));

/** auth-0.1.16: dove andrà il collegamento nuovo se alla conferma le credenziali si azzerano. */
function resetText(p: RoleProposal): string | null {
  const c = p.credentials;
  if (!c?.resetOnConfirm) return null;
  return c.newLinkTo === 'email'
    ? t('Le credenziali di {name} si azzerano (password, secondo fattore, sessioni) e il collegamento nuovo parte per e-mail al suo indirizzo confermato: mai a {by}.', { name: p.userName, by: p.proposedByName })
    : t('Le credenziali di {name} si azzerano (password, secondo fattore, sessioni) e il collegamento nuovo lo ricevi tu, da consegnare di persona: mai a {by}.', { name: p.userName, by: p.proposedByName });
}

/** Che cosa succede dopo, per ogni scelta (detto prima di cliccare). */
export function afterText(kind: Decide['kind'], p: RoleProposal): string {
  if (kind === 'confirm') {
    const reset = resetText(p);
    if (reset && !carriesLink(p)) return `${t('Il cambio vale subito.')} ${reset}`;
    if (carriesLink(p))
      return p.credentials?.codeTo === 'proposer'
        ? t('Il cambio vale subito e ricevi tu il collegamento per {name}: lo vedi una volta sola e lo consegni tu. Il codice di attivazione lo legge {by}: servono entrambi, nessuno dei due da solo apre l’accesso.', { name: p.userName, by: p.proposedByName })
        : t('Il cambio vale subito e ricevi tu il collegamento d’invito per {name}: lo vedi una volta sola e lo consegni tu. {by} non lo vede.', { name: p.userName, by: p.proposedByName });
    if (p.kind === 'disable') return t('L’account di {name} si disattiva subito: non potrà più entrare.', { name: p.userName });
    if (p.kind === 'enable') return t('L’account di {name} torna attivo: potrà di nuovo entrare.', { name: p.userName });
    if (p.kind === 'mfa_reset') return t('Il secondo fattore di {name} si azzera subito e le sue sessioni aperte si chiudono: al prossimo accesso lo riattiva.', { name: p.userName });
    return t('Il cambio vale subito: le sessioni aperte di {name} si chiudono e al prossimo accesso vale il ruolo nuovo.', { name: p.userName });
  }
  if (kind === 'release') {
    const tie = t('Diventi origine dell’account di {name}: per 12 mesi non confermi, non verifichi e non decidi sulle sue cose.', { name: p.userName });
    return carriesLink(p)
      ? t('Ricevi tu il collegamento per {name}: lo vedi una volta sola e lo consegni tu. {tie}', { name: p.userName, tie })
      : t('Il secondo fattore di {name} si azzera subito e le sue sessioni aperte si chiudono. {tie}', { name: p.userName, tie });
  }
  if (kind === 'reject')
    return p.kind === 'create'
      ? t('Non cambia niente e {name} non entra; {by} riceve un avviso con il tuo motivo.', { name: p.userName, by: p.proposedByName })
      : t('Non cambia niente; {by} riceve un avviso con il tuo motivo.', { by: p.proposedByName });
  return p.kind === 'create' ? t('La proposta si chiude e non cambia niente: {name} non entra.', { name: p.userName }) : t('La proposta si chiude e non cambia niente.');
}

/** Proposte già chiuse: com'è finita, con il motivo di chi ha deciso (identico). */
export function decidedText(p: RoleProposal): string {
  const when = p.decidedAt ? ` ${t('il {date}', { date: mediumDate(p.decidedAt) })}` : '';
  const why = p.decisionRationale ? ` ${t('Motivo: «{why}».', { why: p.decisionRationale })}` : '';
  const by = p.decidedByName ? ` ${t('da {name}', { name: p.decidedByName })}` : '';
  if (p.status === 'confirmed') return `${t('Confermata')}${by}${when}.${why}`;
  if (p.status === 'rejected') return `${t('Respinta')}${by}${when}.${why}`;
  if (p.status === 'expired') return t('Scaduta{when}: nessuno l’ha decisa in tempo. Se serve ancora, va fatta di nuovo.', { when });
  if (p.status === 'released') return `${t('Liberata{when} da {name} dopo l’attesa, senza una seconda persona.', { when, name: p.proposedByName })}${why}`;
  return `${t('Annullata')}${when}.${why}`;
}

/** Errori delle decisioni sulle proposte, in parole. */
/** auth-0.1.21: una riga sola per la proposta sospesa (riga in «Proposte da confermare» e proposta di spegnimento). */
export const SUSPENDED_TEXT = () =>
  t('Sospesa: per chi l’ha proposta c’è una richiesta di disattivazione in attesa. Si potrà confermare se quella richiesta è annullata o respinta; se è confermata, questa proposta decade.');

/** auth-0.1.22: la persona che aveva proposto non è più attiva. */
export const PROPOSER_GONE_TEXT = () =>
  t('Decade: la persona che l’aveva proposta non è più attiva, quindi nessuno può confermarla. Se serve ancora, falla di nuovo.');

export function decideError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'ACCESS_MODE_PROPOSAL_EXPIRED') return errorMessage(err);
    if (err.code === 'ROLE_PROPOSER_DISABLE_PENDING') return errorMessage(err);
    if (err.code === 'ROLE_RELEASE_NOT_YET') {
      const at = typeof err.details.releaseAt === 'string' ? err.details.releaseAt : null;
      return t('Non ancora: l’attesa finisce {at}. Fino ad allora la persona interessata può annullare la richiesta; dopo, se non l’ha annullata e nessuno può confermare, la liberi tu.', { at: at ? t('al{when}', { when: whenText(at) }) : t('più tardi') });
    }
    if (err.code === 'MFA_REQUIRED_TO_CONFIRM') return t('Per confermare serve il secondo fattore attivo sul tuo accesso. Attivalo da «Il mio accesso», poi torna qui e conferma: la proposta resta in attesa.');
    if (err.code === 'ROLE_PROPOSAL_DECIDED' || err.code === 'ROLE_PROPOSAL_STALE') return err.message && /scadut/.test(err.message) ? t('La proposta è scaduta: nessuno l’ha decisa in 14 giorni. Se serve ancora, va fatta di nuovo.') : errorMessage(err);
    if (err.status === 403 && err.code !== 'REAUTH_REQUIRED') return err.message || t('Non puoi decidere questa proposta: la conferma una seconda persona ammessa.');
  }
  return userAdminError(err);
}

const LINK_KIND: Record<string, () => string> = {
  create: () => t('ha creato la persona e ne ha ricevuto il collegamento'),
  invite: () => t('ha ricevuto il suo collegamento d’invito'),
  credential_reset: () => t('ha ricevuto il suo collegamento di reimpostazione'),
  link_delivered: () => t('ha ricevuto il suo collegamento dopo una conferma'),
  recovery_after_wait: () => t('ha ricevuto il suo collegamento dopo l’attesa senza seconda persona'),
};

/**
 * auth-0.1.16/0.1.17: da dove vengono le credenziali della persona e che cosa succede alla conferma. La frase del
 * server si mostra identica sopra «Conferma»; i singoli campi stanno nel dettaglio, per chi vuole controllare.
 */
export function CredentialsNote({ c }: { c: ProposalCredentials }) {
  const to = c.newLinkTo === 'email' ? t('per e-mail all’indirizzo confermato') : c.newLinkTo === 'confirmer' ? t('a chi conferma, da consegnare di persona') : t('nessun collegamento nuovo');
  return (
    <div className="proposal-cred">
      {c.sentence && <p className="proposal-cred__sentence"><strong>{t('Credenziali:')}</strong> {c.sentence}</p>}
      <details className="why">
        <summary className="why__summary">{t('Dettagli sulle credenziali')}</summary>
        <dl className="proposal-cred__facts">
          <dt>{t('Creata da')}</dt>
          <dd>{c.createdByName ? `${c.createdByName}${c.createdAt ? ` · ${mediumDate(c.createdAt)}` : ''}` : t('riga di comando o dati iniziali')}</dd>
          <dt>{t('Hanno avuto in mano le credenziali')}</dt>
          <dd>
            {c.linkReceivedBy.length ? (
              <ul className="plain-list">
                {c.linkReceivedBy.map((x, i) => (
                  <li key={`${x.name}-${i}`}>{x.name} {LINK_KIND[x.kind]?.() ?? x.kind}{x.at ? ` (${mediumDate(x.at)})` : ''}</li>
                ))}
              </ul>
            ) : t('nessun’altra persona')}
          </dd>
          <dt>{t('Indirizzo e-mail')}</dt>
          <dd>{c.emailConfirmed === null ? t('Dato non disponibile') : c.emailConfirmed ? t('confermato dalla persona') : t('non confermato dalla persona')}</dd>
          <dt>{t('Alla conferma')}</dt>
          <dd>{c.resetOnConfirm ? t('credenziali azzerate; collegamento nuovo: {to}', { to }) : t('le credenziali restano quelle attuali')}</dd>
        </dl>
      </details>
    </div>
  );
}

/** Una riga in attesa: che cosa, chi, perché, da quando, fino a quando; e il pulsante che serve. */
function ProposalRow({ p, onPick, mfaOn }: { p: RoleProposal; onPick: (d: Decide) => void; mfaOn: boolean }) {
  const wait = p.releaseAt && new Date(p.releaseAt).getTime() > Date.now();
  return (
    <li className="role-proposal" style={{ padding: '12px 0', borderTop: '1px solid var(--c-border)' }}>
      <p style={{ margin: 0 }}>
        <strong>{upperFirst(p.summary)}</strong>
        {/* auth-0.1.17: proposta ferma perché nessuna seconda persona può confermarla adesso */}
        {p.status === 'pending' && p.proposerGone && <> <span className="badge badge--warn">{t('Decade')}</span></>}
        {p.status === 'pending' && !p.proposerGone && p.suspended && <> <span className="badge badge--warn">{t('Sospesa')}</span></>}
        {p.status === 'pending' && !p.proposerGone && !p.suspended && !p.confirmers.length && !p.canRelease && <> <span className="badge badge--warn">{t('In attesa: nessuno può confermare')}</span></>}
      </p>
      <p className="small" style={{ margin: '4px 0' }}>
        {t('Proposta da {name} il {date}.', { name: p.proposedByName, date: mediumDate(p.proposedAt) })}
        {p.rationale ? <> {t('Motivo: «{why}»', { why: p.rationale })}</> : ` ${t('Nessun motivo scritto.')}`}
        {p.expiresAt && !p.releaseAt && <> {t('Scade il {date} se nessuno la decide.', { date: mediumDate(p.expiresAt) })}</>}
      </p>
      {p.status === 'pending' && p.proposerGone ? (
        /* auth-0.1.22: chi l'aveva proposta non è più attivo */
        <p className="small" style={{ margin: '4px 0' }}>{PROPOSER_GONE_TEXT()}</p>
      ) : p.status === 'pending' && p.suspended ? (
        /* auth-0.1.21: sospesa finché la richiesta di disattivazione di chi l'ha proposta non è decisa */
        <p className="small" style={{ margin: '4px 0' }}>{SUSPENDED_TEXT()}</p>
      ) : p.waitingFor ? (
        <div className="small" style={{ margin: '4px 0' }}>
          {/* a attesa finita il motivo non serve più: resta solo che cosa fare */}
          {!p.canRelease && <p style={{ margin: 0 }}><strong>{t('Perché si aspetta:')}</strong> {p.waitingFor.reason}{!p.releaseAt && <> {WAIT_RULE_TEXT}</>}</p>}
          {p.waitingFor.todo && <p style={{ margin: '2px 0 0' }}><strong>{t('Che cosa fare:')}</strong> {p.waitingFor.todo}</p>}
        </div>
      ) : (
        <p className="small muted" style={{ margin: '4px 0' }}>
          {p.canConfirm
            ? mfaOn
              ? t('Tocca a te: confermala o rifiutala.')
              : t('Tocca a te, ma per confermare serve il secondo fattore attivo sul tuo accesso: attivalo, poi torna qui. Rifiutare puoi anche ora.')
            : p.canCancel
              ? t('L’hai proposta tu: la conferma {who}. Puoi ritirarla finché nessuno decide.', { who: p.confirmers.length ? orList(p.confirmers.map((c) => c.name)) : t('una seconda persona') })
              : t('La conferma {who}.', { who: p.confirmers.length ? orList(p.confirmers.map((c) => c.name)) : t('una seconda persona') })}
        </p>
      )}
      {p.credentials && <CredentialsNote c={p.credentials} />}
      {wait && p.canCancel && <p className="small muted" style={{ margin: '4px 0' }}>{t('Potrai liberarla dal{when}, se nessuno la annulla prima.', { when: whenText(p.releaseAt!) })}</p>}
      {(p.canConfirm || p.canCancel || p.canRelease || (p.status === 'pending' && p.suspended)) && (
        <div className="users-table__actions" style={{ marginTop: 8 }}>
          {p.status === 'pending' && p.suspended && !p.canConfirm && !p.canCancel && (
            <button type="button" className="btn btn--sm btn--primary" disabled aria-label={t('Conferma (sospesa): {summary}', { summary: p.summary })}>{t('Conferma')}</button>
          )}
          {p.canRelease && (
            <button type="button" className="btn btn--sm btn--primary" aria-label={t('Libera: {summary}', { summary: p.summary })} onClick={() => onPick({ kind: 'release', p })}>
              {carriesLink(p) ? t('Libera il collegamento') : t('Completa l’azzeramento')}
            </button>
          )}
          {p.canConfirm && (
            <>
              {/* senza secondo fattore la conferma fallirebbe: al suo posto il passo che la rende possibile */}
              {mfaOn ? (
                <button type="button" className="btn btn--sm btn--primary" aria-label={t('Conferma: {summary}', { summary: p.summary })} onClick={() => onPick({ kind: 'confirm', p })}>{t('Conferma')}</button>
              ) : (
                <Link className="btn btn--sm btn--primary" to="/il-mio-accesso">{t('Attiva il secondo fattore (2 minuti)')}</Link>
              )}
              <button type="button" className="btn btn--sm" aria-label={t('Rifiuta: {summary}', { summary: p.summary })} onClick={() => onPick({ kind: 'reject', p })}>{t('Rifiuta')}</button>
            </>
          )}
          {p.canCancel && (
            <button type="button" className="btn btn--sm" aria-label={t('Ritira: {summary}', { summary: p.summary })} onClick={() => onPick({ kind: 'cancel', p })}>{t('Ritira')}</button>
          )}
        </div>
      )}
    </li>
  );
}

/**
 * «Proposte da confermare» (auth-0.1.10/0.1.11): nomine, amministrazione degli accessi e credenziali di chi governa passano
 * da due persone. Chi propone non vede mai il collegamento d'invito: lo riceve chi conferma, una volta sola; senza
 * nessuno che possa confermare, chi ha proposto lo libera solo dopo l'attesa.
 */
export function RoleProposalsSection({ onDone }: { onDone: (msg: string) => void }) {
  const { userId, account } = useSession();
  // decisione M13: chi conferma ha SEMPRE il secondo fattore; senza, lo si dice prima del clic (il server risponde 403 MFA_REQUIRED_TO_CONFIRM)
  const mfaOn = account ? account.mfa.enabled : true;
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['role-proposals', userId], queryFn: ({ signal }) => fetchRoleProposals(signal), staleTime: 0, refetchOnWindowFocus: true, retry: false });
  const [decide, setDecide] = useState<Decide | null>(null);
  const [link, setLink] = useState<{ p: RoleProposal; link: AccessLink; mine: boolean; handover?: boolean; code?: ActivationCodeInfo | null } | null>(null);
  const [rowError, setRowError] = useState<{ text: string; mfa: boolean } | null>(null);

  const list = q.data ?? [];
  // auth-0.1.18: consegne in corso di cui tocca a me leggere il codice di attivazione (una sola volta)
  const codes = list.filter((p) => p.handover && p.handover.status === 'waiting' && p.handover.codeVia === 'proposer' && p.handover.codeHolderId === userId && !p.handover.codeShown);
  const [code, setCode] = useState<{ p: RoleProposal } | null>(null);
  const pending = list.filter((p) => p.status === 'pending').sort((a, b) => Number(b.canConfirm || b.canRelease) - Number(a.canConfirm || a.canRelease));
  const decided = list.filter((p) => p.status !== 'pending');
  const forMe = pending.filter((p) => p.canConfirm || p.canRelease).length;

  return (
    <section id="proposte" className="card" aria-labelledby="proposte-h" style={{ marginBottom: 16 }}>
      <h2 id="proposte-h" style={{ marginTop: 0 }}>
        {t('Proposte da confermare')}{forMe ? ` · ${tp('una tocca a te|{count} toccano a te', forMe)}` : ''}
      </h2>
      {q.isPending ? (
        <Loading lines={2} label={t('Sto leggendo le proposte…')} />
      ) : q.isError ? (
        <p className="notice notice--warn" role="alert">
          {q.error instanceof ApiError && q.error.status === 403 ? `${q.error.message || t('Le proposte non sono visibili con questo accesso.')}` : errorMessage(q.error)}
        </p>
      ) : null}
      {codes.length > 0 && (
        <div className="notice notice--warn activation-todo" role="note">
          <p className="activation-todo__title"><strong>{tp('Un codice di attivazione da leggere e consegnare|{count} codici di attivazione da leggere e consegnare', codes.length)}</strong></p>
          <ul className="plain-list">
            {codes.map((p) => (
              <li key={p.id} className="activation-todo__item">
                {t('{name}: il collegamento lo ha {holder}, il codice lo dai tu.', { name: p.userName, holder: p.handover?.linkHolderName ?? t('chi ha confermato') })}{' '}
                <button type="button" className="btn btn--sm btn--primary" aria-label={t('Leggi il codice per {name}', { name: p.userName })} onClick={() => setCode({ p })}>{t('Leggi il codice')}</button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {q.isPending || q.isError ? null : pending.length === 0 ? (
        <p className="muted">{t('Nessuna proposta in attesa. Quando qualcuno propone un ruolo di governo, l’amministrazione degli accessi o un nuovo accesso per chi governa, la trovi qui.')}</p>
      ) : (
        <ul className="plain-list role-proposals">
          {pending.map((p) => (
            <ProposalRow key={p.id} p={p} mfaOn={mfaOn} onPick={(d) => { setRowError(null); setDecide(d); }} />
          ))}
        </ul>
      )}
      {rowError && (
        <p className="notice notice--warn" role="alert">
          {rowError.text}
          {rowError.mfa && <> <Link to="/il-mio-accesso">{t('Attiva il secondo fattore')}</Link></>}
        </p>
      )}
      {decided.length > 0 && (
        <details className="why">
          <summary className="why__summary">{t('Proposte già chiuse ({n})', { n: decided.length })}</summary>
          <ul className="plain-list small">
            {decided.map((p) => (
              <li key={p.id}>{upperFirst(p.summary)}: {decidedText(p)}</li>
            ))}
          </ul>
        </details>
      )}
      <WhyTwoPeople />
      {code && <ActivationCodeDialog p={code.p} onClose={() => { setCode(null); void qc.invalidateQueries({ queryKey: ['role-proposals'] }); }} />}

      {decide && (
        <DecideDialog
          d={decide}
          onClose={() => setDecide(null)}
          onDone={(r) => {
            const d = decide;
            setDecide(null);
            void qc.invalidateQueries({ queryKey: ['role-proposals'] });
            void qc.invalidateQueries({ queryKey: ['admin-users'] });
            if ((d.kind === 'confirm' || d.kind === 'release') && r) {
              const h = r.credentialHandover;
              const hLink: AccessLink | null = h && h.deliveredTo === 'confirmer' && h.link ? { link: h.link, expiresAt: h.expiresAt ?? '', purpose: 'reset' } : null;
              if (r.link) setLink({ p: d.p, link: r.link, mine: r.deliveredTo === 'proposer_after_wait', code: h?.activationCode ?? null });
              else if (hLink) setLink({ p: d.p, link: hLink, mine: false, handover: !!h?.reset, code: h?.activationCode ?? null });
              const head = d.kind === 'release' ? t('Liberata dopo l’attesa') : t('Confermata');
              onDone(`${head}: ${d.p.summary}.${r.link ? ` ${t('Consegna a {name} il {what}.', { name: d.p.userName, what: linkWord(r.link) })}` : r.deliveredTo === 'email' ? ` ${t('Il collegamento è partito per e-mail a {name}: non lo vede nessun altro.', { name: d.p.userName })}` : ''}${h?.reset ? ` ${handoverText(d.p, h)}` : h?.deliveredTo === 'none' && h.why ? ` ${h.why}` : ''}${h?.activationCode?.how ? ` ${h.activationCode.how}` : ''}${r.waitingUntil ? ` ${waitingText(d.p.userName, r.waitingUntil)}` : ''}`);
            } else if (d.kind === 'reject') onDone(t('Rifiutata: {summary}. Non è cambiato niente; {name} è avvisato.', { summary: d.p.summary, name: d.p.proposedByName }));
            else onDone(t('Ritirata: {summary}. Non è cambiato niente.', { summary: d.p.summary }));
          }}
          onError={(e) => {
            setDecide(null);
            setRowError(e);
            void qc.invalidateQueries({ queryKey: ['role-proposals'] });
          }}
        />
      )}
      {link && (
        <Modal title={link.link.purpose === 'reset' ? t('Collegamento per una nuova password a {name}', { name: link.p.userName }) : t('Collegamento d’invito per {name}', { name: link.p.userName })} onClose={() => setLink(null)} description={t('Copialo e consegnalo a {name} (per esempio per e-mail o in chat). Chi lo apre sceglie la propria password.', { name: link.p.userName })}>
          {link.code && (
            <p className="notice" role="note">
              {link.code.how ?? (link.code.via === 'email'
                ? t('Il collegamento da solo non apre l’accesso: serve anche il codice di attivazione, che arriva per e-mail a {name}.', { name: link.p.userName })
                : t('Il collegamento da solo non apre l’accesso: serve anche il codice di attivazione, che dà {holder} a {name}. Non chiederlo e non tenerlo tu.', { name: link.p.userName, holder: link.code.holderName ?? link.p.proposedByName }))}
            </p>
          )}
          {link.handover && (
            <p className="notice" role="note">
              {t('Le credenziali di {name} sono state azzerate: consegnagli questo collegamento di persona (non per e-mail né in chat) e non darlo mai a {by}, che ha proposto la nomina.', { name: link.p.userName, by: link.p.proposedByName })}
            </p>
          )}
          <p className="notice notice--warn" role="note">
            {tx('<b>Lo vedi solo ora.</b> Chiusa questa finestra non lo potrai rivedere: copialo prima.', { b: (c) => <strong>{c}</strong> })}{' '}
            {link.mine ? t('Nessuna seconda persona poteva confermare: lo hai liberato tu dopo l’attesa, e ora sei legato all’account di {name} per 12 mesi.', { name: link.p.userName }) : t('{name} non lo riceve.', { name: link.p.proposedByName })}
          </p>
          <div className="field">
            <label className="field__label" htmlFor="proposal-link">{upperFirst(linkWord(link.link))}</label>
            <input id="proposal-link" className="input" readOnly value={link.link.link} onFocus={(e) => e.currentTarget.select()} />
            <span className="field__hint">
              {link.link.expiresAt
                ? t('Vale fino al{when} e si usa una volta sola. Se scade, dalla riga di {name} si può chiederne un altro (servirà di nuovo una seconda persona).', { when: whenText(link.link.expiresAt), name: link.p.userName })
                : t('Vale si usa una volta sola. Se scade, dalla riga di {name} si può chiederne un altro (servirà di nuovo una seconda persona).', { name: link.p.userName })}
            </span>
          </div>
          <div className="dialog__actions">
            <CopyButton text={link.link.link} label={t('Copia il collegamento')} className="btn btn--primary" />
            <button type="button" className="btn" onClick={() => setLink(null)}>{t('Chiudi')}</button>
          </div>
        </Modal>
      )}
    </section>
  );
}

/** auth-0.1.16: che cosa è successo alle credenziali dopo la conferma. */
export function handoverText(p: RoleProposal, h: CredentialHandover): string {
  const closed = tp('Si è chiusa una sessione aperta.|Si sono chiuse {count} sessioni aperte.|Non c’erano sessioni aperte.', h.sessionsClosed);
  const head = t('Le credenziali di {name} sono state azzerate.', { name: p.userName });
  const where =
    h.deliveredTo === 'confirmer'
      ? h.activationCode?.via === 'proposer'
        ? t('Il collegamento nuovo l’hai ricevuto tu: consegnalo di persona. Il codice di attivazione lo legge {by}: servono entrambi.', { by: p.proposedByName })
        : t('Il collegamento nuovo l’hai ricevuto tu: consegnalo di persona, mai a {by}.', { by: p.proposedByName })
      : h.deliveredTo === 'email'
        ? t('Il collegamento nuovo è partito per e-mail al suo indirizzo confermato.')
        : t('Nessun collegamento è partito: chi governa trova un’attività per consegnarlo.');
  return `${head} ${closed} ${where}`;
}

/** Errori che chiudono il dialogo e si spiegano sulla sezione (proposta superata, scaduta, secondo fattore che manca). */
const SECTION_ERRORS = ['ROLE_PROPOSAL_DECIDED', 'ROLE_PROPOSAL_STALE', 'MFA_REQUIRED_TO_CONFIRM', 'ROLE_RELEASE_NOT_YET'];

/** auth-0.1.13: il server chiede che la SESSIONE provi il codice dell'app prima di confermare (password e codice, poi si riprova). */
function needsSessionProof(e: unknown) {
  return e instanceof ApiError && e.code === 'MFA_REQUIRED_TO_CONFIRM' && e.details.reason === 'session_without_mfa';
}

function DecideDialog({ d, onClose, onDone, onError }: { d: Decide; onClose: () => void; onDone: (r: ConfirmResult | null) => void; onError: (e: { text: string; mfa: boolean }) => void }) {
  const id = useId();
  const [why, setWhy] = useState('');
  const { account, endSession } = useSession();
  // «Conferma che sei tu»: aperta quando il server chiede password e codice; `cancelled` se l'utente annulla
  const [proof, setProof] = useState<'ask' | 'cancelled' | null>(null);
  const proved = useRef(false);
  const m = useMutation({
    mutationFn: async (): Promise<ConfirmResult | null> => {
      if (d.kind === 'confirm' || d.kind === 'release') return confirmRoleProposal(d.p.id, why.trim() || undefined);
      await rejectRoleProposal(d.p.id, why.trim() || undefined);
      return null;
    },
    onSuccess: onDone,
    onError: (e) => {
      // con il secondo fattore attivo basta provarlo in questa sessione: si chiede una volta, poi la conferma riparte da sola
      if (needsSessionProof(e) && account?.mfa.enabled && !proved.current) {
        setProof('ask');
        return;
      }
      if (e instanceof ApiError && SECTION_ERRORS.includes(e.code) && !needsSessionProof(e)) onError({ text: decideError(e), mfa: e.code === 'MFA_REQUIRED_TO_CONFIRM' });
    },
  });
  const proofError = m.isError && needsSessionProof(m.error);
  const title =
    d.kind === 'confirm'
      ? t('Confermi? {summary}', { summary: d.p.summary })
      : d.kind === 'release'
        ? t('Liberi la richiesta? {summary}', { summary: d.p.summary })
        : d.kind === 'reject'
          ? t('Rifiuti? {summary}', { summary: d.p.summary })
          : t('Ritiri la proposta? {summary}', { summary: d.p.summary });
  return (
    <Modal title={title} onClose={onClose} busy={m.isPending}>
      <p>{afterText(d.kind, d.p)}</p>
      {d.kind === 'confirm' && d.p.credentials?.sentence && <p className="small proposal-cred__sentence"><strong>{t('Credenziali:')}</strong> {d.p.credentials.sentence}</p>}
      {d.p.rationale && <p className="small">{t('Motivo di {name}: «{why}»', { name: d.p.proposedByName, why: d.p.rationale })}</p>}
      <div className="field">
        <label className="field__label" htmlFor={id}>{d.kind === 'reject' ? t('Perché la rifiuti (facoltativo, lo legge chi l’ha proposta)') : t('Nota (facoltativa, resta nel registro)')}</label>
        <textarea id={id} className="textarea" rows={2} value={why} onChange={(e) => setWhy(e.target.value)} />
      </div>
      {m.isError && !proofError && <p className="notice notice--warn" role="alert">{decideError(m.error)}</p>}
      {proofError && proof !== 'ask' && (
        <p className="notice notice--warn" role="alert">
          {proof === 'cancelled'
            ? t('Non è partito nulla: per confermare una nomina servono la tua password e il codice a 6 cifre dell’app. La proposta resta in attesa.')
            : account?.mfa.enabled
              ? t('Serve ancora il codice dell’app: i codici di recupero non valgono per confermare le nomine. Riprova con il codice a 6 cifre.')
              : decideError(m.error)}
        </p>
      )}
      <div className="dialog__actions">
        <button type="button" className="btn" onClick={onClose} disabled={m.isPending}>{t('Annulla')}</button>
        <button type="button" className={d.kind === 'confirm' || d.kind === 'release' ? 'btn btn--primary' : 'btn btn--danger-text'} disabled={m.isPending} onClick={() => m.mutate()}>
          {m.isPending ? t('Invio…') : d.kind === 'confirm' ? t('Conferma') : d.kind === 'release' ? t('Libera') : d.kind === 'reject' ? t('Rifiuta') : t('Ritira')}
        </button>
      </div>
      {proof === 'ask' && (
        <ReauthDialog
          withCode
          appCodeOnly
          title={t('Conferma che sei tu')}
          description={t('Per confermare una nomina serve la prova che sei proprio tu: scrivi la tua password e il codice a 6 cifre che vedi adesso nell’app. Dopo, la conferma parte da sola.')}
          onConfirmed={() => {
            proved.current = true;
            setProof(null);
            m.mutate();
          }}
          onCancel={() => setProof('cancelled')}
          onSessionLost={() => {
            setProof(null);
            endSession('expired');
          }}
        />
      )}
    </Modal>
  );
}

/**
 * auth-0.1.18: chi ha proposto legge il codice di attivazione, UNA volta. Lo consegna alla persona per un canale diverso
 * da quello del collegamento (che ha chi ha confermato): servono entrambi.
 */
function ActivationCodeDialog({ p, onClose }: { p: RoleProposal; onClose: () => void }) {
  const m = useMutation({ mutationFn: (): Promise<ActivationCode> => readActivationCode(p.id) });
  const c = m.data;
  return (
    <Modal title={t('Codice di attivazione per {name}', { name: p.userName })} onClose={onClose} busy={m.isPending}>
      {!c ? (
        <>
          <p>{t('Il codice si mostra una sola volta: aprilo quando puoi consegnarlo subito a {name}, di persona o al telefono. Non mandarlo per lo stesso canale del collegamento.', { name: p.userName })}</p>
          {m.isError && <p className="notice notice--warn" role="alert">{decideError(m.error)}</p>}
          <div className="dialog__actions">
            <button type="button" className="btn" onClick={onClose} disabled={m.isPending}>{t('Non ora')}</button>
            <button type="button" className="btn btn--primary" disabled={m.isPending} onClick={() => m.mutate()}>{m.isPending ? t('Invio…') : t('Mostra il codice')}</button>
          </div>
        </>
      ) : (
        <>
          <p className="notice notice--warn" role="note">
            {tx('<b>Lo vedi una volta sola.</b> Consegnalo a {name} per un canale diverso dal collegamento (per esempio a voce): chiusa questa finestra non lo potrai rivedere.', { b: (x) => <strong>{x}</strong>, name: c.userName || p.userName })}
          </p>
          <p className="activation-code" aria-label={t('Codice di attivazione')}>{c.code}</p>
          {c.sentence && <p className="small">{c.sentence}</p>}
          <div className="dialog__actions">
            <CopyButton text={c.code} label={t('Copia il codice')} className="btn btn--primary" />
            <button type="button" className="btn" onClick={onClose}>{t('Chiudi')}</button>
          </div>
        </>
      )}
    </Modal>
  );
}
