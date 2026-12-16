import { useId, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '../../api/client';
import { decideAccessGovernanceOff, fetchAccessGovernance, setAccessGovernance, type RoleProposal } from '../../api/auth';
import { Modal } from '../../components/Modal';
import { Loading } from '../../components/States';
import { mediumDate } from '../../lib/format';
import { whenText } from '../../lib/countdown';
import { useSession } from '../../session/SessionContext';
import { decideError, PROPOSER_GONE_TEXT, SUSPENDED_TEXT } from './RoleProposals';
import { orList } from './UserDialogs';
import { t } from '../../i18n';

type Act = { kind: 'on' } | { kind: 'off' } | { kind: 'confirm' | 'reject' | 'cancel' | 'release'; p: RoleProposal };

/**
 * auth-0.1.20: «Doppia conferma (facoltativa)», cioè il governo rigoroso degli accessi. Spenta in partenza: chi
 * amministra gli accessi agisce da solo, con effetto immediato. Accenderla vale subito; spegnerla è una proposta che
 * conferma una seconda persona (o, senza nessuno che possa confermare, chi l'ha proposta dopo l'attesa).
 * La leggono gli amministratori degli accessi e il vertice; la cambia un amministratore. Serve un accesso con e-mail e
 * password: con l'utente dimostrativo il server risponde 403 e qui se ne mostra il motivo.
 */
export function AccessGovernanceSection({ onDone }: { onDone: (msg: string) => void }) {
  const { userId, isAdmin } = useSession();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['access-governance', userId], queryFn: ({ signal }) => fetchAccessGovernance(signal), retry: false, staleTime: 0 });
  const [act, setAct] = useState<Act | null>(null);
  const g = q.data;
  const p = g?.pendingOff && g.pendingOff.status === 'pending' ? g.pendingOff : null;

  return (
    <section id="doppia-conferma" className="card access-mode" aria-labelledby="doppia-conferma-h">
      <h2 id="doppia-conferma-h" className="access-mode__title">{t('Doppia conferma (facoltativa)')}</h2>
      <p className="small">
        {t('Se la accendi, le nomine ai ruoli di governo, l’amministrazione degli accessi, i nuovi collegamenti e le disattivazioni di chi governa valgono solo quando le conferma una seconda persona. Serve a evitare che un solo account, anche rubato, dia potere da solo.')}
      </p>
      <p className="small muted">{t('Accenderla vale subito. Per spegnerla serve la conferma di una seconda persona (se nessuno può confermare, un’attesa di 72 ore).')}</p>
      {q.isPending ? (
        <Loading lines={1} label={t('Sto leggendo l’impostazione…')} />
      ) : q.isError ? (
        <p className="notice" role="note">
          {q.error instanceof ApiError && q.error.status === 403
            ? `${q.error.message || t('Questa impostazione si vede con un accesso con e-mail e password.')} ${t('Con l’accesso dimostrativo non si legge né si cambia.')}`
            : decideError(q.error)}
        </p>
      ) : g ? (
        <>
          <p className="access-mode__state">
            <span className={`badge${g.strictAccessGovernance ? ' badge--brand' : ''}`}>{g.strictAccessGovernance ? t('Accesa') : t('Spenta')}</span>{' '}
            {g.sentence}
            {g.changedAt && <> {t('Ultimo cambio: {date}{by}.', { date: mediumDate(g.changedAt), by: g.changedByName ? ` ${t('da {name}', { name: g.changedByName })}` : '' })}</>}
          </p>
          {p && <OffProposal p={p} onPick={setAct} />}
          {isAdmin && !p && (
            <p>
              {g.strictAccessGovernance ? (
                <button type="button" className="btn btn--sm" onClick={() => setAct({ kind: 'off' })}>{t('Proponi di spegnerla')}</button>
              ) : (
                <button type="button" className="btn btn--sm btn--primary" onClick={() => setAct({ kind: 'on' })}>{t('Accendi la doppia conferma')}</button>
              )}
            </p>
          )}
        </>
      ) : null}
      {act && (
        <ActDialog
          act={act}
          onClose={() => setAct(null)}
          onDone={(msg) => {
            setAct(null);
            void qc.invalidateQueries({ queryKey: ['access-governance'] });
            void qc.invalidateQueries({ queryKey: ['me'] });
            void qc.invalidateQueries({ queryKey: ['admin-users'] });
            void qc.invalidateQueries({ queryKey: ['role-proposals'] });
            onDone(msg);
          }}
        />
      )}
    </section>
  );
}

