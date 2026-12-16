import { useId, useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { useShortNameOf, useSystems } from '../../api/hooks';
import { useReportIncident, type IncidentDetail } from '../../api/incidents';
import { errorMessage, ApiError } from '../../api/client';
import { Modal } from '../../components/Modal';
import { DETECTED_BY_OPTIONS, URGENCY_OPTIONS } from './incidentText';
import { t } from '../../i18n';

/** "2026-12-01T10:30" per gli <input type="datetime-local"> */
export function toLocalInput(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

const FIELD_TEXT: Record<string, string> = {
  systemId: t('Scegli l’impiego'),
  whatHappened: t('Racconta che cosa è successo'),
  detectedAt: t('Controlla quando ve ne siete accorti'),
  firstEffectAt: t('Controlla quando è iniziato'),
  urgencyHint: t('Rispondi alla domanda sulle persone e sui dati'),
};

interface Props {
  onClose: () => void;
  /** sistema già scelto (es. dalla scheda dell'impiego) */
  systemId?: string;
}

/**
 * «Segnala un problema»: quattro campi visibili, il resto ripiegato.
 * Chiunque può segnalare; la classificazione la fa poi un'altra persona.
 */
export function ReportDialog({ onClose, systemId: presetSystem }: Props) {
  const sn = useShortNameOf();
  const systems = useSystems();
  const report = useReportIncident();
  const ids = { sys: useId(), filter: useId(), what: useId(), when: useId(), urg: useId(), first: useId(), how: useId() };
  const [filter, setFilter] = useState('');
  const [systemId, setSystemId] = useState(presetSystem ?? '');
  const [what, setWhat] = useState('');
  const [when, setWhen] = useState(() => toLocalInput(new Date()));
  const [urgency, setUrgency] = useState<string>('');
  const [firstEffect, setFirstEffect] = useState('');
  const [estimated, setEstimated] = useState(false);
  const [detectedBy, setDetectedBy] = useState('user_report');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [done, setDone] = useState<IncidentDetail | null>(null);

  const list = useMemo(() => {
    const all = (systems.data ?? []).filter((s) => s.status !== 'retired');
    const q = filter.trim().toLowerCase();
    return q ? all.filter((s) => `${s.name} ${s.code} ${s.applicationName ?? ''}`.toLowerCase().includes(q) || s.id === systemId) : all;
  }, [systems.data, filter, systemId]);

  function submit(e: FormEvent) {
    e.preventDefault();
    const errs: Record<string, string> = {};
    if (!systemId) errs.systemId = t('Scegli l’impiego dell’AI su cui hai notato il problema.');
    if (what.trim().length < 10) errs.whatHappened = t('Scrivi almeno una frase: che cosa è successo e a chi.');
    const whenDate = new Date(when);
    if (!when || Number.isNaN(whenDate.getTime())) errs.detectedAt = t('Indica data e ora (anche approssimative).');
    else if (whenDate.getTime() > Date.now() + 60_000) errs.detectedAt = t('La data non può essere nel futuro.');
    if (!urgency) errs.urgencyHint = t('Scegli una risposta: «Non so» va bene.');
    if (firstEffect && !errs.detectedAt && new Date(firstEffect) > whenDate) errs.firstEffectAt = t('L’inizio non può essere dopo il momento in cui ve ne siete accorti.');
    setErrors(errs);
    if (Object.keys(errs).length) return;
    const text = what.trim();
    const firstSentence = text.split(/(?<=[.!?])\s/)[0];
    report.mutate(
      {
        systemId,
        title: (firstSentence.length > 120 ? `${firstSentence.slice(0, 117)}…` : firstSentence).replace(/[.!?]$/, ''),
        whatHappened: text,
        detectedAt: whenDate.toISOString(),
        urgencyHint: urgency as 'yes' | 'no' | 'unknown',
        detectedBy,
        ...(firstEffect ? { firstEffectAt: new Date(firstEffect).toISOString(), firstEffectEstimated: estimated } : {}),
      },
      {
        onSuccess: (r) => setDone(r.incident),
        onError: (err) => {
          if (err instanceof ApiError && Array.isArray(err.details.fields)) {
            const f: Record<string, string> = {};
            for (const k of err.details.fields as string[]) f[k] = FIELD_TEXT[k] ?? t('Controlla questo campo.');
            setErrors(f);
          }
        },
      },
    );
  }

  if (done) {
    return (
      <Modal title={t('Segnalazione inviata')} onClose={onClose}>
        <div className="report-done" role="status">
          <p className="report-done__lead">
            <strong>{t('Grazie: la segnalazione su {name} è registrata.', { name: sn(done.system.id, done.system.name) })}</strong>
          </p>
          <p>{done.nextStep?.sentence ?? t('Ora un’altra persona la classifica: ti avviseremo quando l’incidente sarà chiuso.')}</p>
        </div>
        <div className="dialog__actions">
          <button type="button" className="btn" onClick={onClose}>
            {t('Chiudi')}
          </button>
          <Link className="btn btn--primary" to={`/incidenti/${done.id}`} onClick={onClose}>
            {t('Apri l’incidente')}
          </Link>
        </div>
      </Modal>
    );
  }

  const err = (k: string, id: string) => (errors[k] ? <span id={`${id}-err`} className="field__error" role="alert">{errors[k]}</span> : null);
  const desc = (k: string, id: string) => (errors[k] ? `${id}-err` : undefined);

  return (
    <Modal
      title={t('Segnala un problema')}
      description={t('Bastano quattro risposte. Una persona diversa dal responsabile dell’impiego ne valuterà la gravità.')}
      onClose={onClose}
      busy={report.isPending}
    >
      <form onSubmit={submit} noValidate className="report-form">
        <div className="field">
          <label htmlFor={ids.sys} className="field__label">
            {t('Su quale impiego dell’AI?')}
          </label>
          {(systems.data?.length ?? 0) > 8 && !presetSystem && (
            <input
              id={ids.filter}
              className="input"
              type="search"
              placeholder={t('Cerca per nome')}
              aria-label={t('Cerca l’impiego per nome')}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
          )}
          <select
            id={ids.sys}
            className="select"
            value={systemId}
            onChange={(e) => setSystemId(e.target.value)}
            aria-invalid={errors.systemId ? 'true' : 'false'}
            aria-describedby={desc('systemId', ids.sys)}
          >
            <option value="">{systems.isPending ? t('Caricamento…') : t('— scegli —')}</option>
            {list.map((s) => (
              <option key={s.id} value={s.id}>
                {s.shortName}
                {s.applicationName ? ` (${s.applicationName})` : ''}
              </option>
            ))}
          </select>
          {err('systemId', ids.sys)}
        </div>

        <div className="field">
          <label htmlFor={ids.what} className="field__label">
            {t('Che cosa è successo?')}
          </label>
          <span className="field__hint" id={`${ids.what}-hint`}>
            {t('Con parole tue: che cosa hai visto, su quali casi o persone.')}
          </span>
          <textarea
            id={ids.what}
            className="textarea"
            value={what}
            onChange={(e) => setWhat(e.target.value)}
            aria-invalid={errors.whatHappened ? 'true' : 'false'}
            aria-describedby={`${ids.what}-hint${errors.whatHappened ? ` ${ids.what}-err` : ''}`}
          />
          {err('whatHappened', ids.what)}
        </div>

        <div className="field">
          <label htmlFor={ids.when} className="field__label">
            {t('Quando ve ne siete accorti?')}
          </label>
          <input
            id={ids.when}
            className="input"
            type="datetime-local"
            value={when}
            max={toLocalInput(new Date())}
            onChange={(e) => setWhen(e.target.value)}
            aria-invalid={errors.detectedAt ? 'true' : 'false'}
            aria-describedby={desc('detectedAt', ids.when)}
          />
          {err('detectedAt', ids.when)}
        </div>

        <fieldset className="field choice" aria-describedby={desc('urgencyHint', ids.urg)}>
          <legend className="field__label">{t('Ci sono persone danneggiate o dati personali coinvolti?')}</legend>
          <div className="choice__row">
            {URGENCY_OPTIONS.map((o) => (
              <label key={o.value} className={`choice__pill${urgency === o.value ? ' is-on' : ''}`}>
                <input type="radio" name={ids.urg} value={o.value} checked={urgency === o.value} onChange={() => setUrgency(o.value)} />
                {o.label}
              </label>
            ))}
          </div>
          <span className="field__hint">{t('Serve a decidere quanto in fretta va classificato: «Sì» entro 2 ore, «Non so» entro 8.')}</span>
          {err('urgencyHint', ids.urg)}
        </fieldset>

        <details className="collapsible">
          <summary>{t('Aggiungi dettagli (facoltativo)')}</summary>
          <div className="report-form__more">
            <div className="field">
              <label htmlFor={ids.first} className="field__label">
                {t('Quando è iniziato, se lo sai?')}
              </label>
              <input
                id={ids.first}
                className="input"
                type="datetime-local"
                value={firstEffect}
                max={when}
                onChange={(e) => setFirstEffect(e.target.value)}
                aria-invalid={errors.firstEffectAt ? 'true' : 'false'}
                aria-describedby={desc('firstEffectAt', ids.first)}
              />
              <label className="check">
                <input type="checkbox" checked={estimated} onChange={(e) => setEstimated(e.target.checked)} /> {t('È una stima')}
              </label>
              {err('firstEffectAt', ids.first)}
            </div>
            <div className="field">
              <label htmlFor={ids.how} className="field__label">
                {t('Come ve ne siete accorti?')}
              </label>
              <select id={ids.how} className="select" value={detectedBy} onChange={(e) => setDetectedBy(e.target.value)}>
                {DETECTED_BY_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </details>

        {report.isError && !(report.error instanceof ApiError && Array.isArray(report.error.details.fields)) && (
          <div className="notice notice--warn" role="alert">
            {errorMessage(report.error)}
          </div>
        )}

        <div className="dialog__actions">
          <button type="button" className="btn" onClick={onClose} disabled={report.isPending}>
            {t('Annulla')}
          </button>
          <button type="submit" className="btn btn--primary" disabled={report.isPending}>
            {report.isPending ? t('Invio in corso…') : t('Invia la segnalazione')}
          </button>
        </div>
      </form>
    </Modal>
  );
}
