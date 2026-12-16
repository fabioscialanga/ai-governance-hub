import { useId, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { useMe } from '../../api/hooks';
import { useImportMeasurements, useRecordMeasurement, type MeasureResult, type Sla } from '../../api/vendors';
import { Modal } from '../../components/Modal';
import { longDate } from '../../lib/format';
import { MEASURE_LIMIT, periodText, valueText, vendorError } from './vendorText';
import { t, tp } from '../../i18n';
import { tx } from '../../i18n/rich';

const toNum = (s: string) => (s.trim() === '' ? undefined : Number(s.replace(',', '.')));

function lastMonth() {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() - 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/** Il risultato in una frase (§7.4): sotto soglia secondo chi, e fino a quando si può contestare. */
export function measureSentence(r: MeasureResult, sla: Sla): string {
  const unit = sla.threshold?.unit;
  const m = r.measurement;
  const th = valueText(sla.threshold?.value, unit);
  if (!r.breach) return `${t('Nella soglia ({value} contro {threshold}).', { value: valueText(m.ownValue ?? m.vendorValue, unit), threshold: th })}${m.ownValue !== null && m.vendorValue !== null ? t(' Il fornitore dichiara {value}.', { value: valueText(m.vendorValue, unit) }) : ''}`;
  const ours = m.ownValue !== null;
  return `Sotto soglia secondo ${ours ? t('la nostra misura') : t('il fornitore (dichiarato da terzi)')} (${valueText(ours ? m.ownValue : m.vendorValue, unit)} contro ${th}).${ours && m.vendorValue !== null ? ` Il fornitore dichiara ${valueText(m.vendorValue, unit)}.` : ''}${r.contestDueDate ? ` Va contestato entro il ${longDate(r.contestDueDate).replace(/ \d{4}$/, '')}.` : ''}`;
}

/** «Registra una misura» (§7.4): periodo, i due valori, da dove viene il nostro. In alternativa, importa da CSV. */
export function MeasureDialog({ sla, vendorId, onClose }: { sla: Sla; vendorId: string; onClose: () => void }) {
  const me = useMe();
  const record = useRecordMeasurement();
  const importCsv = useImportMeasurements();
  const ids = { period: useId(), vendor: useId(), own: useId(), source: useId(), file: useId() };
  const [period, setPeriod] = useState(lastMonth());
  const [vendorValue, setVendorValue] = useState('');
  const [ownValue, setOwnValue] = useState('');
  const [source, setSource] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [result, setResult] = useState<MeasureResult | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const unit = sla.threshold?.unit ?? '';

  function submit(e: FormEvent) {
    e.preventDefault();
    const errs: Record<string, string> = {};
    if (!/^\d{4}-\d{2}$/.test(period)) errs.period = t('Scegli il mese misurato.');
    const vv = toNum(vendorValue);
    const ov = toNum(ownValue);
    if (vv === undefined && ov === undefined) errs.own = t('Serve almeno un valore: il nostro o quello del fornitore.');
    if ((vv !== undefined && Number.isNaN(vv)) || (ov !== undefined && Number.isNaN(ov))) errs.own = t('Scrivi i valori come numeri (es. 99,1).');
    else if ([vv, ov].some((x) => x !== undefined && Math.abs(x) > MEASURE_LIMIT)) errs.own = t('I valori devono stare tra −1.000.000.000 e 1.000.000.000.');
    if (!source.trim()) errs.source = t('Scrivi da dove viene il valore (es. «nostra sonda ogni 5 minuti»).');
    setErrors(errs);
    if (Object.keys(errs).length) return;
    // La misura si registra alla fine del giorno di oggi o prima: mai nel futuro.
    record.mutate({ slaId: sla.id, period, vendorValue: vv, ownValue: ov, measuredAt: new Date().toISOString(), sourceNote: source.trim() }, { onSuccess: setResult });
  }

  if (result) {
    const procurement = me.data?.role === 'procurement';
    return (
      <Modal title={t('Misura registrata')} onClose={onClose}>
        <div role="status" className={`ven-result${result.breach ? ' is-breach' : ''}`}>
          <p style={{ margin: 0 }}><strong>{sla.metric} · {periodText(result.measurement.period)}</strong></p>
          <p style={{ margin: '6px 0 0' }}>{measureSentence(result, sla)}</p>
          {result.breach && !procurement && result.disputeDraftId && <p className="small">{t('La bozza di contestazione è pronta: la invia chi gestisce il rapporto con il fornitore.')}</p>}
        </div>
        <div className="dialog__actions">
          <button type="button" className="btn" onClick={onClose}>{t('Chiudi')}</button>
          {result.disputeDraftId && (
            <Link className="btn btn--primary" to={`/fornitori/${vendorId}/contestazioni/${result.disputeDraftId}`} onClick={onClose}>
              {procurement ? t('Prepara la contestazione') : t('Apri la contestazione')}
            </Link>
          )}
        </div>
      </Modal>
    );
  }

  return (
    <Modal title={t('Registra una misura: {metric}', { metric: sla.metric })} description={t('Soglia: {threshold}. Le misure registrate non si riscrivono.', { threshold: sla.threshold ? `${sla.threshold.direction === 'min' ? t('almeno') : t('al massimo')} ${valueText(sla.threshold.value, unit)}` : t('non indicata') })} onClose={onClose} busy={record.isPending}>
      <form onSubmit={submit} noValidate className="report-form">
        <div className="field">
          <label htmlFor={ids.period} className="field__label">{t('Periodo misurato')}</label>
          <input id={ids.period} className="input" type="month" value={period} max={new Date().toISOString().slice(0, 7)} onChange={(e) => setPeriod(e.target.value)} />
          {errors.period && <span className="field__error" role="alert">{errors.period}</span>}
        </div>
        <div className="ven-two">
          <div className="field">
            <label htmlFor={ids.own} className="field__label">{t('Nostro valore')}{unit ? ` (${unit})` : ''}</label>
            <input id={ids.own} className="input" inputMode="decimal" value={ownValue} onChange={(e) => setOwnValue(e.target.value)} aria-invalid={errors.own ? 'true' : 'false'} />
          </div>
          <div className="field">
            <label htmlFor={ids.vendor} className="field__label">{t('Valore del fornitore')}{unit ? ` (${unit})` : ''}</label>
            <input id={ids.vendor} className="input" inputMode="decimal" value={vendorValue} onChange={(e) => setVendorValue(e.target.value)} />
          </div>
        </div>
        {errors.own && <span className="field__error" role="alert">{errors.own}</span>}
        <div className="field">
          <label htmlFor={ids.source} className="field__label">{t('Da dove viene il nostro valore?')}</label>
          <input id={ids.source} className="input" value={source} onChange={(e) => setSource(e.target.value)} placeholder={t('Es. nostra sonda ogni 5 minuti; rendiconto mensile del fornitore')} aria-invalid={errors.source ? 'true' : 'false'} />
          {errors.source && <span className="field__error" role="alert">{errors.source}</span>}
        </div>
        {record.isError && <div className="notice notice--warn" role="alert">{vendorError(record.error)}</div>}
        <div className="dialog__actions">
          <button type="button" className="btn" onClick={onClose} disabled={record.isPending}>{t('Annulla')}</button>
          <button type="submit" className="btn btn--primary" disabled={record.isPending}>{record.isPending ? t('Registrazione…') : t('Registra la misura')}</button>
        </div>
      </form>
      <details className="collapsible">
        <summary>{t('Importa da file CSV')}</summary>
        <p className="small">
          {tx('Intestazione esatta: <code>{header}</code> (anche con «;»), al massimo 500 righe. Il codice di questo livello è <code>{id}</code>.', { header: 'slaId,period,vendorValue,ownValue,measuredAt,sourceNote', id: sla.id, code: (c) => <code>{c}</code> })}
        </p>
        <div className="field">
          <label htmlFor={ids.file} className="field__label">{t('File CSV')}</label>
          <input id={ids.file} type="file" accept=".csv,text/csv" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </div>
        <button type="button" className="btn btn--sm" disabled={!file || importCsv.isPending} onClick={() => file && importCsv.mutate(file)}>
          {importCsv.isPending ? t('Importazione…') : t('Importa')}
        </button>
        {importCsv.data && (
          <div role="status" className="small" style={{ marginTop: 8 }}>
            {tp('Importata una misura.|Importate {count} misure.', importCsv.data.imported)}
            {importCsv.data.rejected.length > 0 && (
              <ul className="plain-list">
                {importCsv.data.rejected.map((r) => (
                  <li key={r.line}>{t('Riga {line}: {reason}', { line: r.line, reason: r.reason })}</li>
                ))}
              </ul>
            )}
          </div>
        )}
        {importCsv.isError && <p className="field__error" role="alert">{vendorError(importCsv.error)}</p>}
      </details>
    </Modal>
  );
}