/** La proposta di spegnimento in attesa: chi, perché, chi conferma; e i pulsanti di chi può decidere. */
function OffProposal({ p, onPick }: { p: RoleProposal; onPick: (a: Act) => void }) {
  return (
    <div className="notice access-mode__proposal" role="note">
      <p className="access-mode__line">
        <strong>{t('In attesa: spegnere la doppia conferma.')}</strong>{' '}
        {p.proposerGone ? <><span className="badge badge--warn">{t('Decade')}</span>{' '}</> : p.suspended && <><span className="badge badge--warn">{t('Sospesa')}</span>{' '}</>}
        {t('Proposta da {name} il {date}.', { name: p.proposedByName, date: mediumDate(p.proposedAt) })}
        {p.rationale ? <> {t('Motivo: «{why}»', { why: p.rationale })}</> : null}
      </p>
      {p.proposerGone ? (
        <p className="access-mode__line small">{PROPOSER_GONE_TEXT()}</p>
      ) : p.suspended ? (
        <p className="access-mode__line small">{SUSPENDED_TEXT()}</p>
      ) : p.waitingFor ? (
        <p className="access-mode__line small">
          <strong>{t('Perché si aspetta:')}</strong> {p.waitingFor.reason} {p.waitingFor.todo && <><strong>{t('Che cosa fare:')}</strong> {p.waitingFor.todo}</>}
        </p>
      ) : (
        <p className="access-mode__line small">
          {p.canConfirm ? t('Tocca a te: confermala o rifiutala.') : t('La conferma {who}.', { who: p.confirmers.length ? orList(p.confirmers.map((c) => c.name)) : t('una seconda persona') })}
          {p.expiresAt && <> {t('Scade il {date} se nessuno la decide.', { date: mediumDate(p.expiresAt) })}</>}
        </p>
      )}
      {p.releaseAt && p.canCancel && !p.canRelease && <p className="access-mode__line small">{t('Potrai applicarla dal{when}, se nessuno la respinge prima.', { when: whenText(p.releaseAt) })}</p>}
      {(p.canConfirm || p.canCancel || p.canRelease) && (
        <div className="users-table__actions access-mode__actions">
          {p.canRelease && <button type="button" className="btn btn--sm btn--primary" onClick={() => onPick({ kind: 'release', p })}>{t('Applica dopo l’attesa')}</button>}
          {p.canConfirm && (
            <>
              <button type="button" className="btn btn--sm btn--primary" onClick={() => onPick({ kind: 'confirm', p })}>{t('Conferma lo spegnimento')}</button>
              <button type="button" className="btn btn--sm" onClick={() => onPick({ kind: 'reject', p })}>{t('Rifiuta')}</button>
            </>
          )}
          {p.canCancel && <button type="button" className="btn btn--sm" onClick={() => onPick({ kind: 'cancel', p })}>{t('Ritira')}</button>}
        </div>
      )}
    </div>
  );
}

