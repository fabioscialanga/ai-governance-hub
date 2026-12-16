import { useEffect, useId, useState } from 'react';
import { ApiError, errorMessage } from '../../api/client';
import { useActiveModules } from '../../api/hooks';
import { useIncidentTimeline, useRca, useSaveRca, useSubmitRca, type IncidentDetail, type Rca, type RcaItem } from '../../api/incidents';
import { ErrorState, Loading } from '../../components/States';
import { clock } from '../../lib/countdown';
import { mediumDate } from '../../lib/format';
import { genericCauseHint, RETURN_REASON_TEXT } from './incidentText';
import { historyText } from '../../lib/auditText';
import { t } from '../../i18n';

const MIN = 80;

const MISSING_TEXT: Record<string, string> = {
  causeText: t('la prima parte: perché è successo (almeno qualche riga)'),
  rootCauses: t('almeno una causa su cui possiamo agire'),
  detectionText: t('la seconda parte: perché i controlli non l’hanno rilevato prima'),
  detectionGaps: t('almeno una lacuna nei controlli'),
  lateContainmentCause: t('perché il contenimento è arrivato oltre il termine'),
};

function missingParts(r: { causeText: string; rootCauses: RcaItem[]; detectionText: string; detectionGaps: RcaItem[]; lateContainmentCause: string | null }, late: boolean): string[] {
  const m: string[] = [];
  if (r.causeText.trim().length < MIN) m.push('causeText');
  if (!r.rootCauses.some((c) => c.text.trim() && c.canAct)) m.push('rootCauses');
  if (r.detectionText.trim().length < MIN) m.push('detectionText');
  if (!r.detectionGaps.some((g) => g.text.trim())) m.push('detectionGaps');
  if (late && !r.lateContainmentCause?.trim()) m.push('lateContainmentCause');
  return m;
}

/** Frase unica su che cosa manca, come nel §7.8 («Manca la seconda parte: …»). */
export function missingSentence(keys: string[]): string {
  if (keys.length === 0) return '';
  const firstHalf = keys.some((k) => k === 'causeText' || k === 'rootCauses');
  const secondHalf = keys.some((k) => k === 'detectionText' || k === 'detectionGaps');
  if (secondHalf && !firstHalf && keys.every((k) => k !== 'lateContainmentCause')) return t('Manca la seconda parte: perché i controlli non l’hanno rilevato prima (un testo di qualche riga e almeno una lacuna).');
  if (firstHalf && !secondHalf) return t('Manca la prima parte: {list}.', { list: keys.map((k) => MISSING_TEXT[k]).join('; ') });
  return t('Manca ancora: {list}.', { list: keys.map((k) => MISSING_TEXT[k]).join('; ') });
}

function ItemList({ label, items, onChange, withCanAct, addLabel, prefix }: { label: string; items: RcaItem[]; onChange: (v: RcaItem[]) => void; withCanAct: boolean; addLabel: string; prefix: string }) {
  const base = useId();
  return (
    <fieldset className="rca-items">
      <legend className="field__label">{label}</legend>
      {items.length === 0 && <p className="small muted">{t('Ancora nessuna.')}</p>}
      <ol>
        {items.map((it, i) => (
          <li key={it.id}>
            <label className="sr-only" htmlFor={`${base}-${i}`}>
              {label} {i + 1}
            </label>
            <input id={`${base}-${i}`} className="input" value={it.text} onChange={(e) => onChange(items.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))} />
            {withCanAct && (
              <label className="check">
                <input type="checkbox" checked={it.canAct !== false} onChange={(e) => onChange(items.map((x, j) => (j === i ? { ...x, canAct: e.target.checked } : x)))} /> {t('Possiamo agire su questa causa?')}
              </label>
            )}
            {withCanAct && it.canAct === false && <span className="field__hint">{t('Chiediti ancora perché: fermati a una causa su cui l’organizzazione può agire.')}</span>}
            {genericCauseHint(it.text) && <span className="rca-hint">{genericCauseHint(it.text)}</span>}
            <button type="button" className="link-btn small" onClick={() => onChange(items.filter((_, j) => j !== i))}>
              {t('Togli')}
            </button>
          </li>
        ))}
      </ol>
      <button
        type="button"
        className="btn btn--sm"
        onClick={() => {
          // voce nuova: l'id definitivo lo assegna il server al salvataggio
          onChange([...items, { id: `new-${prefix}-${Date.now()}-${items.length}`, text: '', ...(withCanAct ? { canAct: true } : {}) }]);
        }}
      >
        {addLabel}
      </button>
    </fieldset>
  );
}

