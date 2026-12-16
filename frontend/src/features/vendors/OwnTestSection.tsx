import { useId, useState, type FormEvent } from 'react';
import { ownTestResultsLocked, useFreezeCriteria, useOwnTestResults, useSaveCriteria, type AssessmentDetail, type CriterionInput } from '../../api/vendors';
import { mediumDate } from '../../lib/format';
import { DocumentPicker } from './DocumentPicker';
import { vendorError } from './vendorText';
import { formatNumber, t } from '../../i18n';

type Row = { metric: string; numerator: string; denominator: string; segment: string; direction: 'min' | 'max'; value: string; unit: string };
const EMPTY: Row = { metric: '', numerator: '', denominator: '', segment: '', direction: 'min', value: '', unit: '' };
const thresholdText = (th: { direction: string; value: number; unit: string | null } | null) => (th ? `${th.direction === 'min' ? t('almeno') : t('al massimo')} ${formatNumber(th.value)}${th.unit ? ` ${th.unit}` : ''}` : '');

/** Conferma in linea prima di un passo che non si può annullare. */
function Confirm({ text, yes, busy, onYes, onNo }: { text: string; yes: string; busy: boolean; onYes: () => void; onNo: () => void }) {
  return (
    <div className="ven-confirm" role="alertdialog" aria-label={yes}>
      <p className="small" style={{ margin: 0 }}>{text}</p>
      <div className="ven-actions-row" style={{ margin: 0 }}>
        <button type="button" className="btn btn--primary btn--sm" disabled={busy} onClick={onYes}>{busy ? t('Registrazione…') : yes}</button>
        <button type="button" className="btn btn--sm" disabled={busy} onClick={onNo}>{t('Annulla')}</button>
      </div>
    </div>
  );
}