function ActDialog({ act, onClose, onDone }: { act: Act; onClose: () => void; onDone: (msg: string) => void }) {
  const id = useId();
  const qc = useQueryClient();
  const [why, setWhy] = useState('');
  const m = useMutation({
    mutationFn: async (): Promise<string> => {
      const note = why.trim() || undefined;
      if (act.kind === 'on') {
        await setAccessGovernance(true, note);
        return t('Doppia conferma accesa: da ora nomine, amministrazione, credenziali, disattivazioni e riattivazioni di chi governa vogliono la conferma di una seconda persona.');
      }
      if (act.kind === 'off') {
        const r = await setAccessGovernance(false, note);
        if (r.status === 'unchanged') return t('La doppia conferma era già spenta: non è cambiato nulla.');
        const pr = r.proposal;
        return pr && pr.confirmers.length
          ? t('Proposta registrata: spegnere la doppia conferma. Vale solo quando la conferma {who}; fino ad allora resta accesa.', { who: orList(pr.confirmers.map((c) => c.name)) })
          : t('Proposta registrata: spegnere la doppia conferma. {reason}', { reason: pr?.waitingFor?.reason ?? '' }).trim();
      }
      if (act.kind === 'confirm' || act.kind === 'release') {
        const r = await decideAccessGovernanceOff(act.p.id, 'confirm', note);
        const lapsed = r.proposalsLapsed ? ` ${t('Proposte in attesa decadute: {n}; se servono ancora, rifalle subito.', { n: r.proposalsLapsed })}` : '';
        return `${t('Doppia conferma spenta: da ora chi amministra gli accessi agisce con effetto immediato.')}${lapsed}`;
      }
      await decideAccessGovernanceOff(act.p.id, act.kind, note);
      return act.kind === 'reject' ? t('Proposta rifiutata: la doppia conferma resta accesa.') : t('Proposta ritirata: la doppia conferma resta accesa.');
    },
    onSuccess: onDone,
    // la proposta può essere decaduta o scaduta nel frattempo: si rilegge, così la pagina dice com'è davvero
    onError: () => void qc.invalidateQueries({ queryKey: ['access-governance'] }),
  });
  const title =
    act.kind === 'on' ? t('Accendere la doppia conferma?')
    : act.kind === 'off' ? t('Proporre di spegnere la doppia conferma?')
    : act.kind === 'confirm' ? t('Confermi lo spegnimento della doppia conferma?')
    : act.kind === 'release' ? t('Applichi lo spegnimento dopo l’attesa?')
    : act.kind === 'reject' ? t('Rifiuti lo spegnimento?')
    : t('Ritiri la proposta di spegnimento?');
  const after =
    act.kind === 'on' ? t('Vale subito, per tutta l’organizzazione. Per spegnerla di nuovo servirà la conferma di una seconda persona.')
    : act.kind === 'off' ? t('Non si spegne subito: è una proposta che conferma un altro amministratore degli accessi o un membro del vertice. Gli altri amministratori e i ruoli di governo ricevono un avviso.')
    : act.kind === 'confirm' || act.kind === 'release' ? t('Da subito chi amministra gli accessi crea persone, assegna ruoli e gestisce le credenziali da solo. Le proposte sugli accessi ancora in attesa decadono.')
    : t('Non cambia niente: la doppia conferma resta accesa.');
  const primary = act.kind === 'on' || act.kind === 'confirm' || act.kind === 'release' || act.kind === 'off';
  return (
    <Modal title={title} onClose={onClose} busy={m.isPending}>
      <p>{after}</p>
      <div className="field">
        <label className="field__label" htmlFor={id}>{t('Motivo (facoltativo, resta nel registro)')}</label>
        <textarea id={id} className="textarea" rows={2} value={why} onChange={(e) => setWhy(e.target.value)} />
      </div>
      {m.isError && <p className="notice notice--warn" role="alert">{decideError(m.error)}</p>}
      <div className="dialog__actions">
        <button type="button" className="btn" onClick={onClose} disabled={m.isPending}>{t('Annulla')}</button>
        <button type="button" className={primary ? 'btn btn--primary' : 'btn btn--danger-text'} disabled={m.isPending} onClick={() => m.mutate()}>
          {m.isPending ? t('Invio…') : act.kind === 'on' ? t('Accendi') : act.kind === 'off' ? t('Proponi lo spegnimento') : act.kind === 'confirm' ? t('Conferma') : act.kind === 'release' ? t('Applica') : act.kind === 'reject' ? t('Rifiuta') : t('Ritira')}
        </button>
      </div>
    </Modal>
  );
}
