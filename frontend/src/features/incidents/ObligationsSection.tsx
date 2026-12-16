import { useId, useState, type FormEvent } from 'react';
import { errorMessage } from '../../api/client';
import { personOption, useAssessObligation, useObligations, usePeople, useSubmitObligation, type IncidentDetail, type Obligation } from '../../api/incidents';
import { Modal } from '../../components/Modal';
import { RationaleDialog } from '../../components/RationaleDialog';
import { ErrorState, Loading } from '../../components/States';
import { countdown, durationText, useNow } from '../../lib/countdown';
import { mediumDate } from '../../lib/format';
import { OBLIGATION_STATUS_TEXT, ROLE_TEXT } from './incidentText';
import { useMe } from '../../api/hooks';
import { isLapsed, lapsedText, MEANWHILE } from '../../lib/pendingReduction';
import { toLocalInput } from './ReportDialog';
import { t } from '../../i18n';

const TODO = ['to_assess', 'due'];
const AUTO = ['excluded_by_profile', 'not_in_force'];

function termText(o: Obligation): string | null {
  if (!o.deadlineAt || !o.clockStartAt) return null;
  const h = Math.round((new Date(o.deadlineAt).getTime() - new Date(o.clockStartAt).getTime()) / 3_600_000);
  const span = h % 24 === 0 && h >= 48 ? t('{count} giorni', { count: h / 24 }) : t('{n} h', { n: h });
  return t('{span} dalla conoscenza{internal}', { span, internal: o.deadlineKind === 'internal' ? t(' (termine interno)') : '' });
}

