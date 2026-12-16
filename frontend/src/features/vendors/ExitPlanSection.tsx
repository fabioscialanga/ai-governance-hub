import { useId, useState, type FormEvent } from 'react';
import { useSaveExitPlan, type VendorDetail } from '../../api/vendors';
import { longDate } from '../../lib/format';
import { AMOUNT_LIMIT, EXIT_FACTORS, vendorError } from './vendorText';
import { t } from '../../i18n';
import { tx } from '../../i18n/rich';

type Key = (typeof EXIT_FACTORS)[number]['key'];

/** «Piano d’uscita e dipendenza» (§2.11): quattro fattori da 1 a 4, ognuno con il suo perché. */
export function ExitPlanSection({ vendor }: { vendor: VendorDetail }) {
  const p = vendor.exitPlan;
  const [editing, setEditing] = useState(false);
  const high = p ? Object.values(p.factors).some((x) => x === 4) : false;
  const hint = !p ? t('da fare') : `${t('riesaminato il {date}', { date: longDate(p.reviewedAt) })}${high ? t(' · dipendenza alta') : ''}`;
  return (
    <details className="collapsible">
      <summary>
        {t('Piano d’uscita e dipendenza')}
        <span className="inc-details__hint">{hint}</span>
      </summary>
      {p && !editing && (
        <div className="inc-section">
          <p className="small" style={{ margin: 0 }}>{t('Quanto sarebbe difficile lasciare {name} (1 = facile, 4 = molto difficile):', { name: vendor.name })}</p>
          <ul className="plain-list">
            {EXIT_FACTORS.map((f) => (
              <li key={f.key}>
                {f.label}: <strong>{p.factors[f.key] ?? '—'}</strong>
                {f.key === 'portability' && p.portabilityForced && <span className="badge badge--warn" style={{ marginLeft: 6 }}>{t('portata a 3: esportazione mai provata')}</span>}
                {p.rationales[f.key] && <div className="small muted">{p.rationales[f.key]}</div>}
              </li>
            ))}
          </ul>
          <p className="small">
            {p.lastExportTestAt
              ? t('Ultima prova di esportazione dei dati: {date}.', { date: longDate(p.lastExportTestAt) })
              : tx('Ultima prova di esportazione dei dati: <b>mai fatta</b>.', { b: (c) => <strong>{c}</strong> })}
            {p.alternativesList.length > 0 && <> {t('Alternative: {list}.', { list: p.alternativesList.map((a) => `${a.name}${a.transitionTime ? ` (${a.transitionTime})` : ''}`).join('; ') })}</>}
          </p>
        </div>
      )}
      {!p && !editing && <p className="small">{t('Nessun piano d’uscita: senza, al rinnovo non si sa se si può davvero cambiare fornitore.')}</p>}
      {vendor.permissions.canManage && !editing && (
        <button type="button" className="btn btn--sm" onClick={() => setEditing(true)}>
          {p ? t('Riesamina il piano d’uscita') : t('Prepara il piano d’uscita')}
        </button>
      )}
      {editing && <ExitPlanForm vendor={vendor} onDone={() => setEditing(false)} />}
    </details>
  );
}

