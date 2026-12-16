import { useId, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { ApiError } from '../../api/client';
import { useMe } from '../../api/hooks';
import { usePeople } from '../../api/incidents';
import { useCreateVendor } from '../../api/vendors';
import { Modal } from '../../components/Modal';
import { ROLE_LABELS } from '../../session/SessionContext';
import { CRITICALITY_TEXT, KIND_OPTIONS, vendorError } from './vendorText';
import { t } from '../../i18n';

const OWNER_ROLES = ['caio', 'procurement', 'compliance', 'security', 'system_owner'];

/** «Aggiungi un fornitore»: nome, tipo e chi gestisce il rapporto; la criticità la propone il server. */
export function NewVendorDialog({ initialName = '', onClose }: { initialName?: string; onClose: () => void }) {
  const me = useMe();
  // Il contratto non ha un elenco dedicato dei possibili responsabili: si usa GET /people e si filtrano i ruoli ammessi (AF.3).
  const people = usePeople('action_owner');
  const create = useCreateVendor();
  const navigate = useNavigate();
  const ids = { name: useId(), kind: useId(), owner: useId(), country: useId(), crit: useId(), why: useId() };
  const [name, setName] = useState(initialName);
  const [kind, setKind] = useState('');
  const [owner, setOwner] = useState(me.data && OWNER_ROLES.includes(me.data.role) ? me.data.id : '');
  const [country, setCountry] = useState('');
  const [criticality, setCriticality] = useState('');
  const [why, setWhy] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [proposed, setProposed] = useState<string | null>(null);
  const candidates = (people.data ?? []).filter((p) => OWNER_ROLES.includes(p.role));

  function submit(e: FormEvent) {
    e.preventDefault();
    const errs: Record<string, string> = {};
    if (!name.trim()) errs.name = t('Scrivi il nome del fornitore.');
    if (!kind) errs.kind = t('Scegli che cosa fornisce.');
    if (!owner) errs.owner = t('Scegli chi gestisce il rapporto: una persona, di norma di Procurement.');
    if (country && !/^[A-Za-z]{2}$/.test(country.trim())) errs.country = t('Usa la sigla di due lettere (es. IT, FR).');
    setErrors(errs);
    if (Object.keys(errs).length) return;
    create.mutate(
      { name: name.trim(), kind, relationshipOwnerId: owner, country: country.trim().toUpperCase() || undefined, criticality: criticality || undefined, criticalityRationale: criticality ? why.trim() || undefined : undefined },
      {
        onSuccess: (v) => {
          onClose();
          navigate(`/fornitori/${v.id}`);
        },
        onError: (err) => {
          if (err instanceof ApiError && err.details.field === 'criticalityRationale') {
            setProposed(typeof err.details.proposed === 'string' ? err.details.proposed : null);
            setErrors({ why: t('Hai scelto una criticità diversa da quella proposta: scrivi perché (almeno 10 caratteri).') });
          }
        },
      },
    );
  }

  const err = (k: string) => (errors[k] ? <span className="field__error" role="alert">{errors[k]}</span> : null);
  return (
    <Modal title={t('Aggiungi un fornitore')} description={t('Bastano tre risposte. La criticità la propone la piattaforma dagli impieghi serviti: cambiala solo se hai un motivo.')} onClose={onClose} busy={create.isPending}>
      <form onSubmit={submit} noValidate className="report-form">
        <div className="field">
          <label htmlFor={ids.name} className="field__label">{t('Nome del fornitore')}</label>
          <input id={ids.name} className="input" value={name} onChange={(e) => setName(e.target.value)} aria-invalid={errors.name ? 'true' : 'false'} />
          {err('name')}
        </div>
        <div className="field">
          <label htmlFor={ids.kind} className="field__label">{t('Che cosa ci fornisce?')}</label>
          <select id={ids.kind} className="select" value={kind} onChange={(e) => setKind(e.target.value)} aria-invalid={errors.kind ? 'true' : 'false'}>
            <option value="">— scegli —</option>
            {KIND_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </select>
          {err('kind')}
        </div>
        <div className="field">
          <label htmlFor={ids.owner} className="field__label">{t('Chi gestisce il rapporto?')}</label>
          <select id={ids.owner} className="select" value={owner} onChange={(e) => setOwner(e.target.value)} aria-invalid={errors.owner ? 'true' : 'false'}>
            <option value="">{people.isPending ? t('Caricamento…') : '— scegli —'}</option>
            {candidates.map((p) => (
              <option key={p.id} value={p.id}>{p.name} · {ROLE_LABELS[p.role] ?? p.role}</option>
            ))}
          </select>
          <span className="field__hint">{t('Riceverà le contestazioni da inviare e il fascicolo del rinnovo.')}</span>
          {err('owner')}
        </div>
        <details className="collapsible">
          <summary>Altri dati (facoltativi)</summary>
          <div className="report-form__more">
            <div className="field">
              <label htmlFor={ids.country} className="field__label">Paese (sigla)</label>
              <input id={ids.country} className="input" value={country} maxLength={2} onChange={(e) => setCountry(e.target.value)} />
              {err('country')}
            </div>
            <div className="field">
              <label htmlFor={ids.crit} className="field__label">{t('Criticità, se vuoi cambiare la proposta')}</label>
              <select id={ids.crit} className="select" value={criticality} onChange={(e) => setCriticality(e.target.value)}>
                <option value="">{t('Usa quella proposta dalla piattaforma')}</option>
                {Object.entries(CRITICALITY_TEXT).map(([k, l]) => (
                  <option key={k} value={k}>{l}</option>
                ))}
              </select>
              {proposed && <span className="field__hint">{t('La piattaforma propone: {choice}.', { choice: CRITICALITY_TEXT[proposed]?.toLowerCase() ?? proposed })}</span>}
            </div>
            {criticality && (
              <div className="field">
                <label htmlFor={ids.why} className="field__label">{t('Perché questa criticità')}</label>
                <textarea id={ids.why} className="textarea" value={why} onChange={(e) => setWhy(e.target.value)} />
                {err('why')}
              </div>
            )}
          </div>
        </details>
        {create.isError && !errors.why && <div className="notice notice--warn" role="alert">{vendorError(create.error)}</div>}
        <div className="dialog__actions">
          <button type="button" className="btn" onClick={onClose} disabled={create.isPending}>{t('Annulla')}</button>
          <button type="submit" className="btn btn--primary" disabled={create.isPending}>{create.isPending ? t('Registrazione…') : t('Registra il fornitore')}</button>
        </div>
      </form>
    </Modal>
  );
}