function RcaReadView({ r }: { r: Rca }) {
  return (
    <div className="rca-grid">
      <div className="rca-box">
        <h4>{t('Perché è successo')}</h4>
        <p>{r.causeText || <span className="muted">{t('Non ancora scritto.')}</span>}</p>
        {r.rootCauses.length > 0 && (
          <ul className="plain-list">
            {r.rootCauses.map((c) => (
              <li key={c.id}>
                {c.text}
                {c.canAct === false ? t(' (non possiamo agirci)') : ''}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="rca-box">
        <h4>{t('Perché non ce ne siamo accorti prima')}</h4>
        <p>{r.detectionText || <span className="muted">{t('Non ancora scritto.')}</span>}</p>
        {r.detectionGaps.length > 0 && (
          <ul className="plain-list">
            {r.detectionGaps.map((g) => (
              <li key={g.id}>{g.text}</li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

const STATUS: Record<string, string> = { draft: t('bozza, non ancora inviata'), submitted: t('inviata, da validare'), validated: t('validata'), returned: t('rimandata all’autore') };

/** Analisi delle cause (§7.8): due riquadri, cronologia ripiegata, invio con il messaggio su che cosa manca. */
export function RcaSection({ incident: inc, onDone }: { incident: IncidentDetail; onDone: (msg: string) => void }) {
  const q = useRca(inc.id, !!inc.rca);
  const timeline = useIncidentTimeline(inc.id, !!inc.rca);
  const active = useActiveModules();
  const save = useSaveRca(inc.id);
  const submitRca = useSubmitRca(inc.id);
  const ids = { cause: useId(), det: useId(), late: useId(), vnote: useId() };
  const [draft, setDraft] = useState<Rca | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  useEffect(() => {
    if (q.data && !draft) setDraft(q.data);
  }, [q.data, draft]);

  if (!inc.rca) return <p>{t('L’analisi delle cause si scrive dopo il contenimento.')}</p>;
  if (q.isPending) return <Loading lines={3} label={t('Caricamento dell’analisi…')} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const r = q.data;
  const late = q.data?.lateContainmentRequired || inc.times.containedLate;

  const header = (
    <p className="small">
      {t('Stato: ')}<strong>{STATUS[r.status] ?? r.status}</strong>
      {r.authorName ? t(' · la scrive {name}', { name: r.authorName }) : ''}
      {r.version > 0 ? t(' · versione {n}', { n: r.version }) : ''}
      {r.status === 'returned' && r.returnReason ? t(' · motivo del rinvio: {reason}', { reason: (r.returnReasonLabel ?? RETURN_REASON_TEXT[r.returnReason] ?? r.returnReason).toLowerCase() }) : ''}
      {r.status === 'validated' && r.validatedByName ? t(' · validata da {name}', { name: r.validatedByName }) : ''}
    </p>
  );

  if (!r.canEdit || !draft) {
    const miss = r.status === 'draft' || r.status === 'returned' ? r.missing ?? missingParts(r, late) : [];
    return (
      <div className="inc-section">
        {header}
        {miss.length > 0 && <p className="notice">{missingSentence(miss)}</p>}
        <RcaReadView r={r} />
      </div>
    );
  }

  const body = () => ({
    causeText: draft.causeText,
    rootCauses: draft.rootCauses.filter((c) => c.text.trim()).map((c) => ({ ...(c.id.startsWith('new-') ? {} : { id: c.id }), text: c.text, canAct: c.canAct !== false })),
    detectionText: draft.detectionText,
    detectionGaps: draft.detectionGaps.filter((g) => g.text.trim()).map((g) => ({ ...(g.id.startsWith('new-') ? {} : { id: g.id }), text: g.text })),
    lateContainmentCause: draft.lateContainmentCause || null,
    vendorInvolved: draft.vendorInvolved,
    vendorNote: draft.vendorInvolved ? draft.vendorNote : null,
  });

  function onSave() {
    setMessage(null);
    save.mutate(body(), { onSuccess: () => setSaved(t('Bozza salvata alle {time}.', { time: clock(new Date().toISOString()) })) });
  }

  function onSubmit() {
    setSaved(null);
    const miss = missingParts(draft!, late);
    if (miss.length) {
      setMessage(missingSentence(miss));
      return;
    }
    setMessage(null);
    save.mutate(body(), {
      onSuccess: () =>
        submitRca.mutate(undefined, {
          onSuccess: () => onDone(t('Analisi inviata: ora la valida un’altra persona.')),
          onError: (err) => {
            if (err instanceof ApiError && err.code === 'RCA_INCOMPLETE' && Array.isArray(err.details.missing)) setMessage(missingSentence(err.details.missing as string[]));
          },
        }),
    });
  }

  const set = (patch: Partial<Rca>) => {
    setSaved(null);
    setDraft({ ...draft, ...patch });
  };
  const causeLen = draft.causeText.trim().length;
  const detLen = draft.detectionText.trim().length;
  const textHint = genericCauseHint(draft.causeText) ?? r.genericWarnings[0] ?? null;

  return (
    <div className="inc-section">
      {header}
      {r.status === 'returned' && r.returnRationale && <p className="notice notice--warn">{t('Nota di chi l’ha rimandata: {text}', { text: r.returnRationale })}</p>}
      <details className="collapsible">
        <summary>{t('Cronologia di quello che è successo (dagli eventi registrati)')}</summary>
        {timeline.data ? (
          <ol className="timeline">
            {timeline.data.map((e) => (
              <li key={e.id}>
                <span className="timeline__when">{mediumDate(e.occurredAt)} {clock(e.occurredAt)}</span> {historyText(e)}
                {e.actorName ? ` — ${e.actorName}` : ''}
              </li>
            ))}
          </ol>
        ) : (
          <Loading lines={2} />
        )}
      </details>

      <div className="rca-grid">
        <div className="rca-box">
          <div className="field">
            <label htmlFor={ids.cause} className="field__label rca-box__title">{t('Perché è successo')}</label>
            <span className="field__hint">{t('Racconta la catena di cause fino a una su cui possiamo agire. Almeno qualche riga ({len}/{min} caratteri minimi).', { len: causeLen, min: MIN })}</span>
            <textarea id={ids.cause} className="textarea textarea--tall" value={draft.causeText} onChange={(e) => set({ causeText: e.target.value })} />
            {textHint && <span className="rca-hint">{textHint}</span>}
          </div>
          <ItemList label={t('Cause')} items={draft.rootCauses} onChange={(v) => set({ rootCauses: v })} withCanAct addLabel={t('Aggiungi una causa')} prefix="c" />
        </div>
        <div className="rca-box">
          <div className="field">
            <label htmlFor={ids.det} className="field__label rca-box__title">{t('Perché non ce ne siamo accorti prima')}</label>
            <span className="field__hint">{t('Quali controlli avrebbero dovuto vederlo e perché non l’hanno fatto ({len}/{min} caratteri minimi).', { len: detLen, min: MIN })}</span>
            <textarea id={ids.det} className="textarea textarea--tall" value={draft.detectionText} onChange={(e) => set({ detectionText: e.target.value })} />
          </div>
          <ItemList label={t('Lacune nei controlli')} items={draft.detectionGaps} onChange={(v) => set({ detectionGaps: v })} withCanAct={false} addLabel={t('Aggiungi una lacuna')} prefix="g" />
        </div>
      </div>

      {late && (
        <div className="field">
          <label htmlFor={ids.late} className="field__label">{t('Perché il contenimento è arrivato oltre il termine')}</label>
          <textarea id={ids.late} className="textarea" value={draft.lateContainmentCause ?? ''} onChange={(e) => set({ lateContainmentCause: e.target.value })} />
        </div>
      )}

      <label className="check">
        <input type="checkbox" checked={draft.vendorInvolved} onChange={(e) => set({ vendorInvolved: e.target.checked })} /> {t('C’entra il fornitore?')}
      </label>
      {draft.vendorInvolved && (
        <div className="field">
          <label htmlFor={ids.vnote} className="field__label">{t('In che modo')}</label>
          <textarea id={ids.vnote} className="textarea" value={draft.vendorNote ?? ''} onChange={(e) => set({ vendorNote: e.target.value })} />
          {active?.has('vendors') && <span className="field__hint">{t('Creeremo un rilievo verso il fornitore.')}</span>}
        </div>
      )}

      {message && (
        <p className="notice notice--warn" role="alert">
          {message}
        </p>
      )}
      {(save.isError || submitRca.isError) && !message && (
        <p className="notice notice--warn" role="alert">
          {errorMessage(save.error ?? submitRca.error)}
        </p>
      )}
      <div className="rca-actions">
        <button type="button" className="btn btn--primary btn--cta" onClick={onSubmit} disabled={save.isPending || submitRca.isPending}>
          {submitRca.isPending ? t('Invio…') : t('Invia per la validazione')}
        </button>
        <button type="button" className="btn" onClick={onSave} disabled={save.isPending}>
          {t('Salva la bozza')}
        </button>
        <span role="status" className="small muted">
          {saved}
        </span>
      </div>
    </div>
  );
}