function ExitPlanForm({ vendor, onDone }: { vendor: VendorDetail; onDone: () => void }) {
  const save = useSaveExitPlan(vendor.id);
  const p = vendor.exitPlan;
  const base = useId();
  const [factors, setFactors] = useState<Record<Key, number>>({
    exitCost: p?.factors.exitCost ?? 2,
    alternatives: p?.factors.alternatives ?? 2,
    portability: p?.portabilityDeclared ?? p?.factors.portability ?? 2,
    integrationSpecificity: p?.factors.integrationSpecificity ?? 2,
  });
  const [why, setWhy] = useState<Record<Key, string>>({
    exitCost: p?.rationales.exitCost ?? '',
    alternatives: p?.rationales.alternatives ?? '',
    portability: p?.rationales.portability ?? '',
    integrationSpecificity: p?.rationales.integrationSpecificity ?? '',
  });
  const [exportTest, setExportTest] = useState(p?.lastExportTestAt ?? '');
  const [cost, setCost] = useState(p?.exitCostEstimate != null ? String(p.exitCostEstimate).replace('.', ',') : '');
  const [error, setError] = useState<string | null>(null);
  const [explanation, setExplanation] = useState<string | null>(null);

  function submit(e: FormEvent) {
    e.preventDefault();
    const missing = EXIT_FACTORS.filter((f) => why[f.key].trim().length < 3);
    if (missing.length) return setError(t('Scrivi il perché di ogni fattore (manca: {missing}).', { missing: missing.map((f) => f.label.toLowerCase()).join(', ') }));
    const estimate = cost.trim() ? Number(cost.includes(',') ? cost.trim().replace(/\./g, '').replace(',', '.') : cost.trim()) : undefined;
    if (estimate !== undefined && (!Number.isFinite(estimate) || estimate < 0 || estimate > AMOUNT_LIMIT)) return setError(t('Il costo d’uscita stimato va scritto in euro, tra 0 e 100.000.000.000.'));
    setError(null);
    save.mutate(
      {
        factors: factors as { exitCost: number; alternatives: number; portability: number; integrationSpecificity: number },
        rationales: { exitCost: why.exitCost.trim(), alternatives: why.alternatives.trim(), portability: why.portability.trim(), integrationSpecificity: why.integrationSpecificity.trim() },
        lastExportTestAt: exportTest || undefined,
        alternativesList: (p?.alternativesList ?? []).map((a) => ({ name: a.name, coverage: a.coverage ?? '', cost: a.cost ?? '', transitionTime: a.transitionTime ?? '' })),
        // va rimandato: senza, il server azzera la stima già registrata
        exitCostEstimate: estimate,
      },
      {
        onSuccess: (r) => {
          if (r.explanation) setExplanation(r.explanation);
          else onDone();
        },
      },
    );
  }

  if (explanation) {
    return (
      <div className="inc-section" role="status">
        <p className="notice">{t('Piano d’uscita salvato.')} {explanation}</p>
        <button type="button" className="btn btn--sm" onClick={onDone}>{t('Ho capito')}</button>
      </div>
    );
  }

  return (
    <form className="inc-section" onSubmit={submit} noValidate aria-label={t('Piano d’uscita')}>
      {EXIT_FACTORS.map((f) => (
        <fieldset key={f.key} className="field choice">
          <legend className="field__label">{f.label} <span className="small muted">({f.help})</span></legend>
          <div className="choice__row">
            {[1, 2, 3, 4].map((n) => (
              <label key={n} className={`choice__pill${factors[f.key] === n ? ' is-on' : ''}`}>
                <input type="radio" name={`${base}-${f.key}`} checked={factors[f.key] === n} onChange={() => setFactors((x) => ({ ...x, [f.key]: n }))} />
                {n}
              </label>
            ))}
          </div>
          <label className="sr-only" htmlFor={`${base}-${f.key}-why`}>{t('Perché: {factor}', { factor: f.label })}</label>
          <input id={`${base}-${f.key}-why`} className="input" placeholder={t('Perché')} value={why[f.key]} onChange={(e) => setWhy((x) => ({ ...x, [f.key]: e.target.value }))} />
        </fieldset>
      ))}
      <div className="field">
        <label htmlFor={`${base}-export`} className="field__label">{t('Ultima prova di esportazione dei dati')}</label>
        <input id={`${base}-export`} className="input" type="date" max={new Date().toISOString().slice(0, 10)} value={exportTest} onChange={(e) => setExportTest(e.target.value)} />
        <span className="field__hint">{t('Senza una prova di esportazione la difficoltà a portare via i dati vale almeno 3.')}</span>
      </div>
      <div className="field">
        <label htmlFor={`${base}-cost`} className="field__label">Costo d’uscita stimato (€, facoltativo)</label>
        <input id={`${base}-cost`} className="input" inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} />
      </div>
      <p className="small muted">{t('Chi riesamina il piano d’uscita mentre il rinnovo è in preparazione non potrà decidere il rinnovo.')}</p>
      {(error || save.isError) && <p className="notice notice--warn" role="alert">{error ?? vendorError(save.error)}</p>}
      <div className="dialog__actions">
        <button type="button" className="btn" onClick={onDone} disabled={save.isPending}>{t('Annulla')}</button>
        <button type="submit" className="btn btn--primary" disabled={save.isPending}>{save.isPending ? t('Salvataggio…') : t('Salva il piano d’uscita')}</button>
      </div>
    </form>
  );
}