function SubmitDialog({ o, onClose, onDone }: { o: Obligation; onClose: () => void; onDone: () => void }) {
  const submit = useSubmitObligation();
  const ids = { at: useId(), to: useId(), ch: useId(), ref: useId(), f1: useId(), f2: useId(), f3: useId() };
  const [at, setAt] = useState(() => toLocalInput(new Date()));
  const [to, setTo] = useState(o.recipient ?? o.recipientSuggestion ?? '');
  const [channel, setChannel] = useState('');
  const [ref, setRef] = useState('');
  const [facts, setFacts] = useState('');
  const [probable, setProbable] = useState('');
  const [unknown, setUnknown] = useState('');
  const [err, setErr] = useState<string | null>(null);
  function send(e: FormEvent) {
    e.preventDefault();
    if (!to.trim() || !channel.trim() || facts.trim().length < 10) {
      setErr(t('Servono destinatario, canale e i fatti accertati (almeno una frase).'));
      return;
    }
    setErr(null);
    submit.mutate(
      { id: o.id, submittedAt: new Date(at).toISOString(), recipient: to.trim(), channel: channel.trim(), reference: ref.trim() || undefined, factsEstablished: facts.trim(), factsProbable: probable.trim() || undefined, unknowns: unknown.trim() || undefined },
      { onSuccess: onDone },
    );
  }
  return (
    <Modal title={t('Registra l’invio · {name}', { name: o.regimeLabel })} description={t('Registra una comunicazione già inviata fuori dalla piattaforma (PEC, portale dell’autorità…).')} onClose={onClose} busy={submit.isPending}>
      <form onSubmit={send} noValidate className="report-form">
        <div className="field">
          <label htmlFor={ids.at} className="field__label">{t('Inviata il')}</label>
          <input id={ids.at} className="input" type="datetime-local" value={at} max={toLocalInput(new Date())} onChange={(e) => setAt(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor={ids.to} className="field__label">{t('A chi')}</label>
          <input id={ids.to} className="input" value={to} onChange={(e) => setTo(e.target.value)} />
          {o.recipientSuggestion && <span className="field__hint">{t('Proposto dalla piattaforma: confermalo o correggilo.')}</span>}
        </div>
        <div className="field">
          <label htmlFor={ids.ch} className="field__label">{t('Come (canale)')}</label>
          <input id={ids.ch} className="input" placeholder={t('es. PEC, portale del Garante')} value={channel} onChange={(e) => setChannel(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor={ids.ref} className="field__label">{t('Numero di protocollo o riferimento (se c’è)')}</label>
          <input id={ids.ref} className="input" value={ref} onChange={(e) => setRef(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor={ids.f1} className="field__label">{t('Che cosa è accertato')}</label>
          <textarea id={ids.f1} className="textarea" value={facts} onChange={(e) => setFacts(e.target.value)} />
        </div>
        <details className="collapsible">
          <summary>{t('Che cosa è probabile e che cosa non si sa ancora')}</summary>
          <div className="field">
            <label htmlFor={ids.f2} className="field__label">{t('Probabile')}</label>
            <textarea id={ids.f2} className="textarea" value={probable} onChange={(e) => setProbable(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor={ids.f3} className="field__label">{t('Non si sa ancora')}</label>
            <textarea id={ids.f3} className="textarea" value={unknown} onChange={(e) => setUnknown(e.target.value)} />
          </div>
        </details>
        {(err || submit.isError) && <div className="notice notice--warn" role="alert">{err ?? errorMessage(submit.error)}</div>}
        <div className="dialog__actions">
          <button type="button" className="btn" onClick={onClose} disabled={submit.isPending}>{t('Annulla')}</button>
          <button type="submit" className="btn btn--primary" disabled={submit.isPending}>{submit.isPending ? t('Invio…') : t('Registra l’invio')}</button>
        </div>
      </form>
    </Modal>
  );
}

/** Comunicazioni dovute (§7.7): in cima solo quelle da fare, con il conto alla rovescia; le escluse ripiegate. */
export function ObligationsSection({ incident: inc, onDone }: { incident: IncidentDetail; onDone: (msg: string) => void }) {
  const q = useObligations(inc.id);
  const people = usePeople('obligation_owner', { incidentId: inc.id });
  const assess = useAssessObligation();
  const now = useNow();
  const ownerField = useId();
  const [dialog, setDialog] = useState<{ kind: 'required' | 'not_required' | 'submit'; o: Obligation } | null>(null);
  const [owner, setOwner] = useState('');
  const me = useMe();

  const mine = (o: Obligation) => !!o.pendingExclusion?.proposedByName && o.pendingExclusion.proposedByName === me.data?.name;

  if (q.isPending) return <Loading lines={2} label={t('Caricamento delle comunicazioni…')} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const list = q.data;
  const todo = list.filter((o) => TODO.includes(o.status));
  const auto = list.filter((o) => AUTO.includes(o.status));
  const decided = list.filter((o) => !TODO.includes(o.status) && !AUTO.includes(o.status));

  return (
    <div className="inc-section">
      {inc.status === 'triage' ? (
        <p>{t('Le comunicazioni dovute si calcolano quando l’incidente viene classificato.')}</p>
      ) : todo.length === 0 ? (
        <p>{t('Nessuna comunicazione da fare in questo momento.')}</p>
      ) : (
        <ul className="obl-list">
          {todo.map((o) => {
            const cd = countdown(o.deadlineAt, now);
            return (
              <li key={o.id} className={`obl${cd?.urgent ? ' is-urgent' : ''}`}>
                <div className="obl__head">
                  <strong>{o.regimeLabel}</strong>
                  <span className="badge badge--warn">{o.pendingExclusion ? t('esclusione da approvare') : o.statusLabel ?? OBLIGATION_STATUS_TEXT[o.status] ?? o.status}</span>
                </div>
                <p className="obl__clock">
                  {[termText(o), cd ? (cd.overdue ? t('termine scaduto da {time}', { time: durationText(-cd.minutes) }) : t('restano {time}', { time: durationText(cd.minutes) })) : null].filter(Boolean).join(' · ')}
                  {o.deadlineAt && <span className="small muted">{t(' (entro il {date})', { date: mediumDate(o.deadlineAt) })}</span>}
                </p>
                {o.explanation && <p className="small">{o.explanation}</p>}
                <p className="small">
                  {o.ownerName ? t('La invia {name}.', { name: o.ownerName }) : t('Nessuno è ancora incaricato di inviarla.')}
                  {o.pendingExclusion && t(' {name} l’ha proposta come non dovuta: serve l’approvazione di un’altra persona.', { name: o.pendingExclusion.proposedByName ?? t('Un collega') })}
                </p>
                {/* contratto 0.9.6 (T-205): l'esclusione in attesa non blocca l'invio */}
                {o.pendingExclusion && (
                  <p className="notice small" role="note">
                    <strong>{t('Nel frattempo vale:')}</strong> {MEANWHILE.obligation_exclusion}
                    {o.allowedActions.includes('submit') ? t(' Finché nessuno decide, la comunicazione resta dovuta: puoi inviarla.') : ''}
                  </p>
                )}
                {o.allowedActions.length > 0 && (
                  <div className="measure__actions">
                    {o.allowedActions.includes('assess') && (
                      <button type="button" className={`btn btn--sm${o.pendingExclusion ? '' : ' btn--primary'}`} onClick={() => { assess.reset(); setOwner(o.ownerId ?? ''); setDialog({ kind: 'required', o }); }}>
                        {!o.pendingExclusion ? t('È dovuta: indica chi la invia') : mine(o) ? t('Ritira la proposta (resta dovuta)') : t('Riporta a «dovuta»')}
                      </button>
                    )}
                    {o.allowedActions.includes('submit') && (
                      <button type="button" className="btn btn--primary btn--sm" onClick={() => setDialog({ kind: 'submit', o })}>
                        {t('Registra l’invio')}
                      </button>
                    )}
                    {o.allowedActions.includes('exclude') && (
                      <button type="button" className="btn btn--sm" onClick={() => { assess.reset(); setDialog({ kind: 'not_required', o }); }}>
                        {t('Non dovuta (motiva)')}
                      </button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {decided.length > 0 && (
        <p className="small">
          {t('Già decise: {list}.', { list: decided.map((o) => `${o.regimeLabel}: ${(o.statusLabel ?? OBLIGATION_STATUS_TEXT[o.status] ?? o.status).toLowerCase()}` + (o.status === 'submitted' && o.submittedAt ? t(' il {date}', { date: mediumDate(o.submittedAt) }) : '') + (o.status === 'not_required' && o.explanation ? ` (${o.explanation.replace(/\.$/, '')})` : '')).join(' · ') })}
        </p>
      )}
      {auto.length > 0 && (
        <details className="collapsible">
          <summary>{t('Escluse automaticamente ({n})', { n: auto.length })}</summary>
          <ul className="plain-list">
            {auto.map((o) => (
              <li key={o.id}>
                <strong>{o.regimeLabel}</strong>: {o.explanation}
              </li>
            ))}
          </ul>
          <p className="small muted">{t('Questo elenco, con il motivo, è la prova delle esclusioni.')}</p>
        </details>
      )}
      <details className="collapsible">
        <summary>{t('Da sapere sui destinatari')}</summary>
        <p className="small">{t('I destinatari sono proposti: confermali. Le autorità competenti per settore sono da verificare con un legale.')}</p>
      </details>

      {dialog?.kind === 'submit' && <SubmitDialog o={dialog.o} onClose={() => setDialog(null)} onDone={() => { const p = !!dialog.o.pendingExclusion; setDialog(null); onDone(p ? t('Invio registrato: la proposta di esclusione si è chiusa da sola.') : t('Invio registrato.')); }} />}
      {(dialog?.kind === 'required' || dialog?.kind === 'not_required') && (
        <RationaleDialog
          title={dialog.kind === 'required' ? (dialog.o.pendingExclusion ? t('Riporta a «dovuta» · {name}', { name: dialog.o.regimeLabel }) : t('È dovuta · {name}', { name: dialog.o.regimeLabel })) : t('Non dovuta · {name}', { name: dialog.o.regimeLabel })}
          description={dialog.kind === 'required' ? t('Indica chi la invia: avrà il conto alla rovescia in «Le mie attività».') : t('Spiega perché non è dovuta: l’esclusione vale solo dopo l’approvazione di un’altra persona.')}
          confirmLabel={dialog.kind === 'required' ? t('Registra') : t('Proponi l’esclusione')}
          pending={assess.isPending}
          serverError={assess.isError ? errorMessage(assess.error) : undefined}
          validateExtra={dialog.kind === 'required' ? () => (owner ? null : t('Indica chi la invia.')) : undefined}
          onClose={() => setDialog(null)}
          onSubmit={(rationale) => {
            const kind = dialog.kind;
            assess.mutate(
              { id: dialog.o.id, assessment: kind as 'required' | 'not_required', rationale, ...(kind === 'required' ? { ownerId: owner, recipient: dialog.o.recipientSuggestion ?? undefined } : {}) },
              {
                onSuccess: (res) => {
                  const wasPending = !!dialog.o.pendingExclusion;
                  setDialog(null);
                  if (kind === 'required') onDone(wasPending ? t('La comunicazione è di nuovo «dovuta»: la proposta di esclusione è chiusa.') : t('Comunicazione assegnata.'));
                  // contratto 0.9.6: 202 con lapsed → la proposta è già decaduta, mai «in attesa»
                  else onDone(isLapsed(res) ? lapsedText('obligation_exclusion') : t('Esclusione proposta: serve l’approvazione di un’altra persona. Nel frattempo la comunicazione resta dovuta.'));
                },
              },
            );
          }}
        >
          {dialog.kind === 'required' && (
            <div className="field">
              <label htmlFor={ownerField} className="field__label">{t('Chi la invia')}</label>
              <select id={ownerField} className="select" value={owner} onChange={(e) => setOwner(e.target.value)}>
                <option value="">{t('— scegli —')}</option>
                {(people.data ?? []).map((p) => (
                  <option key={p.id} value={p.id} disabled={p.excluded}>{personOption(p, ROLE_TEXT)}</option>
                ))}
              </select>
            </div>
          )}
        </RationaleDialog>
      )}
    </div>
  );
}