function CriteriaForm({ a, onDone }: { a: AssessmentDetail; onDone: (m: string) => void }) {
  const save = useSaveCriteria(a.id);
  const base = useId();
  const [rows, setRows] = useState<Row[]>(() =>
    a.ownTest?.criteria.length
      ? a.ownTest.criteria.map((c) => ({ metric: c.metric, numerator: c.numerator ?? '', denominator: c.denominator ?? '', segment: c.segment ?? '', direction: c.threshold?.direction === 'max' ? 'max' : 'min', value: c.threshold ? String(c.threshold.value) : '', unit: c.threshold?.unit ?? '' }))
      : [{ ...EMPTY }],
  );
  const [err, setErr] = useState<string | null>(null);
  const set = (i: number, k: keyof Row, v: string) => setRows((r) => r.map((x, j) => (j === i ? { ...x, [k]: v } : x)));

  function submit(e: FormEvent) {
    e.preventDefault();
    if (rows.some((r) => !r.metric.trim() || !r.numerator.trim() || !r.denominator.trim() || !r.segment.trim())) return setErr(t('Per ogni criterio servono: che cosa si misura, numeratore, denominatore e su quali casi.'));
    if (rows.some((r) => r.value.trim() === '' || !Number.isFinite(Number(r.value.trim().replace(',', '.'))))) return setErr(t('Per ogni criterio scrivi la soglia come numero (es. 95 o 0,5).'));
    setErr(null);
    const body: CriterionInput[] = rows.map((r) => ({
      metric: r.metric.trim(),
      numerator: r.numerator.trim(),
      denominator: r.denominator.trim(),
      segment: r.segment.trim(),
      threshold: { value: Number(r.value.trim().replace(',', '.')), direction: r.direction, ...(r.unit.trim() ? { unit: r.unit.trim() } : {}) },
    }));
    save.mutate(body, { onSuccess: () => onDone(t('Criteri della prova salvati. Quando sono quelli giusti, bloccali.')) });
  }

  return (
    <form className="report-form" noValidate onSubmit={submit} aria-label={t('Criteri della prova')}>
      {rows.map((r, i) => (
        <fieldset key={i} className="ven-plan-action">
          <legend className="field__label">{t('Criterio {n}', { n: i + 1 })}</legend>
          <div className="ven-two">
            <div className="field">
              <label htmlFor={`${base}-m${i}`} className="field__label">{t('Che cosa si misura')}</label>
              <input id={`${base}-m${i}`} className="input" maxLength={200} value={r.metric} onChange={(e) => set(i, 'metric', e.target.value)} placeholder={t('Es. risposte corrette')} />
            </div>
            <div className="field">
              <label htmlFor={`${base}-s${i}`} className="field__label">{t('Su quali casi')}</label>
              <input id={`${base}-s${i}`} className="input" maxLength={200} value={r.segment} onChange={(e) => set(i, 'segment', e.target.value)} placeholder={t('Es. 200 richieste reali di ottobre')} />
            </div>
          </div>
          <div className="ven-two">
            <div className="field">
              <label htmlFor={`${base}-n${i}`} className="field__label">{t('Numeratore')}</label>
              <input id={`${base}-n${i}`} className="input" maxLength={300} value={r.numerator} onChange={(e) => set(i, 'numerator', e.target.value)} placeholder={t('Es. risposte giudicate corrette')} />
            </div>
            <div className="field">
              <label htmlFor={`${base}-d${i}`} className="field__label">{t('Denominatore')}</label>
              <input id={`${base}-d${i}`} className="input" maxLength={300} value={r.denominator} onChange={(e) => set(i, 'denominator', e.target.value)} placeholder={t('Es. richieste provate')} />
            </div>
          </div>
          <div className="ven-three">
            <div className="field">
              <label htmlFor={`${base}-dir${i}`} className="field__label">{t('Soglia')}</label>
              <select id={`${base}-dir${i}`} className="select" value={r.direction} onChange={(e) => set(i, 'direction', e.target.value)}>
                <option value="min">{t('almeno')}</option>
                <option value="max">{t('al massimo')}</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor={`${base}-v${i}`} className="field__label">{t('Valore')}</label>
              <input id={`${base}-v${i}`} className="input" inputMode="decimal" value={r.value} onChange={(e) => set(i, 'value', e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor={`${base}-u${i}`} className="field__label">{t('Unità (facoltativa)')}</label>
              <input id={`${base}-u${i}`} className="input" maxLength={20} value={r.unit} onChange={(e) => set(i, 'unit', e.target.value)} placeholder="%" />
            </div>
          </div>
          {rows.length > 1 && <button type="button" className="link-btn small" onClick={() => setRows((x) => x.filter((_, j) => j !== i))}>{t('Togli questo criterio')}</button>}
        </fieldset>
      ))}
      {rows.length < 20 && (
        <div><button type="button" className="btn btn--sm" onClick={() => setRows((x) => [...x, { ...EMPTY }])}>{t('Aggiungi un criterio')}</button></div>
      )}
      {(err || save.isError) && <p className="notice notice--warn" role="alert">{err ?? vendorError(save.error)}</p>}
      <div><button type="submit" className="btn btn--primary" disabled={save.isPending}>{save.isPending ? t('Salvataggio…') : t('Salva i criteri')}</button></div>
    </form>
  );
}

function ResultsForm({ a, onDone }: { a: AssessmentDetail; onDone: (m: string) => void }) {
  const post = useOwnTestResults(a.id);
  const base = useId();
  const criteria = a.ownTest?.criteria ?? [];
  const [version, setVersion] = useState(a.solutionVersion ?? '');
  const [doc, setDoc] = useState<string[]>([]);
  const [values, setValues] = useState<Record<string, string>>({});
  const [err, setErr] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [warnings, setWarnings] = useState<string[]>([]);

  function check(): boolean {
    if (!version.trim()) return setErr(t('Indica la versione della soluzione che hai provato.')), false;
    if (!doc.length) return setErr(t('Allega il rapporto della prova.')), false;
    if (criteria.some((c) => !Number.isFinite(Number((values[c.key] ?? '').trim().replace(',', '.'))) || (values[c.key] ?? '').trim() === '')) return setErr(t('Scrivi il risultato di ogni criterio come numero.')), false;
    setErr(null);
    return true;
  }

  function send() {
    post.mutate(
      { versionTested: version.trim(), documentId: doc[0], results: criteria.map((c) => ({ criterion: c.key, value: Number(values[c.key].trim().replace(',', '.')) })) },
      {
        onSuccess: (r) => {
          setConfirming(false);
          setWarnings(r.warnings);
          onDone(t('Risultati della prova registrati.'));
        },
        onError: () => setConfirming(false),
      },
    );
  }

  return (
    <form className="report-form" noValidate onSubmit={(e) => { e.preventDefault(); if (check()) setConfirming(true); }} aria-label={t('Risultati della prova')}>
      <div className="field">
        <label htmlFor={`${base}-v`} className="field__label">{t('Versione provata')}</label>
        <input id={`${base}-v`} className="input" maxLength={100} value={version} onChange={(e) => setVersion(e.target.value)} />
        {a.solutionVersion && <span className="field__hint">{t('Versione in uso: {version}. Se è diversa da quella provata, la piattaforma lo segnala.', { version: a.solutionVersion })}</span>}
      </div>
      {criteria.map((c) => (
        <div key={c.key} className="field">
          <label htmlFor={`${base}-${c.key}`} className="field__label">{c.metric}{c.segment ? ` (${c.segment})` : ''}: {t('soglia {threshold}', { threshold: thresholdText(c.threshold) })}</label>
          <input id={`${base}-${c.key}`} className="input" inputMode="decimal" value={values[c.key] ?? ''} onChange={(e) => setValues((v) => ({ ...v, [c.key]: e.target.value }))} />
        </div>
      ))}
      <DocumentPicker vendorId={a.vendorId} assessmentId={a.id} purpose="assessment" kind="test_report" provenance="own" label={t('Rapporto della prova')} hint={t('Il documento con i casi provati e i risultati: resta tra i documenti della verifica.')} value={doc} onChange={setDoc} />
      {(err || post.isError) && <p className="notice notice--warn" role="alert">{err ?? vendorError(post.error)}</p>}
      {warnings.map((w) => <p key={w} className="notice notice--warn">{w}</p>)}
      {confirming ? (
        <Confirm
          text={t('I risultati si registrano una volta sola: dopo non si correggono (si possono ricaricare solo se la verifica torna alla raccolta). Confermi?')}
          yes={t('Sì, registra i risultati')}
          busy={post.isPending}
          onYes={send}
          onNo={() => setConfirming(false)}
        />
      ) : (
        <div><button type="submit" className="btn btn--primary">{t('Registra i risultati')}</button></div>
      )}
    </form>
  );
}

/**
 * Prova su nostri casi (§7.3): criteri → «blocca i criteri» → risultati una volta. Chi può scriverla lo dice il permesso
 * del server `canMeasure` del fornitore (stessi ruoli della prova: CAIO, Procurement, Security, responsabile dell'impiego).
 */
export function OwnTestSection({ a, canWrite, onDone }: { a: AssessmentDetail; canWrite: boolean; onDone: (m: string) => void }) {
  const ot = a.ownTest;
  const freeze = useFreezeCriteria(a.id);
  const [confirmFreeze, setConfirmFreeze] = useState(false);
  const open = a.status !== 'decided' && a.status !== 'superseded';
  const frozen = !!ot?.criteriaFrozenAt;
  const hasCriteria = (ot?.criteria.length ?? 0) > 0;
  const locked = ownTestResultsLocked(ot);
  const canCriteria = canWrite && open && !frozen;
  const canFreeze = canWrite && open && !frozen && hasCriteria;
  const canResults = canWrite && a.status === 'draft' && frozen && !locked;

  return (
    <section className="card" aria-labelledby="own-h">
      <h2 id="own-h" className="card__title">{t('Prova su nostri casi')}</h2>
      <p className="small">{t('I criteri si fissano e si bloccano prima di vedere i risultati: così la prova non si adatta all’esito.')}</p>
      {!hasCriteria && (
        <p className="small">{a.ownTestRequired ? t('Obbligatoria per questo impiego (incide su persone o è ad alto rischio): non è ancora stata preparata.') : t('Non richiesta per questo impiego.')}</p>
      )}
      {hasCriteria && (
        <ol className="plain-list">
          <li>
            {frozen ? t('1. Criteri bloccati il {date}:', { date: mediumDate(ot!.criteriaFrozenAt) }) : t('1. Criteri ancora da bloccare:')}{' '}
            {ot!.criteria.map((c) => `${c.metric}${c.segment ? ` (${c.segment})` : ''} ${thresholdText(c.threshold)}`).join('; ')}
          </li>
          <li>
            {t('2. Risultati:')}{' '}
            {ot!.resultsAt
              ? t('{passed} criteri superati su {total}{version}, registrati il {date}', { passed: ot!.results.filter((r) => r.passed).length, total: ot!.results.length, version: ot!.versionTested ? t(', versione provata {v}', { v: ot!.versionTested }) : '', date: mediumDate(ot!.resultsAt) })
              : t('non ancora caricati')}
          </li>
        </ol>
      )}
      {canCriteria && (
        <details className="collapsible" open={(!hasCriteria && a.ownTestRequired) || undefined}>
          <summary>{hasCriteria ? t('Modifica i criteri') : t('Prepara la prova: fissa i criteri')}</summary>
          <CriteriaForm key={ot?.criteria.length ?? 0} a={a} onDone={onDone} />
        </details>
      )}
      {canFreeze &&
        (confirmFreeze ? (
          <Confirm
            text={t('Bloccati i criteri, non si cambiano più. Poi si caricano i risultati. Confermi?')}
            yes={t('Sì, blocca i criteri')}
            busy={freeze.isPending}
            onYes={() => freeze.mutate(undefined, { onSuccess: () => { setConfirmFreeze(false); onDone(t('Criteri bloccati: ora fai la prova e carica i risultati.')); }, onError: () => setConfirmFreeze(false) })}
            onNo={() => setConfirmFreeze(false)}
          />
        ) : (
          <div className="ven-actions-row"><button type="button" className="btn" onClick={() => setConfirmFreeze(true)}>{t('Blocca i criteri')}</button></div>
        ))}
      {freeze.isError && <p className="notice notice--warn" role="alert">{vendorError(freeze.error)}</p>}
      {canResults && (
        <details className="collapsible" open>
          <summary>{t('Carica i risultati')}</summary>
          <ResultsForm a={a} onDone={onDone} />
        </details>
      )}
      {canWrite && frozen && locked && open && <p className="small muted">{t('Risultati già registrati: si possono ricaricare solo se la verifica torna alla raccolta.')}</p>}
      {canWrite && frozen && !locked && a.status !== 'draft' && open && <p className="small muted">{t('La verifica è già ai pareri o alla decisione: i risultati non si caricano più.')}</p>}
      {a.versionWarning && <p className="notice notice--warn">{a.versionWarning}</p>}
      {a.ownTestProblems.map((p) => (
        <p key={p} className="notice notice--warn">{p}</p>
      ))}
    </section>
  );
}
