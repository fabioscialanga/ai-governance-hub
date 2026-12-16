import { useId, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { useSystem } from '../../api/hooks';
import { MAX_EVENT_DOCUMENTS, useOpenDispute, usePromoteEvent, useReportVendorEvent, type VendorDetail, type VendorEvent } from '../../api/vendors';
import { DocumentPicker } from './DocumentPicker';
import { Modal } from '../../components/Modal';
import { clock } from '../../lib/countdown';
import { longDate, mediumDate } from '../../lib/format';
import { toLocalInput } from '../incidents/ReportDialog';
import { vendorError } from './vendorText';
import { t } from '../../i18n';
import { tx } from '../../i18n/rich';

const YES_NO_UNKNOWN = [
  { value: 'yes', label: t('Sì') },
  { value: 'no', label: t('No') },
  { value: 'unknown', label: t('Non so') },
];

interface Outcome {
  event: VendorEvent;
  obligations: { id: string; regime: string; deadlineAt: string | null }[];
  proposals: string[];
}

/** «Segnala un problema con il fornitore» (§7.7): quattro campi; due domande solo se servono. */
export function VendorEventDialog({ vendor, contractId, onClose }: { vendor: VendorDetail; contractId: string | null; onClose: () => void }) {
  const report = useReportVendorEvent();
  const promote = usePromoteEvent();
  const openDispute = useOpenDispute();
  const navigate = useNavigate();
  const ids = { sys: useId(), when: useId(), what: useId(), affected: useId(), pd: useId(), change: useId() };
  const [systemId, setSystemId] = useState(vendor.systems.length === 1 ? vendor.systems[0].systemId : '');
  const [when, setWhen] = useState(() => toLocalInput(new Date()));
  const [what, setWhat] = useState('');
  const [affected, setAffected] = useState('');
  const [personal, setPersonal] = useState('');
  const [changed, setChanged] = useState('');
  const [docIds, setDocIds] = useState<string[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [done, setDone] = useState<Outcome | null>(null);
  const [incidentId, setIncidentId] = useState<string | null>(null);
  const sys = useSystem(systemId || undefined);
  // La domanda sui dati personali compare solo se l'impiego li tratta (o se non è ancora noto).
  const asksPersonal = !!systemId && sys.data?.data.personalData !== false;

  function submit(e: FormEvent) {
    e.preventDefault();
    const errs: Record<string, string> = {};
    if (vendor.systems.length > 1 && !systemId) errs.sys = t('Scegli su quale impiego l’hai notato.');
    if (what.trim().length < 3) errs.what = t('Scrivi che cosa è successo.');
    const d = new Date(when);
    if (!when || Number.isNaN(d.getTime())) errs.when = t('Indica quando (anche approssimativo).');
    else if (d.getTime() > Date.now() + 60_000) errs.when = t('La data non può essere nel futuro.');
    if (asksPersonal && !personal) errs.pd = t('Scegli una risposta: «Non so» va bene.');
    if (!changed) errs.change = t('Scegli una risposta.');
    setErrors(errs);
    if (Object.keys(errs).length) return;
    report.mutate(
      {
        vendorId: vendor.id,
        systemId: systemId || undefined,
        occurredAt: d.toISOString(),
        what: what.trim(),
        affected: affected.trim() || undefined,
        personalDataInvolved: asksPersonal ? (personal as 'yes' | 'no' | 'unknown') : undefined,
        changeWithoutNotice: changed === 'yes',
        documentIds: docIds.length ? docIds : undefined,
      },
      { onSuccess: setDone },
    );
  }

  if (done) {
    const e = done.event;
    // 0.9.2: chi può contestare lo dice il server (permissions.canDispute del fornitore)
    const canDispute = vendor.permissions.canDispute;
    return (
      <Modal title={t('Problema registrato')} onClose={onClose}>
        <div role="status" className="report-done">
          {e.contestDueDate && <p>{tx('Se va contestato, il termine è il <b>{date}</b>.', { date: longDate(e.contestDueDate), b: (c) => <strong>{c}</strong> })}</p>}
          {done.obligations.map((o) => (
            <p key={o.id}>
              {o.deadlineAt
                ? t('Possibile violazione di dati personali: la comunicazione al Garante va valutata entro il {date} alle {time} (72 ore da quando ce ne siamo accorti).', { date: mediumDate(o.deadlineAt), time: clock(o.deadlineAt) })
                : t('Possibile violazione di dati personali: la comunicazione al Garante va valutata entro 72 ore (72 ore da quando ce ne siamo accorti).')}
            </p>
          ))}
          {e.relevantChangeWorkflowId && e.systemName && <p>{t('L’abbiamo collegato alla modifica rilevante già aperta su {name}.', { name: e.systemName })}</p>}
        </div>
        {done.proposals.length > 0 && (
          <div className="ven-proposals">
            <p className="field__label">{t('Che cosa fare adesso')}</p>
            {done.proposals.includes('promote_to_incident') && (
              <div className="ven-proposal">
                <span>{t('Diventa un incidente? Se ha toccato persone, dati o il servizio, conviene gestirlo come incidente.')}</span>
                {incidentId ? (
                  <Link className="btn btn--sm" to={`/incidenti/${incidentId}`} onClick={onClose}>{t('Apri l’incidente')}</Link>
                ) : (
                  <button type="button" className="btn btn--sm" disabled={promote.isPending} onClick={() => promote.mutate(e.id, { onSuccess: (id) => setIncidentId(id) })}>
                    {t('Trasformalo in incidente')}
                  </button>
                )}
              </div>
            )}
            {done.proposals.includes('open_relevant_change') && e.systemId && (
              <div className="ven-proposal">
                <span>{t('Il fornitore ha cambiato qualcosa senza avvisare: va aperta una modifica rilevante su {name}.', { name: e.systemName ?? t('questo impiego') })}</span>
                <Link className="btn btn--sm" to={`/sistemi/${e.systemId}`} onClick={onClose}>{t('Apri la scheda di {name}', { name: e.systemName ?? t('questo impiego') })}</Link>
              </div>
            )}
            {done.proposals.includes('open_dispute') && contractId && (
              <div className="ven-proposal">
                <span>{e.contestDueDate ? t('Contestarlo al fornitore entro il {date}.', { date: longDate(e.contestDueDate) }) : t('Contestarlo al fornitore.')}</span>
                {canDispute ? (
                  <button
                    type="button"
                    className="btn btn--sm"
                    disabled={openDispute.isPending}
                    onClick={() => openDispute.mutate({ vendorId: vendor.id, contractId, vendorEventId: e.id }, { onSuccess: (d) => { onClose(); navigate(`/fornitori/${vendor.id}/contestazioni/${d.id}`); } })}
                  >
                    {t('Prepara la contestazione')}
                  </button>
                ) : (
                  <span className="small muted">{t('La prepara {name}.', { name: vendor.relationshipOwnerName ?? t('Procurement') })}</span>
                )}
              </div>
            )}
            {(promote.isError || openDispute.isError) && <p className="field__error" role="alert">{vendorError(promote.error ?? openDispute.error)}</p>}
          </div>
        )}
        <div className="dialog__actions">
          <button type="button" className="btn btn--primary" onClick={onClose}>{t('Chiudi')}</button>
        </div>
      </Modal>
    );
  }

  const err = (k: string) => (errors[k] ? <span className="field__error" role="alert">{errors[k]}</span> : null);
  return (
    <Modal title={t('Segnala un problema con il fornitore')} description={t('{name}: che cosa è successo e quando. Calcoliamo noi il termine per contestare.', { name: vendor.name })} onClose={onClose} busy={report.isPending}>
      <form onSubmit={submit} noValidate className="report-form">
        {vendor.systems.length > 1 && (
          <div className="field">
            <label htmlFor={ids.sys} className="field__label">{t('Su quale impiego?')}</label>
            <select id={ids.sys} className="select" value={systemId} onChange={(e) => setSystemId(e.target.value)}>
              <option value="">— scegli —</option>
              {vendor.systems.map((s) => (
                <option key={s.linkId} value={s.systemId}>{s.systemName}</option>
              ))}
            </select>
            {err('sys')}
          </div>
        )}
        <div className="field">
          <label htmlFor={ids.when} className="field__label">{t('Quando è successo?')}</label>
          <input id={ids.when} className="input" type="datetime-local" value={when} max={toLocalInput(new Date())} onChange={(e) => setWhen(e.target.value)} />
          {err('when')}
        </div>
        <div className="field">
          <label htmlFor={ids.what} className="field__label">{t('Che cosa è successo?')}</label>
          <textarea id={ids.what} className="textarea" value={what} onChange={(e) => setWhat(e.target.value)} />
          {err('what')}
        </div>
        <DocumentPicker
          vendorId={vendor.id}
          purpose="event"
          kind="own_measurement"
          provenance="own"
          label={t('Allegati (facoltativi)')}
          hint={t('Schermate, registri, e-mail del fornitore: fino a {max} documenti. Restano tra i documenti del fornitore e si possono riusare come prova.', { max: MAX_EVENT_DOCUMENTS })}
          value={docIds}
          onChange={setDocIds}
          max={MAX_EVENT_DOCUMENTS}
        />
        <div className="field">
          <label htmlFor={ids.affected} className="field__label">{t('Quanti utenti o casi coinvolti?')}</label>
          <input id={ids.affected} className="input" value={affected} onChange={(e) => setAffected(e.target.value)} placeholder={t('Es. tutte le analisi dal 10 novembre')} />
        </div>
        {asksPersonal && (
          <fieldset className="field choice">
            <legend className="field__label">{t('Ha toccato dati personali?')}</legend>
            <div className="choice__row">
              {YES_NO_UNKNOWN.map((o) => (
                <label key={o.value} className={`choice__pill${personal === o.value ? ' is-on' : ''}`}>
                  <input type="radio" name={ids.pd} value={o.value} checked={personal === o.value} onChange={() => setPersonal(o.value)} />
                  {o.label}
                </label>
              ))}
            </div>
            <span className="field__hint">{t('Con «Sì» o «Non so» parte il termine di 72 ore per valutare la comunicazione al Garante.')}</span>
            {err('pd')}
          </fieldset>
        )}
        <fieldset className="field choice">
          <legend className="field__label">{t('Il fornitore ha cambiato qualcosa senza avvisare?')}</legend>
          <div className="choice__row">
            {YES_NO_UNKNOWN.slice(0, 2).map((o) => (
              <label key={o.value} className={`choice__pill${changed === o.value ? ' is-on' : ''}`}>
                <input type="radio" name={ids.change} value={o.value} checked={changed === o.value} onChange={() => setChanged(o.value)} />
                {o.label}
              </label>
            ))}
          </div>
          {err('change')}
        </fieldset>
        {report.isError && <div className="notice notice--warn" role="alert">{vendorError(report.error)}</div>}
        <div className="dialog__actions">
          <button type="button" className="btn" onClick={onClose} disabled={report.isPending}>{t('Annulla')}</button>
          <button type="submit" className="btn btn--primary" disabled={report.isPending}>{report.isPending ? t('Invio…') : t('Registra il problema')}</button>
        </div>
      </form>
    </Modal>
  );
}
