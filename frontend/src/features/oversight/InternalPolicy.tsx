import { useId, useState, type FormEvent } from 'react';
import { useShortNameOf, useSystems } from '../../api/hooks';
import { useInternalPolicy, useSetInternalPolicy, type InternalPolicy, type Overview } from '../../api/oversight';
import { Modal } from '../../components/Modal';
import { ErrorState, Loading } from '../../components/States';
import { longDate } from '../../lib/format';
import { oversightError } from './oversightText';
import { t } from '../../i18n';

const BY_LAW_TEXT: Record<string, string> = { affects_persons: t('incide su persone'), high_risk: t('è ad alto rischio') };

/** «Aggiornata da … il …», se il server lo sa. */
export function policyUpdatedText(p: InternalPolicy): string | null {
  if (!p.updatedAt && !p.updatedByName) return null;
  return `${t('Ultima modifica')}${p.updatedByName ? ` ${t('di {name}', { name: p.updatedByName })}` : ''}${p.updatedAt ? ` ${t('il {date}', { date: longDate(p.updatedAt) })}` : ''}.`;
}

/**
 * «Policy interna di sorveglianza» (D2, sorv-0.2.1). Legge l'elenco vero (GET /settings/oversight/internal-policy):
 * l'elenco COMPLETO, compresi gli impieghi già nel perimetro per legge, che restano spuntati e si salvano di nuovo
 * (la PUT sostituisce l'elenco intero: niente sparisce senza che qualcuno lo tolga). Se il server non dà il permesso
 * di modificarla (`canEditInternalPolicy`), la finestra la mostra soltanto.
 */
export function InternalPolicyDialog({ overview, onClose }: { overview: Overview; onClose: () => void }) {
  const q = useInternalPolicy();
  return (
    <Modal
      title={t('Policy interna di sorveglianza')}
      description={t('Gli impieghi su cui l’organizzazione chiede comunque un controllo umano, anche se non incidono su persone e non sono ad alto rischio.')}
      onClose={onClose}
    >
      {q.isPending ? (
        <Loading lines={3} label={t('Caricamento della policy…')} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        <PolicyForm policy={q.data.internalPolicy} canEdit={q.data.canEdit} overview={overview} onClose={onClose} />
      )}
    </Modal>
  );
}

function PolicyForm({ policy, canEdit, overview, onClose }: { policy: InternalPolicy; canEdit: boolean; overview: Overview; onClose: () => void }) {
  const sn = useShortNameOf();
  const systems = useSystems();
  const save = useSetInternalPolicy();
  const noteId = useId();
  const [chosen, setChosen] = useState<Set<string>>(() => new Set(policy.systemIds));
  const [note, setNote] = useState(policy.note ?? '');
  const [error, setError] = useState<string | null>(null);

  // perché un impiego è nel perimetro anche senza policy: dalla policy stessa o dalla panoramica
  const byLaw = new Map<string, string>();
  for (const s of overview.systems) if (s.requiredBecause && s.requiredBecause !== 'internal_policy') byLaw.set(s.systemId.toLowerCase(), BY_LAW_TEXT[s.requiredBecause] ?? s.requiredBecauseLabel ?? t('incide su persone'));
  for (const s of policy.systems) if (s.requiredBecause && s.requiredBecause !== 'internal_policy') byLaw.set(s.id, BY_LAW_TEXT[s.requiredBecause] ?? t('incide su persone'));

  // tutti gli impieghi attivi, più quelli in policy che l'elenco non mostra (così si possono anche togliere)
  const rows = new Map<string, { id: string; name: string; code: string | null }>();
  for (const s of systems.data ?? []) if (s.status !== 'retired' || chosen.has(s.id.toLowerCase())) rows.set(s.id.toLowerCase(), { id: s.id.toLowerCase(), name: s.shortName, code: s.code ?? null });
  for (const s of policy.systems) if (!rows.has(s.id)) rows.set(s.id, { id: s.id, name: sn(s.id, s.name), code: s.code });
  const list = [...rows.values()];

  function toggle(id: string) {
    setChosen((x) => {
      const n = new Set(x);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (note.trim().length > 2000) return setError(t('La nota può avere al massimo 2.000 caratteri: accorciala e salva di nuovo.'));
    setError(null);
    save.mutate({ systemIds: [...chosen], note: note.trim() || null }, { onSuccess: onClose });
  }

  const updated = policyUpdatedText(policy);

  if (!canEdit) {
    return (
      <div className="report-form">
        <p className="small" style={{ margin: 0 }}>
          {policy.systems.length === 0 ? t('Nessun impiego in più: la sorveglianza vale per gli impieghi che incidono su persone o sono ad alto rischio.') : t('Impieghi sotto la policy: {list}.', { list: policy.systems.map((s) => sn(s.id, s.name)).join(', ') })}
        </p>
        {policy.note && <p className="small ovs-tight">{t('Perché:')} «{policy.note}»</p>}
        {updated && <p className="small muted ovs-tight">{updated}</p>}
        <p className="small muted ovs-tight">{t('La possono cambiare il CAIO e Compliance.')}</p>
        <div className="dialog__actions">
          <button type="button" className="btn btn--primary" onClick={onClose}>{t('Chiudi')}</button>
        </div>
      </div>
    );
  }

  return systems.isPending ? (
    <Loading lines={3} label={t('Caricamento degli impieghi…')} />
  ) : (
    <form onSubmit={submit} noValidate className="report-form">
      {updated && <p className="small muted ovs-tight">{updated}</p>}
      <fieldset className="field">
        <legend className="field__label">{t('Impieghi sotto la policy')}</legend>
        {list.length === 0 ? (
          <p className="small muted" style={{ margin: 0 }}>{t('Non ci sono impieghi registrati.')}</p>
        ) : (
          <ul className="plain-list ovs-policy-list">
            {list.map((s) => (
              <li key={s.id}>
                <label className="check">
                  <input type="checkbox" checked={chosen.has(s.id)} onChange={() => toggle(s.id)} />
                  <span>
                    {s.name}
                    {byLaw.has(s.id) ? <span className="small muted" style={{ display: 'block' }}>{t('Già nel perimetro perché {reason}', { reason: byLaw.get(s.id) })}</span> : null}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        )}
      </fieldset>
      <p className="small muted ovs-tight">
        {t('Un impiego «già nel perimetro» resta sotto sorveglianza comunque. Se lo spunti, la policy lo tiene sotto sorveglianza anche quando non incidesse più su persone.')}
      </p>
      <div className="field">
        <label htmlFor={noteId} className="field__label">{t('Perché')} <span className="muted">{t('(facoltativo)')}</span></label>
        <textarea id={noteId} className="input" rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder={t('Es. delibera del comitato del 3 novembre: sorveglianza su tutti i canali con i clienti')} />
        <span className="field__help small muted">{t('Finisce nel registro dell’organizzazione con la modifica.')}</span>
      </div>
      <p className="small ovs-tight">{t('Un impiego tolto dalla policy esce dal perimetro della sorveglianza, salvo che incida su persone o sia ad alto rischio.')}</p>
      {(error || save.isError) && <div className="notice notice--warn" role="alert">{error ?? oversightError(save.error)}</div>}
      <div className="dialog__actions">
        <button type="button" className="btn" onClick={onClose} disabled={save.isPending}>{t('Annulla')}</button>
        <button type="submit" className="btn btn--primary" disabled={save.isPending}>{save.isPending ? t('Salvataggio…') : t('Salva la policy')}</button>
      </div>
    </form>
  );
}
