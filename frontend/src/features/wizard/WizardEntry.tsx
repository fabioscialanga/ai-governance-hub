import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useCreateWizardSession, useWizardSessions } from '../../api/wizard';
import { ApiError, apiRequest } from '../../api/client';
import { RationaleDialog } from '../../components/RationaleDialog';
import { resumeText, useWizardAccess } from './wizardAccess';
import { wizardError } from './wizardText';
import { t } from '../../i18n';

/**
 * Ingresso del Wizard nelle altre pagine (dashboard, registro): la via principale per un progetto nuovo,
 * e «Riprendi» se c'è una sessione lasciata a metà.
 */
export function WizardEntry({ variant = 'banner', manual }: { variant?: 'banner' | 'empty'; manual?: () => void }) {
  const access = useWizardAccess();
  const sessions = useWizardSessions('open', !!access?.allowedRole);
  if (!access?.allowedRole) return null;
  const resumable = (sessions.data ?? []).filter((x) => x.status === 'in_corso' || x.status === 'rimandata');
  const first = resumable[0];
  if (!access.active && !first) return null;
  const empty = variant === 'empty';
  return (
    <section className={`wz-entry${empty ? ' wz-entry--empty' : ''}`} aria-labelledby="wz-entry-h">
      <div>
        {first ? (
          <>
            <p id="wz-entry-h" className="wz-entry__title">
              {t('Hai lasciato a metà «{title}»', { title: first.title ?? t('un progetto') })}
            </p>
            <p className="wz-entry__text">
              {resumeText(first)}. {t('Riprendi dal punto esatto: le risposte date sono salvate.')}
            </p>
          </>
        ) : (
          <>
            <p id="wz-entry-h" className="wz-entry__title">
              {empty ? t('Raccontaci il primo progetto con l’intelligenza artificiale') : t('Hai un nuovo progetto con l’AI? Raccontalo al Wizard')}
            </p>
            <p className="wz-entry__text">
              {t('Due o tre frasi e poi domande brevi: ottieni una proposta di inquadramento e i documenti che servono subito. Nulla è definitivo finché Compliance non conferma.')}
            </p>
          </>
        )}
      </div>
      <div className="wz-entry__actions">
        {first ? (
          <>
            <Link className="btn btn--primary btn--cta" to={`/wizard/${first.id}`}>
              {t('Riprendi')}
            </Link>
            {access.active && (
              <Link className="btn btn--lg" to="/wizard">
                {t('Nuovo progetto')}
              </Link>
            )}
          </>
        ) : (
          <Link className="btn btn--primary btn--cta" to="/wizard">
            {t('Racconta un progetto')}
          </Link>
        )}
        {manual && (
          <button type="button" className="btn btn--lg btn--ghost" onClick={manual}>
            {t('Registra a mano')}
          </button>
        )}
      </div>
    </section>
  );
}

/** «Aggiorna con il Wizard» sulla scheda di un impiego: sessione legata all'impiego. */
export function UpdateWithWizard({ systemId, systemName }: { systemId: string; systemName: string }) {
  const access = useWizardAccess();
  const sessions = useWizardSessions('open', !!access?.allowedRole);
  const create = useCreateWizardSession();
  const nav = useNavigate();
  const [err, setErr] = useState<string | null>(null);
  const [lock, setLock] = useState<Record<string, unknown> | null>(null);
  const [closing, setClosing] = useState(false);
  const [closeErr, setCloseErr] = useState<string | null>(null);
  const [closePending, setClosePending] = useState(false);
  if (!access?.allowedRole) return null;
  const mine = (sessions.data ?? []).find((x) => x.systemId === systemId);
  if (mine)
    return (
      <Link className="btn btn--outline-blue" to={`/wizard/${mine.id}`}>
        {t('Riprendi l’aggiornamento con il Wizard')}
      </Link>
    );
  if (!access.active) return null;

  function start() {
    setErr(null);
    setLock(null);
    create.mutate(
      { systemId, title: systemName },
      {
        onSuccess: (s) => nav(`/wizard/${s.id}`),
        onError: (e) => {
          if (e instanceof ApiError && e.code === 'WIZARD_SESSION_LOCKED') setLock(e.details);
          else setErr(wizardError(e));
        },
      },
    );
  }

  const who = lock?.authorName ? String(lock.authorName) : null;
  return (
    <span className="wz-update">
      <button type="button" className="btn btn--outline-blue" disabled={create.isPending} onClick={start}>
        {create.isPending ? t('Apro il Wizard…') : t('Aggiorna con il Wizard')}
      </button>
      {err && (
        <span className="field__error" role="alert" style={{ display: 'block', maxWidth: 360 }}>
          {err}
        </span>
      )}
      {lock && (
        <span className="wz-lock" role="alert">
          {t('C’è già una sessione aperta su questo impiego')}{who ? ` ${t('da {name}', { name: who })}` : ''}
          {lock.startedAtText ? ` ${t('dal {date}', { date: String(lock.startedAtText) })}` : ''}
          {lock.title ? ` («${String(lock.title)}»)` : ''}. {t('Una sola persona alla volta aggiorna un impiego.')}{' '}
          {lock.canClose ? (
            <button type="button" className="link-btn" onClick={() => { setCloseErr(null); setClosing(true); }}>
              {t('Chiudi quella sessione')}
            </button>
          ) : (
            t('Chiedi a chi l’ha aperta di inviarla o chiuderla.')
          )}
        </span>
      )}
      {closing && lock && (
        <RationaleDialog
          title={t('Chiudi la sessione che occupa l’impiego')}
          description={who ? t('La sessione di {name} si chiude senza andare a Compliance; le risposte restano conservate. Poi potrai aprire l’aggiornamento.', { name: who }) : t('La sessione si chiude senza andare a Compliance; le risposte restano conservate. Poi potrai aprire l’aggiornamento.')}
          confirmLabel={t('Chiudi e registra')}
          danger
          pending={closePending}
          serverError={closeErr ?? undefined}
          onClose={() => setClosing(false)}
          onSubmit={(rationale) => {
            setClosePending(true);
            apiRequest(`/wizard/sessions/${encodeURIComponent(String(lock.sessionId))}/close`, { method: 'POST', body: { rationale } }).then(
              () => {
                setClosePending(false);
                setClosing(false);
                start();
              },
              (e) => {
                setClosePending(false);
                setCloseErr(wizardError(e));
              },
            );
          }}
        />
      )}
    </span>
  );
}
